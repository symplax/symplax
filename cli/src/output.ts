import pc from 'picocolors';

/**
 * Everything the CLI prints goes through here, so --json, NO_COLOR and piping behave
 * the same in every command. Human text goes to stdout, progress and errors to stderr,
 * so `symplax apps --json | jq` only ever sees JSON.
 */

export let jsonMode = false;
export function setJsonMode(on: boolean) { jsonMode = on; }

const interactive = () => Boolean(process.stderr.isTTY) && !jsonMode;

export const c = pc;

export function print(line = '') { if (!jsonMode) process.stdout.write(line + '\n'); }
export function info(line: string) { if (!jsonMode) process.stderr.write(line + '\n'); }
export function json(value: unknown) { process.stdout.write(JSON.stringify(value, null, 2) + '\n'); }

export function success(line: string) { print(`${pc.green('✓')} ${line}`); }
export function warn(line: string) { info(`${pc.yellow('!')} ${line}`); }
export function fail(line: string) {
  if (jsonMode) process.stdout.write(JSON.stringify({ error: line }) + '\n');
  else process.stderr.write(`${pc.red('✗')} ${line}\n`);
}

/** A table that lines up, with no borders, like `gh` and `docker ps`. */
export function table(headers: string[], rows: string[][]) {
  if (rows.length === 0) return;
  // eslint-disable-next-line no-control-regex
  const visible = (s: string) => s.replace(/\x1b\[[0-9;]*m/g, '').length;
  const widths = headers.map((h, i) => Math.max(h.length, ...rows.map((r) => visible(r[i] ?? ''))));
  const line = (cells: string[]) => cells.map((cell, i) => (i === cells.length - 1 ? cell : cell + ' '.repeat(widths[i] - visible(cell)))).join('   ');
  print(pc.dim(line(headers)));
  for (const r of rows) print(line(r));
}

export function statusColor(status: string): string {
  const s = status.toLowerCase();
  if (['deployed', 'running', 'online', 'active', 'success'].includes(s)) return pc.green(status);
  if (['failed', 'error', 'offline', 'stopped', 'crashed'].includes(s)) return pc.red(status);
  return pc.yellow(status);
}

/** A spinner on a terminal, a single line otherwise, nothing at all in --json. */
export function spinner(text: string, suffix?: () => string) {
  const frames = ['⠋', '⠙', '⠹', '⠸', '⠼', '⠴', '⠦', '⠧', '⠇', '⠏'];
  let i = 0;
  let current = text;
  let timer: NodeJS.Timeout | null = null;
  const draw = () => process.stderr.write(`\r\x1b[2K${pc.cyan(frames[i++ % frames.length])} ${current}${suffix ? pc.dim(`  ${suffix()}`) : ''}`);
  if (interactive()) { draw(); timer = setInterval(draw, 80); }
  else info(text);
  const clear = () => { if (timer) { clearInterval(timer); timer = null; process.stderr.write('\r\x1b[2K'); } };
  return {
    update(next: string) { if (next === current) return; current = next; if (!interactive()) info(next); },
    /** Print a line above the spinner without breaking it. */
    log(line: string) { if (jsonMode) return; if (timer) process.stderr.write('\r\x1b[2K'); process.stdout.write(line + '\n'); if (timer) draw(); },
    stop() { clear(); },
  };
}

// ── small touches ────────────────────────────────────────────────────────────

/** The Symplax mark: a green hexagon, like the logo. */
export const brand = () => `${pc.green('⬢')} ${pc.bold('symplax')}`;

/** A colored status dot, so a list reads at a glance. */
export function dot(status: string): string {
  const s = status.toLowerCase();
  if (['deployed', 'running', 'online', 'active', 'success'].includes(s)) return pc.green('●');
  if (['failed', 'error', 'offline', 'stopped', 'crashed'].includes(s)) return pc.red('●');
  return pc.yellow('●');
}

/**
 * A clickable link where the terminal supports it (iTerm, VS Code, Warp, Windows
 * Terminal, recent GNOME); the plain URL everywhere else, and always when piped.
 */
export function link(url: string, text = url): string {
  const knownTerminal = /iTerm|vscode|WarpTerminal|WezTerm|ghostty/i.test(`${process.env.TERM_PROGRAM ?? ''} ${process.env.TERMINAL_EMULATOR ?? ''}`)
    || Boolean(process.env.WT_SESSION || process.env.VTE_VERSION);
  const supported = Boolean(process.stdout.isTTY) && !process.env.NO_COLOR && !process.env.CI && knownTerminal;
  return supported ? `\x1b]8;;${url}\x07${pc.cyan(text)}\x1b]8;;\x07` : pc.cyan(text);
}

export function elapsed(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  return s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${String(s % 60).padStart(2, '0')}s`;
}

/** A rounded box around a few lines, for the moments worth marking. */
export function box(lines: string[], color: (s: string) => string = pc.green) {
  if (jsonMode) return;
  // eslint-disable-next-line no-control-regex
  const visible = (s: string) => s.replace(/\x1b\]8;;[^\x07]*\x07/g, '').replace(/\x1b\[[0-9;]*m/g, '').length;
  const width = Math.max(...lines.map(visible));
  print(color(`╭${'─'.repeat(width + 4)}╮`));
  for (const l of lines) print(`${color('│')}  ${l}${' '.repeat(width - visible(l))}  ${color('│')}`);
  print(color(`╰${'─'.repeat(width + 4)}╯`));
}
