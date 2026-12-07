/**
 * The self-hosted side of anonymous usage reporting: whether it is on, the install's random
 * id, and the daily ping. What is sent is defined in lib/telemetry.ts.
 *
 * Never throws, never blocks: a failed ping is simply tried again tomorrow.
 */
import { randomUUID } from 'crypto';
import { prisma } from '../lib/prisma';
import { isSelfHosted } from '../lib/instance';
import { buildPing, telemetryForcedOff, DEFAULT_TELEMETRY_URL, type UsageCounts } from '../lib/telemetry';

const KEY = 'telemetry';
const FIRST_PING_MS = 5 * 60_000;
const EVERY_MS = 24 * 60 * 60_000;

type Stored = { installId: string; enabled: boolean };

async function read(): Promise<Stored> {
  const row = await prisma.instanceSetting.findUnique({ where: { key: KEY } });
  if (row) {
    try {
      const v = JSON.parse(row.value) as Partial<Stored>;
      if (v.installId) return { installId: v.installId, enabled: v.enabled !== false };
    } catch { /* made again below */ }
  }
  const fresh: Stored = { installId: randomUUID(), enabled: true };
  await prisma.instanceSetting.upsert({
    where: { key: KEY },
    create: { key: KEY, value: JSON.stringify(fresh) },
    update: { value: JSON.stringify(fresh) },
  });
  return fresh;
}

export async function telemetryState() {
  const s = await read();
  const forcedOff = telemetryForcedOff();
  return { installId: s.installId, enabled: s.enabled && !forcedOff, forcedOff };
}

async function counts(): Promise<UsageCounts> {
  const [users, servers, apps, databases] = await Promise.all([
    prisma.user.count(),
    prisma.server.count(),
    prisma.deployment.count(),
    prisma.database.count(),
  ]);
  return { users, servers, apps, databases };
}

export async function sendPing(): Promise<boolean> {
  if (!isSelfHosted()) return false;
  const state = await telemetryState();
  if (!state.enabled) return false;
  try {
    const res = await fetch(process.env.SYMPLAX_TELEMETRY_URL || DEFAULT_TELEMETRY_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'User-Agent': 'SymplaxSelfHosted' },
      body: JSON.stringify(buildPing(state.installId, await counts())),
      signal: AbortSignal.timeout(10_000),
    });
    return res.ok;
  } catch {
    return false;
  }
}

export function startTelemetry(): void {
  if (!isSelfHosted()) return;
  const first = setTimeout(() => { void sendPing(); }, FIRST_PING_MS);
  const daily = setInterval(() => { void sendPing(); }, EVERY_MS);
  first.unref?.();
  daily.unref?.();
}
