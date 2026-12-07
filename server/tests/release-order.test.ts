/**
 * Where the release command sits in a deploy.
 *
 * It ran after the new version had started and passed its health check, so an app
 * that cannot start until its migrations have run (any app that checks its
 * database at boot) crashed before the release command could run, and never would.
 * It now runs first, in a one-off container. The behaviour is exercised against real
 * Docker in run_release_command_tests.py; this holds the ORDER in the deploy handler,
 * since the helper being correct means nothing if it is called from the wrong place.
 *
 *     npx tsx tests/release-order.test.ts
 */
import { readFileSync } from 'fs';
import { join } from 'path';

let passed = 0;
const failures: string[] = [];
function check(name: string, condition: boolean, detail = '') {
  if (condition) { passed++; console.log(`ok    ${name}`); }
  else { failures.push(name); console.log(`FAIL  ${name}${detail ? `\n        ${detail}` : ''}`); }
}

const agent = readFileSync(join(__dirname, '../src/lib/agent-template.ts'), 'utf8');

// The deploy handler is the one that boots 'Booting shadow container...'. The
// rollback path boots its own and never ran a release command.
const callSite = agent.indexOf('run_release_command(\n');
const boot = agent.indexOf("'Booting shadow container...'");
const shadowRun = agent.indexOf("'--name', shadow_name,", boot);
const health = agent.indexOf("'state': 'VERIFYING'", boot);
const swap = agent.indexOf('# --- ATOMIC SWAP ---');

check('the release command is called from the deploy handler', callSite > -1);
check('before the shadow container is booted', callSite > -1 && callSite < boot, `call ${callSite} boot ${boot}`);
check('and so before anything is health checked or swapped', callSite < health && callSite < swap);
check('and it is called exactly once, not again after the health check',
  (agent.match(/run_release_command\(\n/g) ?? []).length === 1);

const between = agent.slice(callSite, shadowRun);
check('a failure raises before the new version is started', /raise Exception\(f'Release command \{_rc_detail\}'\)/.test(between));
check('and tells the person the new version was never started',
  between.includes('the new version was not started') && between.includes('The new version was not started.'));
check('it only claims the previous version is live when one is', between.includes('_has_prev') && between.includes('no traffic was switched'));

check('the old way, docker exec inside the running new version, is gone',
  !/'docker', 'exec', shadow_name, 'sh', '-c', release_command/.test(agent));

// What the one-off container is given must be what the app is given.
const helper = /def run_release_command\([\s\S]*?(?=\ndef zip_directory)/.exec(agent)?.[0] ?? '';
check('the helper runs a throwaway container: removed afterwards', helper.includes("'docker', 'run', '--rm'"));
check('on the network databases are reached over', helper.includes("'--network', 'symplax_net'"));
check('with the app\'s environment and volumes', helper.includes('+ env_args + vol_args +'));
check('without the image entrypoint wrapping the command', helper.includes("'--entrypoint', 'sh', image_uri, '-c', release_command"));
check('and it is handed the same environment and volumes the shadow container gets',
  /run_release_command\(\s*app_id, image_uri, release_command, env_args, vol_args,/.test(agent) &&
  agent.slice(shadowRun, shadowRun + 400).includes('env_args + vol_args + [image_uri]'));
check('under the same memory limit as the app',
  /run_release_command\([\s\S]{0,200}app_container_memory_mb\(payload\.get\("containerMemoryMb"\)\)/.test(agent));

// The field has to be reachable on the first deploy. It used to render only when
// Symplax had already guessed a command, so an app needing a migration it could not
// guess had no way to set one until after a deploy that could no longer succeed.
const flow = readFileSync(join(__dirname, '../../src/components/deployments/NewDeploymentFlow.tsx'), 'utf8');
check('the deploy flow always offers the release command for a repo, even when none was suggested',
  /\{source === 'repo' && \(\s*<div className="grid gap-2">\s*<Label htmlFor="release">/.test(flow) &&
  !/source === 'repo' && form\.releaseCommand &&/.test(flow));
check('and sends what was typed', flow.includes('releaseCommand: form.releaseCommand || undefined'));

// The change shipped in 2.1.47. Later agents keep it, so this is a floor, not a pin that every
// later release has to edit.
const agentVersion = /VERSION\s*=\s*'(\d+)\.(\d+)\.(\d+)'/.exec(agent)?.slice(1).map(Number) ?? [0, 0, 0];
check('the agent is at least 2.1.47, the release that runs the release command first',
  agentVersion[0] > 2 || (agentVersion[0] === 2 && (agentVersion[1] > 1 || (agentVersion[1] === 1 && agentVersion[2] >= 47))), agentVersion.join('.'));

console.log(`\n${passed} passed, ${failures.length} failed`);
if (failures.length) process.exit(1);
