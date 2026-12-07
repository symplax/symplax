/**
 * The GitHub App this install signs in with and reads repositories through.
 *
 * Hosted, and any install that sets them: GITHUB_APP_ID, GITHUB_APP_PRIVATE_KEY,
 * GITHUB_APP_SLUG, GITHUB_CLIENT_ID, GITHUB_CLIENT_SECRET in the environment.
 *
 * Otherwise, a self-hosted install makes its own app from the dashboard: the
 * admin is sent to GitHub with a manifest describing the app Symplax needs,
 * GitHub creates it and hands back its id, key and OAuth credentials once, and
 * they are kept here, encrypted, in instance_settings. Read once at start-up
 * and again after a save, so every caller reads them synchronously.
 */
import { prisma } from './prisma';
import { encrypt, decrypt } from '../services/encryption.service';

export type GitHubConfig = {
  appId?: string;
  privateKey?: string;
  slug?: string;
  clientId?: string;
  clientSecret?: string;
};

const KEY = 'github_app';
let stored: GitHubConfig = {};

function fromEnv(env: NodeJS.ProcessEnv = process.env): GitHubConfig {
  return {
    appId: env.GITHUB_APP_ID || undefined,
    // A PEM in an env var has its newlines escaped.
    privateKey: env.GITHUB_APP_PRIVATE_KEY ? env.GITHUB_APP_PRIVATE_KEY.replace(/\\n/g, '\n') : undefined,
    slug: env.GITHUB_APP_SLUG || undefined,
    clientId: env.GITHUB_CLIENT_ID || undefined,
    clientSecret: env.GITHUB_CLIENT_SECRET || undefined,
  };
}

/** The environment wins, setting by setting, over what was saved from the dashboard. */
export function githubConfig(): GitHubConfig {
  const env = fromEnv();
  return {
    appId: env.appId ?? stored.appId,
    privateKey: env.privateKey ?? stored.privateKey,
    slug: env.slug ?? stored.slug,
    clientId: env.clientId ?? stored.clientId,
    clientSecret: env.clientSecret ?? stored.clientSecret,
  };
}

export function githubSource(): 'env' | 'dashboard' | null {
  if (fromEnv().appId) return 'env';
  if (stored.appId) return 'dashboard';
  return null;
}

export function githubConfigured(): boolean {
  const c = githubConfig();
  return !!(c.appId && c.privateKey && c.slug && c.clientId && c.clientSecret);
}

export async function loadGithubConfig(): Promise<void> {
  try {
    const row = await (prisma as any).instanceSetting.findUnique({ where: { key: KEY } });
    stored = row ? JSON.parse(decrypt(row.value)) : {};
  } catch (e) {
    console.error('[GitHub] could not read the saved GitHub App:', (e as Error).message);
    stored = {};
  }
}

export async function saveGithubConfig(c: GitHubConfig): Promise<void> {
  const value = encrypt(JSON.stringify(c));
  await (prisma as any).instanceSetting.upsert({ where: { key: KEY }, create: { key: KEY, value }, update: { value } });
  stored = c;
}
