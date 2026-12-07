import { Api, CliError } from '../api.js';
import { findApp, type App } from '../resolve.js';
import { c, json, jsonMode, link, print, spinner, success } from '../output.js';

interface DomainStatus {
  domain: string | null; subdomain: string | null; serverIp: string | null; isCustom: boolean;
  resolvedTo: string[]; pointsHere: boolean; httpsWorking: boolean;
  /** www.example.com for example.com (or the reverse): it redirects to the domain. */
  alias?: { name: string; resolvedTo: string[]; pointsHere: boolean; httpsWorking: boolean; needsAgentUpdate: boolean } | null;
}

const HOST = /^(?=.{1,253}$)([a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?\.)+[a-zA-Z]{2,}$/;

/**
 * The DNS record to create, by its full name. Providers differ on whether they want
 * "www", "@" or the whole name, and the full name with the rule is never wrong.
 */
function printStatus(app: App, s: DomainStatus) {
  if (!s.domain) return print(c.dim(`${app.name} has no domain yet. Add one: symplax domain set ${app.name} example.com`));
  print(`${c.bold(s.domain)}  ${s.httpsWorking ? c.green('● HTTPS working') : s.pointsHere || !s.isCustom ? c.yellow('● waiting for its certificate') : c.red('● not pointing at your server yet')}`);
  if (s.subdomain && s.subdomain !== s.domain) print(c.dim(`also at ${s.subdomain}`));
  if (s.isCustom && s.serverIp && !s.pointsHere) {
    print('');
    print(`Create this record where you manage ${s.domain}'s DNS:`);
    print(`  ${c.bold('A')}  ${s.domain}  ${c.dim('→')}  ${c.bold(s.serverIp)}`);
    print(c.dim(`  It points at ${s.resolvedTo.length ? s.resolvedTo.join(', ') : 'nothing'} today. Turn off any proxy (an orange cloud on Cloudflare) until HTTPS works.`));
  } else if (s.httpsWorking) {
    print(link(`https://${s.domain}`));
  }
  const a = s.alias;
  if (a && s.serverIp) {
    print('');
    if (a.needsAgentUpdate) print(c.yellow(`${a.name} will redirect here once this server's agent is updated.`));
    else if (a.pointsHere) print(`${c.bold(a.name)}  ${a.httpsWorking ? c.green(`● redirects to ${s.domain}`) : c.yellow('● waiting for its certificate')}`);
    else {
      print(`${c.bold(a.name)}  ${c.yellow('● optional, not set up')}`);
      print(`  ${c.bold('A')}  ${a.name}  ${c.dim('→')}  ${c.bold(s.serverIp)}`);
      print(c.dim(`  Add it so ${a.name} redirects to ${s.domain}. ${s.domain} works without it.`));
    }
  }
}

export async function domainStatus(query: string | undefined, opts: { apiUrl?: string }) {
  const api = new Api(opts);
  const app = await findApp(api, query, 'domain');
  const spin = spinner(`Checking ${app.name}'s domain`);
  let s: DomainStatus;
  try { s = await api.get<DomainStatus>(`/deployments/${app.id}/domain-status`); } finally { spin.stop(); }
  if (jsonMode) return json({ app: app.name, ...s });
  printStatus(app, s);
}

export async function setDomain(query: string, domain: string, opts: { apiUrl?: string }) {
  const host = domain.trim().toLowerCase().replace(/^https?:\/\//, '').replace(/\/.*$/, '');
  if (!HOST.test(host)) throw new CliError(`"${domain}" is not a domain name. Use something like example.com or app.example.com.`, 2);
  const api = new Api(opts);
  const app = await findApp(api, query, 'domain set');
  await api.patch(`/deployments/${app.id}`, { domain: host });
  const s = await api.get<DomainStatus>(`/deployments/${app.id}/domain-status`);
  if (jsonMode) return json({ app: app.name, ...s });
  success(`${c.bold(host)} is now ${app.name}'s domain. HTTPS is set up for you once DNS points here.`);
  print('');
  printStatus(app, s);
}
