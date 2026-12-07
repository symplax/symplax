/**
 * Anonymous usage reporting from a self-hosted install, so Symplax can see how many installs
 * there are, which versions they run and roughly how big they are.
 *
 * On by default, off with SYMPLAX_TELEMETRY=off. Once a day an install
 * sends the few fields below to Symplax, and nothing else. Never sent: emails, names, domains,
 * server addresses, app or database names, repositories, logs, variables, or anything a person
 * typed. The receiving side does not keep the sender's IP either. selfhost/TELEMETRY.md lists
 * it all for people to read.
 *
 * Pure functions here; the schedule and the HTTP are in services/telemetry.service.ts.
 */
import { z } from 'zod';

export const DEFAULT_TELEMETRY_URL = 'https://api.symplax.com/api/telemetry/ping';

export type UsageCounts = { users: number; servers: number; apps: number; databases: number };

/** SYMPLAX_TELEMETRY=off turns it off. */
export function telemetryForcedOff(env: NodeJS.ProcessEnv = process.env): boolean {
  return ['off', 'false', '0', 'no', 'disabled'].includes((env.SYMPLAX_TELEMETRY || '').trim().toLowerCase());
}

/** Exactly what is sent. Built field by field, so nothing else can slip in. */
export function buildPing(installId: string, counts: UsageCounts, env: NodeJS.ProcessEnv = process.env) {
  return {
    v: 1 as const,
    installId,
    version: (env.SYMPLAX_VERSION || 'dev').slice(0, 40),
    os: (env.SYMPLAX_HOST_OS || 'unknown').slice(0, 40),
    arch: process.arch.slice(0, 16),
    users: counts.users,
    servers: counts.servers,
    apps: counts.apps,
    databases: counts.databases,
  };
}

const count = z.number().int().min(0).max(1_000_000);

/** The receiving side's check. Strict: an unknown field, or an over-long one, is refused. */
export const pingSchema = z.object({
  v: z.literal(1),
  installId: z.string().uuid(),
  version: z.string().regex(/^[\w.+-]{1,40}$/),
  os: z.string().regex(/^[\w .+-]{1,40}$/),
  arch: z.string().regex(/^[\w-]{1,16}$/),
  users: count,
  servers: count,
  apps: count,
  databases: count,
}).strict();

export type Ping = z.infer<typeof pingSchema>;

export function parsePing(body: unknown): Ping | null {
  const r = pingSchema.safeParse(body);
  return r.success ? r.data : null;
}
