import { prisma } from '../lib/prisma';
import { audit } from '../lib/audit';
import { generateApiKey, type ApiKeyScope } from '../lib/api-keys';
import { isTeamMember } from '../lib/team-access';
import { getEffectivePlan } from '../lib/effective-plan';
import { PLAN_LIMITS } from '../lib/plan-limits';

/**
 * Making an API key, in one place: the Settings page and the CLI's browser login both
 * come here, so the plan limit, the team check and the audit row cannot drift apart.
 */

const DAY = 24 * 60 * 60 * 1000;

export class ApiKeyRefused extends Error {
  constructor(message: string, readonly code: 'PLAN_LIMIT_REACHED' | 'NOT_TEAM_MEMBER', readonly status: number) {
    super(message);
  }
}

const activeKeys = () => ({ revokedAt: null, OR: [{ expiresAt: null }, { expiresAt: { gt: new Date() } }] });

/** Throws ApiKeyRefused when the person cannot have another key, or is not in the team. */
export async function assertMayCreateApiKey(userId: string, teamId: string | null): Promise<void> {
  if (teamId && !(await isTeamMember(userId, teamId))) throw new ApiKeyRefused('Team not found', 'NOT_TEAM_MEMBER', 404);
  const plan = await getEffectivePlan(userId);
  const limit = (PLAN_LIMITS[plan] as any).maxApiKeys ?? 0;
  const used = await (prisma as any).apiKey.count({ where: { userId, ...activeKeys() } });
  if (used >= limit) {
    throw new ApiKeyRefused(`Your plan allows ${limit} API key${limit === 1 ? '' : 's'}. Revoke one, or upgrade for more.`, 'PLAN_LIMIT_REACHED', 403);
  }
}

export async function createApiKey(params: {
  userId: string;
  teamId: string | null;
  name: string;
  scopes: ApiKeyScope[];
  lifetimeDays: number | null;
  ipAddress?: string;
  /** How it was made, for the audit row: the Settings page or `symplax login`. */
  via: 'settings' | 'cli-login';
  select?: Record<string, unknown>;
}): Promise<{ key: string; apiKey: any }> {
  await assertMayCreateApiKey(params.userId, params.teamId);
  const { key, prefix, hash } = generateApiKey();
  const scopes = [...new Set(params.scopes)];
  const apiKey = await (prisma as any).apiKey.create({
    data: {
      userId: params.userId, teamId: params.teamId, name: params.name, prefix, hash, scopes,
      expiresAt: params.lifetimeDays === null ? null : new Date(Date.now() + params.lifetimeDays * DAY),
    },
    ...(params.select ? { select: params.select } : {}),
  });
  audit({
    userId: params.userId, action: 'api_key_created', status: 'success', ipAddress: params.ipAddress,
    message: `Created API key "${params.name}" (${prefix})${params.via === 'cli-login' ? ' by signing in to the CLI' : ''} with ${scopes.join(', ')}${params.lifetimeDays === null ? ', no expiry' : `, expires in ${params.lifetimeDays} days`}`,
  });
  return { key, apiKey };
}
