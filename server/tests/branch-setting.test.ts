/**
 * Picking another branch in an app's settings saves it. The route once dropped the field and answered that all was well,
 * so the next deploy built the old branch.
 *
 *     DATABASE_URL=postgres://.../symplax_scratch npx tsx tests/branch-setting.test.ts
 */
import { harness, check } from './route_harness';

async function main() {
  const { db, user, box, call, done } = await harness({ '/api/deployments': '../src/routes/deployment.routes' });
  const app = await db.deployment.create({ data: { name: 'web', userId: user.id, serverId: box.id, status: 'deployed', gitUrl: 'https://github.com/someone/web.git', branch: 'main' } });
  const image = await db.deployment.create({ data: { name: 'img', userId: user.id, serverId: box.id, status: 'deployed' } });
  const stored = async (id: string) => (await db.deployment.findUnique({ where: { id } })).branch;

  const saved = await call('PATCH', `/api/deployments/${app.id}`, { branch: 'release/2.0' });
  check('the picked branch is saved', saved.status === 200 && (await stored(app.id)) === 'release/2.0', [saved.status, await stored(app.id)]);

  for (const hostile of ['--upload-pack=touch /tmp/x', 'a;id', 'a..b', '', 7]) {
    const res = await call('PATCH', `/api/deployments/${app.id}`, { branch: hostile });
    check(`${JSON.stringify(hostile)} is refused`, res.status === 400 && (await stored(app.id)) === 'release/2.0', [res.status, res.body]);
  }

  const other = await call('PATCH', `/api/deployments/${app.id}`, { startCommand: 'npm start' });
  check('saving something else leaves the branch alone', other.status === 200 && (await stored(app.id)) === 'release/2.0', other.status);

  const none = await call('PATCH', `/api/deployments/${image.id}`, { branch: 'main' });
  check('an app with no repository has no branch to set', none.status === 400, [none.status, none.body]);

  await done();
}
main();
