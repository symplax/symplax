import { flushSync } from 'react-dom';

/**
 * Changing the way in with a zipper: the old page is cut open down the middle by a V that travels from the top to
 * the bottom of the window, with a zipper pull at its point, and the new page is there underneath. It takes three
 * seconds, and a click or Escape ends it at once.
 *
 * It is the browser's own view transition: the old page is a picture taken when the switch starts, the new page
 * is live under it. A browser without that, or a visitor who asked for less motion, simply gets the new page.
 */

const DURATION = 3000;
/** How wide the opening is on each side for every pixel above the pull. A narrow V, like a real zipper. */
const SLOPE = 0.42;
const FRAMES = 120;

type Transition = { finished: Promise<unknown>; skipTransition: () => void };
type WithTransitions = Document & { startViewTransition?: (update: () => void) => Transition };

const SVG_NS = 'http://www.w3.org/2000/svg';
const ease = (t: number) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);

/** Where the pull is, from just above the window to far enough below that the opening has cleared the corners. */
function pullAt(progress: number, w: number, h: number) {
  const travel = h + (0.5 * w) / SLOPE + 80;
  return -60 + ease(progress) * travel;
}

/** What is left of the old page: everything except the V that opens above the pull. */
function oldPage(py: number, w: number, h: number) {
  const cx = w / 2;
  const tip = Math.max(0, py);
  const half = SLOPE * tip;
  return `polygon(0px 0px, ${cx - half}px 0px, ${cx}px ${tip}px, ${cx + half}px 0px, ${w}px 0px, ${w}px ${h}px, 0px ${h}px)`;
}

function line(svg: SVGSVGElement, width: number, offset: number, opacity: number) {
  const el = document.createElementNS(SVG_NS, 'line');
  el.setAttribute('stroke', `rgba(237,237,237,${opacity})`);
  el.setAttribute('stroke-width', String(width));
  el.setAttribute('stroke-dasharray', '5 5');
  el.setAttribute('stroke-dashoffset', String(offset));
  svg.appendChild(el);
  return el;
}

/** The teeth along both edges of the opening, the meshed teeth below the pull, and the pull itself. */
function buildZipper() {
  const svg = document.createElementNS(SVG_NS, 'svg') as SVGSVGElement;
  svg.setAttribute('aria-hidden', 'true');
  Object.assign(svg.style, {
    position: 'fixed',
    inset: '0',
    width: '100vw',
    height: '100vh',
    pointerEvents: 'none',
    viewTransitionName: 'zipper',
  } as Partial<CSSStyleDeclaration>);

  const left = line(svg, 7, 0, 0.9);
  const right = line(svg, 7, 5, 0.9);
  const seamL = line(svg, 5, 0, 0.8);
  const seamR = line(svg, 5, 5, 0.8);

  const pull = document.createElementNS(SVG_NS, 'g');
  pull.innerHTML =
    '<rect x="-6" y="8" width="12" height="30" rx="6" fill="hsl(160 84% 45%)"/>' +
    '<circle cx="0" cy="17" r="3" fill="#000"/>' +
    '<rect x="-14" y="-24" width="28" height="36" rx="9" fill="#EDEDED" stroke="#000" stroke-width="1"/>' +
    '<rect x="-4" y="-16" width="8" height="14" rx="3" fill="#000" opacity="0.18"/>';
  svg.appendChild(pull);

  const place = (py: number, w: number, h: number) => {
    const cx = w / 2;
    const tip = Math.max(0, py);
    const half = SLOPE * tip;
    const set = (el: Element, v: Record<string, number>) => Object.entries(v).forEach(([k, n]) => el.setAttribute(k, String(n)));
    set(left, { x1: cx - half, y1: 0, x2: cx, y2: tip });
    set(right, { x1: cx + half, y1: 0, x2: cx, y2: tip });
    const end = h + 12;
    const from = Math.min(tip, end);
    set(seamL, { x1: cx - 2.5, y1: from, x2: cx - 2.5, y2: end });
    set(seamR, { x1: cx + 2.5, y1: from, x2: cx + 2.5, y2: end });
    pull.setAttribute('transform', `translate(${cx} ${py})`);
    pull.setAttribute('opacity', py > h + 60 || py < -60 ? '0' : '1');
  };
  return { svg, place };
}

/** Run `update` (the state change that switches the page) behind a zipper. */
export function zipTo(update: () => void) {
  const doc = document as WithTransitions;
  const calm = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  if (calm || typeof doc.startViewTransition !== 'function') {
    update();
    return;
  }

  const root = document.documentElement;
  const w = window.innerWidth;
  const h = window.innerHeight;
  const zipper = buildZipper();
  let raf = 0;
  let animation: Animation | null = null;

  const transition = doc.startViewTransition(() => {
    // The page the visitor lands on is the top of the new one.
    flushSync(update);
    window.scrollTo({ top: 0, behavior: 'instant' as ScrollBehavior });
    document.body.appendChild(zipper.svg);
  });

  root.classList.add('zipping');

  // The old page's cut is driven as an animation of the transition's own layer, which is also what keeps the
  // transition running for the whole three seconds.
  const keyframes = Array.from({ length: FRAMES + 1 }, (_, i) => ({
    offset: i / FRAMES,
    clipPath: oldPage(pullAt(i / FRAMES, w, h), w, h),
  }));
  const start = () => {
    animation = root.animate(keyframes, {
      duration: DURATION,
      easing: 'linear',
      fill: 'forwards',
      pseudoElement: '::view-transition-old(root)',
    } as KeyframeAnimationOptions);
    const follow = () => {
      const t = animation ? Number(animation.currentTime ?? 0) / DURATION : 1;
      zipper.place(pullAt(Math.min(1, Math.max(0, t)), w, h), w, h);
      raf = requestAnimationFrame(follow);
    };
    raf = requestAnimationFrame(follow);
  };

  const skip = (e: Event) => {
    if (e.type === 'keydown' && (e as KeyboardEvent).key !== 'Escape') return;
    transition.skipTransition();
  };
  window.addEventListener('pointerdown', skip);
  window.addEventListener('keydown', skip);

  const done = () => {
    cancelAnimationFrame(raf);
    animation?.cancel();
    zipper.svg.remove();
    root.classList.remove('zipping');
    window.removeEventListener('pointerdown', skip);
    window.removeEventListener('keydown', skip);
  };
  (transition as unknown as { ready?: Promise<unknown> }).ready?.then(start, done);
  transition.finished.then(done, done);
}
