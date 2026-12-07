/**
 * Icon and colours for an app's framework or language.
 *
 * There were five copies of this and they had drifted apart: the two backups
 * views knew nine frameworks, Activity knew fourteen but had no styling, and
 * only this one carried the deliberate rule that a folder named `docker-*` is
 * not a "Docker app" - it has a language of its own. So the same deployment
 * could render as Node on one page and as a bare archive glyph on another.
 *
 * This is AppCard's version, which was the most complete, promoted to the one
 * implementation. Callers that only want the icon read `.icon`; callers that
 * want a tile read `.bgFill` too.
 *
 * Marketplace apps do not come through here at all - they have neither a
 * framework nor a repository to detect from, and their identity comes from
 * marketplace-apps.ts instead.
 */

export interface FrameworkStyle {
  icon: string | null;
  color: string;
  glow: string;
  bgFill: string;
}

export function getFrameworkStyle(
  framework?: string | null,
  name?: string | null,
  gitUrl?: string | null
): FrameworkStyle {
  const f = framework?.toLowerCase() || '';
  const CFG = {
    next:    { icon: 'logos:nextjs-icon', color: 'text-zinc-100',   glow: 'bg-zinc-100/10',   bgFill: 'bg-zinc-800/80' },
    nuxt:    { icon: 'logos:nuxt-icon',   color: 'text-emerald-400', glow: 'bg-emerald-400/10', bgFill: 'bg-emerald-500/15' },
    nest:    { icon: 'logos:nestjs',      color: 'text-red-500',    glow: 'bg-red-500/10',    bgFill: 'bg-red-500/15' },
    react:   { icon: 'logos:react',       color: 'text-cyan-400',   glow: 'bg-cyan-400/10',   bgFill: 'bg-cyan-500/15' },
    node:    { icon: 'logos:nodejs-icon', color: 'text-emerald-400', glow: 'bg-emerald-400/10', bgFill: 'bg-emerald-500/15' },
    python:  { icon: 'logos:python',      color: 'text-blue-400',   glow: 'bg-blue-400/10',   bgFill: 'bg-blue-500/15' },
    go:      { icon: 'logos:go',          color: 'text-blue-300',   glow: 'bg-blue-300/10',   bgFill: 'bg-blue-400/15' },
    ruby:    { icon: 'logos:ruby',        color: 'text-red-500',    glow: 'bg-red-500/10',    bgFill: 'bg-red-500/15' },
    php:     { icon: 'logos:php',         color: 'text-indigo-400', glow: 'bg-indigo-400/10', bgFill: 'bg-indigo-500/15' },
    laravel: { icon: 'logos:laravel',     color: 'text-red-500',    glow: 'bg-red-500/10',    bgFill: 'bg-red-500/15' },
    rust:    { icon: 'logos:rust',        color: 'text-zinc-300',   glow: 'bg-zinc-700/20',   bgFill: 'bg-zinc-700/30' },
    java:    { icon: 'logos:java',        color: 'text-orange-400', glow: 'bg-orange-400/10', bgFill: 'bg-orange-600/15' },
    static:  { icon: 'logos:html-5',      color: 'text-orange-500', glow: 'bg-orange-500/10', bgFill: 'bg-orange-500/15' },
    docker:  { icon: 'logos:docker-icon', color: 'text-blue-500',   glow: 'bg-blue-500/10',   bgFill: 'bg-blue-500/15' },
  };
  // Language-first (stored detected language) - consistent with the app detail page.
  if (CFG[f as keyof typeof CFG]) return CFG[f as keyof typeof CFG];

  const n = name?.toLowerCase() || '';
  const g = gitUrl?.toLowerCase() || '';
  // Fallback heuristics for older apps without a stored framework. We do NOT match
  // 'docker' from the name - a docker-* folder is its language, not "Docker".
  if (f.includes('next') || n.includes('next') || g.includes('next')) return CFG.next;
  if (f.includes('nuxt') || n.includes('nuxt')) return CFG.nuxt;
  if (f.includes('nest') || n.includes('nest')) return CFG.nest;
  if (n.includes('react') || g.includes('react')) return CFG.react;
  if (f.includes('laravel') || n.includes('laravel')) return CFG.laravel;
  if (f.includes('python') || n.includes('python') || n.includes('flask') || n.includes('django')) return CFG.python;
  if (f.includes('ruby') || n.includes('ruby') || n.includes('sinatra') || n.includes('rails')) return CFG.ruby;
  if (f.includes('golang') || n.includes('golang') || n.includes('go-') || g.includes('/go-')) return CFG.go;
  if (f.includes('rust') || n.includes('rust')) return CFG.rust;
  if (f.includes('java') || n.includes('spring')) return CFG.java;
  if (f.includes('php')) return CFG.php;
  if (f.includes('static') || f.includes('html') || n.includes('html') || n.includes('static') || n.includes('nginx')) return CFG.static;
  if (f.includes('node') || n.includes('node') || n === 'api') return CFG.node;

  return { icon: null, color: 'text-teal-400', glow: 'bg-teal-400/10', bgFill: 'bg-emerald-500/15' };
}

/** Human label for the same detection, for a chip beside the icon. */
export function inferFrameworkLabel(
  framework?: string | null,
  name?: string | null,
  gitUrl?: string | null
): string | null {
  const f = framework?.toLowerCase() || '';
  const n = name?.toLowerCase() || '';
  if (f.includes('html') || f.includes('static') || n.includes('html')) return 'Static';
  if (framework) return framework;
  if (f.includes('next') || n.includes('next')) return 'Next.js';
  if (f.includes('react') || n.includes('react')) return 'React';
  if (n.includes('flask') || f.includes('flask')) return 'Flask';
  if (n.includes('django') || f.includes('django')) return 'Django';
  if (f.includes('python') || n.includes('python')) return 'Python';
  if (n.includes('sinatra') || f.includes('sinatra')) return 'Sinatra';
  if (n.includes('rails') || f.includes('rails')) return 'Rails';
  if (f.includes('ruby') || n.includes('ruby')) return 'Ruby';
  if (f.includes('go') || f.includes('golang') || n.includes('golang')) return 'Go';
  if (f.includes('rust') || n.includes('rust')) return 'Rust';
  if (n.includes('spring') || f.includes('java')) return 'Java';
  if (n.includes('laravel') || f.includes('laravel')) return 'Laravel';
  if (f.includes('node') || n.includes('node')) return 'Node.js';
  return null;
}
