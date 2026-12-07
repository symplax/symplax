import Redis from 'ioredis';

function makeClient(host: string, port: number, password: string, db = 0): Redis {
  return new Redis({
    host,
    port,
    password: password || undefined,
    db,
    connectTimeout: 5000,
    commandTimeout: 10000,
    lazyConnect: true,
    maxRetriesPerRequest: 1,
    tls: undefined,
  });
}

export async function redisCommand(
  host: string,
  port: number,
  password: string,
  command: string[],
  dbIndex = 0,
): Promise<unknown> {
  const client = makeClient(host, port, password, dbIndex);
  await client.connect();
  try {
    const [cmd, ...args] = command;
    return await (client as any)[cmd.toLowerCase()](...args);
  } finally {
    client.disconnect();
  }
}

export interface RedisKeyInfo {
  key: string;
  type: string;
  ttl: number;
}

export async function redisListKeys(
  host: string,
  port: number,
  password: string,
  dbIndex = 0,
): Promise<RedisKeyInfo[]> {
  const client = makeClient(host, port, password, dbIndex);
  await client.connect();
  try {
    const keys: string[] = [];
    let cursor = '0';
    do {
      const [next, batch] = await client.scan(cursor, 'COUNT', 500);
      cursor = next;
      keys.push(...batch);
    } while (cursor !== '0');

    if (keys.length === 0) return [];

    // Pipeline TYPE + TTL for every key in one round trip
    const pipeline = client.pipeline();
    for (const k of keys) {
      pipeline.type(k);
      pipeline.ttl(k);
    }
    const results = await pipeline.exec();

    return keys.map((key, i) => ({
      key,
      type: (results?.[i * 2]?.[1] as string) ?? 'unknown',
      ttl: (results?.[i * 2 + 1]?.[1] as number) ?? -1,
    }));
  } finally {
    client.disconnect();
  }
}

export async function redisConfigGetAll(
  host: string,
  port: number,
  password: string,
): Promise<{ key: string; value: string }[]> {
  const client = makeClient(host, port, password);
  await client.connect();
  try {
    const raw = await client.config('GET', '*') as string[];
    const vars: { key: string; value: string }[] = [];
    for (let i = 0; i < raw.length - 1; i += 2) {
      vars.push({ key: raw[i], value: raw[i + 1] });
    }
    return vars;
  } finally {
    client.disconnect();
  }
}
