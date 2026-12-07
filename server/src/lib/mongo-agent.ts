import { prisma } from './prisma';

/**
 * MongoDB operations run through the agent instead of a direct connection.
 *
 * The driver-based version in mongo-direct.ts connects to the server's mapped
 * port over the public internet. That only ever worked because Docker was
 * bypassing UFW and every managed database was reachable from anywhere; binding
 * them to loopback on 2026-08-14 broke it for every database created since.
 *
 * These run `mongosh` inside the container over `docker exec`, so no port needs
 * to be open at all. Needs agent 2.1.26 or newer for the `mongo_eval` action.
 *
 * ## Why one generic action rather than eight
 *
 * The agent stays dumb: it runs a script and hands back stdout. All the Mongo
 * semantics - filters, pagination, ObjectId handling - stay here, on the side
 * that already understood them. Adding a ninth operation later needs no agent
 * change and no rollout.
 *
 * ## How user data gets into the script safely
 *
 * Every value a caller supplies is embedded with JSON.stringify, which produces
 * a valid JavaScript literal with quotes and backslashes escaped. Nothing is
 * concatenated into the script as raw text, so a document containing quotes,
 * newlines or braces cannot break out of its literal and become code. The script
 * itself reaches mongosh over stdin rather than as a shell argument, so there is
 * no shell quoting layer to get wrong either.
 */

export interface MongoAgentTarget {
  serverId: string;
  containerName: string;
  databaseName: string | null;
}

/** Anything mongosh writes that is not our JSON - a warning, a stack trace. */
class MongoAgentError extends Error {}

/**
 * Pull our JSON out of what mongosh actually prints.
 *
 * Reading the script from stdin makes it echo an interactive prompt - every line
 * arrives as `test_mongo> …` - and it also prints the result of each statement
 * along the way, in its own relaxed syntax rather than JSON:
 *
 *   test_mongo> { ok: 1 }
 *   test_mongo> {"ok":true}
 *
 * So the prompt is stripped and the lines are scanned from the end for the first
 * that parses as JSON. Scanning backwards matters: our own printed payload is
 * always last, and an earlier echoed result could otherwise be mistaken for it.
 */
function parseMongoshOutput(stdout: string): any {
  const lines = stdout
    .split('\n')
    // A prompt can repeat on one line when a statement spans several.
    .map((l) => l.replace(/^(?:[A-Za-z0-9_.$-]+> )+/, '').trim())
    .filter(Boolean);

  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i];
    if (!line.startsWith('{') && !line.startsWith('[')) continue;
    try {
      return JSON.parse(line);
    } catch {
      // Almost certainly one of mongosh's own echoed results, which uses
      // unquoted keys and ObjectId(...) and is not JSON. Keep looking.
    }
  }
  throw new MongoAgentError(stdout.slice(0, 300));
}

async function evalScript(
  db: MongoAgentTarget,
  username: string,
  password: string,
  script: string
): Promise<any> {
  const action = await prisma.serverAction.create({
    data: {
      serverId: db.serverId,
      type: 'mongo_eval',
      payload: {
        containerName: db.containerName,
        databaseName: db.databaseName || 'admin',
        username,
        password,
        script,
      },
      status: 'pending',
    },
  });

  const deadline = Date.now() + 40_000;
  while (Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 300));
    const row = await prisma.serverAction.findUnique({
      where: { id: action.id },
      select: { status: true, result: true },
    });
    if (row?.status === 'completed') {
      const stdout = String((row.result as any)?.stdout ?? '').trim();
      if (!stdout) return null;
      return parseMongoshOutput(stdout);
    }
    if (row?.status === 'failed') {
      const message = String((row.result as any)?.message ?? 'Mongo command failed');
      if (/unknown action type/i.test(message)) {
        throw new MongoAgentError(
          "This server's agent is too old to browse MongoDB without opening a port. Update it to 2.1.26 or newer from the server's page, then try again."
        );
      }
      throw new MongoAgentError(message);
    }
  }

  await prisma.serverAction.update({
    where: { id: action.id },
    data: { status: 'failed', completedAt: new Date() },
  });
  throw new MongoAgentError('MongoDB command timed out after 40 seconds');
}

/** A JS literal for a value supplied by the caller. */
const lit = (v: unknown) => JSON.stringify(v ?? null);

export async function mongoListCollections(
  db: MongoAgentTarget,
  username: string,
  password: string
): Promise<{ name: string; count: number }[]> {
  const rows = await evalScript(
    db,
    username,
    password,
    `const out = db.getCollectionNames().map(n => ({ name: n, count: db.getCollection(n).estimatedDocumentCount() }));
     print(JSON.stringify(out));`
  );
  return (rows ?? []).sort((a: any, b: any) => String(a.name).localeCompare(String(b.name)));
}

export async function mongoGetDocuments(
  db: MongoAgentTarget,
  username: string,
  password: string,
  collection: string,
  page = 0,
  limit = 20,
  filter: Record<string, any> = {}
): Promise<{ documents: any[]; total: number }> {
  const result = await evalScript(
    db,
    username,
    password,
    // EJSON.serialize turns ObjectId and Date into plain JSON the same way the
    // driver version did, so the shape the UI receives is unchanged.
    `const coll = db.getCollection(${lit(collection)});
     const filter = ${lit(filter)};
     const hasFilter = Object.keys(filter).length > 0;
     const docs = coll.find(filter).skip(${Number(page) * Number(limit)}).limit(${Number(limit)}).toArray();
     const total = hasFilter ? coll.countDocuments(filter) : coll.estimatedDocumentCount();
     print(JSON.stringify({ documents: EJSON.serialize(docs), total }));`
  );
  return { documents: result?.documents ?? [], total: result?.total ?? 0 };
}

export async function mongoInsertDocument(
  db: MongoAgentTarget,
  username: string,
  password: string,
  collection: string,
  doc: Record<string, any>
): Promise<void> {
  await evalScript(
    db,
    username,
    password,
    `db.getCollection(${lit(collection)}).insertOne(${lit(doc)});
     print(JSON.stringify({ ok: true }));`
  );
}

export async function mongoUpdateDocument(
  db: MongoAgentTarget,
  username: string,
  password: string,
  collection: string,
  docId: string,
  doc: Record<string, any>
): Promise<void> {
  // _id is stripped before replacing, exactly as the driver version did -
  // replaceOne rejects a document that carries a different _id.
  const { _id, ...rest } = doc;
  await evalScript(
    db,
    username,
    password,
    `db.getCollection(${lit(collection)}).replaceOne({ _id: new ObjectId(${lit(docId)}) }, ${lit(rest)});
     print(JSON.stringify({ ok: true }));`
  );
}

export async function mongoDeleteDocument(
  db: MongoAgentTarget,
  username: string,
  password: string,
  collection: string,
  docId: string
): Promise<void> {
  await evalScript(
    db,
    username,
    password,
    `db.getCollection(${lit(collection)}).deleteOne({ _id: new ObjectId(${lit(docId)}) });
     print(JSON.stringify({ ok: true }));`
  );
}

export async function mongoCreateCollection(
  db: MongoAgentTarget,
  username: string,
  password: string,
  collection: string
): Promise<void> {
  await evalScript(
    db,
    username,
    password,
    `db.createCollection(${lit(collection)});
     print(JSON.stringify({ ok: true }));`
  );
}

export async function mongoDropCollection(
  db: MongoAgentTarget,
  username: string,
  password: string,
  collection: string
): Promise<void> {
  await evalScript(
    db,
    username,
    password,
    `db.getCollection(${lit(collection)}).drop();
     print(JSON.stringify({ ok: true }));`
  );
}

export async function mongoRunCommand(
  db: MongoAgentTarget,
  username: string,
  password: string,
  command: Record<string, any>
): Promise<any> {
  return evalScript(
    db,
    username,
    password,
    `print(JSON.stringify(EJSON.serialize(db.runCommand(${lit(command)}))));`
  );
}
