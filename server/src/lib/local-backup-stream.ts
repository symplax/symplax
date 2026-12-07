/**
 * Downloading a backup kept on a server's own disk.
 *
 * There is no link to hand the browser: the file is on the server. So the API
 * relays it. A download makes a one-time token and asks the server's agent to
 * send the file to /api/backup-stream/<token>/upload; the browser is sent to
 * /api/backup-stream/<token>; whichever arrives first waits for the other, and
 * the agent's upload is piped straight into the browser's download. Nothing is
 * written on the API's disk, and the token works once, for a few minutes.
 *
 * In memory, so it needs the agent and the browser to reach the same API
 * process, which holds for a self-hosted install (one API). See
 * architecture_single_instance_cache in the project notes before scaling out.
 */
import { randomBytes } from 'crypto';
import type { Request, Response } from 'express';

const TTL_MS = 5 * 60_000;
const WAIT_MS = 90_000;

type Entry = {
  serverId: string;
  filename: string;
  expiresAt: number;
  browser?: Response;
  agent?: { req: Request; res: Response };
  timer?: NodeJS.Timeout;
};

const entries = new Map<string, Entry>();

export function createLocalDownload(serverId: string, filename: string): string {
  const token = randomBytes(24).toString('hex');
  entries.set(token, { serverId, filename, expiresAt: Date.now() + TTL_MS });
  setTimeout(() => entries.delete(token), TTL_MS).unref?.();
  return token;
}

function live(token: string): Entry | null {
  const e = entries.get(token);
  if (!e || e.expiresAt < Date.now()) return null;
  return e;
}

function pipe(token: string, e: Entry): void {
  clearTimeout(e.timer);
  entries.delete(token);
  const { req, res: agentRes } = e.agent!;
  const browser = e.browser!;
  browser.status(200);
  browser.setHeader('Content-Type', 'application/octet-stream');
  browser.setHeader('Content-Disposition', `attachment; filename="${e.filename.replace(/[^A-Za-z0-9._-]/g, '_')}"`);
  browser.setHeader('Cache-Control', 'no-store');
  const length = req.headers['content-length'];
  if (length) browser.setHeader('Content-Length', length);
  browser.on('close', () => { if (!browser.writableFinished) req.destroy(); });
  req.pipe(browser);
  req.on('end', () => { if (!agentRes.headersSent) agentRes.json({ ok: true }); });
  req.on('error', () => { browser.destroy(); });
}

/** GET /api/backup-stream/:token, from the browser. */
export function browserArrives(token: string, res: Response): void {
  const e = live(token);
  if (!e || e.browser) {
    res.status(404).type('text/plain').send('This download link has expired. Start the download again from the dashboard.');
    return;
  }
  e.browser = res;
  if (e.agent) return pipe(token, e);
  e.timer = setTimeout(() => {
    entries.delete(token);
    if (!res.headersSent) res.status(504).type('text/plain').send('The server did not send the backup. Check that it is online and try again.');
  }, WAIT_MS);
}

/** PUT /api/backup-stream/:token/upload, from the agent. */
export function agentArrives(token: string, serverId: string, req: Request, res: Response): void {
  const e = live(token);
  if (!e || e.agent || e.serverId !== serverId) {
    res.status(404).json({ error: 'Unknown or used download' });
    return;
  }
  e.agent = { req, res };
  if (e.browser) return pipe(token, e);
  e.timer = setTimeout(() => {
    entries.delete(token);
    if (!res.headersSent) res.status(408).json({ error: 'Nobody came to download it' });
    req.destroy();
  }, WAIT_MS);
}

/** The agent could not send it (the file is gone, say): tell the browser now. */
export function failLocalDownload(token: string, reason: string): void {
  const e = entries.get(token);
  if (!e) return;
  clearTimeout(e.timer);
  entries.delete(token);
  if (e.browser && !e.browser.headersSent) {
    e.browser.status(404).type('text/plain').send(`The backup could not be sent: ${reason}`);
  }
}
