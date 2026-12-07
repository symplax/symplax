/**
 * How the Agent page reads a conversation: turns, steps and the panels they open.
 *
 * The page keeps the Messages API conversation as the server sends it and derives
 * everything on screen from it, so these rules decide what a person sees. Plain
 * TypeScript from the frontend (src/components/agent/agent-model.ts), no browser.
 *
 *     npx tsx tests/agent-model.test.ts
 */
import { toTurns, artifactFor, stripContext, CONTEXT_MARK, titleFrom, type Msg } from '../../src/components/agent/agent-model';

let passed = 0;
const failures: string[] = [];
function check(name: string, condition: boolean, detail = '') {
  if (condition) { passed++; console.log(`ok    ${name}`); }
  else { failures.push(name); console.log(`FAIL  ${name}${detail ? `\n        ${detail}` : ''}`); }
}

const logs = JSON.stringify({ app: 'shop', container: 'c', lines: ['listening on 3000', 'GET / 200'] });
const conversation: Msg[] = [
  { role: 'user', content: `Why is shop slow?${CONTEXT_MARK}Mentioned: app "shop".` },
  { role: 'assistant', content: [{ type: 'thinking', thinking: '' }, { type: 'text', text: 'Let me look.' }, { type: 'tool_use', id: 't1', name: 'get_logs', input: { app: 'shop' } }, { type: 'tool_use', id: 't2', name: 'restart_app', input: { app: 'shop' } }] },
  { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't1', content: logs }, { type: 'tool_result', tool_use_id: 't2', is_error: true, content: 'The user declined this action. Do not try it another way.' }] },
  { role: 'assistant', content: [{ type: 'text', text: 'The logs look healthy.' }] },
  { role: 'user', content: 'thanks' },
];

const turns = toTurns(conversation, []);
check('a question, everything the agent did until the next question, then the next question', turns.map((t) => t.kind).join(',') === 'user,agent,user', turns.map((t) => t.kind).join(','));
check('what the composer added for the model is not shown in the bubble', turns[0].kind === 'user' && turns[0].text === 'Why is shop slow?');
const agent = turns[1].kind === 'agent' ? turns[1] : null;
check('the agent\'s words across several API turns read as one answer', agent?.text === 'Let me look.\n\nThe logs look healthy.', JSON.stringify(agent?.text));
check('each step knows how it ended: done, or declined', agent?.steps.map((s) => `${s.name}:${s.state}`).join(',') === 'get_logs:ok,restart_app:declined');
check('thinking blocks are never shown', !JSON.stringify(turns).includes('thinking'));

const pendingTurns = toTurns(conversation.slice(0, 2), [{ id: 't2', name: 'restart_app', title: 'Restart', summary: 'Restart shop' }]);
const steps = pendingTurns[1].kind === 'agent' ? pendingTurns[1].steps : [];
check('a change waiting for approval shows as waiting, not as running', steps.find((s) => s.id === 't2')?.state === 'waiting' && steps.find((s) => s.id === 't1')?.state === 'running');

const a = agent ? artifactFor(agent.steps[0]) : null;
check('logs open in the side panel, with their lines', a?.kind === 'logs' && a.title === 'Logs · shop' && a.lines.length === 2, JSON.stringify(a));
check('a declined step opens nothing', agent ? artifactFor(agent.steps[1]) === null : false);
const env = artifactFor({ id: 'e', name: 'list_env', input: { app: 'shop' }, state: 'ok', result: JSON.stringify({ app: 'shop', envVars: { NODE_ENV: 'production', SECRET: 'hidden' } }) });
check('variables open as a table of name and value', env?.kind === 'table' && env.rows.length === 2 && (env.rows[0] as any).name === 'NODE_ENV');
const deploy = artifactFor({ id: 'd', name: 'deploy_app', input: { app: 'shop' }, state: 'ok', result: JSON.stringify({ app: 'shop', status: 'FAILED', logTail: ['npm error could not determine executable to run'] }) });
check('a deploy opens its log tail, with its status', deploy?.kind === 'logs' && /FAILED/.test(deploy.subtitle));
check('a step whose result is not JSON opens nothing rather than breaking', artifactFor({ id: 'x', name: 'get_logs', input: {}, state: 'ok', result: 'not json' }) === null);
check('a restart has nothing worth a panel', artifactFor({ id: 'r', name: 'restart_app', input: {}, state: 'ok', result: '{"app":"shop","restarting":true}' }) === null);

check('a chat is titled from its first question, kept short', titleFrom('  How do I   set up a custom domain for my app called shop on the box server please  ').length <= 48 && titleFrom('').length > 0);
check('stripping context leaves plain text alone', stripContext('just text') === 'just text');

console.log(`\n${passed} passed, ${failures.length} failed`);
process.exit(failures.length ? 1 : 0);
