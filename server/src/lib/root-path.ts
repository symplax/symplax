/**
 * Normalise a monorepo root path to the form every consumer expects.
 *
 * Exists because `./nj-creative-firm-backend` and `nj-creative-firm-backend`
 * are the same folder to a shell and different strings to GitHub, and the
 * difference was silently costing apps their identity.
 *
 * The build tolerates either, since ROOT_PATH ends up in a `cd`. GitHub's
 * contents API does not: `GET /repos/:o/:r/contents/./foo/package.json` is a
 * 404. `detectFramework` probes twelve filenames that way and each probe sits
 * in its own `try {} catch {}`, so a leading `./` turned into twelve swallowed
 * 404s, a null return, and a `framework` of `''`. Nothing failed loudly. The
 * only visible symptom was an app with no language icon in the dashboard,
 * because `getFrameworkStyle('')` matches no config and falls through to
 * `{ icon: null }`.
 *
 * Applied at the two write boundaries (create and PATCH) so stored values are
 * clean going forward, and again in `detectFramework` so the rows written
 * before this existed are read correctly without a migration.
 *
 * `..` is resolved rather than discarded, and clamped at the repository root.
 * Resolving matters because discarding is silently wrong: `a/../b` means `b`,
 * and a filter that merely drops the `..` yields `a/b`, a folder the user never
 * named. Clamping matters because a root path is always relative to the
 * repository root, so a `..` that would climb past it is either a mistake or an
 * attempt to have the builder `cd` outside the checkout. Popping an empty stack
 * is a no-op, which gives both properties in one pass.
 */
export function normalizeRootPath(raw: string): string {
  const segments: string[] = [];

  for (const segment of raw.trim().replace(/\\/g, '/').split('/')) {
    // Skips '' and '.', which collapses repeated slashes and strips the leading
    // './', the leading '/' and any trailing slashes.
    if (segment === '' || segment === '.') continue;
    if (segment === '..') {
      segments.pop();
      continue;
    }
    segments.push(segment);
  }

  return segments.join('/');
}
