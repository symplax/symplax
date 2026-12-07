/**
 * Deleting an app, against the real routes: the database a marketplace install provisioned for it is found (it is
 * recorded on the app as linkedDatabaseId, with no link row), removal of it stays opt-in, and a self-hosted install
 * does not call AWS to clean a registry it never had.
 *
 * Needs a THROWAWAY database; refuses unless its name contains "scratch".
 *
 *     DATABASE_URL=postgres://.../symplax_scratch npx tsx tests/delete-app-databases.test.ts
 */
import http from 'http';

const dbName = (process.env.DATABASE_URL || '').split('?')[0].split('/').pop() || '';
if (!dbName.includes('scratch')) {
  console.error(`refusing to run: the database "${dbName}" is not a scratch database, and this test deletes every row it touches`);
  process.exit(1);
}
process.env.JWT_SECRET ||= 'scratch-jwt-secret-for-delete-app-tests';
process.env.ENCRYPTION_KEY ||= 'a'.repeat(64);
delete process.env.APP_URL;

let passed = 0;
const failures: string[] = [];
function check(name: string, condition: boolean, detail = '') {
  if (condition) { passed++; console.log(`ok    ${name}`); }
  else { failures.push(name); console.log(`FAIL  ${name}${detail ? `\n        ${detail}` : ''}`); }
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function main() {
  const express = (await import('express')).default;
  const { prisma } = await import('../src/lib/prisma');
  const db = prisma as any;
  const { generateToken } = await import('../src/lib/jwt');
  const { initSocket } = await import('../src/lib/socket');
  const { encrypt: encryptCredential } = await import('../src/services/encryption.service');
  const { encrypt: encryptServer } = await import('../src/lib/encryption');
  const { DeploymentService } = await import('../src/services/deployment.service');
  const { awsService } = await import('../src/services/aws.service');

  // No SSH to a server, no AWS. Record what would have been called.
  const removals: string[] = [];
  (DeploymentService as any).triggerRemoval = async (id: string) => { removals.push(id); };
  const ecrDeletes: string[] = [];
  (awsService as any).deleteECRRepository = async (name: string) => { ecrDeletes.push(name); };

  const tables = ['apiKey', 'deploymentLog', 'deploymentExecution', 'deploymentDatabaseLink', 'deployment', 'notification', 'serverAction', 'database', 'teamMember', 'team', 'server', 'session', 'user'];
  const wipe = async () => { for (const t of tables) await db[t]?.deleteMany({}).catch(() => {}); };
  await wipe();
  const mk = (n: string) => db.user.create({ data: { email: `${n}@scratch.test`, password: 'x', name: n, emailVerified: true, plan: 'TEAM', subscriptionStatus: 'active', subscriptionEndsAt: new Date(Date.now() + 30 * 864e5) } });
  const alice = await mk('alice'), bob = await mk('bob');
  const box = await db.server.create({ data: { name: 'box', ipAddress: '10.8.0.1', userId: alice.id, status: 'online', password: encryptServer('x'), agentSecret: encryptServer('y') } });
  const mkDb = (name: string) => db.database.create({ data: { name, engine: 'POSTGRES', version: '16', status: 'running', serverId: box.id, userId: alice.id, containerName: `c-${name}`, port: 5801, databaseName: 'app', username: encryptCredential('u'), password: encryptCredential('p') } });
  const mkApp = (name: string, extra: any = {}) => db.deployment.create({ data: { name, userId: alice.id, serverId: box.id, status: 'RUNNING', ...extra } });

  const tok: any = {};
  for (const [n, u] of [['alice', alice], ['bob', bob]] as const) { tok[n] = generateToken({ userId: u.id, email: u.email }); await db.session.create({ data: { userId: u.id, token: tok[n] } }); }

  const app = express(); app.use(express.json());
  app.use('/api/deployments', require('../src/routes/deployment.routes').default);
  const server = http.createServer(app); initSocket(server);
  await new Promise<void>((res) => server.listen(0, res));
  const port = (server.address() as any).port;
  const call = (who: string, method: string, path: string) => new Promise<{ status: number; body: any }>((resolve) => {
    const req = http.request({ port, path, method, headers: { Authorization: `Bearer ${tok[who]}` } }, (res) => {
      let s = ''; res.on('data', (c) => (s += c)); res.on('end', () => { let b: any = s; try { b = JSON.parse(s); } catch { /* text */ } resolve({ status: res.statusCode || 0, body: b }); });
    });
    req.end();
  });
  const actionsFor = (databaseId: string) => db.serverAction.findMany({ where: { type: 'remove_database', payload: { path: ['databaseId'], equals: databaseId } } });

  // ── a marketplace install: the database is on the app, with no link row ──
  const mdb = await mkDb('market-db');
  const market = await mkApp('market', { marketplaceApp: 'n8n', linkedDatabaseId: mdb.id });
  check('fixture: no link row, as a marketplace install leaves it', (await db.deploymentDatabaseLink.count({ where: { deploymentId: market.id } })) === 0);

  const listed = await call('alice', 'GET', `/api/deployments/${market.id}/linked-databases`);
  check('its own database is listed, so the delete dialog can offer to remove it', listed.status === 200 && listed.body.databases?.length === 1 && listed.body.databases[0].id === mdb.id, JSON.stringify(listed.body));
  check('the listing carries no credentials', !JSON.stringify(listed.body).includes('c-market-db') && !('password' in (listed.body.databases?.[0] || {})));
  const stranger = await call('bob', 'GET', `/api/deployments/${market.id}/linked-databases`);
  check('someone else cannot list it', stranger.status === 404);

  // ── deleting without the box ticked leaves the database alone ──
  const plainDelete = await call('alice', 'DELETE', `/api/deployments/${market.id}`);
  check('deleting the app is accepted', plainDelete.status === 200 && plainDelete.body.pending === true, JSON.stringify(plainDelete.body));
  check('the app is queued for removal and marked deleting', removals.includes(market.id) && (await db.deployment.findUnique({ where: { id: market.id } })).status === 'deleting');
  check('its database is left running, and nothing is queued for it', (await db.database.findUnique({ where: { id: mdb.id } })).status === 'running' && (await actionsFor(mdb.id)).length === 0);

  // ── with the box ticked the database goes too ──
  const mdb2 = await mkDb('market-db-2');
  const market2 = await mkApp('market-two', { marketplaceApp: 'ghost', linkedDatabaseId: mdb2.id });
  const ticked = await call('alice', 'DELETE', `/api/deployments/${market2.id}?deleteDatabases=true`);
  check('deleting with the box ticked is accepted', ticked.status === 200, JSON.stringify(ticked.body));
  const acts = await actionsFor(mdb2.id);
  check('exactly one removal is queued for its database', acts.length === 1, String(acts.length));
  check('it removes the data volume too, on the right server and container', acts[0]?.serverId === box.id && acts[0]?.payload?.deleteVolume === true && acts[0]?.payload?.containerName === 'c-market-db-2' && acts[0]?.payload?.port === 5801, JSON.stringify(acts[0]?.payload));
  check('the database is marked deleting, so a failed cleanup stays visible', (await db.database.findUnique({ where: { id: mdb2.id } })).status === 'deleting');

  // ── an app both linked to and recorded with the same database: one removal, not two ──
  const both = await mkDb('both-db');
  const bothApp = await mkApp('both', { linkedDatabaseId: both.id });
  await db.deploymentDatabaseLink.create({ data: { deploymentId: bothApp.id, databaseId: both.id } });
  await call('alice', 'DELETE', `/api/deployments/${bothApp.id}?deleteDatabases=true`);
  check('a database counted twice is removed once', (await actionsFor(both.id)).length === 1);

  // ── an imported app: a link row and no linkedDatabaseId still works ──
  const imp = await mkDb('import-db');
  const impApp = await mkApp('imported');
  await db.deploymentDatabaseLink.create({ data: { deploymentId: impApp.id, databaseId: imp.id } });
  const impList = await call('alice', 'GET', `/api/deployments/${impApp.id}/linked-databases`);
  check('a database linked by row is still listed', impList.body.databases?.length === 1 && impList.body.databases[0].id === imp.id);
  await call('alice', 'DELETE', `/api/deployments/${impApp.id}?deleteDatabases=true`);
  check('and still removed on request', (await actionsFor(imp.id)).length === 1);

  // ── an unrelated database is never touched ──
  const bystander = await mkDb('bystander');
  const lonely = await mkApp('lonely');
  await call('alice', 'DELETE', `/api/deployments/${lonely.id}?deleteDatabases=true`);
  check('an app with no database removes none, and leaves others alone', (await actionsFor(bystander.id)).length === 0 && (await db.database.findUnique({ where: { id: bystander.id } })).status === 'running');

  // ── AWS: skipped on self-hosted, still done on hosted ──
  ecrDeletes.length = 0;
  process.env.SYMPLAX_MODE = 'selfhosted';
  const sh = await mkApp('on-selfhosted');
  const shDel = await call('alice', 'DELETE', `/api/deployments/${sh.id}`);
  check('self-hosted: the delete succeeds', shDel.status === 200);
  check('self-hosted: AWS is not called', ecrDeletes.length === 0, JSON.stringify(ecrDeletes));

  delete process.env.SYMPLAX_MODE;
  const hosted = await mkApp('on-hosted');
  const hDel = await call('alice', 'DELETE', `/api/deployments/${hosted.id}`);
  check('hosted: the delete succeeds', hDel.status === 200);
  check('hosted: its registry repository is still deleted', ecrDeletes.length === 1 && ecrDeletes[0] === `app-${hosted.id.toLowerCase()}`, JSON.stringify(ecrDeletes));

  // A failing registry never blocks the delete.
  (awsService as any).deleteECRRepository = async () => { throw new Error('no credentials'); };
  const failing = await mkApp('registry-down');
  const fDel = await call('alice', 'DELETE', `/api/deployments/${failing.id}`);
  check('hosted: a registry error does not block the delete', fDel.status === 200 && removals.includes(failing.id));

  await sleep(50);
  await wipe();
  server.close();
  console.log(`\n${passed} passed, ${failures.length} failed`);
  await prisma.$disconnect();
  process.exit(failures.length ? 1 : 0);
}
main().catch((e) => { console.error(e); process.exit(1); });
