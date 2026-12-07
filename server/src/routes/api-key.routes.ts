import { Router } from 'express';
import { z } from 'zod';
import { prisma } from '../lib/prisma';
import { authenticate, AuthRequest } from '../middleware/auth';
import { audit } from '../lib/audit';
import { API_KEY_LIFETIMES_DAYS, API_KEY_SCOPES, DEFAULT_API_KEY_LIFETIME_DAYS } from '../lib/api-keys';
import { ApiKeyRefused, createApiKey } from '../services/api-key.service';
import { ADMIN_ROLES } from '../lib/team-access';
import { getEffectivePlan } from '../lib/effective-plan';
import { PLAN_LIMITS } from '../lib/plan-limits';

/**
 * Creating, listing and revoking API keys. Signed-in people only: none of these
 * routes is in api-key-routes.ts, so a key cannot mint or list keys.
 */
const router = Router();
router.use(authenticate);

const DAY = 24 * 60 * 60 * 1000;

/** What the list shows. Never the hash, and the key itself only once, at creation. */
const listed = {
  id: true, name: true, prefix: true, teamId: true, scopes: true, expiresAt: true,
  lastUsedAt: true, lastUsedIp: true, lastUsedVia: true, revokedAt: true, createdAt: true, userId: true,
  team: { select: { name: true } },
  user: { select: { name: true, email: true } },
} as const;

/** Teams whose keys this user may see and revoke: the ones they own or administer. */
async function administeredTeamIds(userId: string): Promise<string[]> {
  const teams = await prisma.team.findMany({
    where: { OR: [{ ownerId: userId }, { members: { some: { userId, role: { in: [...ADMIN_ROLES] } } } }] },
    select: { id: true },
  });
  return teams.map((t) => t.id);
}

const active = () => ({ revokedAt: null, OR: [{ expiresAt: null }, { expiresAt: { gt: new Date() } }] });

// ── GET /api/api-keys ── your keys, and the keys of teams you administer
router.get('/', async (req: AuthRequest, res) => {
  try {
    const userId = req.user!.userId;
    const teamIds = await administeredTeamIds(userId);
    const keys = await (prisma as any).apiKey.findMany({
      where: { revokedAt: null, OR: [{ userId }, ...(teamIds.length ? [{ teamId: { in: teamIds } }] : [])] },
      select: listed,
      orderBy: { createdAt: 'desc' },
    });
    const plan = await getEffectivePlan(userId);
    res.json({
      keys: keys.map((k: any) => ({ ...k, mine: k.userId === userId, expired: !!k.expiresAt && k.expiresAt <= new Date() })),
      limit: (PLAN_LIMITS[plan] as any).maxApiKeys ?? 0,
      used: keys.filter((k: any) => k.userId === userId && (!k.expiresAt || k.expiresAt > new Date())).length,
      scopes: API_KEY_SCOPES,
      lifetimes: API_KEY_LIFETIMES_DAYS,
    });
  } catch (error) {
    console.error('List API keys error:', error);
    res.status(500).json({ error: 'Failed to load API keys' });
  }
});

const createSchema = z.object({
  name: z.string().trim().min(1).max(60),
  teamId: z.string().min(1).nullable().optional(),
  scopes: z.array(z.enum(API_KEY_SCOPES)).min(1),
  lifetimeDays: z.union([z.literal(30), z.literal(90), z.literal(365), z.null()]).optional(),
});

// ── POST /api/api-keys ── the key is in this response and nowhere else, ever
router.post('/', async (req: AuthRequest, res) => {
  const parsed = createSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: 'Give the key a name and at least one scope.' });
  const { name, scopes } = parsed.data;
  const teamId = parsed.data.teamId ?? null;
  const lifetimeDays = parsed.data.lifetimeDays === undefined ? DEFAULT_API_KEY_LIFETIME_DAYS : parsed.data.lifetimeDays;
  const userId = req.user!.userId;

  try {
    const { key, apiKey } = await createApiKey({ userId, teamId, name, scopes, lifetimeDays, ipAddress: req.ip, via: 'settings', select: listed });
    res.status(201).json({ key, apiKey: { ...apiKey, mine: true, expired: false } });
  } catch (error) {
    if (error instanceof ApiKeyRefused) return res.status(error.status).json({ error: error.message, code: error.code });
    console.error('Create API key error:', error);
    res.status(500).json({ error: 'Failed to create API key' });
  }
});

// ── POST /api/api-keys/revoke-all ── every key you own, for when one may have leaked
router.post('/revoke-all', async (req: AuthRequest, res) => {
  try {
    const userId = req.user!.userId;
    const result = await (prisma as any).apiKey.updateMany({ where: { userId, revokedAt: null }, data: { revokedAt: new Date(), revokedById: userId } });
    audit({ userId, action: 'api_key_revoked', status: 'success', ipAddress: req.ip, message: `Revoked all ${result.count} API key(s)` });
    res.json({ revoked: result.count });
  } catch (error) {
    console.error('Revoke all API keys error:', error);
    res.status(500).json({ error: 'Failed to revoke API keys' });
  }
});

// ── DELETE /api/api-keys/:id ── its owner, or an owner or admin of its team
router.delete('/:id', async (req: AuthRequest, res) => {
  try {
    const userId = req.user!.userId;
    const key = await (prisma as any).apiKey.findUnique({ where: { id: req.params.id } });
    const teamIds = key?.teamId ? await administeredTeamIds(userId) : [];
    if (!key || key.revokedAt || (key.userId !== userId && !(key.teamId && teamIds.includes(key.teamId)))) {
      return res.status(404).json({ error: 'API key not found' });
    }
    await (prisma as any).apiKey.update({ where: { id: key.id }, data: { revokedAt: new Date(), revokedById: userId } });
    audit({
      userId, action: 'api_key_revoked', status: 'success', ipAddress: req.ip,
      message: `Revoked API key "${key.name}" (${key.prefix})${key.userId !== userId ? ' belonging to another team member' : ''}`,
    });
    res.json({ revoked: true });
  } catch (error) {
    console.error('Revoke API key error:', error);
    res.status(500).json({ error: 'Failed to revoke API key' });
  }
});

export default router;
