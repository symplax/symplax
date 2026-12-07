/**
 * The three ways into Symplax, and everything the landing page says about them.
 * The hero, the comparison and the steps all read from here, so they cannot drift apart.
 */
export type ModeId = 'self-hosted' | 'cloud' | 'apps';

export const MODE_IDS: ModeId[] = ['self-hosted', 'cloud', 'apps'];
export const DEFAULT_MODE: ModeId = 'cloud';

/**
 * Flip to true the day the repository is public. Until then the page must not say "open source":
 * anyone can click through and find a 404.
 */
export const REPO_PUBLIC = false;

/** Set once the visitor has been shown the choice between the ways in, so the menu stops pulsing. */
export const MODE_SEEN_KEY = 'symplax-mode-seen';

export const INSTALL_COMMAND = 'curl -fsSL https://symplax.com/install.sh | sudo bash';
export const GUIDE_URL = 'https://docs.symplax.com/selfhost/overview';
export const NOTIFY_URL = 'mailto:hello@symplax.com?subject=Symplax%20Apps';

export type Badge = 'Beta' | 'Live' | 'Later';

export type Mode = {
  id: ModeId;
  name: string;
  badge: Badge;
  /** One line under the name. */
  line: string;
  /** The two lines of the headline; the second is the green one, and the longer, so the lines step out as they go down. */
  headline: [string, string];
  /** The heading over the three steps; two lines, the second green and the longer. */
  startHeadline: [string, string];
  /** The last call to action: two lines (the second green and longer) and one line under them. */
  closing: { headline: [string, string]; line: string };
  /** Three short lines for the column beside the globe. */
  points: [string, string, string];
  steps: { title: string; text: string }[];
};

export const MODES: Record<ModeId, Mode> = {
  'self-hosted': {
    id: 'self-hosted',
    name: 'Self-Hosted',
    badge: 'Beta',
    line: REPO_PUBLIC
      ? 'Free and open source. Install it on your own server.'
      : 'Free. Install it on your own server.',
    headline: ['Your rules.', 'Your server.'],
    startHeadline: ['Three steps.', 'Then it is yours.'],
    closing: { headline: ['Your server', 'deserves better.'], line: 'Free. One command on your own server.' },
    points: ['Free, no limits', 'Builds on your server', 'Backups you switch on'],
    steps: [
      { title: 'Run one command', text: 'On a fresh Ubuntu or Debian server. It sets up everything and prints your address.' },
      { title: 'Create the admin account', text: 'The first account is the admin, and the server connects itself as your first one.' },
      { title: 'Deploy an app', text: 'Connect GitHub, push, and it is built on your own server.' },
    ],
  },
  cloud: {
    id: 'cloud',
    name: 'Cloud',
    badge: 'Live',
    line: 'We run the dashboard. Connect your server, or get one through us.',
    headline: ['Any server.', 'One dashboard.'],
    startHeadline: ['Three steps.', 'Then it is live.'],
    closing: { headline: ['Your VPS', 'deserves better.'], line: 'Start free today. No credit card required.' },
    points: ['Connect any server', 'Or get one from us', 'Deploy from GitHub'],
    steps: [
      { title: 'Sign up', text: 'Free to start. No card.' },
      { title: 'Connect a server, or get one', text: 'Use any VPS over SSH, or pay by the hour for one from us, ready in about a minute.' },
      { title: 'Deploy from GitHub', text: 'Push to a branch and get a live URL with HTTPS.' },
    ],
  },
  apps: {
    id: 'apps',
    name: 'Apps',
    badge: 'Later',
    line: 'No servers. Connect GitHub, deploy, buy a domain.',
    headline: ['Just push.', 'We run the rest.'],
    startHeadline: ['Three steps.', 'Then we run it.'],
    closing: { headline: ['Your code', 'deserves better.'], line: 'No servers. Connect GitHub, deploy, buy a domain.' },
    points: ['Connect GitHub', 'Deploy', 'Buy a domain'],
    steps: [
      { title: 'Connect GitHub', text: 'Pick a repository.' },
      { title: 'Deploy', text: 'We build it and run it. There is no server to set up.' },
      { title: 'Buy a domain', text: 'Point it at your app from the dashboard.' },
    ],
  },
};

export function isModeId(value: unknown): value is ModeId {
  return typeof value === 'string' && (MODE_IDS as string[]).includes(value);
}
