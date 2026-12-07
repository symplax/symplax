import { prisma } from '../lib/prisma';
import { audit } from '../lib/audit';

export type Currency = 'NGN' | 'USD';

/**
 * Where a currency claim came from, weakest to strongest.
 *
 * The ordering is the whole point of this module. Four things can tell us which
 * currency a customer belongs in, and they are not equally believable:
 *
 * - `ip`       a geolocation guess, and a bad one. Starlink registers its
 *              entire IPv4 space to a US entity no matter where the dish
 *              physically sits, so a Nigerian on Starlink resolves to the
 *              United States in every database there is, paid ones included.
 *              VPNs and carrier-grade NAT break it further. This is not a
 *              fixable bug, it is what IP geolocation is.
 * - `timezone` the device clock. Strictly better than IP for the case that
 *              actually bites us, because Starlink does not move your clock:
 *              a Nigerian on Starlink still reports Africa/Lagos. Spoofable,
 *              but see the note on abuse below.
 * - `user`     they told us. For a *preference*, which is what this really is,
 *              the person is a better authority than any inference about them.
 * - `payment`  money moved, in a specific currency, through a specific rail.
 *              The only signal here that is evidence rather than inference.
 *
 * A weaker signal never overwrites a stronger one, which is what stops a
 * background timezone report from undoing a deliberate choice, or a stale IP
 * guess from contradicting a real payment.
 *
 * ## Why letting users choose is safe
 *
 * Naira and dollar prices match at the rate Symplax prices at (₦6,000 and
 * $4.50 for Pro), but the market rate moves, so an open switcher could still
 * look like an invitation to arbitrage. It is not, because the
 * payment rail enforces what the switcher cannot: a naira-priced
 * checkout can only be settled in naira, and that needs Nigerian banking
 * access. Someone abroad
 * can select NGN and still not pay for it. The abuse case closes itself, which
 * is why `user` outranks every inference and only `payment` outranks it.
 */
export type CurrencySource = 'ip' | 'timezone' | 'user' | 'payment';

const RANK: Record<CurrencySource, number> = {
  ip: 0,
  timezone: 1,
  user: 2,
  payment: 3,
};

/** True when `next` is at least as trustworthy as what the account already has. */
export function outranks(next: CurrencySource, current: string): boolean {
  const currentRank = RANK[(current as CurrencySource) ?? 'ip'] ?? 0;
  return RANK[next] >= currentRank;
}

/**
 * Nigeria's IANA zone.
 *
 * Africa/Lagos is West Africa Time, and a handful of neighbouring countries
 * link to it, so this is not a perfect country test. It does not need to be:
 * Nigeria is overwhelmingly the largest population on that zone and the
 * largest share of this product's users, it only ever sets a *default*, and
 * anyone it gets wrong can change it in one click. A default that is right for
 * most people beats an IP lookup that is wrong for every Starlink user.
 */
const NGN_TIMEZONES = new Set(['Africa/Lagos']);

/**
 * Currency implied by a browser's IANA timezone, or null when the zone tells
 * us nothing. Null rather than 'USD' deliberately: "no opinion" and "United
 * States" are different answers, and collapsing them is what made IP detection
 * silently mislabel people.
 */
export function currencyFromTimezone(timezone?: string | null): Currency | null {
  if (!timezone || typeof timezone !== 'string') return null;
  const zone = timezone.trim();
  if (!zone || zone.length > 64) return null;
  if (NGN_TIMEZONES.has(zone)) return 'NGN';
  // A recognisable zone that is not Nigerian is a real signal for USD, since
  // USD is the catch-all for everywhere else we price. An unparseable string
  // is not a signal at all.
  return /^[A-Za-z]+\/[A-Za-z_\-+0-9/]+$/.test(zone) || zone === 'UTC' ? 'USD' : null;
}

/**
 * Record a currency claim, honouring precedence.
 *
 * Returns what the account ended up on and whether this call changed it, so a
 * caller can tell "applied" from "ignored because something better already
 * decided" without re-reading the row.
 */
export async function applyCurrencySignal(
  userId: string,
  currency: Currency,
  source: CurrencySource
): Promise<{ currency: string; changed: boolean; reason?: string }> {
  const user = await (prisma.user as any).findUnique({
    where: { id: userId },
    select: { currency: true, currencySource: true },
  });
  if (!user) return { currency, changed: false, reason: 'user_not_found' };

  if (!outranks(source, user.currencySource)) {
    return { currency: user.currency, changed: false, reason: 'outranked' };
  }

  // Nothing to write when the answer already matches, but the source is still
  // worth upgrading: an account on USD by IP guess that then *pays* in USD is
  // no longer a guess, and recording that is what stops the admin view calling
  // a confirmed fact an estimate forever.
  if (user.currency === currency && user.currencySource === source) {
    return { currency, changed: false, reason: 'unchanged' };
  }

  await (prisma.user as any).update({
    where: { id: userId },
    data: { currency, currencySource: source },
  });

  const moved = user.currency !== currency;
  if (moved) {
    console.log(
      `[Currency] ${userId}: ${user.currency} -> ${currency} (was ${user.currencySource}, now ${source})`
    );
    audit({
      userId,
      action: 'currency_changed',
      status: 'success',
      message: `Currency ${user.currency} -> ${currency}, established by ${source} (previously ${user.currencySource})`,
    });
  }

  return { currency, changed: moved };
}
