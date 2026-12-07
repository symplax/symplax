/**
 * Keeps the agents of a self-hosted install's servers on the version its API carries.
 *
 * Hosted has an admin who pushes agent updates; a self-hosted install has no one doing that,
 * and updating the install otherwise leaves every agent one release behind. So a self-hosted
 * API asks any agent that has fallen behind to replace itself (the same checksummed,
 * compile-checked path used everywhere), at most once every six hours per server.
 *
 * Off with SYMPLAX_AGENT_AUTO_UPDATE=off. Agents older than 2.1.64 cannot update themselves
 * (a bug fixed then), so they are left for the Update button, which goes over SSH.
 */
import { prisma } from '../lib/prisma';
import { isSelfHosted } from '../lib/instance';
import { atLeast, bundledAgentVersion, queueAgentSelfUpdate } from '../lib/agent-self-update';

const EVERY_MS = 30 * 60_000;
const FIRST_RUN_MS = 10 * 60_000; // after an update, give the agents time to reconnect
const RETRY_AFTER_MS = 6 * 60 * 60_000;
export const SELF_UPDATE_WORKS_FROM = '2.1.64';

export type CandidateServer = {
  id: string;
  agentVersion: string | null;
  lastSeen: Date | null;
  lastAgentUpdateAt: Date | null;
};

export function autoUpdateDisabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return ['off', 'false', '0', 'no', 'disabled'].includes((env.SYMPLAX_AGENT_AUTO_UPDATE || '').trim().toLowerCase());
}

/** Which servers should be asked to update now. Pure, so the rules can be tested. */
export function serversToAutoUpdate(servers: CandidateServer[], bundled: string, now = Date.now()): string[] {
  return servers
    .filter((s) => {
      if (!s.agentVersion || atLeast(s.agentVersion, bundled)) return false; // current, or unknown
      if (!atLeast(s.agentVersion, SELF_UPDATE_WORKS_FROM)) return false; // cannot update itself
      if (!s.lastSeen || now - new Date(s.lastSeen).getTime() > 2 * 60_000) return false; // not reporting
      if (s.lastAgentUpdateAt && now - new Date(s.lastAgentUpdateAt).getTime() < RETRY_AFTER_MS) return false; // tried lately
      return true;
    })
    .map((s) => s.id);
}

export async function runAgentAutoUpdate(): Promise<number> {
  if (!isSelfHosted() || autoUpdateDisabled()) return 0;
  const servers = await prisma.server.findMany({
    where: { status: 'online' },
    select: { id: true, agentVersion: true, lastSeen: true, lastAgentUpdateAt: true },
  });
  let queued = 0;
  for (const id of serversToAutoUpdate(servers, bundledAgentVersion)) {
    const outcome = await queueAgentSelfUpdate(id).catch(() => ({ queued: false as const }));
    if (outcome.queued) {
      queued++;
      await (prisma.server as any).update({ where: { id }, data: { lastAgentUpdateAt: new Date(), lastAgentUpdateStatus: 'queued_self_update' } }).catch(() => {});
    }
  }
  return queued;
}

export function startAgentAutoUpdate(): void {
  if (!isSelfHosted()) return;
  const first = setTimeout(() => { void runAgentAutoUpdate(); }, FIRST_RUN_MS);
  const every = setInterval(() => { void runAgentAutoUpdate(); }, EVERY_MS);
  first.unref?.();
  every.unref?.();
}
