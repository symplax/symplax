#!/usr/bin/env node
import { createRequire } from 'node:module';
import { Command, CommanderError } from 'commander';
import { CliError } from './api.js';
import { fail, setJsonMode } from './output.js';
import { login, logout, whoami } from './commands/auth.js';
import { deploy, listApps, logs, restart, rollback } from './commands/apps.js';
import { createDatabase, listDatabases, listServers } from './commands/infra.js';
import { createApp } from './commands/create.js';
import { importEnv, listEnv, setEnv, unsetEnv } from './commands/env.js';
import { addCron, cronLogs, editCron, listCron, pauseCron, removeCron, resumeCron } from './commands/cron.js';
import { domainStatus, setDomain } from './commands/domain.js';
import { serveMcp } from './mcp.js';

const { version } = createRequire(import.meta.url)('../package.json') as { version: string };

const program = new Command()
  .name('symplax')
  .description('Deploy and manage your Symplax apps from the terminal.')
  .version(version, '-v, --version')
  .option('--json', 'print machine-readable JSON')
  .option('--api-url <url>', 'API to talk to (or SYMPLAX_API_URL)')
  .showHelpAfterError('(run `symplax --help` for usage)')
  .addHelpText('after', `
Examples:
  $ symplax login
  $ symplax apps
  $ symplax deploy my-api
  $ symplax deploy                # pick from a list
  $ symplax logs my-api --tail 100
  $ symplax db create main --engine postgres@17
  $ symplax apps create my-api --repo acme/my-api --db main --env-file .env
  $ symplax env set my-api NODE_ENV=production
  $ symplax cron add my-api --schedule "*/10 * * * *" --command "node jobs/sync.js"
  $ symplax domain set my-api api.example.com
  $ claude mcp add --scope user symplax -- npx -y symplax@latest mcp        # let your AI assistant use Symplax
  $ SYMPLAX_API_KEY=sk_live_... symplax deploy my-api   # in CI

Docs: https://docs.symplax.com/cli/overview`)
  .hook('preAction', (cmd) => setJsonMode(Boolean(cmd.optsWithGlobals().json)))
  .exitOverride();

/** Every command gets the global flags merged into its own. */
const run = <A extends unknown[]>(fn: (...args: [...A, any]) => Promise<void>) =>
  async (...args: unknown[]) => {
    const cmd = args[args.length - 1] as Command;
    const opts = cmd.optsWithGlobals();
    await fn(...(args.slice(0, -2) as A), opts);
  };

program.command('login').description('sign in through your browser')
  .option('--no-browser', 'print the link instead of opening a browser')
  .option('--ai', 'suggest the permissions an AI assistant needs to make changes (for symplax mcp)')
  .option('--with-token', 'read an API key from stdin instead, for CI and scripts')
  .action(run(login));
program.command('logout').description('forget the saved API key').action(run(logout));
program.command('whoami').description('show the account and key in use').action(run(whoami));

const collect = (value: string, all: string[]) => [...all, value];

const apps = program.command('apps').description('list and create apps').action(run(listApps));
apps.command('list').alias('ls').description('list your apps').action(run(listApps));
apps.command('create <name>').description('create an app from a GitHub repository and deploy it')
  .requiredOption('-r, --repo <repo>', 'owner/repo or its GitHub address')
  .option('-b, --branch <branch>', 'branch to deploy', 'main')
  .option('-s, --server <server>', 'server name or id (needed when you have more than one)')
  .option('-p, --port <port>', 'port the app listens on (default 3000)')
  .option('--root <path>', 'folder the app is in, for a monorepo')
  .option('--release <command>', 'run before each new version starts, e.g. a migration')
  .option('--db <database>', 'link a database: sets DATABASE_URL (or MYSQL_URL, REDIS_URL...) before the first build')
  .option('-e, --env <KEY=value>', 'an environment variable; repeat for more', collect, [])
  .option('--env-file <path>', 'read environment variables from a .env file')
  .option('--no-follow', 'create it and return without following the first deploy')
  .option('--timeout <minutes>', 'stop following after this long', '30')
  .action(run(createApp));
program.command('ls', { hidden: true }).action(run(listApps));
program.command('deploy [app]').description('deploy the latest code and follow it until it is live')
  .option('--no-follow', 'start the deploy and return straight away')
  .option('--timeout <minutes>', 'stop following after this long', '30')
  .action(run(deploy));
program.command('logs [app]').description("show an app's recent logs")
  .option('-n, --tail <lines>', 'how many lines', '200')
  .action(run(logs));
program.command('restart [app]').description('restart an app').action(run(restart));
program.command('rollback [app]').description('go back to the last good deploy').action(run(rollback));
program.command('servers').description('list your servers').action(run(listServers));

const db = program.command('db').description('manage databases');
db.command('list').alias('ls').description('list your databases').action(run(listDatabases));
db.command('create <name>').description('create a database')
  .requiredOption('-e, --engine <engine>', 'postgres, mysql, mariadb, mongodb, redis, valkey or clickhouse; add @version, e.g. postgres@17')
  .option('--db-version <version>', 'engine version, if not given with @')
  .option('-s, --server <server>', 'server name or id (needed when you have more than one)')
  .action(run(createDatabase));

const env = program.command('env').description("manage an app's environment variables");
env.command('list [app]', { isDefault: true }).alias('ls').description('list the variables (values need the secrets:read scope)').action(run(listEnv));
env.command('set <app> <pairs...>').description('set one or more KEY=value').action(run(setEnv));
env.command('unset <app> <keys...>').description('remove one or more variables').action(run(unsetEnv));
env.command('import <app> [file]').description('set every variable in a .env file (default ./.env)').action(run(importEnv));

const cron = program.command('cron').description("manage an app's cron jobs (Pro plan or higher)");
cron.command('list [app]', { isDefault: true }).alias('ls').description('list the cron jobs and how they last ran').action(run(listCron));
cron.command('add <app>').description('schedule a command to run inside the app')
  .requiredOption('--schedule <cron>', 'five-field cron expression, e.g. "*/10 * * * *"')
  .requiredOption('--command <command>', 'what to run, e.g. "node jobs/sync.js"')
  .option('--name <name>', 'a name to tell it apart (default: from the command)')
  .action(run(addCron));
cron.command('edit <app> <job>').description('change a job\'s schedule, command or name')
  .option('--schedule <cron>', 'new schedule').option('--command <command>', 'new command').option('--name <name>', 'new name')
  .action(run(editCron));
cron.command('pause <app> <job>').description('stop a job from running until resumed').action(run(pauseCron));
cron.command('resume <app> <job>').description('start a paused job again').action(run(resumeCron));
cron.command('logs <app> <job>').description('recent runs and their output')
  .option('-n, --limit <runs>', 'how many runs, up to 50', '10')
  .action(run(cronLogs));
cron.command('rm <app> <job>', { hidden: true }).action(run(removeCron));

const domain = program.command('domain').description("an app's custom domain");
domain.command('status [app]', { isDefault: true }).description('what DNS record to create, and whether HTTPS works').action(run(domainStatus));
domain.command('set <app> <domain>').description('use your own domain, with HTTPS set up for you').action(run(setDomain));

program.command('mcp').description('serve Symplax as tools for an AI assistant (Claude Code, Cursor, Codex) over MCP')
  .addHelpText('after', `
Add it to your assistant once, then ask it to deploy, read logs or set up a database:
  Claude Code   claude mcp add --scope user symplax -- npx -y symplax@latest mcp
  Codex         codex mcp add symplax -- npx -y symplax@latest mcp
  Cursor        add to ~/.cursor/mcp.json: { "mcpServers": { "symplax": { "command": "npx", "args": ["-y", "symplax@latest", "mcp"] } } }
It uses your \`symplax login\` (or SYMPLAX_API_KEY), and can do only what that key's scopes allow.
To let it make changes, log in with: symplax login --ai`)
  .action(async (_opts: unknown, cmd: Command) => serveMcp(version, cmd.optsWithGlobals()));

async function main() {
  try {
    await program.parseAsync(process.argv);
  } catch (err) {
    if (err instanceof CommanderError) {
      // Help and --version exit 0; a usage mistake exits 2, as Unix tools do.
      process.exit(err.exitCode === 0 ? 0 : 2);
    }
    if (err instanceof CliError) {
      fail(err.message);
      process.exit(err.exitCode);
    }
    fail(err instanceof Error ? err.message : String(err));
    process.exit(1);
  }
}

main();
