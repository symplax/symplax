# Build-time variables

## The problem

Every environment variable a user sets on an app reached the container at
`docker run` and nowhere else. That is correct for a server process, which
reads its configuration when it starts, and silently wrong for every frontend
framework, which reads configuration during `npm run build` and compiles the
values into the JavaScript it emits.

So a variable that exists only at runtime is not merely missing from the page.
It is missing from the bundle. Worse, the build usually dies before producing
one: code along the lines of

```js
fetch(process.env.NEXT_PUBLIC_API_URL + '/health')
```

throws while Next prerenders a page, and the build ends with

```
Export encountered an error on /_not-found/page: /_not-found, exiting the build.
Next.js build worker exited with code: 1
```

which says nothing about a variable. A user reported this as "I have the apiurl
set on variable but it's not picking it" and was exactly right, with no way to
prove it from the log.

## What happens now

`selectBuildArgs()` in `server/src/lib/build-args.ts` picks the browser-exposed
subset of an app's variables. `aws.service.ts` sends them to CodeBuild as one
JSON blob in `BUILD_ARGS_JSON`, and the buildspec turns that into
`--build-arg` flags.

Passing `--build-arg` alone would have changed nothing, because a Dockerfile
only receives an argument it declares with `ARG`, and almost nobody writing an
app Dockerfile declares one. So the buildspec also injects

```dockerfile
ARG NEXT_PUBLIC_API_URL
ENV NEXT_PUBLIC_API_URL=$NEXT_PUBLIC_API_URL
```

after **every** `FROM`. Every stage, because the stage that runs the build is
usually not the stage that runs the app, and we do not know which is which.
This is the same shape as the Prisma `openssl` patch that already lived in the
buildspec, not a new kind of liberty with user Dockerfiles.

## Why only the public prefixes

A build argument is not a secret. BuildKit records it in the image's
provenance, and the `ENV` written so the framework can see it is readable by
anyone who can `docker inspect` the image. Verified, not assumed:

```
$ docker inspect sx-after --format '{{range .Config.Env}}{{println .}}{{end}}'
NEXT_PUBLIC_API_URL=https://api.allforms.example.com
```

Forwarding everything would therefore take `DATABASE_URL` and every stored API
key and bake them into an artifact that outlives the container.

The prefixes in `PUBLIC_PREFIXES` exist precisely to mark a value as one the
framework will compile into client-side JavaScript and serve to every visitor.
Publishing those cannot leak anything the app was not already handing out.
Anything else stays runtime-only, exactly as it is today.

A genuine build-time secret (a private registry token, a `DATABASE_URL` for
`prisma generate`) is a real need this does not cover. It wants BuildKit
`--secret` mounts, which are not persisted into the image, and that is separate
work.

## Where the policy lives

Split deliberately:

- **The API** decides *which* variables qualify. One list, in `build-args.ts`.
- **The buildspec** enforces only that a name is a legal identifier
  (`^[A-Za-z_][A-Za-z0-9_]*$`).

The second is a safety boundary, not tidiness: those names are written straight
into a Dockerfile, so a name containing a newline would let a variable append
its own instructions to someone's build. It is checked in both places.

Duplicating the *prefix* list into the buildspec was considered and rejected.
The live buildspec is inline in AWS and drifts from this repo, and a drifted
copy of that list fails closed in the most confusing possible way: a variable
that works on one deploy and not the next.

## Editing the buildspec

`buildspec.codebuild.yml` in this folder **is the live one**. The CodeBuild
project reads it from `s3://symplax-codebuild-buildspec/buildspec.yml`, so
edit it here and run `./publish-buildspec.sh`.

It used to be pasted inline on the project, which had two costs. The repo copy
was a hand-made duplicate that silently rotted between edits, and AWS caps an
inline buildspec at 25600 characters, which it had grown to within four
characters of. Both are gone: S3 imposes no such limit and there is now one
copy rather than two.

The constraint that remains:

- **YAML strips the literal block's 8-space indent**, which is what makes the
  embedded heredocs work: a line written with exactly 8 spaces lands at column
  0 in the real script, so `PYEOF` terminators must sit at that indent.

## Verifying a change

The behaviour that matters is not in TypeScript, so typechecking proves
nothing. Extract the script and run the block directly:

```bash
python3 -c "import yaml;print(yaml.safe_load(open('buildspec.codebuild.yml'))['phases']['build']['commands'][0])" > /tmp/extracted.sh
bash -n /tmp/extracted.sh
```

Cases worth covering, all of which have caught something:

| `BUILD_ARGS_JSON` | expected |
| --- | --- |
| unset or empty | no flags, Dockerfile untouched |
| `{}` | no flags, Dockerfile untouched |
| a name containing a newline | dropped, no injected instruction |
| a value containing `$(id)` | passed through literally, not executed |
| `RUN x \` followed by `FROM y` | no injection, it is an argument not a stage |

The last one is the subtle one. A naive `^FROM` match injects `ARG` into the
middle of a `RUN` continuation and breaks the build.
