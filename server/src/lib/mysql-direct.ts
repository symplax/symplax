import mysql from 'mysql2/promise';

interface MysqlQueryResult {
  rows: Record<string, any>[];
  fields: string[];
  rowCount: number;
  commandTag: string | null;
  durationMs: number;
}

export async function mysqlQuery(
  host: string,
  port: number,
  database: string,
  username: string,
  password: string,
  sql: string,
  timeoutMs = 10000,
): Promise<MysqlQueryResult> {
  const conn = await mysql.createConnection({
    host,
    port,
    database,
    user: username,
    password,
    connectTimeout: timeoutMs,
    multipleStatements: true,
  });

  try {
    const t0 = Date.now();
    const [rows, fields] = await conn.query(sql);
    const durationMs = Date.now() - t0;
    const isResultSet = Array.isArray(rows) && (rows.length === 0 || typeof (rows[0] as any) === 'object' && !('affectedRows' in (rows[0] as any)));
    if (isResultSet) {
      const fieldNames = Array.isArray(fields) ? (fields as any[]).map((f: any) => f.name) : [];
      return {
        rows: rows as Record<string, any>[],
        fields: fieldNames,
        rowCount: (rows as any[]).length,
        commandTag: null,
        durationMs,
      };
    }
    // DML - OkPacket
    const ok = rows as any;
    return {
      rows: [],
      fields: [],
      rowCount: ok.affectedRows ?? 0,
      commandTag: `${ok.affectedRows ?? 0} row(s) affected`,
      durationMs,
    };
  } finally {
    await conn.end().catch(() => {});
  }
}
