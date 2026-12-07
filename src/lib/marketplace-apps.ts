/**
 * How each marketplace app looks.
 *
 * Shared rather than living on the marketplace page, because a marketplace app
 * also appears on the Apps page like any other deployment - and there its logo
 * has to come from somewhere. Framework detection cannot help: it works off
 * `framework` and `gitUrl`, and a marketplace install has neither, so those
 * cards fell back to a letter avatar while a git-deployed app got a real logo.
 *
 * Presentation only. The API says what an app *is*; this says how to draw it,
 * the same split the databases page uses for its ENGINES list.
 *
 * Icon names are verified against the Iconify API before being added here.
 * `logos:n8n` does not exist, for example, and renders as blank space - the
 * simple-icons collection carries the real brand glyph but monochrome, so those
 * entries get a tint while full-colour logos are left alone.
 */

export interface MarketplaceAppStyle {
  /** Iconify name for the brand mark. */
  icon: string;
  /** Tint for monochrome glyphs. Omitted for full-colour logos. */
  color?: string;
  /** Soft fill behind the icon on a card avatar or tile. */
  bgFill: string;
  /** Faint glow, matching what AppCard's framework configs carry. */
  glow: string;
}

export const MARKETPLACE_APP_STYLE: Record<string, MarketplaceAppStyle> = {
  'uptime-kuma': {
    icon: 'simple-icons:uptimekuma',
    color: 'text-emerald-400',
    bgFill: 'bg-emerald-500/15',
    glow: 'bg-emerald-400/10',
  },
  n8n: {
    icon: 'simple-icons:n8n',
    color: 'text-rose-400',
    bgFill: 'bg-rose-500/15',
    glow: 'bg-rose-400/10',
  },
  meilisearch: {
    // simple-icons, not logos:meilisearch - that one is 256x150, a wordmark,
    // the same trap logos:ghost and logos:mailgun set. Checked against the
    // Iconify API rather than assumed.
    //
    // Pink is Meilisearch's own brand colour (#FF5CAA). Close to n8n's rose but
    // brand-accurate, and unlike a category chip an app mark is meant to carry
    // its own identity rather than encode state.
    icon: 'simple-icons:meilisearch',
    color: 'text-pink-400',
    bgFill: 'bg-pink-500/15',
    glow: 'bg-pink-400/10',
  },
  metabase: {
    // simple-icons again - logos:metabase is 256x324, taller than it is wide.
    // Fourth wordmark caught in that collection today, after ghost, mailgun and
    // meilisearch.
    //
    // Sky is Metabase's own brand blue. It is also the informational colour used
    // by the update badge, but these never appear together - one is an app
    // identity in a catalog tile, the other a signal on a status chip.
    icon: 'simple-icons:metabase',
    color: 'text-sky-400',
    bgFill: 'bg-sky-500/15',
    glow: 'bg-sky-400/10',
  },
  vaultwarden: {
    // Its own mark, not Bitwarden's. Vaultwarden is an unofficial
    // reimplementation and its own docs are firm about not being confused with
    // the official project, so borrowing their logo would misrepresent it.
    icon: 'simple-icons:vaultwarden',
    color: 'text-indigo-400',
    bgFill: 'bg-indigo-500/15',
    glow: 'bg-indigo-400/10',
  },
  ghost: {
    // simple-icons, not logos:ghost. Checked against the Iconify API rather
    // than assumed: logos:ghost is 512x165 - a wide wordmark, ~3:1 - so in a
    // square tile it renders as a thin sliver, and its grey palette does not
    // match Ghost's brand at all, which makes it doubtful it is even the same
    // Ghost. simple-icons:ghost is 24x24 and currentColor, so it fits the tile
    // and takes a tint.
    //
    // Tinted with the foreground colour rather than Ghost's own near-black
    // #15171A, which would disappear against a dark background.
    icon: 'simple-icons:ghost',
    color: 'text-foreground',
    bgFill: 'bg-muted',
    glow: 'bg-zinc-100/10',
  },
};

const FALLBACK: MarketplaceAppStyle = {
  icon: 'tabler:package',
  color: 'text-primary',
  bgFill: 'bg-primary/15',
  glow: 'bg-primary/10',
};

/**
 * Style for a marketplace app key, or null when there isn't one - so a caller
 * can fall through to its normal framework detection. An unmapped key still
 * gets a real icon rather than a blank tile.
 */
export function marketplaceStyleFor(key?: string | null): MarketplaceAppStyle | null {
  if (!key) return null;
  return MARKETPLACE_APP_STYLE[key] ?? FALLBACK;
}
