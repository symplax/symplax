import { isSelfHosted } from './instance';

/**
 * The address a link in an email should open the dashboard at. Hosted, that is Symplax's own site. A self-hosted
 * install's dashboard lives on its own address (FRONTEND_URL, written by the installer), so a link to symplax.com
 * would send its admin to a site that has never heard of their apps.
 */
export function dashboardLink(path = '/dashboard', env: NodeJS.ProcessEnv = process.env): string {
  const own = isSelfHosted(env) ? (env.FRONTEND_URL || '').trim().replace(/\/+$/, '') : '';
  return `${own || 'https://symplax.com'}${path}`;
}
