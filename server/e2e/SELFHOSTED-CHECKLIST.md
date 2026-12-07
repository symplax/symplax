# Self-hosted: the checks a person does

`selfhosted-run.ts` covers what an API call can prove: a server, an app built on
it with https and the redirect, variables, restart, logs, cron, app and database
backups (taken, downloaded, restored), a database connected to an app and reached
from a worker, a rollback, a failed deploy that leaves the live app up, every
database engine, every marketplace app, Buddy, Symplax Backup opened with its
recovery key, the activity feed, GitHub set up, and a team invite. Run it first:

    cd server
    npx tsx e2e/selfhosted-run.ts --server <name> --as-admin

These need a person, a browser or a second commit. Tick them on a fresh install
before calling a release good.

## First run
- [ ] A fresh install opens on "Create the admin account", and that account is admin.
- [ ] Afterwards sign-up is closed: a stranger is told to ask the admin for an invite.
- [ ] An invited email can sign up; the invite is used up.
- [ ] No billing anywhere: no wallet chip, no Billing tab, no "Buy a VPS", no plan banners.

## Mail
- [ ] With no SMTP and no Resend key: no email verification, and messages land in the API logs.
- [ ] `node dist/scripts/reset_password.js <email>` sets a new password.

## GitHub
- [ ] Settings > GitHub > Create GitHub App, confirm on GitHub, come back "Connected".
- [ ] Install it on a private repo, deploy that repo.
- [ ] A push to the branch redeploys on its own.

## Apps
- [ ] A custom domain: the DNS check says what record to add, the certificate arrives, http:// redirects.
- [ ] A failed deploy: "Explain this failure with AI" says to add a key when there is none, and explains once a key is added in Buddy.

## Storage
- [ ] With `BACKUP_S3_*` set to an S3-compatible store (R2, B2, MinIO): a backup lands there, downloads, restores.

## Servers
- [ ] Console opens (admin only); the file explorer is confined for a developer.
- [ ] Update agent from Agent Management brings a server to the latest version.

## Known limits
- Metabase is skipped on a server under 3 GB, and Buddy's answers when no Anthropic key is saved.
- A backup kept on a server's disk downloads through the API. Behind Cloudflare,
  a request has 100 seconds, so a large backup over a slow link can be cut off.
  The dev tunnel (cloudflared on QUIC) is slow enough to hit it with under 1 MB;
  `protocol: http2` in its config avoids that.
