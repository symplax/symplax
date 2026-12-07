# Post-launch: move builds to CodeBuild + BuildKit

**Why:** BuildKit builds every app correctly (proven) but cannot run on ECS Fargate
(no privileged / no seccomp override / no user namespaces — AWS containers-roadmap
#1957, #2102). CodeBuild runs privileged Docker, so BuildKit works out of the box.
Payoff vs today's Kaniko-on-Fargate: slim images (~250 MB vs ~1 GB), ~2× faster,
and **all four Kaniko workarounds deleted** (base rewrite, --ignore-path,
resolv/hosts restore, libcurl bundling). Do NOT do before the 2026-07-09 launch.

Reference implementation already written: `entrypoint.buildkit.sh` +
`Dockerfile.buildkit` (most of the logic maps straight into the buildspec below).

---

## 1. CodeBuild project (one-time)
- Environment: `aws/codebuild/amazonlinux2-x86_64-standard:5.0` (or ubuntu standard).
- Compute: `BUILD_GENERAL1_SMALL` (2 vCPU / 3 GB) — bump to MEDIUM only if builds OOM.
- **Privileged mode: ENABLED** (required for the Docker daemon / BuildKit).
- No source (we pass repo + commit as env vars, clone in the buildspec) OR wire
  GitHub source directly. Env-var approach keeps parity with the Fargate flow.
- Timeout: 20 min. Concurrent build limit: set to expected parallelism.

## 2. IAM service role for the project
Attach a policy granting:
- ECR: `GetAuthorizationToken` (resource `*`) + on the app repos + `symplax-builder-cache`:
  `BatchGetImage`, `GetDownloadUrlForLayer`, `BatchCheckLayerAvailability`,
  `PutImage`, `InitiateLayerUpload`, `UploadLayerPart`, `CompleteLayerUpload`.
- CloudWatch Logs: create/put (or reuse `/aws/codebuild/symplax-builder`).
No AWS access keys are passed to the build — the role provides ECR creds.

## 3. buildspec (env-driven; mirrors entrypoint.buildkit.sh)
Env vars passed via StartBuild `environmentVariablesOverride`: `REPO_URL`, `BRANCH`,
`COMMIT_SHA`, `ECR_IMAGE_URI`, `DEPLOYMENT_ID`, `EXECUTION_ID`, `SYMPLAX_API_URL`,
`BUILD_TOKEN`, `ROOT_PATH`, `GITHUB_TOKEN`, `AWS_DEFAULT_REGION`.

```yaml
version: 0.2
phases:
  pre_build:
    commands:
      - aws ecr get-login-password --region "$AWS_DEFAULT_REGION" | docker login --username AWS --password-stdin "$(echo "$ECR_IMAGE_URI" | cut -d/ -f1)"
      - docker buildx create --use --name sx --driver docker-container >/dev/null 2>&1 || true
      - git clone --depth 1 "$REPO_URL" src && cd src && (git checkout "$COMMIT_SHA" 2>/dev/null || true)
      - cd "${ROOT_PATH:-.}"
      # log "Setting the stage / Cloned…" via curl POST $SYMPLAX_API_URL/api/builds/log (reuse log() from entrypoint.buildkit.sh)
  build:
    commands:
      - CACHE="$(echo "$ECR_IMAGE_URI" | cut -d. -f1).dkr.ecr.${AWS_DEFAULT_REGION}.amazonaws.com/symplax-builder-cache"
      - >
        docker buildx build .
        --tag "$ECR_IMAGE_URI"
        --cache-from "type=registry,ref=${CACHE}"
        --cache-to   "type=registry,ref=${CACHE},mode=max,image-manifest=true,oci-mediatypes=false"
        --push --progress=plain
  post_build:
    commands:
      # POST $SYMPLAX_API_URL/api/builds/complete with success + detectedPort + volumes
      - true
```
Notes:
- `docker buildx build` == BuildKit (privileged Docker). No rootless/buildkitd dance.
- User Dockerfiles build **as-is** — no base rewrite. Keep the tiny openssl-on-alpine
  Prisma patch from entrypoint.buildkit.sh if desired (optional, keeps images small).
- Port/volume detection + the `log()`/`complete()` curl helpers port directly from
  entrypoint.buildkit.sh (plain curl — no filesystem-wipe issues here).
- Base-image Docker Hub pulls: watch rate limits; consider an ECR pull-through cache
  or authenticated Docker Hub login in pre_build.

## 4. Backend change (aws.service.ts)
Replace the ECS `RunTaskCommand` path with CodeBuild `StartBuildCommand`
(`@aws-sdk/client-codebuild`), passing the same values as
`environmentVariablesOverride`. Keep the existing `/builds/log` + `/builds/complete`
endpoints (already have the async-ack fix) — the buildspec calls them exactly like
the Fargate builder does.

## 5. Rollback / safety
- Feature-flag the builder in aws.service.ts, e.g. `BUILDER_ENGINE=codebuild|fargate`,
  defaulting to `fargate`. Flip to `codebuild` to cut over; flip back instantly.
- Keep the Kaniko Fargate task-def (rev 11) intact — untouched fallback.
- Roll out to a test app first, then a canary %, then default.

## 6. Cost/speed expectation
~$0.0125/build (general1.small, ~2.5 min), first 100 build-min/month free.
On-demand start latency ~10-40s (reserved capacity removes it, at idle cost).
End-to-end ~2-2.5 min vs ~5 min on Fargate/Kaniko today.
