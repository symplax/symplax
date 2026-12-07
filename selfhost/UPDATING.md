# Updating Symplax

## Symplax itself

**From the dashboard:** Settings, then **Updates**. When a newer version exists it says so (and the
bell tells the admin), and **Update to x.y.z** does the rest. It downloads the new version and
restarts, which takes a few minutes. The page reloads by itself when it is done.

**By hand,** on the server Symplax is installed on:

```
curl -fsSL https://symplax.com/install.sh | sudo bash
```

Either way, your account, apps, databases, secrets and backups are kept, and the database updates
itself. To stay on a version: `curl -fsSL https://symplax.com/install.sh | SYMPLAX_VERSION=0.1.2 sudo -E bash`.

## The agents on your servers

Each server runs a small agent. The **Update** button in Settings, then Updates, updates Symplax
and, once it is back, the agents that are behind. An agent that is behind also updates itself
within the hour. If Symplax is current and an agent is still behind, the same button reads
**Update servers**. Each server's page shows its agent version.

To turn the automatic update off, set `SYMPLAX_AGENT_AUTO_UPDATE=off` in `/opt/symplax/.env` and
run `docker compose up -d` there.

## If an update does not finish

`tail /var/log/symplax-update.log` on the server shows where it stopped. Running the installer by
hand (above) is always safe to repeat.
