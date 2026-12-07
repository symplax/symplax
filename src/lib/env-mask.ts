/**
 * What an environment variable's value is shown as when the viewer may not read it.
 *
 * Saving sends this back for every variable the person did not touch, and the
 * server reads it as "leave this one as it is". The same constant lives in
 * server/src/lib/env-mask.ts, and a test holds the two equal.
 */
export const ENV_MASK = '•'.repeat(8);
