import { spawn } from 'node:child_process';
import { hostname } from 'node:os';
import { Api, CliError } from '../api.js';
import { clearLogin, configPath, resolveCredentials, saveLogin } from '../config.js';
import { brand, c, info, json, jsonMode, link, print, spinner, success, warn } from '../output.js';

interface Me {
  user: { name: string; email: string };
  key: { name: string; prefix: string; scopes: string[]; expiresAt: string | null; workspace: { type: 'personal' | 'team'; name?: string } } | null;
}

async function readStdin(): Promise<string> {
  let data = '';
  for await (const chunk of process.stdin) data += chunk;
  return data.trim();
}

const describeKey = (me: Me) => {
  if (!me.key) return '';
  const ws = me.key.workspace.type === 'team' ? `team ${me.key.workspace.name}` : 'personal workspace';
  const exp = me.key.expiresAt ? `expires ${new Date(me.key.expiresAt).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })}` : 'never expires';
  return `${c.bold(me.key.name)} (${me.key.prefix}...), ${ws}, ${exp}\n  Can: ${me.key.scopes.join(', ')}`;
};

/**
 * Open a URL in the default browser, if this machine has one to open. Over SSH, or on a
 * Linux box with no display, there is nothing to open: the caller prints the link.
 */
function openBrowser(url: string): boolean {
  if (process.env.SYMPLAX_NO_BROWSER || process.env.SSH_CONNECTION || process.env.SSH_TTY || process.env.CI) return false;
  if (process.platform === 'linux' && !process.env.DISPLAY && !process.env.WAYLAND_DISPLAY) return false;
  const [cmd, args] = process.platform === 'darwin' ? ['open', [url]]
    : process.platform === 'win32' ? ['cmd', ['/c', 'start', '""', url.replace(/&/g, '^&')]]
    : ['xdg-open', [url]];
  try {
    const child = spawn(cmd as string, args as string[], { stdio: 'ignore', detached: true });
    child.on('error', () => { /* no browser after all: the link is printed regardless */ });
    child.unref();
    return true;
  } catch {
    return false;
  }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const mmss = (ms: number) => { const s = Math.max(0, Math.ceil(ms / 1000)); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; };

type Poll =
  | { status: 'pending' | 'denied' | 'expired' | 'invalid' }
  | { status: 'slow_down'; interval?: number }
  | { status: 'failed'; error: string }
  | { status: 'approved'; key: string; user: Me['user'] };

/**
 * Sign in through the browser: the device flow, as `gh auth login` and Claude Code do.
 * No key to copy. The code shown here is the one the browser asks you to check.
 */
async function browserLogin(api: Api, noBrowser: boolean, forAi = false): Promise<string> {
  const start = await api.publicPost<{ deviceCode: string; userCode: string; verificationUri: string; verificationUriComplete: string; expiresIn: number; interval: number }>(
    '/cli/device', { clientName: hostname().replace(/\.(local|lan|home)$/i, '') },
  );
  const deadline = Date.now() + start.expiresIn * 1000;
  // stderr, and even in --json: a person has to read this to finish logging in.
  const say = (s = '') => process.stderr.write(s + '\n');
  say(`\n${brand()}\n`);
  say(`  Your code: ${c.bold(c.green(start.userCode))}`);
  // --ai preselects the AI assistant permissions on the page; the person still sees and approves them.
  const pageUrl = forAi ? `${start.verificationUriComplete}${start.verificationUriComplete.includes('?') ? '&' : '?'}for=ai` : start.verificationUriComplete;
  const opened = !noBrowser && openBrowser(pageUrl);
  say(opened
    ? `  Opened your browser. If it did not open, go to ${link(start.verificationUri)}`
    : `  Open ${link(start.verificationUri)} on any device and enter the code.`);
  say('');

  const spin = spinner('Waiting for you to approve in the browser', () => `expires in ${mmss(deadline - Date.now())}`);
  const cancel = () => { spin.stop(); process.stderr.write('Login cancelled.\n'); process.exit(130); };
  process.once('SIGINT', cancel);
  let interval = start.interval * 1000;
  let networkFailures = 0;
  try {
    while (Date.now() < deadline) {
      await sleep(interval);
      let poll: Poll;
      try {
        poll = await api.publicPost<Poll>('/cli/token', { deviceCode: start.deviceCode });
        networkFailures = 0;
      } catch (err) {
        // A dropped request is not a failed login: keep waiting, unless the network is gone.
        if (++networkFailures >= 5) throw err;
        continue;
      }
      switch (poll.status) {
        case 'pending': continue;
        case 'slow_down': interval = (poll.interval ?? interval / 1000 + 1) * 1000; continue;
        case 'approved': return poll.key;
        case 'denied': throw new CliError('Login cancelled in the browser. Nothing was created.', 1, 'DENIED');
        case 'failed': throw new CliError(poll.error, 1, 'FAILED');
        default: throw new CliError('The code expired before it was approved. Run `symplax login` again.', 1, 'EXPIRED');
      }
    }
    throw new CliError('The code expired before it was approved. Run `symplax login` again.', 1, 'EXPIRED');
  } finally {
    spin.stop();
    process.removeListener('SIGINT', cancel);
  }
}

export async function login(opts: { withToken?: boolean; browser?: boolean; ai?: boolean; apiUrl?: string }) {
  let key: string;
  if (opts.withToken) {
    // For CI and scripts: the key arrives on stdin, so it never shows in the shell history.
    key = await readStdin();
  } else {
    key = await browserLogin(new Api({ apiUrl: opts.apiUrl, apiKey: null }), opts.browser === false, !!opts.ai);
  }
  if (!key) throw new CliError('No key given.', 2);
  if (!key.startsWith('sk_live_')) throw new CliError('That does not look like a Symplax API key. Keys start with sk_live_.', 2);

  const me = await new Api({ apiUrl: opts.apiUrl, apiKey: key }).get<Me>('/me');
  saveLogin(key, opts.apiUrl);
  if (jsonMode) return json({ loggedIn: true, user: me.user, key: me.key, config: configPath() });
  success(`Logged in as ${c.bold(me.user.email)}`);
  print(`  Key: ${describeKey(me)}`);
  if (process.env.SYMPLAX_API_KEY) warn('SYMPLAX_API_KEY is set in this shell and takes priority over the saved login.');
}

export async function logout() {
  const removed = clearLogin();
  if (jsonMode) return json({ loggedOut: removed });
  if (removed) success('Logged out. The key still works until you revoke it in the dashboard.');
  else print('You were not logged in.');
  if (process.env.SYMPLAX_API_KEY) warn('SYMPLAX_API_KEY is still set in this shell.');
}

export async function whoami(opts: { apiUrl?: string }) {
  const { source } = resolveCredentials(opts);
  const me = await new Api(opts).get<Me>('/me');
  if (jsonMode) return json({ ...me, source });
  print(`${c.bold(me.user.name)} <${me.user.email}>`);
  print(`  Key: ${describeKey(me)}`);
  print(c.dim(`  From: ${source === 'env' ? 'SYMPLAX_API_KEY' : configPath()}`));
}
