/**
 * The placeholder an environment variable's value is shown as when the viewer may
 * not read it, and what it means when it comes back.
 *
 * A developer's Environment tab loads every variable masked, edits some, and saves
 * the whole map. Without a rule for the placeholder, saving would write eight
 * bullets over every secret they never touched. So a value that is exactly the
 * placeholder means "leave this one as it is", and the merge below is the only
 * place that is decided.
 *
 * The frontend has the same constant in src/lib/env-mask.ts; a test holds the two
 * equal.
 */
export const ENV_MASK = '•'.repeat(8);

export type EnvMergeResult =
  | { ok: true; vars: Record<string, string> }
  | { ok: false; key: string };

/**
 * Resolve the map a client submitted against what is stored.
 *
 * `stored` is the stored (still encrypted) map, so a kept value is carried over
 * byte for byte and never decrypted. A masked value for a key that is not stored
 * is refused: there is nothing to keep, and storing eight bullets as the value
 * would be a silent bug.
 */
export function resolveSubmittedEnvVars(
  submitted: Record<string, string>,
  stored: Record<string, string> | null | undefined,
): EnvMergeResult {
  const kept = stored ?? {};
  // No prototype, so a variable named __proto__ or constructor is an ordinary key
  // here and cannot change what the object is. Spread into a plain object at the end.
  const vars: Record<string, string> = Object.create(null);
  for (const [key, value] of Object.entries(submitted)) {
    if (value === ENV_MASK) {
      if (!Object.prototype.hasOwnProperty.call(kept, key)) return { ok: false, key };
      vars[key] = kept[key];
    } else {
      vars[key] = value;
    }
  }
  return { ok: true, vars: { ...vars } };
}
