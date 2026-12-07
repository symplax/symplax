# Backing up Symplax

Symplax can back itself up: its accounts, servers and settings, and the keys that open every
password and variable it stores. If the server it runs on is lost, a new server can take over from
the backup.

It does **not** include your apps or their data. Those have their own backups (the Backups page),
and they go outside the server when you connect storage.

## Turn it on

**Settings, then Storage, then Symplax Backup, then Turn On.**

You are shown a **recovery key**. Save it somewhere safe, like a password manager. It opens your
backups. If the server is lost and you do not have the key, the backups cannot be opened.

From then on Symplax makes a backup every night, and before every update. It keeps the last seven.
With storage connected (the card above it), each copy is also saved there. **Connect storage:** a
copy on the server's own disk is lost with the server.

## If the server is lost

1. Make a new server (Ubuntu 22.04 or newer, or Debian 12 or newer) and get the newest backup
   onto it, from your storage or from an earlier download.
2. On the new server:

```
curl -fsSL https://symplax.com/install.sh | SYMPLAX_RESTORE=/root/symplax-backup-2026-12-01-0330.symbak sudo -E bash
```

It asks for the recovery key, then installs Symplax and puts everything back. Sign in as before.
Turn the old server off first: two Symplaxes must not look after the same servers.

If the new server has a new address, Symplax gets a new free address, and your connected servers
still look for the old one. Open **Settings, then Storage** and press **Reconnect Servers**.
A server whose login no longer works is named, and you connect it again from its own page.
If you use GitHub, check the app's web addresses under Settings, then GitHub. A dashboard with its own
domain keeps it: point the domain at the new server.

## Good to know

- Apps that ran on the lost server are gone with it. Deploy them again from Git, and restore their
  databases from their backups.
- A backup restores into the same Symplax version or a newer one, never an older one.
- The installer backs up before an update and stops if that fails, so nothing changes without a copy.
  To update anyway: `curl -fsSL https://symplax.com/install.sh | SYMPLAX_SKIP_BACKUP=1 sudo -E bash`
