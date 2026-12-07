'use client';

import { Icon } from '@iconify/react';
import { Lock } from 'lucide-react';

/**
 * Where a deployment comes from, picked before anything else is asked.
 *
 * A grid rather than a toggle because the list is expected to grow: a Git
 * repository and a Docker image are the two that work today, and GitLab, an
 * archive upload and a compose file are all plausible next. A two-segment
 * control reads fine for two options and badly for six, and rewriting the
 * chooser each time a source lands is the kind of change that quietly stops
 * happening.
 *
 * Adding a source is one entry in DEPLOYMENT_SOURCES. Nothing else here knows
 * how many there are.
 *
 * ## On showing what does not exist yet
 *
 * An entry can be marked unavailable, which renders it dimmed with a lock and
 * refuses the click. That is a deliberate product choice rather than a
 * placeholder: it tells someone the path they were looking for is planned
 * rather than missing, which is more useful than silence. It is also a promise,
 * so nothing should sit here unless it is genuinely intended.
 */

export type DeploymentSourceKey = 'repo' | 'image' | 'compose';

interface Source {
  key: DeploymentSourceKey;
  label: string;
  description: string;
  /**
   * Iconify id, or a path beginning with "/" for an image in public/.
   *
   * The image escape hatch exists for Docker Compose specifically: its octopus
   * mark is not in any Iconify collection, and the nearest match
   * (catppuccin:docker-compose) is a line icon with a theme colour baked into
   * its stroke, so it can be neither recoloured nor mistaken for the logo.
   */
  icon: string;
  /** Brand colour is worth keeping for the two marks people recognise instantly. */
  iconClass?: string;
  available: boolean;
  /** Shown instead of the description when unavailable. */
  unavailableNote?: string;
}

export const DEPLOYMENT_SOURCES: Source[] = [
  {
    key: 'repo',
    label: 'Git repository',
    description: 'Import a repository and deploy every push.',
    icon: 'mdi:github',
    available: true,
  },
  {
    key: 'image',
    label: 'Docker image',
    description: 'Run a prebuilt image from Docker Hub or any registry.',
    icon: 'logos:docker-icon',
    available: true,
  },
  {
    key: 'compose',
    label: 'Docker Compose',
    description: 'Read a compose file and set up the app and its databases.',
    icon: '/docker-compose.png',
    available: true,
  },
];

interface Props {
  /** Null before anything is chosen, so the first step reads as a real question. */
  value: DeploymentSourceKey | null;
  onChange: (key: DeploymentSourceKey) => void;
  /** Locks the whole picker while a deploy is in flight. */
  disabled?: boolean;
}

export function DeploymentSourcePicker({ value, onChange, disabled }: Props) {
  return (
    <div>
      {/* No heading of its own: the step above already says "Deployment
          source", and the cards describe themselves. */}
      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
        {DEPLOYMENT_SOURCES.map((source) => {
          const selected = source.key === value;
          const locked = !source.available;

          return (
            <button
              key={source.key}
              type="button"
              disabled={locked || disabled}
              aria-pressed={selected}
              onClick={() => !locked && onChange(source.key)}
              className={[
                'group relative flex items-start gap-3 rounded-xl border p-3.5 text-left transition-colors',
                locked
                  ? 'cursor-not-allowed border-border/60 bg-muted/20 opacity-60'
                  : selected
                    ? 'border-primary/40 bg-primary/5 ring-1 ring-primary/30'
                    : 'border-border bg-card hover:border-border hover:bg-muted/40',
                disabled && !locked ? 'cursor-not-allowed opacity-60' : '',
              ].join(' ')}
            >
              {source.icon.startsWith('/') ? (
                // Raster, so it is explicitly sized and never allowed to shift
                // the row height if it fails to load.
                <img
                  src={source.icon}
                  alt=""
                  width={24}
                  height={24}
                  className={`mt-0.5 h-6 w-6 shrink-0 object-contain ${locked ? 'grayscale' : ''}`}
                />
              ) : (
                <Icon
                  icon={source.icon}
                  className={`mt-0.5 h-6 w-6 shrink-0 ${source.iconClass ?? ''} ${
                    locked ? 'grayscale' : ''
                  }`}
                />
              )}

              <span className="min-w-0 flex-1">
                <span className="flex items-center gap-1.5">
                  <span className="text-sm font-semibold text-foreground">{source.label}</span>
                  {locked && <Lock className="h-3 w-3 shrink-0 text-muted-foreground" />}
                </span>
                <span className="mt-1 block text-[11px] leading-relaxed text-muted-foreground">
                  {locked ? (source.unavailableNote ?? 'Coming soon.') : source.description}
                </span>
              </span>
            </button>
          );
        })}
      </div>
    </div>
  );
}
