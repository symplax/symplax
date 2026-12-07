/**
 * Icon and colour for a database engine.
 *
 * The same mapping was written out inline in the databases page, the server
 * databases tab, both discovery panels, the backups list and the manage page.
 * Adding the compose import preview would have made it eight copies, and the
 * preview is the one place where being wrong is most visible: it is the screen
 * that tells someone what is about to be created on their server.
 *
 * Values are taken from the databases page, which is what a user has already
 * seen before they ever reach an import, so a Postgres service looks the same
 * in the preview as it will on the page it becomes.
 *
 * Deliberately not a list of what Symplax can provision. ENGINE_CONFIG on the
 * server is that list, and it includes RabbitMQ, which has no management page
 * and is hidden from the create dropdowns. This answers the narrower question
 * of how to draw an engine that is already on screen.
 */

export interface EngineStyle {
  /** Iconify id. */
  icon: string;
  /** Display name, properly cased: "PostgreSQL", not "POSTGRES". */
  label: string;
  /** Tailwind text colour, matching the databases page. */
  color: string;
}

const ENGINE_STYLES: Record<string, EngineStyle> = {
  POSTGRES: { icon: 'logos:postgresql', label: 'PostgreSQL', color: 'text-blue-500' },
  REDIS: { icon: 'logos:redis', label: 'Redis', color: 'text-red-500' },
  MYSQL: { icon: 'logos:mysql-icon', label: 'MySQL', color: 'text-sky-600' },
  MARIADB: { icon: 'logos:mariadb-icon', label: 'MariaDB', color: 'text-rose-600' },
  VALKEY: { icon: 'selfhst:valkey', label: 'Valkey', color: 'text-violet-500' },
  CLICKHOUSE: { icon: 'simple-icons:clickhouse', label: 'ClickHouse', color: 'text-yellow-500' },
  MONGODB: { icon: 'logos:mongodb-icon', label: 'MongoDB', color: 'text-green-600' },
};

/**
 * Falls back to a generic database glyph rather than nothing, so an engine
 * added on the server before this map is updated still renders a row.
 */
export function engineStyle(engine: string): EngineStyle {
  return (
    ENGINE_STYLES[engine?.toUpperCase()] ?? {
      icon: 'tabler:database',
      label: engine ? engine.charAt(0) + engine.slice(1).toLowerCase() : 'Database',
      color: 'text-blue-500',
    }
  );
}
