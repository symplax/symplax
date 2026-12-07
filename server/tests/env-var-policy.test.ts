/**
 * Who reads an environment variable's value.
 *
 * Owners and admins read them all, as they always have. A developer sees the names
 * with every value masked and reads one at a time through a route that is recorded.
 * A viewer reads nothing. The placeholder matters as much as the masking: a
 * developer's Environment tab loads every value masked and saves the whole map, so
 * a value that is exactly the placeholder has to mean "leave it as it is", or saving
 * would write eight bullets over every secret they never touched.
 *
 * The routes themselves were run against a throwaway database across every role; these
 * hold what a refactor could quietly undo.
 *
 *     npx tsx tests/env-var-policy.test.ts
 */
import { readFileSync } from 'fs';
import { join } from 'path';
import { ENV_MASK, resolveSubmittedEnvVars } from '../src/lib/env-mask';
import { maskEnvVars } from '../src/services/encryption.service';

let passed = 0;
const failures: string[] = [];
function check(name: string, condition: boolean, detail = '') {
  if (condition) { passed++; console.log(`ok    ${name}`); }
  else { failures.push(name); console.log(`FAIL  ${name}${detail ? `\n        ${detail}` : ''}`); }
}
const read = (rel: string) => readFileSync(join(__dirname, rel), 'utf8');
const code = (src: string) => src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');

// ── The placeholder ───────────────────────────────────────────────────────
check('the placeholder is eight bullets', ENV_MASK === '\u2022'.repeat(8) && ENV_MASK.length === 8);
check('maskEnvVars uses the same placeholder the merge understands', Object.values(maskEnvVars({ A: 'x', B: 'y' })).every((v) => v === ENV_MASK));
const sameConstant = /ENV_MASK = '(\\u2022|\u2022)'\.repeat\(8\)/;
check('the frontend holds the same constant', sameConstant.test(read('../../src/lib/env-mask.ts')) && sameConstant.test(read('../src/lib/env-mask.ts')));

// ── The merge ─────────────────────────────────────────────────────────────
const stored = { STRIPE_KEY: 'enc:aaa', DATABASE_URL: 'enc:bbb' };
let r = resolveSubmittedEnvVars({ STRIPE_KEY: ENV_MASK, DATABASE_URL: ENV_MASK }, stored);
check('every value masked: all kept, byte for byte, still encrypted', r.ok && r.vars.STRIPE_KEY === 'enc:aaa' && r.vars.DATABASE_URL === 'enc:bbb');
r = resolveSubmittedEnvVars({ STRIPE_KEY: 'new-value', DATABASE_URL: ENV_MASK }, stored);
check('a value that was typed replaces the stored one, without reading it', r.ok && r.vars.STRIPE_KEY === 'new-value' && r.vars.DATABASE_URL === 'enc:bbb');
r = resolveSubmittedEnvVars({ STRIPE_KEY: ENV_MASK, ADDED: 'hello' }, stored);
check('a new variable is added and a key left out is removed', r.ok && r.vars.ADDED === 'hello' && !('DATABASE_URL' in r.vars));
check('the placeholder is never stored as a value', r.ok && !Object.values(r.vars).includes(ENV_MASK));
const unknown = resolveSubmittedEnvVars({ GHOST: ENV_MASK }, stored);
check('the placeholder for a variable that is not stored is refused, naming it', !unknown.ok && (unknown as any).key === 'GHOST');
check('and so is the placeholder when nothing is stored at all', !resolveSubmittedEnvVars({ A: ENV_MASK }, null).ok && !resolveSubmittedEnvVars({ A: ENV_MASK }, undefined).ok);
check('an empty submission is an empty result, which clears the variables as before', JSON.stringify(resolveSubmittedEnvVars({}, stored)) === JSON.stringify({ ok: true, vars: {} }));
check('one bullet short, or one too many, is a real value, not the placeholder', (() => {
  const a = resolveSubmittedEnvVars({ STRIPE_KEY: ENV_MASK.slice(1) }, stored); const b = resolveSubmittedEnvVars({ STRIPE_KEY: ENV_MASK + '\u2022' }, stored);
  return a.ok && a.vars.STRIPE_KEY === ENV_MASK.slice(1) && b.ok && b.vars.STRIPE_KEY === ENV_MASK + '\u2022';
})());
check('a variable called constructor is refused when it is not stored', !resolveSubmittedEnvVars({ constructor: ENV_MASK }, {}).ok);
const proto = resolveSubmittedEnvVars(JSON.parse('{"__proto__":"v","A":"b"}'), {});
check('a variable called __proto__ is kept as an ordinary key and changes nothing else', proto.ok && Object.keys(proto.vars).sort().join() === 'A,__proto__' && ({} as any).v === undefined);

// ── The routes ────────────────────────────────────────────────────────────
const routes = code(read('../src/routes/deployment.routes.ts'));
const getStart = routes.indexOf("router.get('/:id/env-vars'");
const get = routes.slice(getStart, routes.indexOf("router.post('/:id/env-vars/reveal'"));
check('GET env-vars finds the app through the developer filter, so a viewer gets a 404', get.includes('deploymentWhereForDeveloper(req.params.id'));
check('and returns every value only to owners and admins', /if \(await mayViewSecretsOnServer\(req\.user!\.userId, deployment\.serverId\)\) \{\s*return res\.json\(\{ envVars: decryptEnvVars\(stored\), masked: false \}\);/.test(get));
check('and masks the rest, saying so', get.includes('res.json({ envVars: maskEnvVars(stored), masked: true })'));

const rev = routes.slice(routes.indexOf("router.post('/:id/env-vars/reveal'"), routes.indexOf('// Create deployment'));
check('reveal is also developer and up, so a viewer cannot use it', rev.includes('deploymentWhereForDeveloper(req.params.id'));
check('reveal is rate limited per person', rev.includes('envRevealLimiter') && /max: 30/.test(routes.slice(routes.indexOf('const envRevealLimiter'), routes.indexOf('const envRevealLimiter') + 300)));
check('reveal names one variable and refuses one that does not exist', rev.includes("hasOwnProperty.call(stored, key)") && rev.includes("'Variable not found'"));
check('the audit row is written before the value is returned', rev.indexOf('auditLog.create') > -1 && rev.indexOf('auditLog.create') < rev.indexOf('decryptEnvVars({ [key]'));
check('and a failure to write it refuses the reveal', /catch \(auditError\)[\s\S]*?status\(503\)/.test(rev));
check('the audit row names the variable and the app and never the value', /message: `Revealed \$\{key\} on "\$\{deployment\.name\}"`/.test(rev) && !/message:[^\n]*value/.test(rev));
check('and is recorded against the server, so it can be found from the team', rev.includes('serverId: deployment.serverId'));

const patchAt = routes.indexOf('const merged = resolveSubmittedEnvVars(envVars, existing.envVars)');
check('PATCH merges a submitted map against what is stored before it encrypts', patchAt > -1 && patchAt < routes.indexOf('envVars: envVarsToStore !== undefined ? encryptEnvVars(envVarsToStore)'));
check('and refuses a placeholder with nothing behind it', routes.includes('Give ${merged.key} a value, or remove it.'));

// ── The screens ───────────────────────────────────────────────────────────
const mgr = read('../../src/components/apps/EnvVarManager.tsx');
check('the editor knows a row is masked and shows the placeholder for it', mgr.includes('masked: valuesMasked && value === ENV_MASK'));
check('typing into a masked row replaces the placeholder instead of appending to it', mgr.includes("typed.split('\\u2022').join('')") && mgr.includes('masked: false'));
check('the eye reads a masked value from the server, and says it is recorded', mgr.includes('v.masked ? revealMasked(v)') && mgr.includes('The reveal is recorded.'));
const page = read('../../app/dashboard/apps/[id]/page.tsx');
check('the Environment tab learns from the server that values are masked', page.includes('setValuesMasked(!!r.masked)'));
const vars = read('../../src/components/apps/AppVariables.tsx');
check('the Variables tab knows a value is masked', vars.includes('valuesMasked && vars[name] === ENV_MASK'));
check('and only asks the server for a value when it is, so a reveal is always a real read', vars.includes('if (!isMasked(name)) return vars[name];') && page.includes('/env-vars/reveal'));
check('and says the read is recorded', vars.includes('Show value. This is recorded.') && vars.includes('Copy value. This is recorded.'));
check('editing a masked value starts empty, and leaving it empty keeps the value', vars.includes("isMasked(name) ? (shown[name] ?? '') : vars[name]") && vars.includes('isMasked(editing) && !editValue'));
check('and hides the export when values are masked, since it would be the same read with no record', /\{!valuesMasked && \(\s*<DropdownMenu>/.test(vars));

console.log(`\n${passed} passed, ${failures.length} failed`);
if (failures.length) process.exit(1);
