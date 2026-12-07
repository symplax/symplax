import { Queue, Worker, type Job, type ConnectionOptions } from 'bullmq';
import IORedis from 'ioredis';

/**
 * Durable background work.
 *
 * Everything in this codebase that runs longer than a request has been a
 * floating promise: kicked off with `.catch(() => {})` and living only in this
 * process's memory. That is fine until the API restarts, which it does on
 * every deploy. The work simply stops, mid-flight, with nothing to resume it.
 *
 * The case that actually costs money is VPS provisioning. It runs six to ten
 * minutes (five polling for the machine to boot, then the agent install with
 * retries), and nothing sweeps an instance left stuck in `provisioning`: the
 * retry scheduler only picks up `provisioning_retry_scheduled`, which is set
 * by markFailed, and markFailed never runs if the process died. The customer
 * has been charged and nothing ever looks at their instance again.
 *
 * Deliberately NOT used for the build pipeline. A build is dispatched to
 * CodeBuild and reports back over HTTP, so the in-process part is a few
 * seconds and there is nothing worth making durable.
 */

export const QUEUE_VPS_PROVISION = 'vps-provision';

/**
 * The hosted product runs a Redis beside the API, under the name `redis`. A self-hosted install has none, and
 * there that name is not ours: some providers answer every unknown name, so `redis` became a stranger's
 * server that the API knocked on at every start. A self-hosted install uses a queue only if it sets REDIS_URL
 * itself. (Not read from lib/instance, which would make a loop of imports.)
 */
const SELF_HOSTED = process.env.SYMPLAX_MODE?.trim().toLowerCase() === 'selfhosted';
const REDIS_URL = process.env.REDIS_URL || (SELF_HOSTED ? '' : 'redis://redis:6379');

/**
 * BullMQ requires maxRetriesPerRequest to be null on the connection a worker
 * blocks on, otherwise ioredis aborts the blocking read it uses to wait for
 * jobs and the worker dies with a confusing error under any brief network
 * hiccup.
 */
function connection(): ConnectionOptions {
  return { url: REDIS_URL, maxRetriesPerRequest: null } as unknown as ConnectionOptions;
}

let queues: Partial<Record<string, Queue>> = {};
let workers: Worker[] = [];
let redisReachable = false;

export function isQueueAvailable() {
  return redisReachable;
}

function getQueue(name: string): Queue {
  if (!queues[name]) {
    queues[name] = new Queue(name, { connection: connection() });
  }
  return queues[name]!;
}

/**
 * Put work on a queue, falling back to running it here and now.
 *
 * A Redis outage must not stop someone provisioning a server they just paid
 * for. Falling back means the worst case is exactly today's behaviour - an
 * in-process floating promise - rather than an outright failure, and the
 * error is loud so the degradation is visible rather than silent.
 */
export async function enqueue(
  name: string,
  jobName: string,
  data: Record<string, unknown>,
  fallback: () => Promise<void>,
  opts: { jobId?: string } = {}
): Promise<'queued' | 'inline'> {
  if (!redisReachable) {
    void fallback().catch((err) => console.error(`[queue] inline ${jobName} failed:`, err));
    return 'inline';
  }
  try {
    await getQueue(name).add(jobName, data, {
      jobId: opts.jobId,
      // No automatic retries. The provisioning path has its own retry
      // scheduler with an atomic claim, and for good reason: two concurrent
      // provisions create two real machines for one purchase. BullMQ retrying
      // on its own would route around that protection.
      attempts: 1,
      removeOnComplete: { age: 24 * 3600, count: 500 },
      removeOnFail: { age: 7 * 24 * 3600 },
    });
    return 'queued';
  } catch (err) {
    console.error(`[queue] enqueue of ${jobName} failed, running inline:`, err);
    void fallback().catch((e) => console.error(`[queue] inline ${jobName} failed:`, e));
    return 'inline';
  }
}

/** Register a worker for a queue. Call once, at startup. */
export function registerWorker(
  name: string,
  handler: (job: Job) => Promise<void>,
  opts: { concurrency?: number; lockDuration?: number } = {}
) {
  const worker = new Worker(name, handler, {
    connection: connection(),
    concurrency: opts.concurrency ?? 2,
    // The lock does NOT need to outlast the job. A live worker renews it
    // every lockDuration/2 for as long as it is processing, so a ten-minute
    // provision keeps its lock fine on a sixty-second setting.
    //
    // What lockDuration actually controls is how long a *dead* worker's job
    // stays unavailable. Setting it to fifteen minutes, as this did first,
    // meant a crashed provision sat untouched for fifteen minutes before
    // anything could pick it up - the opposite of the intent. A test that
    // killed a worker mid-job and waited for redelivery is what caught it.
    lockDuration: opts.lockDuration ?? 60_000,
    // How often to look for jobs whose lock has lapsed.
    //
    // Recovery after a hard kill lands somewhere between one and three
    // minutes. Measured, repeatedly, at 60s, 100s and 150s for the identical
    // scenario: the lock is renewed every lockDuration/2 and then survives a
    // further lockDuration, so where the kill falls in that cycle matters,
    // and BullMQ generally wants more than one sweep before it accepts a job
    // as stalled. Any tighter promise than "a couple of minutes" would be
    // made up; two attempts to write one here were both wrong on the next run.
    //
    // Deliberately not tuned lower. A shorter lock means a worker that is
    // alive but briefly blocked can have its job handed to a second worker,
    // and on this queue that is two real machines billed for one purchase.
    // Minutes of delay are far cheaper than that, and the comparison is not
    // against something faster: today this work is lost outright.
    stalledInterval: 30_000,
    // Reclaim a stalled job once, then fail it. Provisioning talks to a
    // provider that charges per machine, so a job that reliably kills its
    // worker must stop rather than loop.
    maxStalledCount: 1,
  });

  worker.on('failed', (job, err) => {
    console.error(`[queue] ${name} job ${job?.id} failed:`, err?.message);
  });
  worker.on('error', (err) => {
    console.error(`[queue] ${name} worker error:`, err?.message);
  });

  workers.push(worker);
  return worker;
}

/**
 * Probe Redis before anything tries to use it.
 *
 * Done with a short-lived client and a hard timeout so a missing or wedged
 * Redis costs a second at boot rather than hanging startup. Everything falls
 * back to inline execution if this fails.
 */
export async function initQueues(): Promise<boolean> {
  if (!REDIS_URL) {
    console.log('[queue] no Redis on this install: background work runs in the API process');
    return false;
  }
  const probe = new IORedis(REDIS_URL, {
    maxRetriesPerRequest: 1,
    connectTimeout: 3000,
    lazyConnect: true,
    retryStrategy: () => null,
  });
  try {
    await probe.connect();
    await probe.ping();
    redisReachable = true;
    console.log('[queue] Redis reachable — background work is durable');
  } catch (err: any) {
    redisReachable = false;
    console.error(
      `[queue] Redis unreachable at ${REDIS_URL} (${err?.message}). ` +
        'Background work will run in-process and will not survive a restart.'
    );
  } finally {
    probe.disconnect();
  }
  return redisReachable;
}

/**
 * Stop accepting work and let whatever is running finish.
 *
 * Without this, a deploy's SIGTERM kills a worker mid-provision and the job's
 * lock has to expire before anything picks it up again. Closing cleanly lets
 * BullMQ return an unfinished job to the queue immediately, so the next
 * process starts it rather than waiting out the lock.
 */
export async function shutdownQueues(timeoutMs = 20_000): Promise<void> {
  if (workers.length === 0) return;
  console.log('[queue] draining workers...');

  // Graceful first: let a job in flight finish.
  let drained = false;
  await Promise.race([
    Promise.all(workers.map((w) => w.close())).then(() => { drained = true; }),
    new Promise((r) => setTimeout(r, timeoutMs)),
  ]);

  // Then force, if the grace period ran out. Racing a timeout and simply
  // moving on is not enough: close() keeps running, and a worker that is
  // still alive keeps renewing its job's lock, so the lock does not start
  // expiring until the process actually dies. Measured: that turned a 60
  // second redelivery into 100. Forcing stops renewal now, so the next
  // process can reclaim the job as soon as the lock lapses.
  if (!drained) {
    console.warn('[queue] drain timed out, forcing workers closed');
    await Promise.all(workers.map((w) => w.close(true).catch(() => {})));
  }
  await Promise.all(Object.values(queues).map((q) => q?.close()).filter(Boolean) as Promise<void>[]);
  workers = [];
  queues = {};
  console.log('[queue] workers drained');
}
