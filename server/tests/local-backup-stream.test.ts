/**
 * Downloading a backup kept on a server's own disk: the agent sends it to the
 * API, which pipes it straight into the browser's download. Run against the
 * real route on a real port, with the browser and the agent as plain HTTP.
 *
 *     npx tsx tests/local-backup-stream.test.ts
 */
import express from 'express';
import http from 'http';
import { AddressInfo } from 'net';
import backupStream from '../src/routes/backup-stream.routes';
import { createLocalDownload, failLocalDownload } from '../src/lib/local-backup-stream';

let passed = 0;
const failures: string[] = [];
function check(name: string, ok: boolean, detail = '') {
  if (ok) { passed++; console.log(`ok    ${name}`); }
  else { failures.push(name); console.log(`FAIL  ${name}${detail ? `\n        ${detail}` : ''}`); }
}

function request(port: number, method: string, path: string, body?: Buffer, headers: Record<string, string> = {}) {
  return new Promise<{ status: number; headers: http.IncomingHttpHeaders; body: Buffer }>((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, method, path, headers: body ? { 'Content-Length': String(body.length), 'Content-Type': 'application/octet-stream', ...headers } : headers }, (res) => {
      const chunks: Buffer[] = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode!, headers: res.headers, body: Buffer.concat(chunks) }));
    });
    req.on('error', reject);
    if (body) req.end(body); else req.end();
  });
}

async function main() {
  const app = express();
  app.use(express.json());
  app.use('/api/backup-stream', backupStream);
  const server = app.listen(0);
  const port = (server.address() as AddressInfo).port;
  const dump = Buffer.from('-- pg dump\n'.repeat(5000));

  // Browser first, as it is in practice: the agent picks the action up a moment later.
  let t = createLocalDownload('srv1', '1795.sql.gz');
  const browser = request(port, 'GET', `/api/backup-stream/${t}`);
  await new Promise((r) => setTimeout(r, 200));
  const agent = await request(port, 'PUT', `/api/backup-stream/${t}/upload`, dump, { 'x-server-id': 'srv1' });
  const got = await browser;
  check('the browser gets the backup the agent sends, byte for byte', got.status === 200 && got.body.equals(dump), `status ${got.status}, ${got.body.length} bytes`);
  check('as a download with its name', String(got.headers['content-disposition']).includes('attachment; filename="1795.sql.gz"'));
  check('and the agent is told it went', agent.status === 200);
  check('the link works once', (await request(port, 'GET', `/api/backup-stream/${t}`)).status === 404);

  // Agent first works too.
  t = createLocalDownload('srv1', 'a.tar.gz');
  const early = request(port, 'PUT', `/api/backup-stream/${t}/upload`, dump, { 'x-server-id': 'srv1' });
  await new Promise((r) => setTimeout(r, 200));
  const late = await request(port, 'GET', `/api/backup-stream/${t}`);
  check('it also works when the agent gets there first', late.status === 200 && late.body.equals(dump) && (await early).status === 200);

  t = createLocalDownload('srv1', 'a.tar.gz');
  check('another server cannot answer for it', (await request(port, 'PUT', `/api/backup-stream/${t}/upload`, dump, { 'x-server-id': 'srv2' })).status === 404);
  check('a made-up token gets nothing', (await request(port, 'GET', `/api/backup-stream/${'0'.repeat(48)}`)).status === 404);

  t = createLocalDownload('srv1', 'gone.tar.gz');
  const waiting = request(port, 'GET', `/api/backup-stream/${t}`);
  await new Promise((r) => setTimeout(r, 200));
  failLocalDownload(t, 'That backup is no longer on this server');
  const failed = await waiting;
  check('when the agent cannot send it, the browser is told why at once', failed.status === 404 && failed.body.toString().includes('no longer on this server'), failed.body.toString());

  // Cloudflare sits in front of the API and refuses Python's default user agent
  // with a 403, which is how the first real download failed.
  const agent2: string = (await import('../src/lib/agent-template')).agentScript;
  const send = agent2.slice(agent2.indexOf("atype == 'backup_send_local'"), agent2.indexOf("atype == 'backup_delete_local'"));
  check('the agent sends its own user agent with the upload, so Cloudflare lets it through', send.includes("'User-Agent': 'SymplaxAgent/'"));

  server.close();
  console.log(`\n${passed} passed, ${failures.length} failed`);
  process.exit(failures.length ? 1 : 0);
}
main();
