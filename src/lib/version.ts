/** Compare dotted version numbers (2.1.66, 0.1.2) as numbers: negative when a is older than b. Unreadable ones sort lowest. */
export function compareVersions(a: string | null | undefined, b: string | null | undefined): number {
  const parse = (v: string | null | undefined) => (v ?? '').match(/\d+/g)?.map(Number) ?? [];
  const x = parse(a);
  const y = parse(b);
  if (!x.length && !y.length) return 0;
  if (!x.length) return -1;
  if (!y.length) return 1;
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    const d = (x[i] ?? 0) - (y[i] ?? 0);
    if (d !== 0) return d;
  }
  return 0;
}
