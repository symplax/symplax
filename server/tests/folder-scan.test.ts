/**
 * The folders offered for an app come from the branch being deployed. The scan always read the default branch, so a
 * folder that only exists on the picked branch was never offered, and one deleted there still was.
 *
 * GitHub is stood in for, so this needs no network and no database.
 *
 *     npx tsx tests/folder-scan.test.ts
 */
process.env.DATABASE_URL ||= 'postgresql://unused:unused@127.0.0.1:1/unused';
process.env.JWT_SECRET ||= 'scratch';
process.env.ENCRYPTION_KEY ||= 'a'.repeat(64);

let passed = 0;
const failures: string[] = [];
function check(name: string, condition: boolean, detail: unknown = '') {
  if (condition) { passed++; console.log(`ok    ${name}`); }
  else { failures.push(name); console.log(`FAIL  ${name}\n        ${JSON.stringify(detail)?.slice(0, 300)}`); }
}

// What is on each branch.
const pkg = '{"scripts":{"start":"node ."},"dependencies":{"express":"1"}}';
const branches: Record<string, Record<string, string>> = {
  main: { 'old-api/package.json': pkg },
  next: { 'new-api/package.json': pkg, 'new-api/Dockerfile': 'FROM node\nEXPOSE 4321\n' },
};

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
globalThis.fetch = (async (input: any) => {
  const url = new URL(String(input?.url ?? input));
  const path = decodeURIComponent(url.pathname);
  const ref = url.searchParams.get('ref') || 'main';
  if (path === '/repos/o/r') return json({ default_branch: 'main' });
  const branch = path.match(/^\/repos\/o\/r\/branches\/(.+)$/)?.[1];
  if (branch) return branches[branch] ? json({ commit: { commit: { tree: { sha: branch } } } }) : json({ message: 'Not Found' }, 404);
  const tree = path.match(/^\/repos\/o\/r\/git\/trees\/(.+)$/)?.[1];
  if (tree) return json({ truncated: false, tree: Object.keys(branches[tree] ?? {}).map((p) => ({ path: p, type: 'blob' })) });
  const file = path.match(/^\/repos\/o\/r\/contents\/(.+)$/)?.[1];
  if (file && branches[ref]?.[file] !== undefined) return json({ type: 'file', content: Buffer.from(branches[ref][file]).toString('base64') });
  return json({ message: 'Not Found' }, 404);
}) as typeof fetch;

async function main() {
  const { GitHubService } = await import('../src/services/github.service');
  const paths = (found: any[]) => found.map((f) => f.path).sort();

  const byDefault: any[] = await GitHubService.detectBackendFolders('token', 'o', 'r');
  check('without a branch the default one is read', paths(byDefault).join() === 'old-api', byDefault);

  const picked: any[] = await (GitHubService as any).detectBackendFolders('token', 'o', 'r', 'next');
  check('with a branch, that branch is read', paths(picked).join() === 'new-api', picked);
  check('its files too, not the default branch\'s', JSON.stringify(picked).includes('4321'), picked);

  console.log(`\n${passed} passed, ${failures.length} failed`);
  process.exit(failures.length ? 1 : 0);
}
main();
