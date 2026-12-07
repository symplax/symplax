import { readFileSync } from 'node:fs';
import { Api, CliError } from '../api.js';
import { findApp } from '../resolve.js';
import { c, json, jsonMode, print, success, table } from '../output.js';

const NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;
const MASK = '•'.repeat(8);

/**
 * A .env file, the way dotenv reads one: KEY=value, `export` allowed, # comments,
 * single quotes literal, double quotes with \n escapes. Good enough for every .env
 * a framework writes; anything stranger is refused by line number, not guessed at.
 */
export function parseDotenv(text: string, source: string): Record<string, string> {
  const vars: Record<string, string> = {};
  text.split(/\r?\n/).forEach((raw, i) => {
    const line = raw.trim();
    if (!line || line.startsWith('#')) return;
    const m = line.replace(/^export\s+/, '').match(/^([^=\s]+)\s*=\s*(.*)$/);
    if (!m || !NAME.test(m[1])) throw new CliError(`${source}, line ${i + 1}: expected KEY=value.`, 2);
    let value = m[2];
    const q = value[0];
    if ((q === '"' || q === "'") && value.lastIndexOf(q) > 0) {
      value = value.slice(1, value.lastIndexOf(q));
      if (q === '"') value = value.replace(/\\n/g, '\n').replace(/\\"/g, '"');
    } else {
      value = value.replace(/\s+#.*$/, '');
    }
    vars[m[1]] = value;
  });
  return vars;
}

/** KEY=value pairs from the command line. */
export function parsePairs(pairs: string[]): Record<string, string> {
  const vars: Record<string, string> = {};
  for (const p of pairs) {
    const eq = p.indexOf('=');
    const key = eq > 0 ? p.slice(0, eq) : '';
    if (!NAME.test(key)) throw new CliError(`"${p}" is not KEY=value.`, 2);
    vars[key] = p.slice(eq + 1);
  }
  return vars;
}

export function readEnvFile(path: string): Record<string, string> {
  let text: string;
  try { text = readFileSync(path, 'utf8'); } catch { throw new CliError(`Could not read ${path}.`, 2); }
  return parseDotenv(text, path);
}

type EnvResponse = { envVars: Record<string, string>; masked: boolean };

const applyHint = (app: string) => `Redeploy to apply: \`symplax deploy ${app}\``;

export async function listEnv(query: string | undefined, opts: { apiUrl?: string }) {
  const api = new Api(opts);
  const app = await findApp(api, query, 'env');
  const { envVars, masked } = await api.get<EnvResponse>(`/deployments/${app.id}/env-vars`);
  if (jsonMode) return json({ app: app.name, masked, envVars });
  const keys = Object.keys(envVars).sort();
  if (keys.length === 0) return print(c.dim(`${app.name} has no environment variables.`));
  table(['NAME', 'VALUE'], keys.map((k) => [c.bold(k), envVars[k] === MASK ? c.dim('hidden') : envVars[k]]));
  if (masked) print(c.dim('\nValues are hidden: this key has no secrets:read scope.'));
}

/**
 * Change some variables and keep the rest. The API takes the whole map, and a hidden
 * value sent back as it came means "leave it", so a key that cannot read secrets can
 * still set one without wiping the others.
 */
async function change(api: Api, appId: string, edit: (vars: Record<string, string>) => void) {
  const { envVars } = await api.get<EnvResponse>(`/deployments/${appId}/env-vars`);
  const next = { ...envVars };
  edit(next);
  const same = Object.keys(next).length === Object.keys(envVars).length && Object.keys(next).every((k) => next[k] === envVars[k]);
  if (!same) await api.patch(`/deployments/${appId}`, { envVars: next });
  return { before: envVars, after: next };
}

export async function setEnv(query: string, pairs: string[], opts: { apiUrl?: string }) {
  const vars = parsePairs(pairs);
  if (Object.keys(vars).length === 0) throw new CliError('Give at least one KEY=value.', 2);
  await writeVars(query, vars, opts);
}

export async function importEnv(query: string, file: string | undefined, opts: { apiUrl?: string }) {
  const path = file ?? '.env';
  const vars = readEnvFile(path);
  if (Object.keys(vars).length === 0) throw new CliError(`${path} has no variables in it.`, 2);
  await writeVars(query, vars, opts);
}

async function writeVars(query: string, vars: Record<string, string>, opts: { apiUrl?: string }) {
  const api = new Api(opts);
  const app = await findApp(api, query, 'env set');
  const { before } = await change(api, app.id, (v) => Object.assign(v, vars));
  const added = Object.keys(vars).filter((k) => !(k in before));
  const updated = Object.keys(vars).filter((k) => k in before);
  if (jsonMode) return json({ app: app.name, added, updated });
  const parts = [added.length && `added ${added.join(', ')}`, updated.length && `updated ${updated.join(', ')}`].filter(Boolean);
  success(`${c.bold(app.name)}: ${parts.join('; ')}. ${applyHint(app.name)}`);
}

export async function unsetEnv(query: string, keys: string[], opts: { apiUrl?: string }) {
  if (keys.length === 0) throw new CliError('Name at least one variable to remove.', 2);
  const api = new Api(opts);
  const app = await findApp(api, query, 'env unset');
  const { before } = await change(api, app.id, (v) => { for (const k of keys) delete v[k]; });
  const removed = keys.filter((k) => k in before);
  const missing = keys.filter((k) => !(k in before));
  if (jsonMode) return json({ app: app.name, removed, missing });
  if (removed.length === 0) return print(c.dim(`${app.name} has none of those variables. Nothing changed.`));
  success(`${c.bold(app.name)}: removed ${removed.join(', ')}${missing.length ? c.dim(` (not set: ${missing.join(', ')})`) : ''}. ${applyHint(app.name)}`);
}
