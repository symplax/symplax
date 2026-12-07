/**
 * Background apps: apps that serve no website (a bot, a queue consumer, a
 * scheduler). They have no port, no domain and no HTTP health check, and the
 * agent counts one healthy when it keeps running (deploy_background).
 */
import { meetsMinimumVersion } from './marketplace-catalog';

/** The agent that knows how to run one. An older agent would wait for a port that never opens. */
export const BACKGROUND_MIN_AGENT_VERSION = '2.1.57';

export function serverRunsBackgroundApps(agentVersion: string | null | undefined): boolean {
  return meetsMinimumVersion(agentVersion, BACKGROUND_MIN_AGENT_VERSION);
}

/**
 * What a deploy or rollback payload says about traffic, for a background app:
 * none. Spread last, so it wins over whatever port and domains the caller
 * worked out for a web app. A web app gets nothing from it.
 */
export function trafficFor(deployment: { background?: boolean | null }) {
  return deployment.background
    ? { background: true, appPort: null, domain: null, domains: [] as string[], redirects: [] as { from: string; to: string }[] }
    : {};
}

export const BACKGROUND_UNAVAILABLE =
  'Background apps are not available on this server yet. Pick another server, or contact support.';
