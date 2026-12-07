/**
 * Whether an alert for this key should go out now, given when it last did.
 *
 * Kept apart from the code that sends email so it can be tested without
 * loading a mailer. The first alert for a key always goes; after that, none
 * until the cooldown has passed, because the thing being alerted on tends to
 * repeat on every refused purchase.
 */
export const ALERT_COOLDOWN_MS = 6 * 60 * 60 * 1000;

export function shouldAlert(
  key: string,
  now: number,
  lastSent: Map<string, number>,
  cooldownMs: number = ALERT_COOLDOWN_MS,
): boolean {
  const last = lastSent.get(key);
  return last === undefined || now - last >= cooldownMs;
}
