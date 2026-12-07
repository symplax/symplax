'use client';

import { useState, type ReactNode } from 'react';
import { Check, Copy } from 'lucide-react';
import { useMode } from './mode-context';
import type { ModeId } from './modes';
import { ScrollStage } from './scroll-stage';

/**
 * The four ways to drive Symplax without the dashboard: the CLI, the API, CI, and an AI assistant. Every command
 * and endpoint here is the real one (the CLI's README, the API docs, the CI guide), and a self-hosted install is
 * shown with its own address, since the CLI and the API default to Symplax Cloud's. Apps is not built, and has no
 * CLI or API yet, so it does not get this section.
 */

type Surface = {
  id: string;
  name: string;
  line: string;
  file: string;
  code: string;
  /** What the command prints, in a small markup: {g|green} {d|dim} {c|cyan} {b|bold}. */
  output?: string[];
  /** The lines the CLI draws a rounded box around at the end. */
  box?: string[];
  docs: { label: string; href: string };
};

const SELF_URL = 'https://symplax.example.com/api';

/** What `symplax deploy my-api` prints when it ends well (cli/src/commands/apps.ts): the phases, then the box. */
const DEPLOY_OUTPUT = [
  '',
  '{g|⬢} {b|symplax}  {d|deploying} {b|my-api}',
  '',
  '{g|✓} Preparing {d|4s}',
  '{g|✓} Building {d|41s}',
  '{g|✓} Starting on your server {d|6s}',
  '{g|✓} Checking it is healthy {d|3s}',
];
const DEPLOY_BOX = ['{g|✓} {b|my-api} is live', '{c|https://my-api.symplax.app}', '{d|deployed in 54s}'];

function surfaces(mode: ModeId): Surface[] {
  const own = mode === 'self-hosted';
  const base = own ? SELF_URL : 'https://api.symplax.com/api';
  return [
    {
      id: 'cli',
      name: 'The CLI',
      line: 'Deploy, follow the build, read logs, set variables and roll back, from your terminal.',
      file: 'Terminal',
      code: own
        ? `$ npm install -g symplax
$ export SYMPLAX_API_URL=${SELF_URL}
$ export SYMPLAX_API_KEY=sk_live_...
$ symplax deploy my-api`
        : `$ npm install -g symplax
$ symplax login
$ symplax deploy my-api`,
      output: DEPLOY_OUTPUT,
      box: DEPLOY_BOX,
      docs: { label: 'CLI docs', href: 'https://docs.symplax.com/cli/overview' },
    },
    {
      id: 'api',
      name: 'The API',
      line: 'Every action has an endpoint. A key carries only the scopes you give it, and no key can delete anything.',
      file: 'curl',
      code: `# Start a new build of the latest commit
$ curl -X POST ${base}/deployments/$APP_ID/redeploy \\
    -H "Authorization: Bearer $SYMPLAX_API_KEY"

# Read the app's recent logs
$ curl "${base}/deployments/$APP_ID/logs?tail=200" \\
    -H "Authorization: Bearer $SYMPLAX_API_KEY"`,
      docs: { label: 'API reference', href: 'https://docs.symplax.com/api/endpoints' },
    },
    {
      id: 'ci',
      name: 'Your CI',
      line: 'Deploy only after your tests pass, with one key, and fail the job if the deploy fails.',
      file: 'GitHub Actions',
      code: `# .github/workflows/deploy.yml, as the last step after your tests
- run: npm test
- run: npx symplax deploy my-api
  env:
    SYMPLAX_API_KEY: \${{ secrets.SYMPLAX_API_KEY }}${own ? `\n    SYMPLAX_API_URL: ${SELF_URL}` : ''}`,
      docs: { label: 'Deploy from CI', href: 'https://docs.symplax.com/cli/ci' },
    },
    {
      id: 'ai',
      name: 'AI assistants',
      line: 'Claude Code, Cursor and Codex can deploy, read logs and set variables through the built-in MCP server.',
      file: 'Terminal',
      code: `${own ? '# Reads SYMPLAX_API_URL and SYMPLAX_API_KEY from your environment.\n' : '# Log in once with: symplax login\n'}
# Claude Code
$ claude mcp add --scope user symplax -- npx -y symplax@latest mcp

# Codex
$ codex mcp add symplax -- npx -y symplax@latest mcp

# Cursor, in ~/.cursor/mcp.json
{
  "mcpServers": {
    "symplax": { "command": "npx", "args": ["-y", "symplax@latest", "mcp"] }
  }
}`,
      docs: { label: 'MCP docs', href: 'https://docs.symplax.com/cli/mcp' },
    },
  ];
}

const MARKS: Record<string, string> = { g: 'text-emerald-500', d: 'text-muted-foreground/60', c: 'text-cyan-500', b: 'font-bold' };

/** A line of output with its green, dim, cyan and bold parts. */
function Rich({ line }: { line: string }): ReactNode {
  return (
    <>
      {line.split(/(\{[gdcb]\|[^}]*\})/).map((part, i) => {
        const m = /^\{([gdcb])\|([^}]*)\}$/.exec(part);
        return m ? <span key={i} className={MARKS[m[1]]}>{m[2]}</span> : <span key={i}>{part}</span>;
      })}
    </>
  );
}

/** A line of code with its prompt, strings and comments picked out. */
function Code({ line }: { line: string }): ReactNode {
  const prompt = line.startsWith('$ ');
  const rest = prompt ? line.slice(2) : line;
  const parts = rest.split(/("[^"]*"|#.*$)/);
  return (
    <>
      {prompt && <span className="select-none text-primary">$ </span>}
      {parts.map((part, i) =>
        part.startsWith('#') ? (
          <span key={i} className="text-muted-foreground/60">{part}</span>
        ) : part.startsWith('"') ? (
          <span key={i} className="text-primary">{part}</span>
        ) : (
          <span key={i}>{part}</span>
        ),
      )}
    </>
  );
}

export function DevelopersSection() {
  const { mode } = useMode();
  const [active, setActive] = useState(0);
  const [copied, setCopied] = useState(false);

  if (mode === 'apps') return null;

  const all = surfaces(mode);
  const current = all[active];
  const codeLines = current.code.split('\n');

  const copy = async () => {
    try {
      // What to paste: the commands, without the prompt.
      await navigator.clipboard.writeText(current.code.split('\n').map((l) => (l.startsWith('$ ') ? l.slice(2) : l)).join('\n'));
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      // Clipboard blocked: the code is on screen to select.
    }
  };

  return (
    <section id="developers" className="relative border-t border-border py-24 lg:py-32">
      <ScrollStage className="mx-auto max-w-7xl px-6 lg:px-12">
        {/* The hero's headline tuning: Geist, medium weight, tight. */}
        <h2
          style={{ fontSize: 'clamp(2rem, 3.6vw, 3.25rem)', fontWeight: 500, letterSpacing: '-0.045em', lineHeight: 1 }}
          className="parallax-heading font-display text-foreground"
        >
          <span className="block">Ship from</span>
          <span className="block text-primary">your terminal.</span>
        </h2>
        <p style={{ textWrap: 'balance' }} className="mt-6 max-w-xl text-lg leading-relaxed text-muted-foreground">
          Everything the dashboard does, from a CLI, an API key, your CI or an AI assistant.
        </p>

        {/* The list and the code start level with each other. */}
        <div className="mt-12 grid items-start gap-8 lg:grid-cols-[minmax(0,26rem)_minmax(0,1fr)] lg:gap-12">
          <div className="fx-from-left">
            <div role="tablist" aria-label="Ways to use Symplax from code" className="overflow-hidden rounded-xl border border-border">
              {all.map((s, i) => (
                <button
                  key={s.id}
                  type="button"
                  role="tab"
                  aria-selected={i === active}
                  onClick={() => setActive(i)}
                  className={`block w-full border-border px-5 py-4 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring [&:not(:first-child)]:border-t ${
                    i === active ? 'bg-foreground/[0.04]' : 'hover:bg-foreground/[0.02]'
                  }`}
                >
                  <span className={`block text-base font-medium ${i === active ? 'text-foreground' : 'text-muted-foreground'}`}>{s.name}</span>
                  <span className="mt-1 block text-sm leading-relaxed text-muted-foreground">{s.line}</span>
                </button>
              ))}
            </div>
          </div>

          <div className="fx-from-right flex min-w-0 flex-col lg:pt-0">
            <div role="tabpanel" className="overflow-hidden rounded-xl border border-border bg-card">
              <div className="flex items-center justify-between gap-4 border-b border-border px-5 py-3">
                <span className="truncate font-mono text-xs text-muted-foreground">{current.file}</span>
                <button
                  type="button"
                  onClick={copy}
                  aria-label={copied ? 'Copied' : 'Copy the code'}
                  className="shrink-0 text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                >
                  {copied ? <Check className="h-4 w-4 text-primary" /> : <Copy className="h-4 w-4" />}
                </button>
              </div>
              <pre key={`${mode}-${current.id}`} className="min-h-[9rem] overflow-x-auto bg-background px-5 py-5 font-mono text-[13px] leading-6 text-foreground">
                {codeLines.map((line, i) => (
                  <div key={i} className="mode-in whitespace-pre" style={{ animationDelay: `${i * 70}ms` }}>
                    <Code line={line} />
                    {line === '' && '\u00a0'}
                  </div>
                ))}
                {current.output?.map((line, i) => (
                  <div key={`o${i}`} className="mode-in whitespace-pre" style={{ animationDelay: `${codeLines.length * 70 + 400 + i * 220}ms` }}>
                    <Rich line={line} />
                    {line === '' && '\u00a0'}
                  </div>
                ))}
                {current.box && (
                  <div
                    className="mode-in mt-4 w-fit rounded-lg border border-emerald-500/60 px-4 py-2 leading-6"
                    style={{ animationDelay: `${codeLines.length * 70 + 400 + (current.output?.length ?? 0) * 220 + 200}ms` }}
                  >
                    {current.box.map((line, i) => (
                      <div key={i} className="whitespace-pre">
                        <Rich line={line} />
                      </div>
                    ))}
                  </div>
                )}
              </pre>
            </div>
            <a
              href={current.docs.href}
              className="mt-4 inline-block text-sm text-muted-foreground underline-offset-4 transition-colors hover:text-foreground hover:underline"
            >
              {current.docs.label}
            </a>
          </div>
        </div>
      </ScrollStage>
    </section>
  );
}
