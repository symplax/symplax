import { isSelfHosted } from './instance';

/**
 * What deleting an app has to look after, kept apart from the route so it can be tested.
 */

/**
 * The managed databases an app is tied to, each once, in order. An app can reach a database two ways: a link
 * row (made when it is created with one or imported) and the database it records as its own, which is the only
 * way a marketplace install knows its database. Looking at one and not the other left a marketplace app's
 * database running after the app was gone.
 */
export function mergeLinkedDatabases<T extends { id: string }>(...lists: Array<ReadonlyArray<T | null | undefined>>): T[] {
  const seen = new Set<string>();
  const out: T[] = [];
  for (const list of lists) {
    for (const db of list) {
      if (db && !seen.has(db.id)) {
        seen.add(db.id);
        out.push(db);
      }
    }
  }
  return out;
}

/**
 * Whether deleting an app should also remove its image repository in Symplax's own AWS registry. A hosted app is
 * built there. A self-hosted install builds on its own server and has no registry and no AWS account, so the
 * call can only fail, and the failure only fills its log.
 */
export function cleansAwsRegistry(env: NodeJS.ProcessEnv = process.env): boolean {
  return !isSelfHosted(env);
}
