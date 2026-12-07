# Symplax CLI

Create, deploy, configure and debug apps on [Symplax](https://symplax.com) from your terminal, your CI, or an AI assistant.

```sh
npm install -g symplax     # or run any command with npx symplax
symplax login
symplax deploy my-api
```

## Log in

```sh
symplax login              # opens your browser; approve, and you're signed in
symplax whoami             # which account and key you are using
symplax logout
```

`symplax login` shows a short code and opens symplax.com. Check the code matches, choose what the CLI may do, and approve. The terminal picks up its key by itself, nothing to copy. Over SSH, or with `--no-browser`, it prints the link to open on any device instead.

The key is saved in `~/.config/symplax/config.json`, readable only by you, and shows up in Settings, API Keys as "CLI on <your machine>", where you can revoke it.

## Commands

```sh
symplax apps                         # your apps, their status and URL
symplax deploy <app>                 # deploy the latest code and follow it until it is live
symplax deploy <app> --no-follow     # start it and return
symplax logs <app> [-n 200]          # recent logs
symplax restart <app>
symplax rollback <app>               # back to the last good deploy
symplax servers
symplax db list
symplax db create <name> --engine postgres@17 [--server <name>]
```

### Set up a new app

```sh
symplax db create main --engine postgres@17
symplax apps create my-api --repo acme/my-api --db main --env-file .env.production \
  --release "npx prisma migrate deploy"   # creates it, deploys it, follows the build
```

`--db` links the database before the first build, so `DATABASE_URL` (or `MYSQL_URL`, `REDIS_URL`...) is already set. Also: `--branch`, `--server`, `--port`, `--root` for a monorepo, `-e KEY=value` (repeatable), `--no-follow`.

### Environment variables, cron jobs, domains

```sh
symplax env <app>                          # names, and values if the key has secrets:read
symplax env set <app> KEY=value [KEY=value...]
symplax env unset <app> KEY [KEY...]
symplax env import <app> [.env]            # every variable in a .env file

symplax cron <app>                         # jobs, schedules and how they last ran (Pro plan)
symplax cron add <app> --schedule "*/10 * * * *" --command "node jobs/sync.js" [--name sync]
symplax cron edit <app> <job> [--schedule ...] [--command ...] [--name ...]
symplax cron pause|resume <app> <job>
symplax cron logs <app> <job> [-n 10]      # recent runs and their output

symplax domain <app>                       # the DNS record to create, and whether HTTPS works
symplax domain set <app> api.example.com
```

Changes to variables apply on the next deploy (`symplax deploy <app>`). Deleting a cron job is done in the dashboard: no API key can delete anything.

Apps, servers and databases can be given by name (any case, or the start of a unique name) or by id.

## For AI assistants (MCP)

`symplax mcp` serves Symplax as tools over the Model Context Protocol, so Claude Code, Cursor, Codex and other assistants can deploy, read logs, set variables, create databases and add cron jobs for you. Log in once with `symplax login`, then add it:

```sh
claude mcp add --scope user symplax -- npx -y symplax@latest mcp      # Claude Code
codex mcp add symplax -- npx -y symplax@latest mcp       # Codex
```

Cursor, in `~/.cursor/mcp.json`:

```json
{ "mcpServers": { "symplax": { "command": "npx", "args": ["-y", "symplax@latest", "mcp"] } } }
```

It can only do what your login's scopes allow, and changes are marked so your assistant asks before making them. Deleting anything is never possible.

## In CI

Create a key in Settings, API Keys, set it as `SYMPLAX_API_KEY`, and skip `login`. It always wins over a saved login. (`symplax login --with-token` reads a key from stdin, if you would rather save one.)

```yaml
# GitHub Actions
- run: npx symplax deploy my-api
  env:
    SYMPLAX_API_KEY: ${{ secrets.SYMPLAX_API_KEY }}
```

`symplax deploy` exits non-zero when the deploy fails, so the job fails with it.

## For scripts and AI assistants

Add `--json` to any command for machine-readable output on stdout (progress goes to stderr). Exit codes: `0` success, `1` failure, `2` a usage mistake, such as a name that matches more than one app. Colors are off when output is not a terminal, or when `NO_COLOR` is set.

## Options

| | |
|---|---|
| `--json` | machine-readable output |
| `--api-url <url>` | talk to a different API (also `SYMPLAX_API_URL`) |
| `-v, --version` | print the version |
| `-h, --help` | help for any command |

Requires Node.js 18 or later. Docs: [docs.symplax.com/cli/overview](https://docs.symplax.com/cli/overview).
