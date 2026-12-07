import nodemailer from 'nodemailer';
import { prisma } from '../lib/prisma';
import { encrypt, decrypt } from './encryption.service';

/**
 * An installed app's SMTP credentials, and the plumbing that puts them into it.
 *
 * Why this exists: Ghost needs seven environment variables to send a single
 * email - `mail__transport`, `mail__from`, and five `mail__options__*` keys -
 * and WordPress, Listmonk, Outline and Cal.com each want the same information
 * under different names. Asking a customer to hand-type that per app, and to
 * remember it again next time, is how apps end up half-configured and members'
 * signup emails silently never arrive.
 *
 * The managed-database flow already solved this shape: a catalog entry declares
 * what it needs, the platform provisions it and injects the credentials. This is
 * the same idea for mail, and `resolveMailEnv` is deliberately a near-copy of
 * `resolveDbEnv`.
 *
 * Generic SMTP rather than per-provider API keys, because Resend, Mailgun,
 * SendGrid, Postmark and SES all speak SMTP and so do the apps. One form covers
 * every provider, and there is no vendor integration to write or keep working.
 *
 * Kept per deployment rather than per account. Each app sends as itself: a blog
 * and a newsletter tool legitimately want different From addresses and often
 * different providers, and one shared credential would mean editing a sender on
 * one app silently changed it for every other app too.
 *
 * Not to be confused with Symplax's own outbound mail, which goes through Resend
 * in lib/email.ts. These credentials are never used to send anything on
 * Symplax's behalf - only the customer's own test message, and whatever their
 * apps send once configured.
 */

export interface MailCredentialInput {
  host: string;
  port: number;
  secure: boolean;
  username: string;
  /** Plaintext on the way in; encrypted before it is stored. */
  password: string;
  fromEmail: string;
  fromName?: string | null;
}

/** What the API returns. Never includes the password, in any form. */
export interface MailCredentialSummary {
  host: string;
  port: number;
  secure: boolean;
  username: string;
  fromEmail: string;
  fromName: string | null;
  lastTestedAt: string | null;
  updatedAt: string;
}

export interface MailCredentialResolved extends MailCredentialInput {
  password: string;
}

const SMTP_TIMEOUT_MS = 15_000;

/**
 * The saved credentials with the password decrypted, or null.
 *
 * Internal only - the password must never leave the server. Every API-facing
 * path uses `getMailCredentialSummary` instead.
 */
export async function getMailCredential(deploymentId: string): Promise<MailCredentialResolved | null> {
  const row = await (prisma as any).mailCredential.findUnique({ where: { deploymentId } });
  if (!row) return null;
  return {
    host: row.host,
    port: row.port,
    secure: row.secure,
    username: row.username,
    password: decrypt(row.password),
    fromEmail: row.fromEmail,
    fromName: row.fromName,
  };
}

/** Safe to hand to a client: everything except the secret. */
export async function getMailCredentialSummary(deploymentId: string): Promise<MailCredentialSummary | null> {
  const row = await (prisma as any).mailCredential.findUnique({ where: { deploymentId } });
  if (!row) return null;
  return {
    host: row.host,
    port: row.port,
    secure: row.secure,
    username: row.username,
    fromEmail: row.fromEmail,
    fromName: row.fromName ?? null,
    lastTestedAt: row.lastTestedAt ? row.lastTestedAt.toISOString() : null,
    updatedAt: row.updatedAt.toISOString(),
  };
}

/**
 * Save or replace an app's credentials.
 *
 * lastTestedAt is cleared on every write, because a successful test against the
 * previous host says nothing about the new one and a stale green tick is worse
 * than no tick.
 *
 * `verified` is the exception, and it exists because the obvious flow broke it:
 * someone fills the form, sends a test, watches it arrive, then saves - and the
 * card said "Not tested yet". Technically defensible, since the test ran against
 * unsaved values, and plainly wrong to the person who just read the email. When
 * the caller can show the values being saved are exactly the ones that passed,
 * the stamp carries over.
 */
export async function saveMailCredential(
  deploymentId: string,
  input: MailCredentialInput,
  opts: { verified?: boolean } = {}
): Promise<MailCredentialSummary> {
  const data = {
    host: input.host.trim(),
    port: input.port,
    secure: input.secure,
    username: input.username.trim(),
    password: encrypt(input.password),
    fromEmail: input.fromEmail.trim(),
    fromName: input.fromName?.trim() || null,
    lastTestedAt: opts.verified ? new Date() : null,
  };

  await (prisma as any).mailCredential.upsert({
    where: { deploymentId },
    create: { deploymentId, ...data },
    update: data,
  });

  return (await getMailCredentialSummary(deploymentId))!;
}

export async function deleteMailCredential(deploymentId: string): Promise<void> {
  await (prisma as any).mailCredential.deleteMany({ where: { deploymentId } });
}

/**
 * Send a real message through the user's own SMTP server, to themselves.
 *
 * A real send rather than a connection check on purpose. Verifying the TCP
 * handshake and the login proves almost nothing about whether mail arrives: the
 * common failures are a From address the provider will not authorise, a sending
 * domain without SPF or DKIM, and an account not yet out of a provider's sandbox
 * - none of which show up until something is actually submitted for delivery.
 *
 * Returns rather than throws, because every outcome here is information for the
 * user rather than a server fault, and the provider's own message is usually
 * more useful than anything this could write in its place.
 */
export async function testMailCredential(
  creds: MailCredentialInput,
  toAddress: string
): Promise<{ ok: boolean; error?: string }> {
  let transporter: nodemailer.Transporter | null = null;
  try {
    transporter = nodemailer.createTransport({
      host: creds.host.trim(),
      port: creds.port,
      secure: creds.secure,
      auth: { user: creds.username.trim(), pass: creds.password },
      connectionTimeout: SMTP_TIMEOUT_MS,
      greetingTimeout: SMTP_TIMEOUT_MS,
      socketTimeout: SMTP_TIMEOUT_MS,
    });

    const from = creds.fromName?.trim()
      ? `${creds.fromName.trim()} <${creds.fromEmail.trim()}>`
      : creds.fromEmail.trim();

    await transporter.sendMail({
      from,
      to: toAddress,
      subject: 'Symplax mail test',
      text: [
        'This is a test message from Symplax.',
        '',
        `It was sent through ${creds.host} as ${creds.fromEmail}.`,
        '',
        'Because it arrived, the apps you install will be able to send email too:',
        'member signups, password resets and newsletters.',
      ].join('\n'),
    });

    return { ok: true };
  } catch (err: any) {
    // Surfaced verbatim. "535 Authentication failed" or "550 sender not
    // verified" tells someone exactly what to fix; "Could not send test email"
    // sends them to support.
    const message =
      typeof err?.response === 'string' && err.response.trim()
        ? err.response.trim()
        : err?.message || 'The SMTP server rejected the connection.';
    console.warn(`[Mail] Test send failed via ${creds.host}: ${message}`);
    return { ok: false, error: message };
  } finally {
    try {
      transporter?.close();
    } catch {
      // Closing a transport that never opened is not worth reporting.
    }
  }
}

/** Stamped only after a real send succeeds. */
export async function markMailCredentialTested(deploymentId: string): Promise<void> {
  await (prisma as any).mailCredential
    .update({ where: { deploymentId }, data: { lastTestedAt: new Date() } })
    .catch(() => {
      // The credentials may have been deleted between the send and this write.
      // The test still succeeded; the timestamp is a convenience.
    });
}
