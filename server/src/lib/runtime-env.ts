/**
 * The variables an app's container starts with.
 *
 * Creating an app stores PORT=<port> among its variables, and the health check
 * then waits on that port. But variables are saved as a whole set: anything that
 * sends only the keys it changed (the API, a script, a CLI key that cannot read
 * secrets) drops PORT with it. The next deploy then started the app on its own
 * default (5006 for Heroku's Node sample), the check waited on 3000, and the
 * deploy failed with "Waiting for the app to start listening", which says
 * nothing about the cause. Found by the self-hosted test run, 2026-11-20.
 *
 * So the port the app is checked on is always handed to it, unless PORT is
 * set on purpose. Only for apps built from a repository: a marketplace or
 * ready-made image may read PORT as something else, and is told its port in
 * its own terms by the catalog.
 */
import { decryptEnvVars } from '../services/encryption.service';

type AppForEnv = {
  envVars?: unknown;
  port?: number | null;
  background?: boolean | null;
  gitUrl?: string | null;
  marketplaceApp?: string | null;
};

export function runtimeEnvVars(app: AppForEnv): Record<string, string> {
  const env = decryptEnvVars((app.envVars as Record<string, string>) || {});
  const fromRepo = !!app.gitUrl && app.gitUrl !== 'external' && !app.marketplaceApp;
  // The same fallback the deploy payload's appPort uses.
  if (fromRepo && !app.background && !env.PORT) env.PORT = String(app.port || 3000);
  return env;
}
