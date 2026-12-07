/** The variable an app reads for each engine. The server decides this too, in db-connection.ts. */
export function databaseEnvKey(engine: string): string {
  return ({
    REDIS: 'REDIS_URL', VALKEY: 'REDIS_URL',
    POSTGRES: 'DATABASE_URL',
    MYSQL: 'MYSQL_URL', MARIADB: 'MYSQL_URL',
    MONGODB: 'MONGODB_URL',
    RABBITMQ: 'AMQP_URL',
    CLICKHOUSE: 'CLICKHOUSE_URL',
  } as Record<string, string>)[engine] ?? 'DATABASE_URL';
}
