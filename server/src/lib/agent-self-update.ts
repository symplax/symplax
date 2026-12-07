import { createHash } from 'crypto';
import { prisma } from './prisma';
import { agentScript } from './agent-template';

/**
 * Update an agent without SSH, by asking the agent to replace itself.
 *
 * The SSH push is still the primary path: it works on a server whose agent is
 * dead, which this cannot. But it fails on servers that are otherwise
 * perfectly healthy, and always for reasons outside Symplax's control. A
 * customer who follows ordinary hardening advice (`PermitRootLogin no`, an
 * `AllowUsers` list) silently becomes unupdatable, and so does anyone behind
 * NAT or a firewall that does not allow inbound SSH.
 *
 * Two delivery routes, because of a bootstrap problem that is easy to miss:
 * the `agent_self_update` action only exists in the agent that introduced it,
 * so every agent older than that answers "Unknown action type" and nothing
 * happens. Queueing it anyway, and reporting the update as on its way, is
 * exactly the "said success, did nothing" failure this whole change set
 * exists to remove. For those agents the same work goes through `shell_exec`,
 * which every agent in the field already has.
 */

/** The version that introduced the native self-update handler. */
const SELF_UPDATE_MIN_VERSION = '2.1.44';

/** True when `have` is at least `want`. Unparseable versions count as older. */
export function atLeast(have: string | null | undefined, want: string): boolean {
  const parse = (v: string) => (v.match(/\d+/g) ?? []).map(Number);
  const a = parse(have ?? '');
  const b = parse(want);
  if (!a.length) return false;
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const x = a[i] ?? 0;
    const y = b[i] ?? 0;
    if (x !== y) return x > y;
  }
  return true;
}

/** The agent version this API carries, read once. */
export const bundledAgentVersion: string = /VERSION\s*=\s*'([^']+)'/.exec(agentScript)?.[1] ?? 'unknown';

/** The current agent source and its digest, which the agent re-checks. */
export function currentAgentPayload(): { script: string; sha256: string; version: string } {
  const script = agentScript;
  const version = /VERSION\s*=\s*'([^']+)'/.exec(script)?.[1] ?? 'unknown';
  return { script, sha256: createHash('sha256').update(script, 'utf8').digest('hex'), version };
}

export type SelfUpdateOutcome =
  | { queued: true; via: 'agent_self_update' }
  | { queued: false; reason: string };

/**
 * Queue an out-of-band update for one server.
 *
 * Never reports queued unless something will actually act on it. The caller
 * uses that to decide between telling the operator the update is on its way
 * and surfacing the original SSH failure.
 */
export async function queueAgentSelfUpdate(serverId: string): Promise<SelfUpdateOutcome> {
  const server = await prisma.server.findUnique({
    where: { id: serverId },
    select: { id: true, lastSeen: true, agentVersion: true },
  });
  if (!server) return { queued: false, reason: 'server not found' };

  // Two minutes, which is a few missed heartbeats rather than a strict
  // liveness test: an agent mid-restart should still be handed the update.
  const alive = server.lastSeen && Date.now() - new Date(server.lastSeen).getTime() < 2 * 60 * 1000;
  if (!alive) return { queued: false, reason: 'agent is not reporting, so nothing would pick the action up' };

  const { script, sha256, version } = currentAgentPayload();
  if (server.agentVersion === version) return { queued: false, reason: 'already on the current version' };

  // Older agents cannot be reached this way, and pretending otherwise is the
  // failure mode this function exists to avoid.
  //
  // The obvious bootstrap, shipping the script through shell_exec, does not
  // work: the agent runs it with `subprocess.run(cmd, shell=True)`, and Linux
  // caps a single argument at 128 KB (MAX_ARG_STRLEN) while the base64 agent
  // is roughly 270 KB. It fails with "Argument list too long" after the
  // action has already been queued and reported. Splitting it across several
  // actions would work but is not atomic: an interrupted run leaves a half
  // written agent, which is a worse failure than the one being fixed.
  //
  // So this covers 2.1.44 onward, where the script travels in the action
  // payload as JSON and no shell is involved. Older agents go over SSH,
  // which is why the credential handling there matters so much.
  if (!atLeast(server.agentVersion, SELF_UPDATE_MIN_VERSION)) {
    return {
      queued: false,
      reason: `agent ${server.agentVersion ?? 'unknown'} predates self-update (needs ${SELF_UPDATE_MIN_VERSION}); it has to be updated over SSH once`,
    };
  }

  // One pending update at a time. A second would swap the same file again
  // and restart the agent for nothing.
  const existing = await prisma.serverAction.findFirst({
    where: { serverId, type: 'agent_self_update', status: { in: ['pending', 'running'] } },
    select: { id: true },
  });
  if (existing) return { queued: true, via: 'agent_self_update' };

  await prisma.serverAction.create({
    data: { serverId, type: 'agent_self_update', status: 'pending', payload: { script, sha256, version } },
  });
  return { queued: true, via: 'agent_self_update' };
}
