import { emitKeypressEvents } from 'node:readline';
import pc from 'picocolors';
import { CliError } from './api.js';

/**
 * An arrow-key picker, with type-to-filter. No dependency: raw mode and a redraw.
 *
 * Only ever used on a terminal. Scripts and CI never see it; without a terminal the
 * caller asks for the name instead, so nothing waits forever on input that is not coming.
 */
export const canPrompt = () => Boolean(process.stdin.isTTY && process.stderr.isTTY);

export function select<T>(question: string, items: T[], label: (item: T) => string, hint?: (item: T) => string): Promise<T> {
  if (items.length === 0) return Promise.reject(new CliError('There is nothing to choose from.', 1));
  return new Promise((resolve, reject) => {
    const out = process.stderr;
    let filter = '';
    let index = 0;
    let drawn = 0;
    const visible = () => items.filter((i) => label(i).toLowerCase().includes(filter.toLowerCase()));
    const MAX = 8;

    const draw = () => {
      if (drawn) out.write(`\x1b[${drawn}A\x1b[0J`);
      const list = visible();
      index = Math.min(index, Math.max(0, list.length - 1));
      const start = Math.max(0, Math.min(index - Math.floor(MAX / 2), list.length - MAX));
      const lines = [`${pc.green('?')} ${pc.bold(question)} ${filter ? pc.cyan(filter) : pc.dim('type to filter, ↑↓ to move, enter to pick')}`];
      list.slice(start, start + MAX).forEach((item, n) => {
        const on = start + n === index;
        lines.push(`${on ? pc.green('❯') : ' '} ${on ? pc.bold(label(item)) : label(item)}${hint ? `  ${pc.dim(hint(item))}` : ''}`);
      });
      if (list.length === 0) lines.push(pc.dim('  nothing matches'));
      out.write(lines.join('\n') + '\n');
      drawn = lines.length;
    };

    const finish = (err: Error | null, item?: T) => {
      process.stdin.removeListener('keypress', onKey);
      process.stdin.setRawMode(false);
      process.stdin.pause();
      out.write(`\x1b[${drawn}A\x1b[0J`);
      out.write('\x1b[?25h');
      if (err) return reject(err);
      out.write(`${pc.green('?')} ${pc.bold(question)} ${pc.cyan(label(item as T))}\n`);
      resolve(item as T);
    };

    const onKey = (str: string | undefined, key: { name?: string; ctrl?: boolean }) => {
      const list = visible();
      if (key.ctrl && key.name === 'c') return finish(new CliError('Cancelled.', 130));
      if (key.name === 'escape') return finish(new CliError('Cancelled.', 130));
      if (key.name === 'return') return list.length ? finish(null, list[index]) : undefined;
      if (key.name === 'up' || (key.ctrl && key.name === 'p')) index = (index - 1 + list.length) % Math.max(list.length, 1);
      else if (key.name === 'down' || (key.ctrl && key.name === 'n')) index = (index + 1) % Math.max(list.length, 1);
      else if (key.name === 'backspace') { filter = filter.slice(0, -1); index = 0; }
      else if (str && str.length === 1 && str >= ' ' && !key.ctrl) { filter += str; index = 0; }
      draw();
    };

    emitKeypressEvents(process.stdin);
    process.stdin.setRawMode(true);
    process.stdin.resume();
    out.write('\x1b[?25l');
    process.stdin.on('keypress', onKey);
    draw();
  });
}
