/**
 * Which kind of Symplax this is: the hosted product, or someone's own install.
 *
 * Set by SYMPLAX_MODE=selfhosted. Anything else, including unset, is hosted, so
 * the live product never changes because a variable is missing.
 *
 * A self-hosted install has no Symplax billing: every account has every feature,
 * and the plans, wallet and server buying are hidden. Permissions are untouched:
 * a team viewer is still a viewer. It needs no Symplax account and no Symplax
 * service; mail is optional, and the first account made is its admin.
 */
import { prisma } from './prisma';
import { githubConfigured } from './github-config';
import { bundledAgentVersion } from './agent-self-update';

export type InstanceMode = 'hosted' | 'selfhosted';

export function instanceMode(env: NodeJS.ProcessEnv = process.env): InstanceMode {
  return env.SYMPLAX_MODE?.trim().toLowerCase() === 'selfhosted' ? 'selfhosted' : 'hosted';
}

export function isSelfHosted(env: NodeJS.ProcessEnv = process.env): boolean {
  return instanceMode(env) === 'selfhosted';
}

/**
 * How mail leaves this install, if it can. Hosted is always Resend, whatever
 * else is set, so a stray SMTP_HOST can never reroute the product's mail.
 */
export function mailTransport(env: NodeJS.ProcessEnv = process.env): 'smtp' | 'resend' | 'none' {
  if (!isSelfHosted(env)) return 'resend';
  if (env.SMTP_HOST?.trim()) return 'smtp';
  if (env.RESEND_API_KEY?.trim()) return 'resend';
  return 'none';
}

/**
 * Whether people on this install verify their email.
 *
 * A self-hosted install with no mail set up cannot send the link, and email
 * verification guards most of the API, so without this its first user could
 * never get past sign-up.
 */
export function requiresEmailVerification(env: NodeJS.ProcessEnv = process.env): boolean {
  return !isSelfHosted(env) || mailTransport(env) !== 'none';
}

export type SignupDecision =
  | { allowed: true; firstAccount: boolean }
  | { allowed: false; reason: string };

/**
 * May this email make an account here?
 *
 * Hosted: anyone. Self-hosted: the first account (it becomes the admin), then
 * only people invited to a team on this install, unless the admin opens
 * sign-up with SYMPLAX_OPEN_SIGNUP=true. An install on a public address would
 * otherwise let anyone who finds it in and onto its servers' dashboard.
 */
export async function signupDecision(email: string, env: NodeJS.ProcessEnv = process.env): Promise<SignupDecision> {
  if (!isSelfHosted(env)) return { allowed: true, firstAccount: false };
  const accounts = await prisma.user.count();
  if (accounts === 0) return { allowed: true, firstAccount: true };
  if (env.SYMPLAX_OPEN_SIGNUP?.trim().toLowerCase() === 'true') return { allowed: true, firstAccount: false };
  const invited = await prisma.teamInvite.findFirst({
    where: { email: { equals: email.trim(), mode: 'insensitive' }, acceptedAt: null, expiresAt: { gt: new Date() } },
    select: { id: true },
  });
  if (invited) return { allowed: true, firstAccount: false };
  return { allowed: false, reason: 'Sign-up is closed on this Symplax. Ask its admin to invite you to a team.' };
}

/** Whether an email Symplax sends will really arrive. A self-hosted install with no mail set up only prints it in its logs. */
export function emailWillBeSent(env: NodeJS.ProcessEnv = process.env): boolean {
  return !(isSelfHosted(env) && mailTransport(env) === 'none');
}

/** What the dashboard needs to know about this install, before anyone logs in. */
/** Who reads feedback on this deployment, if anyone. Set per deployment, never written in the code. */
export function feedbackRecipient(env: NodeJS.ProcessEnv = process.env): string | null {
  return (env.FOUNDER_EMAIL || env.ADMIN_EMAIL || '').trim() || null;
}

/** Feedback has somewhere to go: a reader, and mail that can reach them. */
export function feedbackAvailable(env: NodeJS.ProcessEnv = process.env): boolean {
  return !!feedbackRecipient(env) && mailTransport(env) !== 'none';
}

export async function instanceInfo(env: NodeJS.ProcessEnv = process.env) {
  const selfHosted = isSelfHosted(env);
  return {
    mode: instanceMode(env),
    // Billing, the wallet, plans and buying servers exist only on the hosted product.
    billing: !selfHosted,
    email: mailTransport(env) !== 'none',
    // The first visit to a fresh install goes straight to making its admin.
    needsSetup: selfHosted ? (await prisma.user.count()) === 0 : false,
    openSignup: !selfHosted || env.SYMPLAX_OPEN_SIGNUP?.trim().toLowerCase() === 'true',
    // Whether people can connect GitHub yet. A self-hosted admin sets it up from Settings.
    github: githubConfigured(),
    // The agent this install carries, so a server page can say its agent is behind.
    agentVersion: bundledAgentVersion,
    // Whether the Feedback button has anywhere to send to; without it the dashboard hides the button.
    feedback: feedbackAvailable(env),
  };
}
