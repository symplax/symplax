import { Request, Response, NextFunction } from 'express';
import { createHmac, timingSafeEqual, createHash } from 'crypto';
import { prisma } from '../lib/prisma';
import { decrypt } from '../services/encryption.service';

const MAX_CLOCK_SKEW_MS = 5 * 60 * 1000; // 5 minutes

/**
 * Record that an agent reached us and was turned away.
 *
 * Throttled to one write per server per minute, because a rejected agent
 * retries every few seconds and this is an unauthenticated path: without the
 * throttle, anything that can guess a server id could drive a database write
 * per request. The timestamp only needs to be recent enough for the watchdog
 * to tell "silent" from "shouting at a locked door", so a minute is plenty.
 *
 * Deliberately fire-and-forget. Auth must not get slower, or fail, because
 * the bookkeeping did.
 */
const lastAuthFailureWrite = new Map<string, number>();
const AUTH_FAILURE_WRITE_INTERVAL_MS = 60 * 1000;

function noteAuthFailure(serverId: string): void {
  const now = Date.now();
  if (now - (lastAuthFailureWrite.get(serverId) ?? 0) < AUTH_FAILURE_WRITE_INTERVAL_MS) return;
  lastAuthFailureWrite.set(serverId, now);
  prisma.server
    .update({ where: { id: serverId }, data: { agentAuthFailedAt: new Date(now) } })
    .catch(() => { /* the server id may not exist; nothing here is worth failing auth over */ });
}

/**
 * Per-server HMAC-SHA256 agent authentication.
 *
 * Required headers:
 *   X-Server-ID  - the server's database ID
 *   X-Timestamp  - Unix ms timestamp (string)
 *   X-Signature  - HMAC-SHA256 hex of: METHOD\nPATH_WITH_QUERY\nTIMESTAMP\nSHA256_BODY
 *
 * Legacy fallback:
 *   If the server row has no agentSecret, falls back to the global
 *   x-agent-secret header check (old behaviour). Logs a warning so ops
 *   can track servers that haven't rotated yet.
 */
export async function agentAuth(req: Request, res: Response, next: NextFunction) {
  try {
    // Try headers first (new HMAC agents send X-Server-ID),
    // then body/query (heartbeat, pending-actions),
    // then parse the URL path for /servers/:id/* routes (old agents, metrics endpoint)
    const serverIdFromPath = req.path.match(/^\/servers\/([^/]+)/)?.[1];
    const serverId =
      req.header('x-server-id') ||
      (req.body?.serverId as string | undefined) ||
      (req.query?.serverId as string | undefined) ||
      serverIdFromPath;

    if (!serverId) {
      return res.status(401).json({ error: 'Unauthorized agent: missing server identity' });
    }

    // Every route reads the server from the body, the query or the path, but the signature is checked for this one id.
    // So all of them must name the same server: otherwise any server's agent could sign as itself and ask for another
    // server's actions (an Apps pool server's carry other accounts' secrets) or report results for them.
    const named = [req.body?.serverId, req.query?.serverId, serverIdFromPath].filter((v) => v !== undefined && v !== null && v !== '');
    if (named.some((v) => v !== serverId)) {
      return res.status(403).json({ error: 'Unauthorized agent: the request names a different server' });
    }

    const server = await prisma.server.findUnique({
      where: { id: serverId },
      select: { id: true, agentSecret: true },
    });

    if (!server) {
      return res.status(401).json({ error: 'Unauthorized agent: server not found' });
    }

    // ── Legacy path: no per-server secret yet ────────────────────────────────
    if (!server.agentSecret) {
      console.warn(
        `[AgentAuth] Server ${serverId} has no agentSecret — falling back to global AGENT_SECRET. Rotate the secret soon.`
      );
      const legacySecret = req.header('x-agent-secret');
      if (!legacySecret || legacySecret !== process.env.AGENT_SECRET) {
        return res.status(401).json({ error: 'Unauthorized agent' });
      }
      res.locals.agentServerId = server.id;
      return next();
    }

    // ── HMAC path ────────────────────────────────────────────────────────────
    const timestamp = req.header('x-timestamp');
    const signature = req.header('x-signature');

    if (!timestamp || !signature) {
      return res.status(401).json({ error: 'Unauthorized agent: missing HMAC headers' });
    }

    // Replay protection
    const tsMs = Number(timestamp);
    if (isNaN(tsMs) || Math.abs(Date.now() - tsMs) > MAX_CLOCK_SKEW_MS) {
      return res.status(401).json({ error: 'Unauthorized agent: timestamp out of window' });
    }

    // Reconstruct the signed string.
    // The agent signs paths relative to its API_URL base (e.g. /agent/pending-actions),
    // but req.originalUrl includes the Express mount prefix (/api/agent/pending-actions).
    // Strip the leading /api so both sides agree on the path.
    const method = req.method.toUpperCase();
    const fullPath = req.originalUrl.replace(/^\/api/, '');
    const rawBody: Buffer = (req as any).rawBody || Buffer.alloc(0);
    const bodyHash = createHash('sha256').update(rawBody).digest('hex');
    const message = `${method}\n${fullPath}\n${timestamp}\n${bodyHash}`;

    // Decrypt the stored secret and compute expected HMAC
    let secret: string;
    try {
      secret = decrypt(server.agentSecret);
    } catch {
      console.error(`[AgentAuth] Failed to decrypt agentSecret for server ${serverId}`);
      return res.status(500).json({ error: 'Internal auth error' });
    }

    const expected = createHmac('sha256', secret).update(message).digest('hex');

    // Timing-safe comparison
    try {
      const sigBuf = Buffer.from(signature, 'hex');
      const expBuf = Buffer.from(expected, 'hex');
      if (sigBuf.length !== expBuf.length || !timingSafeEqual(sigBuf, expBuf)) {
        noteAuthFailure(serverId);
        return res.status(401).json({ error: 'Unauthorized agent: invalid signature' });
      }
    } catch {
      return res.status(401).json({ error: 'Unauthorized agent: malformed signature' });
    }

    // The server this request is from, for routes that act on an app, database or cron job by its own id.
    res.locals.agentServerId = server.id;
    return next();
  } catch (err) {
    console.error('[AgentAuth] Middleware error:', err);
    return res.status(500).json({ error: 'Internal auth error' });
  }
}
