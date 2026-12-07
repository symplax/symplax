import { Router, type Request } from 'express';
import crypto from 'crypto';
import rateLimit from 'express-rate-limit';
import { z } from 'zod';
import { prisma } from '../lib/prisma';
import { audit } from '../lib/audit';
import { authenticate, requireEmailVerified, AuthRequest } from '../middleware/auth';
import { API_KEY_SCOPES, DEFAULT_API_KEY_LIFETIME_DAYS, type ApiKeyScope } from '../lib/api-keys';
import { ApiKeyRefused, assertMayCreateApiKey, createApiKey } from '../services/api-key.service';

/**
 * `symplax login` without copying a key: the device flow (RFC 8628), as `gh auth login`.
 *
 *   1. The CLI asks for a login: POST /device. It gets a secret device code it keeps, and a
 *      short user code it shows, like WXZB-CDFG, plus the page to open.
 *   2. The person opens that page signed in, checks the code matches their terminal,
 *      picks the workspace and access, and approves.
 *   3. The CLI has been polling POST /token with its secret; once approved, the key is
 *      made there and then and handed over once. It is never stored in plaintext here.
 *
 * Works over SSH and with no browser on the machine: the page can be opened anywhere.
 * Codes last ten minutes and work once. The approve page names the machine, where the
 * request came from and when, and warns to approve only a login you just started,
 * because whoever approves owns the key that results.
 */
const router = Router();

const LOGIN_TTL_MS = 10 * 60 * 1000;
const POLL_INTERVAL_S = 2;
const FRONTEND = () => (process.env.FRONTEND_URL || 'https://symplax.com').replace(/\/+$/, '');
/** Consonants only, no vowels and nothing easily misread: no words, no 0/O or 1/I. */
const CODE_ALPHABET = 'BCDFGHJKLMNPQRSTVWXZ';

const sha256 = (s: string) => crypto.createHash('sha256').update(s).digest('hex');

function newUserCode(): string {
  const pick = () => {
    let out = '';
    while (out.length < 4) {
      const b = crypto.randomBytes(1)[0];
      if (b < 240) out += CODE_ALPHABET[b % 20]; // 240 = 12 * 20, so no letter is likelier
    }
    return out;
  };
  return `${pick()}-${pick()}`;
}

/** wxzbcdfg, "WXZB CDFG" and "wxzb-cdfg" all mean WXZB-CDFG. */
export function normalizeUserCode(raw: string): string | null {
  const s = raw.toUpperCase().replace(/[^A-Z]/g, '');
  if (s.length !== 8 || [...s].some((ch) => !CODE_ALPHABET.includes(ch))) return null;
  return `${s.slice(0, 4)}-${s.slice(4)}`;
}

/** The machine name the CLI sent, made safe to show and to put in a key's name. */
function cleanClientName(raw: unknown): string {
  const s = typeof raw === 'string' ? raw.replace(/[^\p{L}\p{N} ._-]/gu, '').trim().slice(0, 40) : '';
  return s || 'a terminal';
}

const ipOf = (req: Request) => (req.ip || '').replace(/^::ffff:/, '') || null;

// Asking for a login is unauthenticated, so it is rate limited; polling is cheap and
// frequent by design, so it gets a looser limit of its own.
const startLimiter = rateLimit({ windowMs: 10 * 60 * 1000, max: 20, standardHeaders: true, legacyHeaders: false, message: { error: 'Too many login attempts. Wait a few minutes and try again.' } });
const pollLimiter = rateLimit({ windowMs: 60 * 1000, max: 90, standardHeaders: true, legacyHeaders: false, message: { status: 'slow_down' } });

// ── POST /api/cli/device ── start a login
router.post('/device', startLimiter, async (req, res) => {
  try {
    // Old requests are of no use to anyone; clear them out as new ones come in.
    await (prisma as any).cliLogin.deleteMany({ where: { expiresAt: { lt: new Date(Date.now() - 24 * 60 * 60 * 1000) } } });

    const deviceCode = crypto.randomBytes(32).toString('base64url');
    let userCode = newUserCode();
    for (let i = 0; i < 5 && (await (prisma as any).cliLogin.findUnique({ where: { userCode } })); i++) userCode = newUserCode();

    await (prisma as any).cliLogin.create({
      data: {
        deviceCodeHash: sha256(deviceCode), userCode, clientName: cleanClientName(req.body?.clientName),
        requestIp: ipOf(req), expiresAt: new Date(Date.now() + LOGIN_TTL_MS),
      },
    });
    const page = `${FRONTEND()}/cli/authorize`;
    res.status(201).json({
      deviceCode, userCode,
      verificationUri: page,
      verificationUriComplete: `${page}?code=${userCode}`,
      expiresIn: LOGIN_TTL_MS / 1000,
      interval: POLL_INTERVAL_S,
    });
  } catch (error) {
    console.error('CLI login start error:', error);
    res.status(500).json({ error: 'Could not start the login' });
  }
});

// ── POST /api/cli/token ── the CLI polling for the outcome
//
// Always 200 with a status, so the CLI never has to tell an outcome from a failure:
// pending, slow_down, approved (with the key, once), denied, expired, invalid.
router.post('/token', pollLimiter, async (req, res) => {
  try {
    const deviceCode = typeof req.body?.deviceCode === 'string' ? req.body.deviceCode : '';
    const login = deviceCode ? await (prisma as any).cliLogin.findUnique({ where: { deviceCodeHash: sha256(deviceCode) } }) : null;
    if (!login) return res.json({ status: 'invalid' });
    if (login.status === 'denied') return res.json({ status: 'denied' });
    if (login.status === 'consumed' || login.expiresAt <= new Date()) return res.json({ status: 'expired' });

    if (login.status === 'pending') {
      const now = new Date();
      if (login.lastPolledAt && now.getTime() - login.lastPolledAt.getTime() < (POLL_INTERVAL_S * 1000) / 2) {
        return res.json({ status: 'slow_down', interval: POLL_INTERVAL_S + 1 });
      }
      await (prisma as any).cliLogin.update({ where: { id: login.id }, data: { lastPolledAt: now } });
      return res.json({ status: 'pending' });
    }

    // Approved: claim it, so two polls racing can never both collect a key.
    const claim = await (prisma as any).cliLogin.updateMany({ where: { id: login.id, status: 'approved' }, data: { status: 'consumed' } });
    if (claim.count !== 1) return res.json({ status: 'expired' });
    try {
      const { key, apiKey } = await createApiKey({
        userId: login.userId, teamId: login.teamId, name: `CLI on ${login.clientName}`, scopes: login.scopes as ApiKeyScope[],
        lifetimeDays: login.lifetimeDays, ipAddress: ipOf(req) ?? undefined, via: 'cli-login',
        select: { id: true, name: true, prefix: true, scopes: true, expiresAt: true, team: { select: { name: true } } },
      });
      await (prisma as any).cliLogin.update({ where: { id: login.id }, data: { apiKeyId: apiKey.id } });
      const user = await prisma.user.findUnique({ where: { id: login.userId }, select: { name: true, email: true } });
      return res.json({ status: 'approved', key, user, apiKey });
    } catch (error) {
      // Approved, but the account changed in the minute since: left the team, or used
      // its last key slot elsewhere. Say so rather than fail silently.
      if (error instanceof ApiKeyRefused) return res.json({ status: 'failed', error: error.message });
      throw error;
    }
  } catch (error) {
    console.error('CLI login poll error:', error);
    res.status(500).json({ error: 'Could not check the login' });
  }
});

// ── the approve page, signed in ─────────────────────────────────────────────

async function findPending(raw: string) {
  const userCode = normalizeUserCode(raw);
  if (!userCode) return { error: 'That code is not valid. Check it against your terminal.' as const };
  const login = await (prisma as any).cliLogin.findUnique({ where: { userCode } });
  if (!login) return { error: 'No login is waiting for that code. Run `symplax login` again.' as const };
  return { login };
}

const describe = (l: any) => ({
  userCode: l.userCode, clientName: l.clientName, requestIp: l.requestIp, createdAt: l.createdAt, expiresAt: l.expiresAt,
  status: l.status === 'pending' && l.expiresAt <= new Date() ? 'expired' : l.status,
});

// ── GET /api/cli/device/:code ── what is asking, for the approve page
router.get('/device/:code', requireEmailVerified, authenticate, async (req: AuthRequest, res) => {
  const found = await findPending(req.params.code);
  if ('error' in found) return res.status(404).json({ error: found.error });
  res.json({ login: describe(found.login), scopes: API_KEY_SCOPES, defaultLifetimeDays: DEFAULT_API_KEY_LIFETIME_DAYS });
});

const approveSchema = z.object({
  teamId: z.string().min(1).nullable().optional(),
  scopes: z.array(z.enum(API_KEY_SCOPES)).min(1),
  lifetimeDays: z.union([z.literal(30), z.literal(90), z.literal(365), z.null()]).optional(),
});

// ── POST /api/cli/device/:code/approve
router.post('/device/:code/approve', requireEmailVerified, authenticate, async (req: AuthRequest, res) => {
  const parsed = approveSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: 'Pick at least one thing the CLI may do.' });
  const userId = req.user!.userId;
  const teamId = parsed.data.teamId ?? null;
  try {
    const found = await findPending(req.params.code);
    if ('error' in found) return res.status(404).json({ error: found.error });
    const view = describe(found.login);
    if (view.status !== 'pending') {
      return res.status(409).json({ error: view.status === 'expired' ? 'This code has expired. Run `symplax login` again.' : 'This login has already been handled.', status: view.status });
    }
    // Checked now as well as when the key is made, so the page can say so before the
    // person goes back to a terminal that would only report a failure.
    await assertMayCreateApiKey(userId, teamId);
    const claim = await (prisma as any).cliLogin.updateMany({
      where: { id: found.login.id, status: 'pending', expiresAt: { gt: new Date() } },
      data: {
        status: 'approved', userId, teamId, scopes: parsed.data.scopes,
        lifetimeDays: parsed.data.lifetimeDays === undefined ? DEFAULT_API_KEY_LIFETIME_DAYS : parsed.data.lifetimeDays,
      },
    });
    if (claim.count !== 1) return res.status(409).json({ error: 'This login has already been handled.' });
    audit({ userId, action: 'cli_login_approved', status: 'success', ipAddress: req.ip, message: `Approved a CLI login from ${found.login.clientName}${found.login.requestIp ? ` (${found.login.requestIp})` : ''}` });
    res.json({ approved: true });
  } catch (error) {
    if (error instanceof ApiKeyRefused) return res.status(error.status).json({ error: error.message, code: error.code });
    console.error('CLI login approve error:', error);
    res.status(500).json({ error: 'Could not approve the login' });
  }
});

// ── POST /api/cli/device/:code/deny
router.post('/device/:code/deny', requireEmailVerified, authenticate, async (req: AuthRequest, res) => {
  const found = await findPending(req.params.code);
  if ('error' in found) return res.status(404).json({ error: found.error });
  await (prisma as any).cliLogin.updateMany({ where: { id: found.login.id, status: 'pending' }, data: { status: 'denied' } });
  audit({ userId: req.user!.userId, action: 'cli_login_denied', status: 'warning', ipAddress: req.ip, message: `Denied a CLI login from ${found.login.clientName}` });
  res.json({ denied: true });
});

export default router;
