/**
 * Restarting an imported app, through the real route. Its container keeps the name it was imported with, so asking for
 * symplax_app_<id> always failed. app-container.test.ts covers which names are accepted.
 *
 *     DATABASE_URL=postgres://.../symplax_scratch npx tsx tests/app-restart.test.ts
 */
import { harness, check } from './route_harness';

async function main() {
  const { db, user, box, call, done } = await harness({ '/api/deployments': '../src/routes/deployment.routes' });
  const make = (name: string, extra: any = {}) => db.deployment.create({ data: { name, userId: user.id, serverId: box.id, status: 'deployed', ...extra } });
  const restart = async (id: string) => {
    const res = await call('POST', `/api/deployments/${id}/restart`);
    const action = res.body?.actionId ? await db.serverAction.findUnique({ where: { id: res.body.actionId } }) : null;
    return { status: res.status, container: action?.payload?.containerName, body: res.body };
  };

  const imported = await make('old-web', { originType: 'external', adoptionData: { name: 'my-web.1', id: 'f00dfeed1234' } });
  const a = await restart(imported.id);
  check('an imported app is restarted by its own container name', a.status === 200 && a.container === 'my-web.1', a);

  const native = await make('web');
  const b = await restart(native.id);
  check('an app Symplax built is restarted as before', b.status === 200 && b.container === `symplax_app_${native.id}`, b);

  const odd = await make('odd', { originType: 'external', adoptionData: { name: 'symplax-db-main' } });
  const c = await restart(odd.id);
  check('a recorded name that is one of Symplax\'s own containers is refused', c.status === 409 && !c.container, c);

  await done();
}
main();
