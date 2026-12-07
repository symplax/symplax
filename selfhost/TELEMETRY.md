# What a self-hosted Symplax tells us

Once a day, a self-hosted install sends Symplax a handful of anonymous numbers, so we can see how
many installs exist, which versions people run, and roughly how big they are. It is **on by
default**, and you can turn it off in one step.

## Exactly what is sent

```json
{
  "v": 1,
  "installId": "a random id this install made for itself",
  "version": "0.1.2",
  "os": "ubuntu 26.04",
  "arch": "x64",
  "users": 3,
  "servers": 2,
  "apps": 7,
  "databases": 2
}
```

## What is never sent

Emails, names, passwords, keys or secrets. Domains, IP addresses, server names, app names,
database names, repositories, environment variables, logs, backups, or anything anyone typed.
The receiving server does not store the sender's IP address either.

## Turn it off

- Add `SYMPLAX_TELEMETRY=off` to `/opt/symplax/.env`, then run `docker compose up -d` in that
  folder. Or
- Install with it off from the start:
  `curl -fsSL https://symplax.com/install.sh | SYMPLAX_TELEMETRY=off sudo -E bash`

## Why

Open-source projects get built without knowing whether anyone runs them. These counts tell us
which versions are still in use before we change something, and whether the project is growing.

The code is in `server/src/lib/telemetry.ts` and `server/src/services/telemetry.service.ts`.
