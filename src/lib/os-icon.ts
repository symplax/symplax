/**
 * Icon for a server's operating system string.
 *
 * There were five copies of this, and they had drifted: the databases pages knew
 * about Amazon Linux and Windows, backups did not, and the marketplace copy fell
 * back to a generic `tabler:server-2` instead of the Linux penguin - which is
 * what every server whose OS string is just "Linux 5.4.0-216-generic" hit, so
 * the picker showed a generic box for a real Ubuntu box.
 *
 * This is the union of what those copies knew. `os` is a free-text string
 * reported by the agent, hence the substring matching.
 */
export function getOsIcon(os?: string | null): string {
  if (!os) return 'logos:linux-tux';
  const o = os.toLowerCase();
  if (o.includes('ubuntu')) return 'logos:ubuntu';
  if (o.includes('debian')) return 'logos:debian';
  if (o.includes('centos')) return 'logos:centos-icon';
  if (o.includes('fedora')) return 'logos:fedora';
  if (o.includes('arch')) return 'logos:archlinux';
  if (o.includes('alpine')) return 'simple-icons:alpinelinux';
  if (o.includes('amazon') || o.includes('amzn')) return 'logos:aws';
  if (o.includes('rocky')) return 'simple-icons:rockylinux';
  if (o.includes('alma')) return 'simple-icons:almalinux';
  if (o.includes('windows')) return 'logos:microsoft-windows-icon';
  return 'logos:linux-tux';
}
