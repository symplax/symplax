# Contributing to Symplax

Thank you for wanting to help. Symplax is licensed under the [AGPL-3.0](LICENSE), and your contributions are accepted under the same license.

## Before you start

- **Small fixes** (a typo, a clear bug, a missing check): open a pull request.
- **Anything larger** (a feature, a new page, a change to how something works): open an issue first and describe what you want to do. It saves you building something we cannot merge.
- **Security problems**: do not open an issue. Follow [SECURITY.md](SECURITY.md).
- **Questions about using Symplax**: the [docs](https://docs.symplax.com) answer most of them.

## What is in this repository

- `app/` and `src/` are the dashboard (Next.js).
- `server/` is the API, the database schema (Prisma), background jobs, and the Python agent that runs on each connected server (`server/src/lib/agent-template.ts`).
- `selfhost/` is the installer and the files a self-hosted install runs.

## Cloud and Self-Hosted

Symplax Cloud (run by us) and Symplax Self-Hosted (run by you, on your own server) are built from this same code. This repository is everything Self-Hosted needs. What only Cloud has (paying for plans, the wallet, buying servers, our back office) is not here: `server/src/cloud/` and `src/cloud/` hold empty stand-ins for it.

- Shared code reaches those only through `server/src/lib/cloud-hooks.ts` and `src/lib/cloud-types.ts`.
- Where behaviour must differ, the code asks which product it is: `isSelfHosted()` on the server, `NEXT_PUBLIC_SYMPLAX_MODE` in the dashboard. Do not fork a file.
- Run the server with `SYMPLAX_MODE=selfhosted` and the dashboard with `NEXT_PUBLIC_SYMPLAX_MODE=selfhosted`. Without them the API refuses to start, because it would be acting as Cloud.
- You never release anything. Each Self-Hosted version is published here by a maintainer, so a merged pull request ships with the next version.

## Run it locally

The [README](README.md) has the full steps. In short: Node 20 or newer, PostgreSQL and Redis, then `npm ci` in the root and in `server/`, copy the two `.env.example` files, run `npm run db:push` in `server/`, and start the dashboard and the API with `npm run dev` in each.

Never put working credentials in an example file, a test, an issue or a pull request.

## Checks

Run what is relevant to your change before you open a pull request.

Dashboard changes:

```bash
npx tsc --noEmit
npm run lint:imports
```

API changes:

```bash
cd server
npm run build
node --import tsx tests/<the test for what you changed>.test.ts
```

`npm test` runs every test script in `server/tests/`. Many of them need a throwaway database and refuse to run unless the database name contains `scratch`, because they delete every row they touch. A disposable one takes a minute:

```bash
docker run -d --rm --name symplax-scratch -e POSTGRES_PASSWORD=scratch -e POSTGRES_DB=symplax_scratch -p 127.0.0.1:5599:5432 postgres:16-alpine
cd server
export DATABASE_URL="postgresql://postgres:scratch@127.0.0.1:5599/symplax_scratch"
npx prisma db push
npm test
```

Never point `DATABASE_URL` at a database that holds data you want to keep.

The backup tests dump the scratch database with your machine's `pg_dump` and restore it again, and a dump from a newer `pg_dump` can contain settings an older server does not know. If `tests/instance-backup.test.ts` fails with `unrecognized configuration parameter`, use a `postgres` image at least as new as your `pg_dump --version` (for example `postgres:18` instead of `postgres:16-alpine`).

New behavior should come with a test. Look at a neighbor in `server/tests/` for the style: plain Node scripts that print `ok` or `FAIL`, no framework.

## Things that need extra care

**The server agent.** The Python agent lives inside `server/src/lib/agent-template.ts` and runs as root on people's servers.

1. Increment the `VERSION` value in the template.
2. Run `cd server && node --import tsx tests/agent-template.test.ts`.
3. Confirm the rendered agent compiles as Python.
4. Try it on a real server that holds nothing you care about before asking for a review.

**Database changes.** Schema changes belong in `server/prisma/schema.prisma` with a migration when one is needed.

- Never edit a migration that may already have been applied, even to change a comment. Prisma records its checksum.
- Keep changes additive. Self-hosted installs run `prisma db push` on start without `--accept-data-loss`, so a change that would drop data stops the install from starting instead of deleting anything.
- After you pull, run `npm run db:push` from `server/` to bring your local database up to date.

**The installer.** If you change `selfhost/install.sh`, `selfhost/docker-compose.yml` or `selfhost/nginx-dashboard.conf`, run `python3 selfhost/make-installer.py` and commit the regenerated `selfhost/get.sh` and `public/install.sh` with it.

**Compatibility.** Installs update at different times. A new API has to keep working with an older agent, and a new agent with an older API.

**Environment variables.** Add every new one to `.env.example` or `server/.env.example`.

## Sign off your commits

Every commit needs a `Signed-off-by` line, which says you wrote the change or have the right to submit it, under the terms of the [Developer Certificate of Origin](https://developercertificate.org). Git adds it for you:

```bash
git commit -s -m "Short, imperative summary"
```

## Pull requests

1. Branch from the latest `main`. One change per pull request.
2. Keep commits small, with clear imperative messages.
3. Fill in the pull request template: what changed, why, how you tested it, and whether it affects Cloud, Self-Hosted or both.
4. Show screenshots for anything visual, with secrets and customer information removed.
5. Do not commit `.env` files, credentials, production data, database dumps, or generated build output.

A maintainer reviews every pull request. We may ask for changes, or decline something that does not fit where Symplax is going. That is not a judgment of the work.

## Conduct

Everyone taking part is expected to follow the [Code of Conduct](CODE_OF_CONDUCT.md).
