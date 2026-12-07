import { MongoClient, ObjectId } from 'mongodb';

function buildUri(host: string, port: number, username: string, password: string, database: string): string {
  // Root user is created via MONGO_INITDB_ROOT_USERNAME - lives in the admin db
  return `mongodb://${encodeURIComponent(username)}:${encodeURIComponent(password)}@${host}:${port}/${database}?authSource=admin`;
}

async function connect(host: string, port: number, username: string, password: string, database: string): Promise<MongoClient> {
  const client = new MongoClient(buildUri(host, port, username, password, database), {
    serverSelectionTimeoutMS: 10000,
    connectTimeoutMS: 10000,
  });
  await client.connect();
  return client;
}

export async function mongoListCollections(
  host: string, port: number, username: string, password: string, database: string,
): Promise<{ name: string; count: number }[]> {
  const client = await connect(host, port, username, password, database);
  try {
    const db = client.db(database);
    const cols = await db.listCollections().toArray();
    const result = await Promise.all(
      cols.map(async (c) => ({ name: c.name, count: await db.collection(c.name).estimatedDocumentCount() })),
    );
    return result.sort((a, b) => a.name.localeCompare(b.name));
  } finally {
    await client.close().catch(() => {});
  }
}

export async function mongoGetDocuments(
  host: string, port: number, username: string, password: string, database: string,
  collection: string, page = 0, limit = 20, filter: Record<string, any> = {},
): Promise<{ documents: any[]; total: number }> {
  const client = await connect(host, port, username, password, database);
  try {
    const coll = client.db(database).collection(collection);
    const hasFilter = Object.keys(filter).length > 0;
    const [documents, total] = await Promise.all([
      coll.find(filter).skip(page * limit).limit(limit).toArray(),
      hasFilter ? coll.countDocuments(filter) : coll.estimatedDocumentCount(),
    ]);
    // Serialize ObjectIds to strings for JSON transport
    const serialized = documents.map((d) => JSON.parse(JSON.stringify(d, (_k, v) =>
      v && typeof v === 'object' && v._bsontype === 'ObjectId' ? v.toString() : v,
    )));
    return { documents: serialized, total };
  } finally {
    await client.close().catch(() => {});
  }
}

export async function mongoDeleteDocument(
  host: string, port: number, username: string, password: string, database: string,
  collection: string, docId: string,
): Promise<void> {
  const client = await connect(host, port, username, password, database);
  try {
    await client.db(database).collection(collection).deleteOne({ _id: new ObjectId(docId) });
  } finally {
    await client.close().catch(() => {});
  }
}

export async function mongoInsertDocument(
  host: string, port: number, username: string, password: string, database: string,
  collection: string, doc: Record<string, any>,
): Promise<void> {
  const client = await connect(host, port, username, password, database);
  try {
    await client.db(database).collection(collection).insertOne(doc);
  } finally {
    await client.close().catch(() => {});
  }
}

export async function mongoUpdateDocument(
  host: string, port: number, username: string, password: string, database: string,
  collection: string, docId: string, doc: Record<string, any>,
): Promise<void> {
  const client = await connect(host, port, username, password, database);
  try {
    const { _id, ...rest } = doc;
    await client.db(database).collection(collection).replaceOne({ _id: new ObjectId(docId) }, rest);
  } finally {
    await client.close().catch(() => {});
  }
}

export async function mongoDropCollection(
  host: string, port: number, username: string, password: string, database: string,
  collection: string,
): Promise<void> {
  const client = await connect(host, port, username, password, database);
  try {
    await client.db(database).collection(collection).drop();
  } finally {
    await client.close().catch(() => {});
  }
}

export async function mongoCreateCollection(
  host: string, port: number, username: string, password: string, database: string,
  collection: string,
): Promise<void> {
  const client = await connect(host, port, username, password, database);
  try {
    await client.db(database).createCollection(collection);
  } finally {
    await client.close().catch(() => {});
  }
}

export async function mongoRunCommand(
  host: string, port: number, username: string, password: string, database: string,
  command: Record<string, any>,
): Promise<any> {
  const client = await connect(host, port, username, password, database);
  try {
    const result = await client.db(database).command(command);
    // Serialize ObjectIds/other BSON types for JSON transport, same as mongoGetDocuments
    return JSON.parse(JSON.stringify(result, (_k, v) =>
      v && typeof v === 'object' && v._bsontype === 'ObjectId' ? v.toString() : v,
    ));
  } finally {
    await client.close().catch(() => {});
  }
}
