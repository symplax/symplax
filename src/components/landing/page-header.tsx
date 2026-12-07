import type { ReactNode } from 'react';

/**
 * The top of a page that is not the landing page, in the landing page's own voice: a two-line headline in the hero's
 * tuning (the first line shorter, the second green), and a line under it. The pages the nav and the footer link to
 * all start with this, so they read as the same site.
 */
export function PageHeader({
  lines,
  children,
  label,
  center = false,
}: {
  lines: [string, string];
  children?: ReactNode;
  label?: string;
  /** Centre the header over a narrow column of text, as on the legal pages. */
  center?: boolean;
}) {
  return (
    <header className={`mx-auto px-6 pb-14 pt-32 lg:pb-16 lg:pt-40 ${center ? 'max-w-3xl text-center' : 'max-w-7xl lg:px-12'}`}>
      {label && <p className="mb-5 font-mono text-[11px] uppercase tracking-[0.14em] text-muted-foreground">{label}</p>}
      <h1
        style={{ fontSize: 'clamp(2.25rem, 4.22vw, 3.8rem)', fontWeight: 500, letterSpacing: '-0.045em', lineHeight: 0.98 }}
        className="font-display text-foreground"
      >
        <span className="block">{lines[0]}</span>
        <span className="block text-primary">{lines[1]}</span>
      </h1>
      {children && (
        <p style={{ textWrap: 'balance' }} className={`mt-6 max-w-xl text-lg leading-relaxed text-muted-foreground ${center ? 'mx-auto' : ''}`}>
          {children}
        </p>
      )}
    </header>
  );
}
