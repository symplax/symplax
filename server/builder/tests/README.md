# Builder detector tests

```bash
pip install pyyaml
python3 run_detector_tests.py          # all cases
python3 run_detector_tests.py node     # only cases whose name matches
```

Runs in about a second. No Docker, no network, no server.

## Why it exists

Four build bugs reached users before we saw them:

| Reported by | Bug |
| --- | --- |
| Allforms | `NEXT_PUBLIC_*` missing at build time, so Next prerendering threw |
| Mayowa's `legal` | `node node index.js` from a package.json with no start script |
| AAVENU | `PAYLOAD_SECRET` missing at build time, so Payload refused to init |
| King Joker | (SSL, not the builder, but the same pattern of finding out from a user) |

Three of those were visible **in the generated Dockerfile alone**. No build
needed to run, no container, no server. They were cheap to catch and we were
not looking.

## The one design decision

The detector is **extracted from `buildspec.codebuild.yml` at test time**, not
copied into this folder.

That matters more than it sounds. The buildspec is what actually builds
customer code, and a suite exercising a duplicate would go green while
production did something else. This repo has already been bitten by exactly
that: the buildspec lived inline in AWS for months while the repo copy rotted,
which is why it now lives in S3 with the repo file as the source of truth.

So if someone restructures the buildspec such that the detector can no longer
be found, these tests fail loudly rather than silently testing nothing.

## Writing a case

```python
{
    'name': 'node: main points at a missing file, a real entry exists',
    'files': {'package.json': PKG(...), 'serve.mjs': 'x'},
    'detected': 'Node.js',
    'cmd': 'node serve.mjs',          # exact match
    'not_in_cmd': ['node node'],      # the specific regression
}
```

Available keys: `files`, `env` (for `START_COMMAND` / `BUILD_COMMAND`),
`detected`, `detected_contains`, `cmd`, `cmd_contains`, `not_in_cmd`,
`in_dockerfile`, `not_in_dockerfile`, `expect_failure`.

**Prefer `cmd` over `cmd_contains`.** A test asserting the command merely
contained `node` would have passed for the entire life of the
`node node index.js` bug. Exact matching on the line that decides whether a
container starts is the whole point.

## Verifying the suite itself

A suite that passes against broken code is worse than none. Check it by
pointing it at the buildspec from before a fix:

```bash
git show cb77da5~1:server/builder/buildspec.codebuild.yml > /tmp/old.yml
cp server/builder/buildspec.codebuild.yml /tmp/good.yml
cp /tmp/old.yml server/builder/buildspec.codebuild.yml
python3 run_detector_tests.py node     # expect 7 failures
cp /tmp/good.yml server/builder/buildspec.codebuild.yml
```

## What this does not cover

It reads the generated Dockerfile; it does not build one. So it says nothing
about whether an image actually runs, whether a health check passes, or
whether a base image still exists. `symplax-lang-test` covers that end by
deploying real apps, slowly.

It also does not cover the two env-var mechanisms (build args and secret
mounts), which patch an existing Dockerfile rather than generate one. Those
have their own suite now, `server/tests/build-env.test.ts`.

## The other suites

| Suite | Covers | Run |
| --- | --- | --- |
| this one | the language detector, from the live buildspec | `python3 run_detector_tests.py` |
| `server/tests/build-env.test.ts` | build args, build secrets, DB host rewriting | `npx tsx tests/build-env.test.ts` |
| `server/tests/railway-plan.test.ts` | what the Railway importer makes of a project | `npx tsx tests/railway-plan.test.ts` |

All three run in CI on every pull request, none needs Docker, a server, a
network or a provider account.
