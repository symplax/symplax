import { Client, QueryResult } from 'pg';

interface PgQueryResult {
  rows: Record<string, any>[];
  fields: string[];
  commandTag: string | null;
  rowCount: number;
  durationMs: number;
}

export async function pgQuery(
  host: string,
  port: number,
  database: string,
  username: string,
  password: string,
  sql: string,
  timeoutMs = 10000,
): Promise<PgQueryResult> {
  const client = new Client({
    host,
    port,
    database,
    user: username,
    password,
    connectionTimeoutMillis: timeoutMs,
    query_timeout: timeoutMs,
    ssl: false,
  });

  await client.connect();
  try {
    const t0 = Date.now();
    const raw = await client.query(sql);
    const durationMs = Date.now() - t0;
    // Multi-statement queries return an array; take the last result
    const result: QueryResult = Array.isArray(raw) ? raw[raw.length - 1] : raw;
    const isDml = result.command && ['INSERT', 'UPDATE', 'DELETE', 'CREATE', 'DROP', 'ALTER', 'TRUNCATE'].includes(result.command);
    const hasReturnedRows = (result.rows?.length ?? 0) > 0;
    return {
      rows: result.rows ?? [],
      fields: (result.fields ?? []).map((f) => f.name),
      // Don't set commandTag if rows were returned (e.g. INSERT ... RETURNING *)
      commandTag: isDml && !hasReturnedRows ? `${result.command} ${result.rowCount ?? 0}` : null,
      rowCount: result.rowCount ?? result.rows?.length ?? 0,
      durationMs,
    };
  } finally {
    await client.end().catch(() => {});
  }
}
