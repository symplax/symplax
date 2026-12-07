import { mkdirSync, readFileSync, writeFileSync, rmSync, chmodSync, existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

/**
 * Where the CLI keeps its login, and which key and API it uses.
 *
 * SYMPLAX_API_KEY wins over a saved login, so CI and AI assistants never need
 * `symplax login`. The file is readable by its owner only, like ~/.ssh keys.
 */

export const DEFAULT_API_URL = 'https://api.symplax.com/api';
export const DASHBOARD_URL = 'https://symplax.com';

interface SavedConfig { apiKey?: string; apiUrl?: string }

export function configDir(): string {
  const base = process.env.XDG_CONFIG_HOME || join(homedir(), '.config');
  return join(base, 'symplax');
}
export const configPath = () => join(configDir(), 'config.json');

function read(): SavedConfig {
  try {
    return JSON.parse(readFileSync(configPath(), 'utf8')) as SavedConfig;
  } catch {
    return {};
  }
}

export function saveLogin(apiKey: string, apiUrl?: string): void {
  mkdirSync(configDir(), { recursive: true, mode: 0o700 });
  const next: SavedConfig = { ...read(), apiKey, ...(apiUrl ? { apiUrl } : {}) };
  writeFileSync(configPath(), JSON.stringify(next, null, 2) + '\n', { mode: 0o600 });
  chmodSync(configPath(), 0o600); // writeFileSync's mode only applies to a new file
}

export function clearLogin(): boolean {
  if (!existsSync(configPath())) return false;
  rmSync(configPath());
  return true;
}

export type KeySource = 'env' | 'config' | null;

export function resolveCredentials(flags: { apiUrl?: string } = {}): { apiKey: string | null; source: KeySource; apiUrl: string } {
  const saved = read();
  const envKey = process.env.SYMPLAX_API_KEY?.trim();
  const apiUrl = (flags.apiUrl || process.env.SYMPLAX_API_URL || saved.apiUrl || DEFAULT_API_URL).replace(/\/+$/, '');
  if (envKey) return { apiKey: envKey, source: 'env', apiUrl };
  if (saved.apiKey) return { apiKey: saved.apiKey, source: 'config', apiUrl };
  return { apiKey: null, source: null, apiUrl };
}
