import cron from 'node-cron';
import { prisma } from '../lib/prisma';
import { sendEmail } from '../lib/email';
import { getApiKeyExpiringTemplate } from '../templates/email-templates';

const APP_URL = process.env.FRONTEND_URL || process.env.NEXT_PUBLIC_APP_URL || 'https://app.symplax.com';
const WARN_DAYS = 7;

/**
 * Email each owner once, a week before one of their API keys expires.
 *
 * Exported and returning what it sent so a test can run the real thing. Stamped only
 * after the send worked, so a mail failure is retried the next day.
 */
export async function sendApiKeyExpiryReminders(): Promise<{ keyId: string; email: string }[]> {
  const now = new Date();
  const keys = await (prisma as any).apiKey.findMany({
    where: { revokedAt: null, expiryNotifiedAt: null, expiresAt: { gt: now, lte: new Date(now.getTime() + WARN_DAYS * 24 * 60 * 60 * 1000) } },
    include: { user: { select: { name: true, email: true } } },
  });
  const sent: { keyId: string; email: string }[] = [];
  for (const key of keys) {
    const expiry = key.expiresAt.toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' });
    const mail = await sendEmail({
      to: key.user.email,
      subject: `Your API key "${key.name}" expires on ${expiry}`,
      html: getApiKeyExpiringTemplate(key.user.name, key.name, key.prefix, expiry, `${APP_URL}/dashboard/settings?tab=api-keys`),
    });
    if (!mail.success) continue;
    await (prisma as any).apiKey.update({ where: { id: key.id }, data: { expiryNotifiedAt: new Date() } });
    sent.push({ keyId: key.id, email: key.user.email });
  }
  return sent;
}

export function startApiKeyExpiryReminders(): void {
  cron.schedule('0 7 * * *', () => {
    sendApiKeyExpiryReminders().catch((err) => console.error('[ApiKeys] Expiry reminders failed:', err));
  });
}
