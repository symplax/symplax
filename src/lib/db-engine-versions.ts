/**
 * The database versions the create forms offer, newest first.
 *
 * Mirrors ENGINE_VERSIONS in server/src/lib/db-engines.ts, and the server
 * refuses anything else. There are two create forms (the Databases page and a
 * server's Databases tab), and they each carried their own copy of the engine
 * list, so a change made to one never reached the other. They share this now,
 * and a test keeps it equal to the server's list.
 *
 * Postgres 18 and MySQL 9 need agent 2.1.46; see the server file for why.
 */
export const ENGINE_VERSIONS: Record<string, string[]> = {
  POSTGRES: ['18', '17', '16', '15'],
  REDIS: ['8', '7'],
  MYSQL: ['9', '8.4', '8.0'],
  MARIADB: ['12', '11', '10'],
  VALKEY: ['9', '8', '7'],
  RABBITMQ: ['3'],
  CLICKHOUSE: ['24'],
  MONGODB: ['8', '7', '6'],
};

export const hasVersionChoice = (engineId: string | undefined | null): boolean =>
  !!engineId && (ENGINE_VERSIONS[engineId]?.length ?? 0) > 1;
