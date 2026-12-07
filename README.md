# Symplax

Symplax is a server-management platform for connecting or purchasing VPS instances, deploying applications, provisioning databases, and monitoring infrastructure from one dashboard.

## What is in this repository

- `app/` contains the Next.js App Router pages.
- `src/` contains shared frontend components, hooks, contexts, and utilities.
- `server/` contains the Express API, Prisma schema, background jobs, provisioning services, and the Python server agent template.
- `public/` contains static assets.

## Main features

- Connect an existing VPS or purchase an hourly or monthly server.
- Deploy from GitHub, a Docker image, or the service marketplace.
- Import projects from Railway, DigitalOcean App Platform, and Vercel.
- Provision and manage PostgreSQL, MySQL, MongoDB, and Redis databases.
- Inspect logs, metrics, deployments, backups, activity, and uptime.
- Manage teams, billing, wallets, domains, SSL, environment variables, and cron jobs.

## Local development

### Requirements

- Node.js 20 or newer
- npm
- PostgreSQL
- Redis
- Python 3, when changing the generated server agent

### 1. Install dependencies

```bash
npm ci
cd server && npm ci
```

### 2. Configure the frontend

```bash
cp .env.example .env.local
```

The defaults point at a backend running on `http://localhost:3001`.

### 3. Configure the backend

```bash
cp server/.env.example server/.env
```

Set `JWT_SECRET`, `AGENT_SECRET`, and a 64-character hexadecimal `ENCRYPTION_KEY`. The third-party provider variables can remain empty when the related integration is not being exercised.

Generate a suitable encryption key with:

```bash
openssl rand -hex 32
```

Create the local database, then initialize Prisma:

```bash
cd server
npm run db:generate
npm run db:push
```

### 4. Start both applications

From the repository root:

```bash
npm run dev
```

In a second terminal:

```bash
cd server
npm run dev
```

The frontend runs on `http://localhost:3000` and the API runs on `http://localhost:3001`.

## Validation

Run the checks related to your change before opening a pull request:

```bash
npx tsc --noEmit
npm run lint:imports
npm test

cd server
npm run build
```

The test command runs the backend's standalone test scripts. Agent changes require the additional workflow documented in [CONTRIBUTING.md](CONTRIBUTING.md).

## Environment files

Real environment files are intentionally ignored. Commit updates to `.env.example` or `server/.env.example` whenever a new variable is introduced. Never place working credentials in an example, test fixture, issue, or pull request.

## Working on Symplax

See [CONTRIBUTING.md](CONTRIBUTING.md) for the branch workflow, validation expectations, and agent-specific safety checks.

## License

Symplax is licensed under the [GNU Affero General Public License v3.0](LICENSE). Contributions are accepted under the same license; see [CONTRIBUTING.md](CONTRIBUTING.md).
