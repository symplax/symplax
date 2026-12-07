import posthog from 'posthog-js';

/**
 * PostHog and Sentry, both off until their keys are set.
 *
 * Symplax pages hold secrets (variables, logs, database URLs, one-time tokens in
 * links), so nothing here is allowed to leave the browser raw:
 * - query strings are dropped from every URL, because /login?token= is a live
 *   session token and /verify and /cli/authorize carry codes too. utm_ tags stay.
 * - clicks are captured on buttons and links only, never their attributes.
 * - replays run only for signed-in customers on /dashboard, with all text and
 *   every input masked, so they show where people click and not what they read.
 * - events go to this site's own /ingest path, which next.config forwards to PostHog, so
 *   content blockers that list PostHog's address do not hide visitors. Set
 *   NEXT_PUBLIC_POSTHOG_DIRECT=1 to talk to PostHog itself instead.
 */
export const POSTHOG_KEY = process.env.NEXT_PUBLIC_POSTHOG_KEY;
export const SENTRY_DSN = process.env.NEXT_PUBLIC_SENTRY_DSN;

export function cleanUrl(url: string): string {
  try {
    const u = new URL(url);
    for (const key of [...u.searchParams.keys()]) {
      if (!key.startsWith('utm_')) u.searchParams.delete(key);
    }
    u.hash = '';
    return u.toString();
  } catch {
    return url.split(/[?#]/)[0];
  }
}

const URL_PROPS = ['$current_url', '$referrer', '$initial_current_url', '$initial_referrer', '$prev_pageview_pathname'];

function cleanUrlProps(props: Record<string, any> | undefined) {
  if (!props) return;
  for (const key of URL_PROPS) {
    if (typeof props[key] === 'string') props[key] = cleanUrl(props[key]);
  }
}

/** A label reads like words. A key, URL or long unbroken value does not, and is dropped. */
export function safeLabel(text: unknown): boolean {
  return typeof text === 'string' && text.length <= 60 && !/\S{24,}|:\/\/|=/.test(text);
}

export function scrubEvent<T extends { properties?: Record<string, any>; $set?: any; $set_once?: any }>(event: T | null): T | null {
  if (!event) return event;
  cleanUrlProps(event.properties);
  cleanUrlProps(event.properties?.$set);
  cleanUrlProps(event.properties?.$set_once);
  cleanUrlProps(event.$set);
  cleanUrlProps(event.$set_once);
  const props = event.properties;
  if (props) {
    if (props.$el_text !== undefined && !safeLabel(props.$el_text)) delete props.$el_text;
    if (Array.isArray(props.$elements)) {
      for (const el of props.$elements) {
        if (el.$el_text !== undefined && !safeLabel(el.$el_text)) delete el.$el_text;
      }
    }
    delete props.$elements_chain;
  }
  return event;
}

const POSTHOG_DIRECT_HOST = process.env.NEXT_PUBLIC_POSTHOG_HOST || 'https://eu.i.posthog.com';

export function initAnalytics() {
  if (!POSTHOG_KEY) return;
  const direct = process.env.NEXT_PUBLIC_POSTHOG_DIRECT === '1';
  posthog.init(POSTHOG_KEY, {
    api_host: direct ? POSTHOG_DIRECT_HOST : '/ingest',
    // Links PostHog builds into its own tools still need its real address.
    ui_host: 'https://eu.posthog.com',
    defaults: '2025-05-24',
    person_profiles: 'identified_only',
    autocapture: { dom_event_allowlist: ['click', 'submit'], element_allowlist: ['a', 'button'] },
    mask_all_element_attributes: true,
    capture_dead_clicks: true,
    disable_session_recording: true,
    session_recording: { maskAllInputs: true, maskTextSelector: '*' },
    before_send: (event) => scrubEvent(event as any) as any,
  });
}

/** Called with the signed-in person, or null once they are gone. */
export function identifyForAnalytics(user: { id: string; plan?: string; isAdmin?: boolean } | null, pathname: string) {
  if (!POSTHOG_KEY || !posthog.__loaded) return;
  if (!user) {
    posthog.stopSessionRecording();
    if (posthog.get_property('$user_state') === 'identified') posthog.reset();
    return;
  }
  // Our own clicks would only blur what customers do.
  if (user.isAdmin) {
    posthog.opt_out_capturing();
    return;
  }
  posthog.identify(user.id, { plan: user.plan });
  if (pathname.startsWith('/dashboard')) posthog.startSessionRecording();
  else posthog.stopSessionRecording();
}

/**
 * Which of the three ways in a visitor looked at, as a property on everything they do afterwards, so any page view
 * or sign-up can be split by it. The address's ?mode= is dropped from URLs here, so this is the only record of it.
 */
export function registerWayIn(mode: string) {
  if (!POSTHOG_KEY || !posthog.__loaded) return;
  posthog.register({ way_in: mode });
}

/** A visitor picked a way in. `from` says where: the prompt, the menu, or a button on the page. */
export function trackWayIn(mode: string, from: string, previous?: string) {
  if (!POSTHOG_KEY || !posthog.__loaded) return;
  posthog.register({ way_in: mode });
  posthog.capture('way_in_chosen', { mode, from, changed: previous !== undefined && previous !== mode });
}
