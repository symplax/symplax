import { Request, Response, NextFunction } from 'express';
import { requiresEmailVerification } from '../lib/instance';
import { verifyToken } from '../lib/jwt';
import { prisma } from '../lib/prisma';
import { audit } from '../lib/audit';
import { hashApiKey, isApiKeyScope, isApiKeyToken, type ApiKeyScope } from '../lib/api-keys';
import { scopeForRequest } from '../lib/api-key-routes';
import { runWithApiKey } from '../lib/request-context';
import { isTeamMember } from '../lib/team-access';

export interface AuthRequest extends Request {
  user?: {
    userId: string;
    email: string;
    isAdmin?: boolean;
  };
  sessionId?: string;
  token?: string;
  /** Set when the request came in with an API key rather than a session. */
  apiKey?: { id: string; name: string; prefix: string; teamId: string | null; scopes: ApiKeyScope[] };
}

// In-memory session cache - avoids 3 DB queries per request
interface CachedSession {
  sessionId: string;
  userId: string;
  email: string;
  isAdmin: boolean;
  subscriptionStatus: string | null;
  emailVerified: boolean;
  cachedAt: number;
  lastSeenUpdatedAt: number;
}
const sessionCache = new Map<string, CachedSession>();
const SESSION_CACHE_TTL = 30 * 1000;       // re-validate session from DB every 30s
const LAST_SEEN_THROTTLE = 60 * 1000;      // write lastSeenAt at most once per minute

// Evict stale entries periodically
setInterval(() => {
  const now = Date.now();
  for (const [token, entry] of sessionCache) {
    if (now - entry.cachedAt > SESSION_CACHE_TTL * 2) sessionCache.delete(token);
  }
}, 60 * 1000);

export const authenticate = async (
  req: AuthRequest,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const authHeader = req.headers.authorization;

    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      res.status(401).json({ error: 'No token provided' });
      return;
    }

    const token = authHeader.substring(7);
    if (isApiKeyToken(token)) {
      await authenticateApiKey(req, res, next, token);
      return;
    }
    const decoded = verifyToken(token);

    const now = Date.now();
    const cached = sessionCache.get(token);

    if (cached && now - cached.cachedAt < SESSION_CACHE_TTL) {
      // Cache hit - no DB queries needed
      if (cached.subscriptionStatus === 'suspended') {
        res.status(403).json({ error: 'Account suspended' });
        return;
      }

      // Throttle lastSeenAt update to once per minute
      if (now - cached.lastSeenUpdatedAt > LAST_SEEN_THROTTLE) {
        cached.lastSeenUpdatedAt = now;
        prisma.session.update({
          where: { id: cached.sessionId },
          data: { lastSeenAt: new Date() },
        }).catch(() => {});
      }

      req.user = { userId: cached.userId, email: cached.email, isAdmin: cached.isAdmin };
      req.sessionId = cached.sessionId;
      req.token = token;
      next();
      return;
    }

    // Cache miss - hit the DB
    const session = await prisma.session.findUnique({ where: { token } });

    if (!session) {
      sessionCache.delete(token);
      res.status(401).json({ error: 'Session expired or revoked' });
      return;
    }

    const user = await prisma.user.findUnique({
      where: { id: decoded.userId },
      select: { isAdmin: true, subscriptionStatus: true, emailVerified: true },
    });

    if (!user) {
      res.status(401).json({ error: 'User not found' });
      return;
    }

    if (user.subscriptionStatus === 'suspended') {
      res.status(403).json({ error: 'Account suspended' });
      return;
    }

    // Populate cache
    sessionCache.set(token, {
      sessionId: session.id,
      userId: decoded.userId,
      email: decoded.email,
      isAdmin: user.isAdmin,
      subscriptionStatus: user.subscriptionStatus ?? null,
      emailVerified: (user as any).emailVerified ?? true,
      cachedAt: now,
      lastSeenUpdatedAt: now,
    });

    // Update lastSeenAt (non-blocking)
    prisma.session.update({
      where: { id: session.id },
      data: { lastSeenAt: new Date() },
    }).catch(() => {});

    req.user = { ...decoded, isAdmin: user.isAdmin };
    req.sessionId = session.id;
    req.token = token;
    next();
  } catch (error) {
    console.error(`[Auth] Token verification failed for ${req.method} ${req.path}:`, error);
    res.status(401).json({ error: 'Invalid or expired token' });
  }
};

// ── API keys ────────────────────────────────────────────────────────────────
//
// A key is checked on every request, with no cache: it is looked up, its owner's
// standing in its workspace is checked again, and the route must be one a key may call
// with a scope the key holds. A removed or demoted owner, a revoked key or an expired
// one stops working on the very next request. See API_KEYS_DESIGN.md.

const API_KEY_RATE_LIMIT = 120;          // requests per key per minute
const apiKeyWindows = new Map<string, { windowStart: number; count: number }>();
setInterval(() => {
  const cutoff = Date.now() - 120_000;
  for (const [id, w] of apiKeyWindows) if (w.windowStart < cutoff) apiKeyWindows.delete(id);
}, 60 * 1000);

function refuse(res: Response, status: number, code: string, error: string): void {
  res.status(status).json({ error, code });
}

async function authenticateApiKey(req: AuthRequest, res: Response, next: NextFunction, token: string): Promise<void> {
  const key = await (prisma as any).apiKey.findUnique({
    where: { hash: hashApiKey(token) },
    include: { user: { select: { email: true, subscriptionStatus: true, emailVerified: true } } },
  });
  const now = new Date();
  if (!key || key.revokedAt || (key.expiresAt && key.expiresAt <= now)) {
    return refuse(res, 401, 'INVALID_API_KEY', 'This API key is invalid, revoked or expired.');
  }
  if (key.user.subscriptionStatus === 'suspended') return refuse(res, 403, 'ACCOUNT_SUSPENDED', 'Account suspended');
  if (key.user.emailVerified === false) {
    return refuse(res, 403, 'EMAIL_NOT_VERIFIED', 'Please verify your email before accessing this.');
  }

  // Standing, every time: a key acts for its owner, so it stops the moment they leave.
  if (key.teamId && !(await isTeamMember(key.userId, key.teamId))) {
    return refuse(res, 401, 'KEY_LOST_ACCESS', 'The owner of this API key is no longer a member of its team.');
  }

  // One workspace per key. Routes read the workspace from x-team-id, so it is set here,
  // and a request that asks for a different one is refused rather than redirected.
  const askedTeam = req.headers['x-team-id'];
  if (askedTeam && askedTeam !== (key.teamId ?? '')) {
    return refuse(res, 403, 'WRONG_WORKSPACE', 'This API key belongs to a different workspace.');
  }
  if (key.teamId) req.headers['x-team-id'] = key.teamId;
  else delete req.headers['x-team-id'];

  const path = req.originalUrl.split('?')[0];
  const needed = scopeForRequest(req.method, path);
  if (!needed) return refuse(res, 403, 'NOT_AVAILABLE_TO_API_KEYS', 'API keys cannot be used for this.');
  const scopes: ApiKeyScope[] = (key.scopes as string[]).filter(isApiKeyScope);
  if (needed !== '*' && !scopes.includes(needed)) {
    return refuse(res, 403, 'MISSING_SCOPE', `This API key needs the ${needed} scope for this.`);
  }

  const nowMs = now.getTime();
  const w = apiKeyWindows.get(key.id);
  if (!w || nowMs - w.windowStart >= 60_000) apiKeyWindows.set(key.id, { windowStart: nowMs, count: 1 });
  else if (++w.count > API_KEY_RATE_LIMIT) {
    res.setHeader('Retry-After', String(Math.ceil((w.windowStart + 60_000 - nowMs) / 1000)));
    return refuse(res, 429, 'RATE_LIMITED', `API keys are limited to ${API_KEY_RATE_LIMIT} requests a minute.`);
  }

  // Which client made the call, as the CLI says in X-Symplax-Client. Anything else
  // is a direct API call. Kept so the key list can say "via an AI assistant", and
  // so MCP adoption can be counted.
  const sent = String(req.headers['x-symplax-client'] || '');
  const via = sent === 'mcp' || sent === 'cli' ? sent : 'api';
  const firstMcp = via === 'mcp' && !key.firstMcpUseAt;
  if (firstMcp || via !== key.lastUsedVia || !key.lastUsedAt || nowMs - key.lastUsedAt.getTime() > LAST_SEEN_THROTTLE) {
    (prisma as any).apiKey.update({
      where: { id: key.id },
      data: { lastUsedAt: now, lastUsedIp: req.ip ?? null, lastUsedVia: via, ...(firstMcp ? { firstMcpUseAt: now } : {}) },
    }).catch(() => {});
  }

  // Anything a key changes shows up in the activity feed as the key's doing.
  if (req.method !== 'GET') {
    res.on('finish', () => {
      if (res.statusCode >= 400) return;
      audit({
        userId: key.userId,
        action: 'api_key_request',
        status: 'success',
        message: `${req.method} ${path} via API key "${key.name}" (${key.prefix})`,
        ipAddress: req.ip,
      });
    });
  }

  // isAdmin is never true for a key: the admin API is not in the route table either way.
  req.user = { userId: key.userId, email: key.user.email, isAdmin: false };
  req.apiKey = { id: key.id, name: key.name, prefix: key.prefix, teamId: key.teamId, scopes };
  runWithApiKey({ keyId: key.id, scopes }, () => next());
}

// Called right after a successful email verification so requireEmailVerified
// doesn't keep serving a pre-verification 'false' for up to SESSION_CACHE_TTL -
// deleting (not patching) the entry is simplest and safe: the next request
// just falls through to a fresh DB read, same as any other cache miss.
export function invalidateSessionCacheForUser(userId: string): void {
  for (const [token, entry] of sessionCache) {
    if (entry.userId === userId) sessionCache.delete(token);
  }
}

// Defense-in-depth: the frontend already keeps unverified accounts away from
// these routes, but that's client-side JS, not a security boundary - a
// direct API call with a valid token could otherwise create real
// infrastructure (servers, deployments, databases) with an unconfirmed
// email. Mounted ahead of a resource router's own `authenticate`, so on a
// cache miss it just lets the request through for `authenticate` to reject
// with the real 401 - this only ever narrows access, never grants it.
export const requireEmailVerified = async (
  req: AuthRequest,
  res: Response,
  next: NextFunction
): Promise<void> => {
  // A self-hosted install with no mail cannot send the link to verify with.
  if (!requiresEmailVerification()) {
    next();
    return;
  }
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    next();
    return;
  }

  const token = authHeader.substring(7);
  const now = Date.now();
  const cached = sessionCache.get(token);

  let emailVerified: boolean | null = null;
  if (cached && now - cached.cachedAt < SESSION_CACHE_TTL) {
    emailVerified = cached.emailVerified;
  } else {
    try {
      const decoded = verifyToken(token);
      const user = await prisma.user.findUnique({
        where: { id: decoded.userId },
        select: { emailVerified: true },
      });
      emailVerified = user ? ((user as any).emailVerified ?? true) : null;
    } catch {
      // Invalid/expired token - let `authenticate` produce the real 401
      next();
      return;
    }
  }

  if (emailVerified === false) {
    res.status(403).json({ error: 'Please verify your email before accessing this.', code: 'EMAIL_NOT_VERIFIED' });
    return;
  }

  next();
};
