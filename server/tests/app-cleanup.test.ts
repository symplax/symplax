/**
 * What deleting an app looks after, and where an alert email sends you, on hosted and on a self-hosted install.
 *
 *     npx tsx tests/app-cleanup.test.ts
 */
import { mergeLinkedDatabases, cleansAwsRegistry } from '../src/lib/app-cleanup';
import { dashboardLink } from '../src/lib/site-url';
import { getAppDownTemplate, getAppRecoveredTemplate, getCertificateStuckTemplate } from '../src/templates/email-templates';

let passed = 0;
const failures: string[] = [];
function check(name: string, ok: boolean, detail = '') {
  if (ok) { passed++; console.log(`ok    ${name}`); }
  else { failures.push(name); console.log(`FAIL  ${name}${detail ? `\n        ${detail}` : ''}`); }
}

// ---- the databases an app is tied to ----
const link = { id: 'db-linked', name: 'main' };
const own = { id: 'db-own', name: 'ghost' };
check('a marketplace app, which has no link row, still finds its own database',
  mergeLinkedDatabases([] as typeof own[], [own]).map((d) => d.id).join() === 'db-own');
check('a database that is both linked and recorded as its own is listed once',
  mergeLinkedDatabases([link, own], [own]).map((d) => d.id).join() === 'db-linked,db-own');
check('nothing linked and nothing recorded is an empty list, not a crash',
  mergeLinkedDatabases([], [null]).length === 0 && mergeLinkedDatabases([undefined, null]).length === 0);
check('order is kept: link rows first, then the recorded one',
  mergeLinkedDatabases([link], [own]).map((d) => d.id).join() === 'db-linked,db-own');

// ---- AWS ----
check('hosted cleans its AWS image repository', cleansAwsRegistry({} as NodeJS.ProcessEnv));
check('self-hosted never calls AWS on app delete', !cleansAwsRegistry({ SYMPLAX_MODE: 'selfhosted' } as NodeJS.ProcessEnv));

// ---- links in emails ----
const hosted = {} as NodeJS.ProcessEnv;
const self = { SYMPLAX_MODE: 'selfhosted', FRONTEND_URL: 'https://symplax.203-0-113-9.sslip.io/' } as NodeJS.ProcessEnv;
check('hosted links stay on symplax.com', dashboardLink('/dashboard/apps', hosted) === 'https://symplax.com/dashboard/apps');
check('hosted ignores a stray FRONTEND_URL', dashboardLink('/dashboard/apps', { FRONTEND_URL: 'https://example.test' } as any) === 'https://symplax.com/dashboard/apps');
check('self-hosted links go to the install itself, without a doubled slash',
  dashboardLink('/dashboard/apps', self) === 'https://symplax.203-0-113-9.sslip.io/dashboard/apps', dashboardLink('/dashboard/apps', self));
check('a self-hosted install with no FRONTEND_URL falls back rather than printing a broken link',
  dashboardLink('/dashboard/apps', { SYMPLAX_MODE: 'selfhosted' } as any) === 'https://symplax.com/dashboard/apps');

const body = (t: unknown) => JSON.stringify(t);
const saved = { mode: process.env.SYMPLAX_MODE, url: process.env.FRONTEND_URL };
process.env.SYMPLAX_MODE = 'selfhosted';
process.env.FRONTEND_URL = 'https://symplax.203-0-113-9.sslip.io';
const down = body(getAppDownTemplate('Ada', 'shop', 'https://shop.example.com', 'HTTP_502'));
const back = body(getAppRecoveredTemplate('Ada', 'shop', 'https://shop.example.com', null));
const stuck = body(getCertificateStuckTemplate('Ada', 'shop', 'shop.example.com', null));
check('the app-down email opens this install, not symplax.com', down.includes('symplax.203-0-113-9.sslip.io/dashboard/apps') && !down.includes('https://symplax.com/dashboard'));
check('the recovered email opens this install', back.includes('symplax.203-0-113-9.sslip.io/dashboard/apps') && !back.includes('https://symplax.com/dashboard'));
check('the no-HTTPS email opens this install', stuck.includes('symplax.203-0-113-9.sslip.io/dashboard/apps') && !stuck.includes('https://symplax.com/dashboard'));
delete process.env.SYMPLAX_MODE; delete process.env.FRONTEND_URL;
check('on hosted the same emails still open symplax.com',
  body(getAppDownTemplate('Ada', 'shop', 'https://shop.example.com', 'HTTP_502')).includes('https://symplax.com/dashboard/apps'));
if (saved.mode) process.env.SYMPLAX_MODE = saved.mode;
if (saved.url) process.env.FRONTEND_URL = saved.url;

console.log(`\n${passed} passed, ${failures.length} failed`);
process.exit(failures.length ? 1 : 0);
