import { useEffect, useRef } from 'react';

export type StatusFaviconState = 'building' | 'success' | 'failed' | null;

const BASE_FAVICON_SRC = '/favicon-96x96.png';
const CANVAS_SIZE = 96;
const BADGE_RING_RADIUS = 16;
const BADGE_CENTER_X = CANVAS_SIZE - BADGE_RING_RADIUS;
const BADGE_CENTER_Y = CANVAS_SIZE - BADGE_RING_RADIUS;

// Deliberately pure, fully-saturated colors rather than the design system's
// (more muted) --warning/--success/--destructive tokens - at favicon size
// the color itself is the entire signal, so it needs to read as
// unambiguously red/green/amber rather than "on-brand."
const STATUS_COLOR: Record<'building' | 'success' | 'failed', string> = {
  building: '#ffaa00',
  success: '#00ff00',
  failed: '#ff0000',
};

// Memoized at module scope, not per-hook-instance, so the base icon is only
// fetched/decoded once per page session regardless of how many times
// useStatusFavicon mounts (e.g. navigating between deployment pages).
let baseImagePromise: Promise<HTMLImageElement> | null = null;
function loadBaseFaviconImage(): Promise<HTMLImageElement> {
  if (!baseImagePromise) {
    baseImagePromise = new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = reject;
      img.src = BASE_FAVICON_SRC;
    });
  }
  return baseImagePromise;
}

// Per-status render cache - revisiting a status already seen this session
// (e.g. a retry flapping building -> failed -> building) is instant, no
// redundant canvas work.
const faviconDataUrlCache = new Map<string, string>();

async function drawBadgedFavicon(status: 'building' | 'success' | 'failed'): Promise<string> {
  const cached = faviconDataUrlCache.get(status);
  if (cached) return cached;

  const baseImg = await loadBaseFaviconImage();
  const canvas = document.createElement('canvas');
  canvas.width = CANVAS_SIZE;
  canvas.height = CANVAS_SIZE;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('2D canvas context unavailable');

  ctx.drawImage(baseImg, 0, 0, CANVAS_SIZE, CANVAS_SIZE);

  // Plain solid color circle, no glyph - a thin white outline for contrast
  // against the base icon, then a big, fully-saturated fill so the color
  // itself (not a shape) is the signal. Consistent across all three states.
  ctx.beginPath();
  ctx.arc(BADGE_CENTER_X, BADGE_CENTER_Y, BADGE_RING_RADIUS, 0, Math.PI * 2);
  ctx.fillStyle = '#ffffff';
  ctx.fill();

  ctx.beginPath();
  ctx.arc(BADGE_CENTER_X, BADGE_CENTER_Y, BADGE_RING_RADIUS - 1.5, 0, Math.PI * 2);
  ctx.fillStyle = STATUS_COLOR[status];
  ctx.fill();

  const dataUrl = canvas.toDataURL('image/png');
  faviconDataUrlCache.set(status, dataUrl);
  return dataUrl;
}

const ORIGINAL_REL_ATTR = 'data-symplax-original-rel';

// Takes every icon <link> that isn't ours out of contention by rewriting
// only its `rel` ATTRIBUTE - a <link> needs a rel the browser recognizes as
// an icon to be considered at all. The node itself is never detached: doing
// that (an earlier version of this hook used `replaceWith`/`remove` on
// React's own nodes) rips out a node React's fiber tree still references
// and crashes with "Cannot read properties of null (reading 'removeChild')"
// on the next reconcile - reproducibly on normal client-side navigation.
//
// Deliberately queried LIVE on every call, never cached. Next.js's App
// Router owns the metadata.icons <link> and tears it down / re-inserts a
// BRAND-NEW node across client-side navigations, so a cached reference goes
// stale the moment you leave and return to a page: neutralizing it then
// mutates a detached node (no effect on the document) while the fresh
// static link stays live, leaving two competing icon candidates - the exact
// state Chrome won't reliably repaint for. That stale cache was why the
// badge previously worked exactly once per full page load.
//
// The original rel is stashed on the node itself rather than in module
// state, so restoring never depends on a reference surviving navigation.
function neutralizeForeignIcons(mine: HTMLLinkElement | null): boolean {
  let foundForeign = false;
  document.head.querySelectorAll<HTMLLinkElement>('link[rel~="icon"]').forEach((link) => {
    if (link === mine) return;
    if (!link.hasAttribute(ORIGINAL_REL_ATTR)) {
      link.setAttribute(ORIGINAL_REL_ATTR, link.getAttribute('rel') || 'icon');
    }
    link.setAttribute('rel', 'icon-disabled');
    foundForeign = true;
  });
  return foundForeign;
}

function restoreForeignIcons(): void {
  document.head.querySelectorAll<HTMLLinkElement>(`link[${ORIGINAL_REL_ATTR}]`).forEach((link) => {
    link.setAttribute('rel', link.getAttribute(ORIGINAL_REL_ATTR) || 'icon');
    link.removeAttribute(ORIGINAL_REL_ATTR);
  });
}

/**
 * Badges the browser tab favicon with a small status indicator (amber dot
 * while building, green on success, red on failure) for as long as the
 * calling component stays mounted with a non-null status. Reverts to the
 * normal favicon on unmount or when status becomes null.
 *
 * Only one instance of this hook is expected to hold a non-null status at a
 * time in a given document - two simultaneous instances would fight over
 * the same static <link>'s rel attribute.
 */
export function useStatusFavicon(status: StatusFaviconState): void {
  const injectedLinkRef = useRef<HTMLLinkElement | null>(null);
  const observerRef = useRef<MutationObserver | null>(null);

  // Kick off the base icon load the instant this hook mounts, independent of
  // what `status` is on the first render - closes the timing gap where the
  // very first real status of a fresh page session could race against the
  // image still loading/decoding.
  useEffect(() => {
    loadBaseFaviconImage().catch(() => {});
  }, []);

  useEffect(() => {
    if (status === null) return;

    let cancelled = false;

    // Re-asserts the invariant "our badge link is the document's only live
    // icon candidate". Always wrapped in disconnect/reconnect so our own DOM
    // writes never re-trigger the observer below into recursing.
    //
    // Crucially, this only INSERTS a new <link> when it actually has to
    // (first run, or if our node got detached). Neutralizing a reappearing
    // foreign link is just an attribute write, which is invisible - whereas
    // inserting a fresh node makes Chrome re-decode and repaint the tab
    // icon. Repainting on every head mutation is what made the amber dot
    // strobe during a deploy: React re-renders constantly then, each
    // re-render can re-add its metadata link, and every one of those was
    // triggering a full badge re-insert.
    const enforce = (dataUrl: string, forceInsert: boolean) => {
      observerRef.current?.disconnect();

      neutralizeForeignIcons(injectedLinkRef.current);

      if (forceInsert || !injectedLinkRef.current?.isConnected) {
        // Fresh node rather than an href mutation on a reused one - some
        // browsers don't reliably repaint the tab icon for an in-place href
        // change on an existing <link>, only for a genuinely new element.
        const old = injectedLinkRef.current;
        const link = document.createElement('link');
        link.rel = 'icon';
        link.type = 'image/png';
        link.setAttribute('sizes', '96x96');
        // Trailing fragment keeps the href string unique per insert even
        // when it's byte-identical cached image content from a previous
        // badge - fragments don't affect how a data: URI decodes, but
        // reusing an identical href across separate insertions is another
        // case where Chrome skips repainting the tab.
        link.href = `${dataUrl}#${Date.now()}`;
        document.head.appendChild(link);
        injectedLinkRef.current = link;
        old?.remove();
      }

      observerRef.current?.observe(document.head, {
        childList: true,
        attributes: true,
        attributeFilter: ['rel'],
      });
    };

    drawBadgedFavicon(status)
      .then((dataUrl) => {
        if (cancelled) return;

        // Next.js can re-insert its metadata <link rel="icon"> at any point
        // (route transitions, streamed metadata), which would silently put a
        // competing icon candidate back in the document and make Chrome drop
        // our badge. Watching document.head makes this order-independent
        // instead of depending on our effect happening to run after React's
        // own head commit.
        observerRef.current = new MutationObserver(() => enforce(dataUrl, false));

        enforce(dataUrl, true);
      })
      .catch((err) => {
        // Favicon badge is a nice-to-have - never let a load/draw failure
        // affect the page itself, but don't swallow it silently either.
        console.error('[useStatusFavicon] failed to draw badge:', err);
      });

    // Runs on both status change and unmount: fully releases control of the
    // document's favicon, so the next apply always starts from a clean,
    // known state rather than inheriting half-applied DOM from before.
    return () => {
      cancelled = true;
      observerRef.current?.disconnect();
      observerRef.current = null;
      injectedLinkRef.current?.remove();
      injectedLinkRef.current = null;
      restoreForeignIcons();
    };
  }, [status]);
}
