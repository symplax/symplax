/**
 * Tells a self-hosted install's admins, once per release, that a newer Symplax exists.
 * Looks once a day (and shortly after start); the bell is the existing notification channel.
 */
import { prisma } from '../lib/prisma';
import { isSelfHosted } from '../lib/instance';
import { createNotification } from '../lib/notify';
import { latestRelease, updateAvailable } from '../lib/release-check';

const KEY = 'release_notified';
const FIRST_MS = 3 * 60_000;
const EVERY_MS = 24 * 60 * 60_000;

export async function checkForRelease(): Promise<string | null> {
  if (!isSelfHosted()) return null;
  const current = (process.env.SYMPLAX_VERSION || 'dev').trim();
  const { latest } = await latestRelease();
  if (!latest || !updateAvailable(current, latest)) return null;

  const told = await prisma.instanceSetting.findUnique({ where: { key: KEY } });
  if (told?.value === latest) return null;
  await prisma.instanceSetting.upsert({ where: { key: KEY }, create: { key: KEY, value: latest }, update: { value: latest } });

  const admins = await prisma.user.findMany({ where: { isAdmin: true }, select: { id: true } });
  for (const a of admins) {
    await createNotification(a.id, {
      title: `Symplax ${latest} is available`,
      message: `This install runs ${current}. Update from Settings, then Updates.`,
      type: 'info',
      category: 'System',
    });
  }
  return latest;
}

export function startReleaseCheck(): void {
  if (!isSelfHosted()) return;
  const first = setTimeout(() => { void checkForRelease().catch(() => {}); }, FIRST_MS);
  const every = setInterval(() => { void checkForRelease().catch(() => {}); }, EVERY_MS);
  first.unref?.();
  every.unref?.();
}
