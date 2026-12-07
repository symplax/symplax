import { Api, CliError } from '../api.js';
import { chooseServer, type Database, type Server } from '../resolve.js';
import { c, dot, json, jsonMode, print, success, table } from '../output.js';

export async function listServers(opts: { apiUrl?: string }) {
  const { servers } = await new Api(opts).get<{ servers: Server[] }>('/servers');
  if (jsonMode) return json(servers);
  if (servers.length === 0) return print('No servers in this workspace yet.');
  table(['', 'NAME', 'STATUS', 'IP'], servers.map((s) => [dot(s.status), c.bold(s.name), s.status, s.ipAddress ?? '']));
}

export async function listDatabases(opts: { apiUrl?: string }) {
  const { databases } = await new Api(opts).get<{ databases: Database[] }>('/databases');
  if (jsonMode) return json(databases);
  if (databases.length === 0) return print('No databases in this workspace yet.');
  table(['', 'NAME', 'ENGINE', 'STATUS', 'SERVER'], databases.map((d) => [dot(d.status), c.bold(d.name), `${d.engine.toLowerCase()}${d.version ? ` ${d.version}` : ''}`, d.status, d.server?.name ?? '']));
}

const ENGINES = ['postgres', 'mysql', 'mariadb', 'mongodb', 'redis', 'valkey', 'clickhouse'];

export async function createDatabase(name: string, opts: { engine: string; dbVersion?: string; server?: string; apiUrl?: string }) {
  // postgres@17, the way npm and docker users already write a version.
  const [engineName, atVersion] = opts.engine.toLowerCase().split('@');
  const engine = engineName;
  const version = atVersion || opts.dbVersion;
  if (!ENGINES.includes(engine)) throw new CliError(`Unknown engine "${opts.engine}". Choose one of: ${ENGINES.join(', ')}.`, 2);
  const api = new Api(opts);
  const server = await chooseServer(api, opts.server, 'a database');

  const res = await api.post<{ database: Database }>('/databases', {
    name, engine: engine.toUpperCase(), serverId: server.id, ...(version ? { version } : {}),
  });
  if (jsonMode) return json(res.database ?? res);
  success(`Creating ${engine} database ${c.bold(name)} on ${c.bold(server.name)}. It is ready in about a minute; see it with \`symplax db list\`.`);
}
