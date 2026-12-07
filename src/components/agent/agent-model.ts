/**
 * The Agent's data in the browser: chats, how a conversation becomes what is on
 * screen, and which tool results deserve a side panel.
 *
 * A chat holds the Messages API conversation exactly as the server sent it back
 * (server/src/routes/assistant.routes.ts), plus the few things only the page knows:
 * how long each step took, what was approved, ratings. Everything shown is derived
 * from that, so a reload shows the same chat.
 */

export type Block = { type: string; [k: string]: any };
export type Msg = { role: 'user' | 'assistant'; content: string | Block[] };
export type StepState = 'running' | 'ok' | 'error' | 'declined' | 'waiting';
/** What a change will do, from server/src/lib/assistant-tools.ts previewFor. */
export interface ChangePreview {
  title: string;
  rows: [string, string][];
  diff?: { op: '+' | '~' | '-'; key: string; from?: string; to?: string }[];
  warning?: string;
  note?: string;
}
export interface PendingCall { id: string; name: string; title: string; summary: string; preview?: ChangePreview | null }

export interface Chat {
  id: string;
  title: string;
  createdAt: number;
  updatedAt: number;
  pinned: boolean;
  messages: Msg[];
  pending: PendingCall[];
  /** How long each tool call took, by tool_use id, measured live. */
  stepMs: Record<string, number>;
  /** What the person decided, by tool_use id, for the banners. `auto`: allowed earlier in this chat. */
  decisions: Record<string, { summary: string; approved: boolean; auto?: boolean }>;
  /** Kinds of change approved with "don't ask again" in this chat, by tool name. */
  allowed?: string[];
  /** Thumbs, by turn index. */
  rating: Record<number, 'up' | 'down'>;
  /** Named by the Agent after its first answer, or by the person; either way not renamed again. */
  titled?: boolean;
}

export interface Shortcut { id: string; name: string; prompt: string }

const uid = () => Math.random().toString(36).slice(2, 10) + Date.now().toString(36);

export function newChat(): Chat {
  const now = Date.now();
  return { id: uid(), title: 'New chat', createdAt: now, updatedAt: now, pinned: false, messages: [], pending: [], stepMs: {}, decisions: {}, rating: {} };
}

export function titleFrom(text: string): string {
  const t = text.replace(/\s+/g, ' ').trim();
  return t.length > 48 ? `${t.slice(0, 47)}…` : t || 'New chat';
}

export function timeAgo(ms: number): string {
  const m = Math.floor((Date.now() - ms) / 60000);
  if (m < 1) return 'just now';
  if (m < 60) return `${m}m ago`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}h ago`;
  const d = Math.floor(h / 24);
  return d < 7 ? `${d}d ago` : new Date(ms).toLocaleDateString();
}

// ── storage ──────────────────────────────────────────────────────────────────

const read = <T,>(key: string, fallback: T): T => {
  try { const v = localStorage.getItem(key); return v ? (JSON.parse(v) as T) : fallback; } catch { return fallback; }
};
const write = (key: string, value: unknown) => {
  try { localStorage.setItem(key, JSON.stringify(value)); return true; } catch { return false; }
};

export const chatsKey = (ws: string) => `symplax:agent:chats:v2:${ws}`;
export const notesKey = (ws: string) => `symplax:agent:notes:${ws}`;
export const SHORTCUTS_KEY = 'symplax:agent:shortcuts';

/** Chats from before they were kept on the server, still in this browser. */
export function loadChats(ws: string): { chats: Chat[]; activeId: string | null } {
  const saved = read<{ chats: Chat[]; activeId: string | null } | null>(chatsKey(ws), null);
  if (saved?.chats) return saved;
  // The first version kept one conversation per workspace; it becomes the first chat.
  const v1 = read<{ messages: Msg[]; pending: PendingCall[] } | null>(`symplax:agent:v1:${ws}`, null);
  if (v1?.messages?.length) {
    const first = v1.messages.find((m) => m.role === 'user');
    const text = typeof first?.content === 'string' ? first.content : '';
    const chat = { ...newChat(), title: titleFrom(text), messages: v1.messages, pending: v1.pending ?? [] };
    return { chats: [chat], activeId: chat.id };
  }
  return { chats: [], activeId: null };
}

export const loadNotes = (ws: string) => read<string[]>(notesKey(ws), []);
export const saveNotes = (ws: string, notes: string[]) => write(notesKey(ws), notes);
export const loadShortcuts = () => read<Shortcut[]>(SHORTCUTS_KEY, []);
export const saveShortcuts = (s: Shortcut[]) => write(SHORTCUTS_KEY, s);
export const newShortcut = (name: string, prompt: string): Shortcut => ({ id: uid(), name, prompt });

// ── turns ────────────────────────────────────────────────────────────────────

export interface Step {
  id: string;
  name: string;
  input: Record<string, any>;
  state: StepState;
  result?: string;
}

export interface UserTurn { kind: 'user'; index: number; text: string }
export interface AgentTurn { kind: 'agent'; index: number; text: string; steps: Step[] }
export type Turn = UserTurn | AgentTurn;

const textOf = (content: Msg['content']) =>
  typeof content === 'string' ? content : content.filter((b) => b.type === 'text').map((b) => b.text).join('\n\n');

/**
 * Group the conversation the way people read it: what they asked, then everything
 * the agent did and said until they spoke again, however many API turns that took.
 */
export function toTurns(messages: Msg[], pending: PendingCall[]): Turn[] {
  const turns: Turn[] = [];
  let agent: AgentTurn | null = null;
  const waiting = new Set(pending.map((p) => p.id));
  for (const m of messages) {
    if (m.role === 'user') {
      const blocks = typeof m.content === 'string' ? [] : m.content;
      const results = blocks.filter((b) => b.type === 'tool_result');
      for (const r of results) {
        const step = agent?.steps.find((s) => s.id === r.tool_use_id);
        if (!step) continue;
        const text = typeof r.content === 'string' ? r.content : Array.isArray(r.content) ? r.content.map((c: any) => c.text ?? '').join('') : '';
        step.result = text;
        step.state = r.is_error ? (text.startsWith('The user declined') ? 'declined' : 'error') : text.startsWith('Not run') ? 'declined' : 'ok';
      }
      const text = textOf(m.content);
      if (text) {
        turns.push({ kind: 'user', index: turns.length, text: stripContext(text) });
        agent = null;
      }
      continue;
    }
    if (!agent) { agent = { kind: 'agent', index: turns.length, text: '', steps: [] }; turns.push(agent); }
    const blocks = typeof m.content === 'string' ? [{ type: 'text', text: m.content }] : m.content;
    for (const b of blocks) {
      if (b.type === 'text' && b.text) agent.text = agent.text ? `${agent.text}\n\n${b.text}` : b.text;
      if (b.type === 'tool_use') agent.steps.push({ id: b.id, name: b.name, input: b.input ?? {}, state: waiting.has(b.id) ? 'waiting' : 'running' });
    }
  }
  return turns;
}

/** What the composer appends for the model (attachments, mentions) is not shown back in the bubble. */
export const CONTEXT_MARK = '\n\n<<symplax-context>>\n';
export const stripContext = (text: string) => text.split(CONTEXT_MARK)[0];

// ── steps and artifacts ──────────────────────────────────────────────────────

export const STEP_TITLES: Record<string, string> = {
  list_apps: 'Listed apps', get_app: 'Looked at app', deploy_app: 'Deployed', wait_for_deploy: 'Followed deploy', get_logs: 'Read logs',
  restart_app: 'Restarted', rollback_app: 'Rolled back', create_app: 'Created app', list_env: 'Read variables', set_env: 'Set variables',
  unset_env: 'Removed variables', list_databases: 'Listed databases', create_database: 'Created database', link_database: 'Linked database',
  list_cron_jobs: 'Read cron jobs', add_cron_job: 'Added cron job', set_cron_job_paused: 'Paused or resumed cron job', domain_status: 'Checked domain',
  set_domain: 'Set domain', list_servers: 'Listed servers', get_server: 'Looked at server', read_docs: 'Read the docs', clean_server: 'Cleaned up server', whoami: 'Checked access',
};

/** "shop", "my-api"... the thing a step was about, for the trace. */
export const stepTarget = (s: Step) => s.input.app ?? s.input.server ?? s.input.database ?? s.input.name ?? s.input.domain ?? s.input.page ?? '';

export type Artifact =
  | { id: string; kind: 'logs'; title: string; subtitle: string; lines: string[] }
  | { id: string; kind: 'table'; title: string; subtitle: string; rows: Record<string, unknown>[] }
  | { id: string; kind: 'details'; title: string; subtitle: string; data: Record<string, unknown> };

const parse = (text?: string): any => { try { return text ? JSON.parse(text) : null; } catch { return null; } };

/**
 * The tool results worth opening beside the chat: anything long or tabular that
 * would otherwise be pasted into the answer as a wall of text.
 */
export function artifactFor(step: Step): Artifact | null {
  if (step.state !== 'ok') return null;
  const d = parse(step.result);
  if (!d) return null;
  const target = String(stepTarget(step) || d.app || d.name || '');
  const id = step.id;
  switch (step.name) {
    case 'get_logs':
      return Array.isArray(d.lines) ? { id, kind: 'logs', title: `Logs · ${d.app ?? target}`, subtitle: `${d.lines.length} lines`, lines: d.lines } : null;
    case 'deploy_app': case 'wait_for_deploy': case 'rollback_app':
      return Array.isArray(d.logTail) && d.logTail.length ? { id, kind: 'logs', title: `${step.name === 'rollback_app' ? 'Rollback' : 'Deploy'} · ${d.app ?? target}`, subtitle: `${d.status ?? ''} · last ${d.logTail.length} lines`.replace(/^ · /, ''), lines: d.logTail } : null;
    case 'list_env':
      return d.envVars ? { id, kind: 'table', title: `Variables · ${d.app ?? target}`, subtitle: `${Object.keys(d.envVars).length} variables`, rows: Object.entries(d.envVars).map(([name, value]) => ({ name, value })) } : null;
    case 'list_cron_jobs':
      return Array.isArray(d.jobs) && d.jobs.length ? { id, kind: 'table', title: `Cron jobs · ${d.app ?? target}`, subtitle: `${d.jobs.length} jobs`, rows: d.jobs.map((j: any) => ({ name: j.name, schedule: j.schedule, status: j.status, last_run: j.lastRunStatus ?? 'never', command: j.command })) } : null;
    case 'list_apps': case 'list_databases': case 'list_servers':
      return Array.isArray(d) && d.length ? { id, kind: 'table', title: step.name === 'list_apps' ? 'Apps' : step.name === 'list_databases' ? 'Databases' : 'Servers', subtitle: `${d.length} total`, rows: d } : null;
    case 'get_server': case 'get_app': case 'domain_status':
      return typeof d === 'object' && !Array.isArray(d) ? { id, kind: 'details', title: `${step.name === 'get_server' ? 'Server' : step.name === 'get_app' ? 'App' : 'Domain'} · ${d.name ?? d.app ?? target}`, subtitle: step.name === 'get_server' ? (d.status ?? '') : step.name === 'domain_status' ? (d.httpsWorking ? 'HTTPS working' : 'No HTTPS yet') : (d.status ?? ''), data: d } : null;
    default:
      return null;
  }
}

// ── greetings ────────────────────────────────────────────────────────────────

const GREETINGS = [
  'What are we shipping today?',
  'Your servers are listening.',
  'What should we deploy?',
  'Something broken? Let\'s find out why.',
  'All systems standing by.',
  'Ready when you are, {name}.',
  'What can I set up for you?',
  'Ask me anything about your apps.',
];
export const greeting = (name: string) => GREETINGS[Math.floor(Math.random() * GREETINGS.length)].replace('{name}', name);
