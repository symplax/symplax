/**
 * A certificate that could not be issued does not turn a good deploy into a failed one. It was recorded as a FAILED
 * step, so an app that was live showed a red, failed deployment because its DNS was not ready.
 *
 *     DATABASE_URL=postgres://.../symplax_scratch npx tsx tests/certificate-failure.test.ts
 */
import { harness, check } from './route_harness';

process.env.AGENT_SECRET = 'scratch-agent-secret';

async function main() {
  const { db, user, box, call, done } = await harness({ '/api/agent': '../src/routes/agent.routes' });
  await db.server.update({ where: { id: box.id }, data: { agentSecret: null } });
  const app = await db.deployment.create({ data: { name: 'web', userId: user.id, serverId: box.id, status: 'deployed', domain: 'www.example.test' } });
  const execution = await db.deploymentExecution.create({ data: { deploymentId: app.id, status: 'success' } });
  await db.deployment.update({ where: { id: app.id }, data: { activeExecutionId: execution.id } });

  const fail = async () => {
    const action = await db.serverAction.create({ data: { serverId: box.id, type: 'enable_ssl', status: 'running', payload: { appId: app.id, domain: 'www.example.test' } } });
    return call('POST', '/api/agent/action-result', { serverId: box.id, actionId: action.id, status: 'failed', result: { message: 'the name does not point here yet' } }, { 'x-agent-secret': 'scratch-agent-secret' });
  };
  const lines = async () => (await db.deploymentLog.findMany({ where: { executionId: execution.id } })).map((l: any) => l.message as string);

  const res = await fail();
  check('the result is taken', res.status === 200, [res.status, res.body]);
  const after = await lines();
  check('no FAILED step is added to the deploy', !after.some((m: string) => m.startsWith('EVENT:FAILED')), after);
  check('the log says the certificate failed, and why', after.filter((m: string) => m.startsWith('EVENT:SSL:Failed') && m.includes('does not point here')).length === 1, after);
  check('the Domains card still gets the reason', /does not point here/.test((await db.deployment.findUnique({ where: { id: app.id } })).sslLastError || ''));
  await fail();
  check('a second failure within a minute is not written twice', (await lines()).filter((m: string) => m.startsWith('EVENT:SSL:Failed')).length === 1, await lines());

  await db.deploymentLog.deleteMany({ where: { executionId: execution.id } });
  await db.deploymentExecution.deleteMany({ where: { deploymentId: app.id } });
  await done();
}
main();
