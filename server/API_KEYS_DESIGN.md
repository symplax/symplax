# Scoped API keys: design

Status: agreed, being built.

## Why

The only credential the API accepts is a login session: a JWT plus a `sessions` row,
checked by `authenticate` in `middleware/auth.ts`. It can do everything its user can,
and it is meant for a browser. Nothing safe exists to give a script, a CI pipeline or
an AI assistant, which is what blocks the CLI and MCP ideas in the backlog.

An API key is a long-lived, revocable credential a customer creates for one job, that
can do only what it was given and never more than its owner.

## Decisions (agreed 2026-10-24)

1. **Every plan gets keys, limited not gated:** 2 on Free, 10 on Pro and Team. The CLI and
   MCP are how new developers find Symplax, and a key cannot exceed its owner's plan:
   every plan limit still applies, because the key acts as its owner. Team keys (a key
   acting in a team workspace) need the team, which is already paid.
2. **Lifetime is the creator's choice:** 30, 90 (default) or 365 days, or no expiry. An
   email goes out 7 days before a key expires.
3. **Secrets only with `secrets:read`,** which the create form marks as dangerous.
   Without it a key gets env var names with masked values and databases without
   passwords, even when its owner could see them.
4. **No destructive actions in v1:** no key can delete an app, database or server.
5. **Keys survive a password change** (CI would break otherwise), with a "Revoke all
   keys" button next to "Sign out everywhere".

## The key

- Format `sk_live_` + 32 random bytes in base62, about 51 characters. The prefix makes a
  leaked key recognisable, by us and by GitHub secret scanning later.
- Shown once, at creation. Stored as a SHA-256 hash; the key has 256 bits of entropy, so
  a fast hash is enough and lookups stay one indexed query.
- The first 12 characters are stored in clear so the list can say which key is which.

```prisma
model ApiKey {
  id         String    @id @default(cuid())
  userId     String
  teamId     String?   // the one workspace this key acts in; null = personal
  name       String
  prefix     String    // "sk_live_ab12", for display
  hash       String    @unique
  scopes     String[]
  expiresAt  DateTime?
  lastUsedAt DateTime?
  lastUsedIp String?
  revokedAt  DateTime?
  createdAt  DateTime  @default(now())
  user       User      @relation(fields: [userId], references: [id], onDelete: Cascade)
  team       Team?     @relation(fields: [teamId], references: [id], onDelete: Cascade)

  @@index([userId])
  @@map("api_keys")
}
```

## How a request is checked

Same header as today, `Authorization: Bearer <token>`. `authenticate` sees the
`sk_live_` prefix and takes the key path instead of the JWT path:

1. Look up the hash. Unknown, revoked or expired: 401.
2. Load the owner. Suspended or unverified email: 403, same as a session.
3. **Workspace.** A key acts in exactly one workspace. Its `teamId` is forced into the
   `x-team-id` header every route already reads; a request that sends a different team
   is refused, not quietly redirected.
4. **Standing, every time.** If the key belongs to a team and its owner is no longer a
   member, the key stops working at once (401 `KEY_LOST_ACCESS`). Role changes apply
   immediately, because the existing access filters run as the owner. This is the same
   rule as the 2026-10-23 fix: access follows standing, never having created the thing.
5. **The route table.** One file, `lib/api-key-routes.ts`, lists every method and path a
   key may call and the scope it needs. Anything not in the table is refused with 403
   `NOT_AVAILABLE_TO_API_KEYS`. Default deny: a new route is closed to keys until someone
   adds it on purpose, and a test fails if a listed route does not exist.
6. Nothing is cached. A key is looked up and its owner's standing checked on every
   request, so revoking, expiry, removal and demotion all take effect on the next one.
   Three small indexed queries; API traffic does not need the session cache.

One trap found while building it: the database detail response is cached per user for
30 seconds. Its cache hit already re-asks the secret rule, which now sees the key, so a
secrets-reading key's answer is never served to a key without `secrets:read`, and a test
holds that. Any new per-user cache on a route keys can reach must do the same.

What a key can do is therefore **its owner's role, cut down to its scopes**. A key never
grants anything its owner could not do in the dashboard.

## Scopes (v1)

| Scope | Allows |
|---|---|
| `apps:read` | List apps, app details, deploy history and build logs |
| `apps:deploy` | Redeploy, restart, retry, roll back |
| `apps:write` | Create an app, change settings, set env vars (write-only unless `secrets:read`) |
| `logs:read` | An app's runtime logs (new REST endpoint, below) |
| `databases:read` | List databases and their status, without credentials |
| `databases:write` | Create, start, stop, take a backup |
| `servers:read` | List servers and their metrics |
| `secrets:read` | Env var values and database connection strings. Off by default |

**Never available to a key, whatever its scopes:** signing in and sessions, billing,
wallet and payments, team members and invites, SSH keys, server passwords and OTPs, the
admin API, creating or listing API keys (a key cannot mint keys), the root console, and
the socket connection as a whole.

## New endpoint

Runtime logs only exist as a live socket stream today, which a CLI cannot use.
`GET /api/deployments/:id/logs?tail=200&since=10m` returns the last lines over REST,
through the same agent action the dashboard uses. Needs `logs:read`, and it is useful to
the dashboard too.

## Abuse and audit

- 120 requests a minute per key, then 429.
- `lastUsedAt` and `lastUsedIp` updated at most once a minute, shown in the list.
- Creating and revoking a key is audited. So is every call that changes something,
  as "via API key "deploy-bot" (sk_live_ab12)", so the activity feed shows a key at work.

## Dashboard

Settings, new "API keys" tab: create (name, workspace, scopes, expiry), then the key
shown once with a copy button. The list shows name, prefix, workspace, scopes, last used
and expiry, with Revoke. Team owners and admins also see their team's keys and can
revoke any of them.

## Tests

- The route table: every listed route exists, and a sample of unlisted routes refuses
  a key (default deny holds).
- Scopes by role, as a matrix: owner, admin, developer and viewer keys against each
  scope, on a personal and a team workspace.
- A removed or demoted owner's key loses access on the next request; a revoked or
  expired key fails at once; the workspace cannot be switched by header.
- Without `secrets:read`, no response carries a secret, checked against the same column
  lists `server-secrets.test.ts` uses.
- The rate limit, and that the key itself is never logged or returned twice.
- Real Postgres with the real routers, and mutation tests, as for billing.

## Plan

As built: everything in the table below except the CLI and MCP. `tests/api-keys.test.ts`, 60 checks, 15 of 15 mutations caught.


| Step | Effort |
|---|---|
| Model, key path in `authenticate`, route table, scopes, tests | 1 day |
| Settings tab, expiry email | 0.5 day |
| Logs endpoint | 0.5 day |
| **API keys done** | **2 days, about 1.5 weeks at 15 h/week** |
| CLI (`symplax deploy`, `logs`, `db:create`) | next, about 2 days |
| MCP server | after the CLI, about 2 days |
