# Symplax API

The backend is an Express and TypeScript application backed by PostgreSQL, Prisma, and Redis. It owns authentication, deployments, server agents, databases, billing, imports, notifications, and background work.

## Setup

```bash
npm ci
cp .env.example .env
```

Configure the required local values in `.env`, then initialize Prisma:

```bash
npm run db:generate
npm run db:push
```

Start the API:

```bash
npm run dev
```

It listens on `http://localhost:3001` by default.

## Local services

Development requires PostgreSQL and Redis. The included `docker-compose.yml` describes the production-shaped stack and reads its values from `server/.env`; review it before using it for local development.

Third-party integrations such as AWS, Cloudflare, GitHub and Resend are optional for basic local work. Their routes will require the corresponding variables from `.env.example`.

## Commands

```bash
npm run dev          # Start the API with file watching
npm run build        # Compile TypeScript
npm test             # Run the standalone backend test scripts
npm run start        # Run the compiled API
npm run db:generate  # Regenerate the Prisma client
npm run db:push      # Synchronize a development database
npm run db:migrate   # Create and apply a development migration
npm run db:studio    # Open Prisma Studio
```

## Agent changes

`src/lib/agent-template.ts` is the source of the Python agent installed on customer servers. Every change to it must include a version bump and must pass:

```bash
node --import tsx tests/agent-template.test.ts
```

That test renders the template and compiles it with Python before an update can be shipped.
