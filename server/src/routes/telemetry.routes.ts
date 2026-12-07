/**
 * Receives the anonymous usage pings (see lib/telemetry.ts for what they are). Only the hosted
 * install collects. Public, because installs have no account here, so it is strict about its
 * input and limited per address. The address itself is not kept.
 */
import { Router } from 'express';
import rateLimit, { ipKeyGenerator } from 'express-rate-limit';
import { prisma } from '../lib/prisma';
import { isSelfHosted } from '../lib/instance';
import { parsePing } from '../lib/telemetry';

export const pingRouter = Router();

const pingLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  max: 30,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (req) => ipKeyGenerator(req.ip || 'unknown'),
  message: { error: 'Too many requests.' },
});

pingRouter.post('/ping', pingLimiter, async (req, res) => {
  // Only the hosted install collects. A self-hosted one has nobody to report to.
  if (isSelfHosted()) return res.status(404).end();
  const ping = parsePing(req.body);
  if (!ping) return res.status(400).json({ error: 'Not a usage ping.' });
  const { installId, version, os, arch, users, servers, apps, databases } = ping;
  await prisma.selfHostedInstall.upsert({
    where: { id: installId },
    create: { id: installId, version, os, arch, users, servers, apps, databases },
    update: { lastSeenAt: new Date(), pings: { increment: 1 }, version, os, arch, users, servers, apps, databases },
  });
  res.status(204).end();
});
