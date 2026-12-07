import { prisma } from '../lib/prisma';
import { encryptEnvVars } from './encryption.service';
import { DeploymentService } from './deployment.service';
import { DeploymentEventEmitter } from './deployment.events';
import { createNotification } from '../lib/notify';
import { getIO } from '../lib/socket';

export async function deployWhenDatabasesReady(opts: {
  deploymentId: string;
  name: string;
  databaseIds: string[];
  userId: string;
  /**
   * The app's final environment, built once the databases are actually up.
   *
   * Injected because this is the one step that differs per importer and the
   * rest of the wait does not. Compose resolves its `${DB_HOST}` style
   * placeholders against the generated credentials; Railway repoints
   * `${{Postgres.DATABASE_URL}}` references at the database just created.
   * Everything around it, the execution row, the progress lines, the failure
   * handling and the five-minute deadline, is identical and worth having once.
   */
  buildEnv: () => Record<string, string>;
  /** Engine names, only for the opening line, e.g. ["POSTGRES"]. */
  engines: string[];
}): Promise<void> {
  const { deploymentId, name, databaseIds, userId, buildEnv, engines } = opts;
  const deadline = Date.now() + 5 * 60_000;

  // Opened here rather than inside triggerDeployment, so the wait is visible.
  // Provisioning a database takes ten to twenty seconds, and until the build
  // was triggered there was no execution, so the page sat on an empty skeleton
  // with nothing explaining the delay. triggerDeployment adopts this one at the
  // end, so the waiting lines and the build lines share a single timeline.
  const execution = await prisma.deploymentExecution.create({
    data: { deploymentId, type: 'deploy', status: 'PREPARING', performedBy: userId },
  });
  await prisma.deployment.update({
    where: { id: deploymentId },
    data: { status: 'PREPARING', activeExecutionId: execution.id },
  });
  // Plain log rows, not product events. A product event for a non-terminal
  // state is rendered from PHASE_LABELS and its message is discarded, so
  // emitting these as PREPARING events showed "Getting things ready" and
  // nothing else however specific the text was. The log table wants ordinary
  // lines, which is what these are.
  // One phase event, so the stepper has something to show. It renders a
  // skeleton while there are no phases at all, and the plain lines below are
  // body text that never creates one, so the timeline sat shimmering next to a
  // log that was clearly alive. prepareExecution emits PREPARING again when it
  // adopts this execution, and the stepper dedupes by state, so this does not
  // double up.
  try {
    const { event, log } = await DeploymentEventEmitter.emitProductEvent(execution.id, 'PREPARING');
    const io = getIO();
    io.to(`execution-${execution.id}`).emit(`execution-event-${execution.id}`, event);
    io.to(`execution-${execution.id}`).emit(`execution-log-${execution.id}`, log);
    io.to(`deployment-${deploymentId}`).emit(`deployment-event-${deploymentId}`, event);
    io.to(`deployment-${deploymentId}`).emit(`deployment-log-${deploymentId}`, log);
  } catch {}

  const say = (message: string) =>
    prisma.deploymentLog
      .create({ data: { executionId: execution.id, level: 'info', message } })
      .catch(() => {});

  await say(
    engines.length === 1
      ? `Setting up the ${engines[0]!.toLowerCase()} database this app needs…`
      : `Setting up the ${engines.length} databases this app needs…`
  );

  const fail = async (reason: string) => {
    await prisma.deployment.update({ where: { id: deploymentId }, data: { status: 'failed' } });
    await prisma.deploymentExecution
      .update({
        where: { id: execution.id },
        data: { status: 'FAILED', completedAt: new Date(), failedPhase: 'PREPARING' },
      })
      .catch(() => {});
    createNotification(userId, {
      title: `${name} could not be deployed`,
      message: reason,
      type: 'error',
      category: 'Deployments',
    });
  };

  let lastReady = -1;
  while (Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 3000));
    const rows = await prisma.database.findMany({
      where: { id: { in: databaseIds } },
      select: { id: true, status: true, name: true },
    });
    if (rows.length !== databaseIds.length) {
      return fail('One of its databases was removed before the app could start.');
    }
    const failed = rows.find((r) => r.status === 'error');
    if (failed) return fail(`Its ${failed.name} database failed to provision.`);
    // Every one, not just the first: an app given half its connection details
    // starts and then fails somewhere unrelated-looking.
    const ready = rows.filter((r) => r.status === 'running').length;
    if (ready !== lastReady) {
      lastReady = ready;
      await say(`${ready} of ${rows.length} ready…`);
    }
    if (ready !== rows.length) continue;

    await say('Databases are up, wiring them into your app…');

    // User-supplied values are applied last so a correction in the Environment
    // step beats both the compose file and the generated credentials.
    const env = buildEnv();
    await prisma.deployment.update({
      where: { id: deploymentId },
      data: { envVars: encryptEnvVars(env) },
    });
    await DeploymentService.triggerDeployment(deploymentId, 'deploy', userId, execution.id);
    return;
  }

  return fail('Its databases did not finish provisioning in time.');
}
