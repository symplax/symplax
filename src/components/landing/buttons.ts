/**
 * The landing page's two buttons, the same as the nav bar's: white and solid for the main action, outlined for
 * the other. `lg` is the size in the hero and the closing call to action; `md` fits inside a table.
 */
const base =
  'inline-flex items-center justify-center gap-2 rounded-lg transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring';

const sizes = {
  lg: 'h-12 px-6 text-base',
  md: 'h-10 px-4 text-sm',
};

export function button(kind: 'solid' | 'outlined', size: keyof typeof sizes = 'lg') {
  const look =
    kind === 'solid'
      ? 'bg-foreground font-medium text-background hover:bg-foreground/90'
      : 'border border-border bg-card text-foreground hover:bg-accent';
  return `${base} ${sizes[size]} ${look}`;
}
