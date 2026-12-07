'use client';

import { useEffect, useRef } from 'react';
import { useMode } from './mode-context';
import { LAND_ROWS } from './earth-land';
import type { ModeId } from './modes';

/**
 * The hero's Earth: a lit globe of dots, turned to whichever scene the visitor chose.
 *
 *  Self-Hosted  one house with a server in it, and nothing connected to it
 *  Cloud        Symplax's dashboard in Helsinki, reaching out to servers that belong to the customer
 *  Apps         hollow, dashed, dimmed regions: planned, not built, and drawn to look it
 *
 * Only Helsinki is real infrastructure of ours; the other cities in Cloud stand for "your servers,
 * anywhere" and carry no label. Drawn on a canvas with no library, flags included. It pauses
 * off-screen and in a hidden tab, and draws a single still frame for people who have asked for less motion.
 *
 * `align` is where the globe sits in its box. "right" is today's hero; "center" is for a layout with the
 * globe in the middle of the page.
 */

type Flag = 'fi' | 'gb' | 'ng' | 'ke' | 'za' | 'in' | 'br' | 'sg' | 'de' | 'us' | 'au';
type Kind = 'home' | 'hub' | 'server' | 'planned';
type Place = { id: string; city: string; lat: number; lon: number; kind: Kind; flag: Flag; label?: string };
type Scene = {
  focus: { lat: number; lon: number };
  sway?: number; // degrees of slow side-to-side
  spin?: number; // degrees a second
  places: Place[];
  arcs: [string, string][];
};

const place = (id: string, city: string, lat: number, lon: number, kind: Kind, flag: Flag, label?: string): Place => ({ id, city, lat, lon, kind, flag, label });

// What a place is, said under its name when the pointer rests on it.
const NOTE: Record<Kind, string> = {
  home: 'Your server',
  hub: 'Symplax Cloud',
  server: 'Your server',
  planned: 'Planned, not live',
};

const SCENES: Record<ModeId, Scene> = {
  'self-hosted': {
    focus: { lat: 12, lon: 3.4 },
    sway: 9,
    places: [place('you', 'Lagos', 6.52, 3.38, 'home', 'ng', 'Your server')],
    arcs: [],
  },
  cloud: {
    focus: { lat: 26, lon: 22 },
    sway: 6,
    places: [
      place('hel', 'Helsinki', 60.17, 24.94, 'hub', 'fi', 'Symplax Cloud'),
      place('lon', 'London', 51.5, -0.13, 'server', 'gb'),
      place('lag', 'Lagos', 6.52, 3.38, 'server', 'ng'),
      place('nai', 'Nairobi', -1.29, 36.82, 'server', 'ke'),
      place('jnb', 'Johannesburg', -26.2, 28.05, 'server', 'za'),
      place('bom', 'Mumbai', 19.08, 72.88, 'server', 'in'),
      place('gru', 'São Paulo', -23.55, -46.63, 'server', 'br'),
      place('sin', 'Singapore', 1.35, 103.82, 'server', 'sg'),
    ],
    arcs: [['hel', 'lon'], ['hel', 'lag'], ['hel', 'nai'], ['hel', 'jnb'], ['hel', 'bom'], ['hel', 'gru'], ['hel', 'sin']],
  },
  apps: {
    focus: { lat: 20, lon: 10 },
    spin: 5,
    places: [
      place('fra', 'Frankfurt', 50.11, 8.68, 'planned', 'de'),
      place('iad', 'N. Virginia', 38.9, -77.45, 'planned', 'us'),
      place('gru', 'São Paulo', -23.55, -46.63, 'planned', 'br'),
      place('lag', 'Lagos', 6.52, 3.38, 'planned', 'ng'),
      place('jnb', 'Johannesburg', -26.2, 28.05, 'planned', 'za'),
      place('bom', 'Mumbai', 19.08, 72.88, 'planned', 'in'),
      place('sin', 'Singapore', 1.35, 103.82, 'planned', 'sg'),
      place('syd', 'Sydney', -33.87, 151.21, 'planned', 'au'),
    ],
    arcs: [['fra', 'iad'], ['fra', 'lag'], ['fra', 'bom'], ['bom', 'sin'], ['sin', 'syd'], ['iad', 'gru'], ['lag', 'jnb'], ['lag', 'gru']],
  },
};

const RAD = Math.PI / 180;
const TAU = Math.PI * 2;
type V = [number, number, number];
const vec = (lat: number, lon: number, r = 1): V => {
  const p = lat * RAD, l = lon * RAD;
  return [r * Math.cos(p) * Math.sin(l), r * Math.sin(p), r * Math.cos(p) * Math.cos(l)];
};

// Every dot of the grid, as a unit vector: the land, and the sea between it.
const LAND: V[] = [];
const SEA: V[] = [];
LAND_ROWS.forEach((row, i) => {
  const lat = -90 + ((i + 0.5) * 180) / LAND_ROWS.length;
  for (let j = 0; j < row.length; j++) {
    (row[j] === '1' ? LAND : SEA).push(vec(lat, -180 + ((j + 0.5) * 360) / row.length));
  }
});

// Faint lines of latitude and longitude, which is most of what makes a flat picture read as a ball.
const GRATICULE: V[][] = [];
for (let lon = -150; lon <= 180; lon += 30) {
  const line: V[] = [];
  for (let lat = -90; lat <= 90; lat += 6) line.push(vec(lat, lon));
  GRATICULE.push(line);
}
for (let lat = -60; lat <= 60; lat += 30) {
  const line: V[] = [];
  for (let lon = -180; lon <= 180; lon += 6) line.push(vec(lat, lon));
  GRATICULE.push(line);
}

// The light comes from the upper left, in front of the globe, and stays put while the globe turns.
const LIGHT: V = (() => {
  const v: V = [-0.45, 0.5, 0.74];
  const l = Math.hypot(v[0], v[1], v[2]);
  return [v[0] / l, v[1] / l, v[2] / l];
})();

// A curve between two places along the great circle, lifted off the surface in the middle.
const ARC_STEPS = 44;
function arcPoints(a: Place, b: Place): V[] {
  const A = vec(a.lat, a.lon), B = vec(b.lat, b.lon);
  const dot = Math.max(-1, Math.min(1, A[0] * B[0] + A[1] * B[1] + A[2] * B[2]));
  const w = Math.acos(dot);
  const lift = 0.1 + 0.2 * (w / Math.PI);
  const pts: V[] = [];
  for (let k = 0; k <= ARC_STEPS; k++) {
    const t = k / ARC_STEPS;
    const s1 = Math.sin((1 - t) * w) / Math.sin(w || 1), s2 = Math.sin(t * w) / Math.sin(w || 1);
    const r = 1 + lift * Math.sin(Math.PI * t);
    pts.push([r * (s1 * A[0] + s2 * B[0]), r * (s1 * A[1] + s2 * B[1]), r * (s1 * A[2] + s2 * B[2])]);
  }
  return pts;
}
const ARCS: Record<ModeId, V[][]> = (Object.keys(SCENES) as ModeId[]).reduce((acc, id) => {
  const s = SCENES[id];
  const byId = Object.fromEntries(s.places.map((p) => [p.id, p]));
  acc[id] = s.arcs.map(([from, to]) => arcPoints(byId[from], byId[to]));
  return acc;
}, {} as Record<ModeId, V[][]>);

/** A union jack, drawn at (x, y) in a square of side s, for the United Kingdom and for Australia's corner. */
function unionJack(g: CanvasRenderingContext2D, x: number, y: number, s: number) {
  const line = (c: string, lw: number, x1: number, y1: number, x2: number, y2: number) => {
    g.strokeStyle = c; g.lineWidth = lw * s; g.beginPath(); g.moveTo(x + x1 * s, y + y1 * s); g.lineTo(x + x2 * s, y + y2 * s); g.stroke();
  };
  const bar = (c: string, bx: number, by: number, bw: number, bh: number) => { g.fillStyle = c; g.fillRect(x + bx * s, y + by * s, bw * s, bh * s); };
  g.fillStyle = '#012169'; g.fillRect(x, y, s, s);
  line('#fff', 0.2, 0, 0, 1, 1); line('#fff', 0.2, 0, 1, 1, 0);
  line('#C8102E', 0.07, 0, 0, 1, 1); line('#C8102E', 0.07, 0, 1, 1, 0);
  bar('#fff', 0.4, 0, 0.2, 1); bar('#fff', 0, 0.4, 1, 0.2);
  bar('#C8102E', 0.44, 0, 0.12, 1); bar('#C8102E', 0, 0.44, 1, 0.12);
}

/**
 * A flag, simplified, cropped to a circle of radius r around (0, 0). At a few pixels across only the big
 * shapes show, so only the big shapes are drawn.
 */
function drawFlag(g: CanvasRenderingContext2D, code: Flag, r: number, alpha: number) {
  g.save();
  g.globalAlpha = alpha;
  g.beginPath(); g.arc(0, 0, r, 0, TAU); g.clip();
  const w = r * 2, x0 = -r, y0 = -r;
  const rect = (c: string, x: number, y: number, ww: number, hh: number) => { g.fillStyle = c; g.fillRect(x0 + x * w, y0 + y * w, ww * w, hh * w); };
  const disc = (c: string, x: number, y: number, rr: number) => { g.fillStyle = c; g.beginPath(); g.arc(x0 + x * w, y0 + y * w, rr * w, 0, TAU); g.fill(); };
  const line = (c: string, lw: number, x1: number, y1: number, x2: number, y2: number) => {
    g.strokeStyle = c; g.lineWidth = lw * w; g.beginPath(); g.moveTo(x0 + x1 * w, y0 + y1 * w); g.lineTo(x0 + x2 * w, y0 + y2 * w); g.stroke();
  };
  const poly = (c: string, pts: [number, number][]) => {
    g.fillStyle = c; g.beginPath(); pts.forEach(([x, y], i) => (i ? g.lineTo(x0 + x * w, y0 + y * w) : g.moveTo(x0 + x * w, y0 + y * w))); g.closePath(); g.fill();
  };
  switch (code) {
    case 'fi': rect('#fff', 0, 0, 1, 1); rect('#003580', 0.28, 0, 0.18, 1); rect('#003580', 0, 0.41, 1, 0.18); break;
    case 'de': rect('#000', 0, 0, 1, 0.34); rect('#DD0000', 0, 0.33, 1, 0.34); rect('#FFCE00', 0, 0.66, 1, 0.35); break;
    case 'ng': rect('#008751', 0, 0, 0.34, 1); rect('#fff', 0.33, 0, 0.34, 1); rect('#008751', 0.66, 0, 0.35, 1); break;
    case 'in':
      rect('#FF9933', 0, 0, 1, 0.34); rect('#fff', 0, 0.33, 1, 0.34); rect('#138808', 0, 0.66, 1, 0.35);
      g.strokeStyle = '#000080'; g.lineWidth = 0.03 * w; g.beginPath(); g.arc(x0 + 0.5 * w, y0 + 0.5 * w, 0.11 * w, 0, TAU); g.stroke();
      break;
    case 'br': rect('#009C3B', 0, 0, 1, 1); poly('#FFDF00', [[0.5, 0.1], [0.92, 0.5], [0.5, 0.9], [0.08, 0.5]]); disc('#002776', 0.5, 0.5, 0.19); break;
    case 'sg':
      rect('#EF3340', 0, 0, 1, 0.5); rect('#fff', 0, 0.5, 1, 0.51);
      disc('#fff', 0.3, 0.25, 0.15); disc('#EF3340', 0.36, 0.25, 0.13);
      for (let i = 0; i < 5; i++) disc('#fff', 0.58 + 0.12 * Math.cos((-90 + 72 * i) * RAD), 0.25 + 0.12 * Math.sin((-90 + 72 * i) * RAD), 0.028);
      break;
    case 'za':
      rect('#E03C31', 0, 0, 1, 0.5); rect('#001489', 0, 0.5, 1, 0.51);
      for (const [c, lw] of [['#fff', 0.2], ['#007749', 0.1]] as const) {
        line(c, lw, -0.05, -0.05, 0.4, 0.5); line(c, lw, -0.05, 1.05, 0.4, 0.5); line(c, lw, 0.4, 0.5, 1.1, 0.5);
      }
      poly('#FFB612', [[0, 0.1], [0, 0.9], [0.4, 0.5]]); poly('#000', [[0, 0.2], [0, 0.8], [0.29, 0.5]]);
      break;
    case 'gb': unionJack(g, x0, y0, w); break;
    case 'ke':
      rect('#000', 0, 0, 1, 0.3); rect('#fff', 0, 0.3, 1, 0.05); rect('#BB0000', 0, 0.35, 1, 0.3); rect('#fff', 0, 0.65, 1, 0.05); rect('#006600', 0, 0.7, 1, 0.31);
      g.fillStyle = '#BB0000'; g.beginPath(); g.ellipse(x0 + 0.5 * w, y0 + 0.5 * w, 0.1 * w, 0.22 * w, 0, 0, TAU); g.fill();
      g.strokeStyle = '#fff'; g.lineWidth = 0.025 * w; g.stroke();
      break;
    case 'us':
      for (let i = 0; i < 13; i++) rect(i % 2 ? '#fff' : '#B22234', 0, i / 13, 1, 1 / 13 + 0.01);
      rect('#3C3B6E', 0, 0, 0.5, 7 / 13);
      break;
    case 'au':
      rect('#012169', 0, 0, 1, 1); unionJack(g, x0, y0, w * 0.5);
      disc('#fff', 0.25, 0.75, 0.075);
      for (const [x, y] of [[0.74, 0.2], [0.62, 0.46], [0.84, 0.46], [0.74, 0.72]]) disc('#fff', x, y, 0.035);
      break;
  }
  g.restore();
}

/** A small house with a server in it, the mark for a Self-Hosted install. */
function drawHouse(g: CanvasRenderingContext2D, x: number, y: number, u: number, stroke: string, fill: string) {
  g.fillStyle = fill; g.beginPath(); g.arc(x, y, u * 1.7, 0, TAU); g.fill();
  g.strokeStyle = stroke; g.lineWidth = Math.max(1.2, u * 0.17); g.lineJoin = 'round'; g.lineCap = 'round';
  g.beginPath();
  g.moveTo(x - u * 1.05, y - u * 0.05); g.lineTo(x, y - u * 1.1); g.lineTo(x + u * 1.05, y - u * 0.05);
  g.moveTo(x - u * 0.75, y - u * 0.15); g.lineTo(x - u * 0.75, y + u * 0.85); g.lineTo(x + u * 0.75, y + u * 0.85); g.lineTo(x + u * 0.75, y - u * 0.15);
  g.moveTo(x - u * 0.4, y + u * 0.18); g.lineTo(x + u * 0.4, y + u * 0.18);
  g.moveTo(x - u * 0.4, y + u * 0.55); g.lineTo(x + u * 0.4, y + u * 0.55);
  g.stroke();
}

type Hsl = [number, number, number];
function readColour(name: string, fallback: Hsl): Hsl {
  try {
    const raw = getComputedStyle(document.documentElement).getPropertyValue(name);
    const m = raw.match(/([\d.]+)\s+([\d.]+)%\s+([\d.]+)%/);
    if (m) return [Number(m[1]), Number(m[2]), Number(m[3])];
  } catch { /* no styles to read */ }
  return fallback;
}
const hsla = (c: Hsl, a: number) => `hsla(${c[0]}, ${c[1]}%, ${c[2]}%, ${Math.max(0, Math.min(1, a))})`;
const wrap = (d: number) => ((((d + 180) % 360) + 360) % 360) - 180;

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));

type State = {
  mode: ModeId; prev: ModeId; mix: number; lat: number; lon: number;
  time: number; // seconds, for the pulses
  drift: number; // seconds of sway and spin, which slow to a stop while a place is under the pointer
  rate: number; // how fast drift is running, 0 to 1
  hover: string | null; // the place under the pointer
  shown: string | null; // the place whose tag is on screen (it lingers while the tag fades out)
  hoverT: number; // 0 to 1, how visible that tag is
  pinUntil: number; // a tapped tag on a touch screen stays until then
  dragging: boolean;
  holdUntil: number; // after a drag the globe stays where it was left until then
  vLon: number; // degrees a second, carried on after the finger lets go
  vLat: number;
};

type Hit = { id: string; place: Place; x: number; y: number; r: number };

/** How long a dragged globe stays where it was left before it turns back to the chosen scene. */
const HOLD_MS = 4000;
const MAX_LAT = 75;

export function Earth({ align = 'right', fill = 0.4 }: { align?: 'right' | 'center'; fill?: number }) {
  const { mode } = useMode();
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const state = useRef<State>({
    mode, prev: mode, mix: 1, lat: SCENES[mode].focus.lat, lon: SCENES[mode].focus.lon,
    time: 0, drift: 0, rate: 1, hover: null, shown: null, hoverT: 0, pinUntil: 0, dragging: false, holdUntil: 0, vLon: 0, vLat: 0,
  });
  const redraw = useRef<() => void>(() => {});

  // A new choice starts a cross-fade, or just draws the new scene for someone who wants no motion.
  // Choosing a way in also lets go of whatever the visitor had turned the globe to.
  useEffect(() => {
    const s = state.current;
    if (s.mode === mode) return;
    s.prev = s.mode;
    s.mode = mode;
    s.mix = 0;
    s.hover = null; s.shown = null; s.hoverT = 0;
    s.holdUntil = 0; s.vLon = 0; s.vLat = 0;
    redraw.current();
  }, [mode]);

  useEffect(() => {
    const canvas = canvasRef.current;
    const context = canvas?.getContext('2d');
    if (!canvas || !context) return;
    const g: CanvasRenderingContext2D = context;
    const held = state.current; // the same object for the life of the component; used when the effect is torn down

    const reduce = window.matchMedia('(prefers-reduced-motion: reduce)');
    let width = 0, height = 0;
    let primary = readColour('--primary', [160, 84, 45]);
    let ink = readColour('--foreground', [0, 0, 93]);
    let paper = readColour('--background', [0, 0, 0]);
    // Dots are drawn in a few dozen fixed shades, so no colour string is made per dot per frame.
    const SHADES = 40;
    let inkShade: string[] = [];
    let seaShade: string[] = [];
    const shades = () => {
      inkShade = Array.from({ length: SHADES }, (_, i) => hsla(ink, i / (SHADES - 1)));
      seaShade = Array.from({ length: SHADES }, (_, i) => hsla(ink, (i / (SHADES - 1)) * 0.07));
    };
    shades();
    let raf = 0;
    let last = 0;
    // How far the page has turned this globe: none while it is centred on the window, more as it scrolls away.
    let scrollTurn = 0;
    let onScreen = true;
    const out: V = [0, 0, 0];
    const cxFactor = align === 'center' ? 0.5 : 0.57;
    // The page's mono font (a canvas cannot use a CSS variable by name, so its resolved value is read).
    const mono = getComputedStyle(document.body).getPropertyValue('--font-geist-mono').trim() || 'ui-monospace, SFMono-Regular, Menlo, monospace';
    const sans = getComputedStyle(document.body).getPropertyValue('--font-geist-sans').trim() || 'system-ui, sans-serif';

    // Where each place of the scene on show was drawn on the last frame, so the pointer is tested against what is on screen.
    const hits: Hit[] = [];
    // The pointer, in page coordinates. "mouse" is false for a finger, whose tag is pinned by a tap instead of following it.
    const pointer = { x: 0, y: 0, inside: false, mouse: true };
    // The drag in progress.
    const drag = { id: -1, x: 0, y: 0, t: 0, travel: 0 };

    const geom = () => ({ R: Math.min(width, height) * fill, cx: width * cxFactor, cy: height * 0.5 });

    const fit = () => {
      const rect = canvas.getBoundingClientRect();
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      width = rect.width; height = rect.height;
      canvas.width = Math.max(1, Math.round(width * dpr));
      canvas.height = Math.max(1, Math.round(height * dpr));
      g.setTransform(dpr, 0, 0, dpr, 0, 0);
    };

    function draw() {
      if (!width || !height) return;
      const s = state.current;
      const { R, cx, cy } = geom();
      hits.length = 0;
      const cL = Math.cos(s.lon * RAD), sL = Math.sin(s.lon * RAD);
      const cP = Math.cos(s.lat * RAD), sP = Math.sin(s.lat * RAD);
      const turn = (x: number, y: number, z: number) => {
        const x1 = x * cL - z * sL, z1 = x * sL + z * cL;
        out[0] = x1; out[1] = y * cP - z1 * sP; out[2] = y * sP + z1 * cP;
      };
      const dark = paper[2] < 50;
      g.clearRect(0, 0, width, height);

      // Atmosphere: a thin, cool, neutral rim of light, brighter on the lit side. Not green.
      const air: Hsl = dark ? [212, 40, 82] : [212, 60, 45];
      const halo = g.createRadialGradient(cx, cy, R * 0.995, cx, cy, R * 1.045);
      halo.addColorStop(0, hsla(air, dark ? 0.16 : 0.12)); halo.addColorStop(1, hsla(air, 0));
      g.fillStyle = halo; g.beginPath(); g.arc(cx, cy, R * 1.045, 0, TAU); g.fill();

      // The ball: lit from the upper left, darker toward the far edge.
      const lit = g.createRadialGradient(cx - R * 0.4, cy - R * 0.45, R * 0.04, cx - R * 0.1, cy - R * 0.1, R * 1.25);
      lit.addColorStop(0, hsla(ink, dark ? 0.1 : 0.07)); lit.addColorStop(0.5, hsla(ink, dark ? 0.03 : 0.025)); lit.addColorStop(1, hsla(ink, 0));
      g.fillStyle = lit; g.beginPath(); g.arc(cx, cy, R, 0, TAU); g.fill();
      const limb = g.createRadialGradient(cx, cy, R * 0.55, cx, cy, R);
      limb.addColorStop(0, 'rgba(0,0,0,0)'); limb.addColorStop(1, dark ? 'rgba(0,0,0,0.6)' : hsla(ink, 0.12));
      g.fillStyle = limb; g.beginPath(); g.arc(cx, cy, R, 0, TAU); g.fill();
      const rim = g.createLinearGradient(cx - R, cy - R, cx + R, cy + R);
      rim.addColorStop(0, hsla(air, dark ? 0.55 : 0.4)); rim.addColorStop(0.55, hsla(air, dark ? 0.12 : 0.1)); rim.addColorStop(1, hsla(air, 0.04));
      g.strokeStyle = rim; g.lineWidth = 1.25; g.beginPath(); g.arc(cx, cy, R, 0, TAU); g.stroke();

      // Lines of latitude and longitude.
      g.strokeStyle = hsla(ink, 0.05); g.lineWidth = 1;
      for (const line of GRATICULE) {
        g.beginPath();
        let pen = false;
        for (const p of line) {
          turn(p[0], p[1], p[2]);
          if (out[2] <= 0) { pen = false; continue; }
          const X = cx + R * out[0], Y = cy - R * out[1];
          if (!pen) { g.moveTo(X, Y); pen = true; } else g.lineTo(X, Y);
        }
        g.stroke();
      }

      // The sea, as the faintest dots, so the whole ball is there and not only the land.
      for (let i = 0; i < SEA.length; i++) {
        const v = SEA[i];
        turn(v[0], v[1], v[2]);
        if (out[2] <= 0.02) continue;
        const nl = Math.max(0, out[0] * LIGHT[0] + out[1] * LIGHT[1] + out[2] * LIGHT[2]);
        const a = (0.25 + 0.75 * nl) * Math.min(1, out[2] * 3);
        g.fillStyle = seaShade[Math.min(SHADES - 1, (a * (SHADES - 1)) | 0)];
        g.fillRect(cx + R * out[0] - 0.5, cy - R * out[1] - 0.5, 1, 1);
      }

      // Land: lit on one side and dim on the other, and squashed toward the rim like dots on a ball.
      const dot = Math.max(1.05, R * 0.0049);
      for (let i = 0; i < LAND.length; i++) {
        const v = LAND[i];
        turn(v[0], v[1], v[2]);
        const z = out[2];
        if (z <= 0.02) continue;
        const nl = Math.max(0, out[0] * LIGHT[0] + out[1] * LIGHT[1] + z * LIGHT[2]);
        const a = (0.22 + 0.78 * Math.pow(nl, 0.7)) * Math.min(1, z * 3.2);
        g.fillStyle = inkShade[Math.min(SHADES - 1, (a * (SHADES - 1)) | 0)];
        g.beginPath();
        g.ellipse(cx + R * out[0], cy - R * out[1], Math.max(0.3, dot * z), dot, Math.atan2(-out[1], out[0]), 0, TAU);
        g.fill();
      }

      const scene = (id: ModeId, alpha: number, live: boolean) => {
        if (alpha < 0.01) return;
        const sc = SCENES[id];
        const planned = id === 'apps';
        const t = s.time;

        // Links, with a bright point travelling each one (a planned mesh stays dashed and still).
        ARCS[id].forEach((pts, n) => {
          g.strokeStyle = planned ? hsla(ink, 0.2 * alpha) : hsla(primary, 0.4 * alpha);
          g.lineWidth = 1;
          g.setLineDash(planned ? [3, 5] : []);
          g.beginPath();
          let pen = false;
          for (const p of pts) {
            turn(p[0], p[1], p[2]);
            if (out[2] <= 0) { pen = false; continue; }
            const X = cx + R * out[0], Y = cy - R * out[1];
            if (!pen) { g.moveTo(X, Y); pen = true; } else g.lineTo(X, Y);
          }
          g.stroke();
          g.setLineDash([]);
          if (planned) return;
          const f = ((t * 0.3 + n * 0.37) % 1) * ARC_STEPS;
          const a = pts[Math.floor(f)], b = pts[Math.min(ARC_STEPS, Math.floor(f) + 1)], k = f - Math.floor(f);
          turn(a[0] + (b[0] - a[0]) * k, a[1] + (b[1] - a[1]) * k, a[2] + (b[2] - a[2]) * k);
          if (out[2] > 0) {
            g.fillStyle = hsla(primary, 0.95 * alpha);
            g.beginPath(); g.arc(cx + R * out[0], cy - R * out[1], 2.2, 0, TAU); g.fill();
          }
        });

        // Places: a flag in a ring, laid on the surface, so it narrows toward the edge like everything else.
        sc.places.forEach((p, n) => {
          const v = vec(p.lat, p.lon);
          turn(v[0], v[1], v[2]);
          const z = out[2];
          if (z <= 0.03) return;
          const X = cx + R * out[0], Y = cy - R * out[1];
          const a = alpha * Math.min(1, z * 2.2);
          const base = p.kind === 'hub' ? 13 : p.kind === 'home' ? 15 : 9;
          if (live && z > 0.12) hits.push({ id: p.id, place: p, x: X, y: Y, r: base });
          // The place under the pointer grows a little.
          const on = live && s.shown === p.id;
          const r = base * (on ? 1 + 0.22 * s.hoverT : 1);
          const phase = (t * 0.7 + n * 0.23) % 1;

          if (p.kind !== 'planned') {
            g.strokeStyle = hsla(primary, (1 - phase) * 0.5 * a); g.lineWidth = 1.25;
            g.beginPath(); g.arc(X, Y, r + 3 + phase * r * 1.3, 0, TAU); g.stroke();
          }
          g.save();
          const th = Math.atan2(-out[1], out[0]);
          g.translate(X, Y); g.rotate(th); g.scale(Math.max(0.3, z), 1); g.rotate(-th);
          g.strokeStyle = hsla(paper, 0.7 * a); g.lineWidth = 4;
          g.beginPath(); g.arc(0, 0, r, 0, TAU); g.stroke();
          drawFlag(g, p.flag, r, planned ? a * 0.5 : a);
          g.strokeStyle = hsla(ink, (planned ? 0.55 : 0.95) * a); g.lineWidth = 1.5;
          g.setLineDash(planned ? [2.5, 3] : []);
          g.beginPath(); g.arc(0, 0, r, 0, TAU); g.stroke();
          g.restore();

          if (p.kind === 'home') drawHouse(g, X + r * 0.95, Y - r * 0.95, 6, hsla(primary, a), hsla(paper, 0.92 * a));
          // The always-on name steps aside for the tag, which says the same and more.
          const labelA = a * (on ? 1 - s.hoverT : 1);
          if (p.label && labelA > 0.01) {
            g.font = `500 12px ${mono}`;
            const left = X + 160 > width;
            g.textAlign = left ? 'right' : 'left';
            const lx = X + (left ? -1 : 1) * (r + 12), ly = Y + 4;
            g.lineWidth = 4; g.lineJoin = 'round'; g.strokeStyle = hsla(paper, 0.85 * labelA);
            g.strokeText(p.label, lx, ly);
            g.fillStyle = hsla(ink, 0.92 * labelA);
            g.fillText(p.label, lx, ly);
          }
        });
      };

      if (s.mix < 1) scene(s.prev, 1 - s.mix, false);
      scene(s.mode, s.mix, true);

      // The tag for the place under the pointer: its name, and what it is.
      const hit = s.shown && s.hoverT > 0.01 ? hits.find((h) => h.id === s.shown) : undefined;
      if (hit) {
        const p = hit.place;
        const a = s.hoverT;
        const padX = 11, lineA = 14, lineB = 11, padY = 8, gap = 4;
        g.textAlign = 'left';
        g.font = `600 13px ${sans}`;
        const wCity = g.measureText(p.city).width;
        g.font = `500 10px ${mono}`;
        const note = NOTE[p.kind].toUpperCase();
        const wNote = g.measureText(note).width;
        const w = Math.ceil(Math.max(wCity, wNote)) + padX * 2;
        const h = padY * 2 + lineA + gap + lineB;
        const grow = hit.r * 1.22;
        // Beside the flag, on whichever side has room, and kept inside the box.
        let x0 = hit.x + grow + 10;
        if (x0 + w > width - 4) x0 = hit.x - grow - 10 - w;
        x0 = clamp(x0, 4, Math.max(4, width - w - 4));
        const y0 = clamp(hit.y - h / 2, 4, Math.max(4, height - h - 4));
        const rad = 8;
        const box = () => {
          g.beginPath();
          g.moveTo(x0 + rad, y0);
          g.arcTo(x0 + w, y0, x0 + w, y0 + h, rad);
          g.arcTo(x0 + w, y0 + h, x0, y0 + h, rad);
          g.arcTo(x0, y0 + h, x0, y0, rad);
          g.arcTo(x0, y0, x0 + w, y0, rad);
          g.closePath();
        };
        g.save();
        g.shadowColor = `rgba(0,0,0,${(dark ? 0.55 : 0.18) * a})`; g.shadowBlur = 18; g.shadowOffsetY = 6;
        g.fillStyle = hsla(paper, 0.94 * a);
        box(); g.fill();
        g.restore();
        g.strokeStyle = hsla(ink, 0.22 * a); g.lineWidth = 1;
        box(); g.stroke();
        g.textBaseline = 'alphabetic';
        g.font = `600 13px ${sans}`;
        g.fillStyle = hsla(ink, 0.96 * a);
        g.fillText(p.city, x0 + padX, y0 + padY + 11);
        const dy = y0 + padY + lineA + gap + 8;
        g.font = `500 10px ${mono}`;
        g.fillStyle = hsla(ink, 0.62 * a);
        g.fillText(note, x0 + padX, dy);
      }
    }

    // Which place, if any, the mouse is resting on (a finger pins its tag with a tap instead).
    const retest = () => {
      const s = state.current;
      if (!pointer.mouse || s.dragging) return;
      // Flags sweeping under a resting pointer after a fling would flash their tags; wait for it to slow.
      if (Math.hypot(s.vLon, s.vLat) > 10) { s.hover = null; return; }
      let best: Hit | null = null;
      let bestD = Infinity;
      if (pointer.inside) {
        const rect = canvas.getBoundingClientRect();
        const px = pointer.x - rect.left, py = pointer.y - rect.top;
        for (const h of hits) {
          const d = Math.hypot(h.x - px, h.y - py);
          if (d <= h.r + 8 && d < bestD) { best = h; bestD = d; }
        }
      }
      s.hover = best ? best.id : null;
    };

    // The tag fades in and out, or just is there for someone who wants no motion.
    const settleHover = (dt: number, instant: boolean) => {
      const s = state.current;
      if (s.hover && !hits.some((h) => h.id === s.hover)) s.hover = null; // turned out of sight, or the scene changed
      if (s.hover) s.shown = s.hover;
      const target = s.hover ? 1 : 0;
      s.hoverT = instant ? target : s.hoverT + (target - s.hoverT) * (1 - Math.exp(-dt * 14));
      if (!s.hover && s.hoverT < 0.01) { s.hoverT = 0; s.shown = null; }
    };

    function frame(now: number) {
      raf = 0;
      const dt = Math.min(0.05, (now - (last || now)) / 1000);
      last = now;
      const s = state.current;
      const sc = SCENES[s.mode];
      s.time += dt;
      s.mix = Math.min(1, s.mix + dt / 0.7);

      // The sway and the spin slow to a stop while a place is under the pointer, so it can be read and not chased.
      s.rate += ((s.hover ? 0 : 1) - s.rate) * (1 - Math.exp(-dt * 4));
      s.drift += dt * s.rate;

      if (!pointer.mouse && s.hover && now > s.pinUntil) s.hover = null;
      retest();

      if (s.dragging) {
        // The pointer is turning it; see onMove.
      } else if (now < s.holdUntil) {
        // Let go: it carries on a little, then stays where it was left for a few seconds.
        s.lon = wrap(s.lon + s.vLon * dt);
        s.lat = clamp(s.lat + s.vLat * dt, -MAX_LAT, MAX_LAT);
        const slow = Math.exp(-dt * 3);
        s.vLon *= slow; s.vLat *= slow;
      } else {
        // Ease toward the scene's view, which sways a little or keeps turning. After a drag it sets off slowly.
        const ramp = Math.min(1, (now - s.holdUntil) / 1200);
        const targetLon = sc.focus.lon + (sc.sway ? Math.sin(s.drift * 0.35) * sc.sway : 0) + (sc.spin ? s.drift * sc.spin : 0) + scrollTurn;
        const k = 1 - Math.exp(-dt * 3 * ramp);
        s.lon = wrap(s.lon + wrap(targetLon - s.lon) * k);
        s.lat += (sc.focus.lat - s.lat) * k;
      }

      draw();
      settleHover(dt, false);
      if (onScreen && !document.hidden) raf = requestAnimationFrame(frame);
    }

    const start = () => {
      if (reduce.matches || raf || !onScreen || document.hidden) return;
      last = 0;
      raf = requestAnimationFrame(frame);
    };
    const still = () => {
      const s = state.current;
      s.mix = 1; s.time = 0; s.drift = 0; s.rate = 1;
      s.lat = SCENES[s.mode].focus.lat; s.lon = SCENES[s.mode].focus.lon;
      draw();
    };
    redraw.current = () => { if (reduce.matches) still(); else start(); };

    // ---- Pointer: hover a place for its tag, drag to turn the globe. ----
    // With less motion asked for there is no loop, so every change here draws the frame itself.
    const paint = () => {
      if (!reduce.matches) return;
      retest();
      settleHover(0, true);
      draw();
    };
    const overGlobe = (clientX: number, clientY: number) => {
      const rect = canvas.getBoundingClientRect();
      const { R, cx, cy } = geom();
      return Math.hypot(clientX - rect.left - cx, clientY - rect.top - cy) <= R * 1.06;
    };

    const onDown = (e: PointerEvent) => {
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      if (!overGlobe(e.clientX, e.clientY)) return;
      const s = state.current;
      s.dragging = true; s.vLon = 0; s.vLat = 0;
      drag.id = e.pointerId; drag.x = e.clientX; drag.y = e.clientY; drag.t = e.timeStamp; drag.travel = 0;
      pointer.x = e.clientX; pointer.y = e.clientY; pointer.inside = true; pointer.mouse = e.pointerType !== 'touch';
      try { canvas.setPointerCapture(e.pointerId); } catch { /* not every browser lets a canvas capture */ }
      canvas.style.cursor = 'grabbing';
    };

    const onMove = (e: PointerEvent) => {
      const s = state.current;
      pointer.x = e.clientX; pointer.y = e.clientY; pointer.inside = true;
      if (s.dragging && e.pointerId === drag.id) {
        const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
        drag.x = e.clientX; drag.y = e.clientY;
        drag.travel += Math.abs(dx) + Math.abs(dy);
        if (drag.travel > 4) s.hover = null;
        // The surface follows the pointer: a pixel of travel is a pixel across the middle of the ball.
        const perPixel = 1 / RAD / Math.max(1, geom().R);
        const dLon = -dx * perPixel, dLat = dy * perPixel;
        s.lon = wrap(s.lon + dLon);
        s.lat = clamp(s.lat + dLat, -MAX_LAT, MAX_LAT);
        const dtm = Math.max(0.008, (e.timeStamp - drag.t) / 1000);
        drag.t = e.timeStamp;
        s.vLon = clamp(s.vLon * 0.5 + (dLon / dtm) * 0.5, -200, 200);
        s.vLat = clamp(s.vLat * 0.5 + (dLat / dtm) * 0.5, -200, 200);
        paint();
        return;
      }
      pointer.mouse = e.pointerType !== 'touch';
      canvas.style.cursor = pointer.mouse && overGlobe(e.clientX, e.clientY) ? 'grab' : '';
      paint();
    };

    const onUp = (e: PointerEvent) => {
      const s = state.current;
      if (!s.dragging || e.pointerId !== drag.id) return;
      s.dragging = false;
      try { canvas.releasePointerCapture(e.pointerId); } catch { /* already released */ }
      const now = performance.now();
      if (drag.travel > 4) {
        // It stays where it was left for a few seconds, then turns back to the chosen scene.
        s.holdUntil = now + HOLD_MS;
        if (e.timeStamp - drag.t > 90 || reduce.matches) { s.vLon = 0; s.vLat = 0; } // stopped before letting go
      } else if (e.pointerType === 'touch' && e.type === 'pointerup') {
        // A tap on a place pins its tag for a moment; a tap anywhere else puts it away.
        pointer.mouse = false;
        const rect = canvas.getBoundingClientRect();
        const px = e.clientX - rect.left, py = e.clientY - rect.top;
        let best: Hit | null = null;
        let bestD = Infinity;
        for (const h of hits) {
          const d = Math.hypot(h.x - px, h.y - py);
          if (d <= h.r + 14 && d < bestD) { best = h; bestD = d; }
        }
        s.hover = best ? best.id : null;
        s.pinUntil = now + 3500;
      }
      canvas.style.cursor = pointer.mouse && overGlobe(e.clientX, e.clientY) ? 'grab' : '';
      paint();
    };

    const onLeave = () => {
      pointer.inside = false;
      if (!state.current.dragging) { canvas.style.cursor = ''; paint(); }
    };
    const noDrag = (e: Event) => e.preventDefault();

    const onPageScroll = () => {
      if (reduce.matches) return;
      const box = canvas.getBoundingClientRect();
      scrollTurn = Math.max(-100, Math.min(100, -(box.top + box.height / 2 - window.innerHeight / 2) * 0.05));
    };
    window.addEventListener('scroll', onPageScroll, { passive: true });
    onPageScroll();

    canvas.addEventListener('pointerdown', onDown);
    canvas.addEventListener('pointermove', onMove);
    canvas.addEventListener('pointerup', onUp);
    canvas.addEventListener('pointercancel', onUp);
    canvas.addEventListener('pointerleave', onLeave);
    canvas.addEventListener('dragstart', noDrag);

    const observer = new IntersectionObserver(([entry]) => {
      onScreen = entry.isIntersecting;
      if (onScreen) start(); else if (raf) { cancelAnimationFrame(raf); raf = 0; }
    });
    observer.observe(canvas);
    const resize = new ResizeObserver(() => { fit(); draw(); });
    resize.observe(canvas);
    // The page's theme changes the colours the globe is drawn in.
    const theme = new MutationObserver(() => {
      primary = readColour('--primary', primary); ink = readColour('--foreground', ink); paper = readColour('--background', paper);
      shades();
      draw();
    });
    theme.observe(document.documentElement, { attributes: true, attributeFilter: ['class', 'data-theme'] });
    const visibility = () => { if (document.hidden) { if (raf) { cancelAnimationFrame(raf); raf = 0; } } else start(); };
    document.addEventListener('visibilitychange', visibility);
    const motion = () => { if (reduce.matches) { if (raf) { cancelAnimationFrame(raf); raf = 0; } still(); } else start(); };
    reduce.addEventListener('change', motion);

    fit();
    if (reduce.matches) still(); else start();

    return () => {
      if (raf) cancelAnimationFrame(raf);
      observer.disconnect(); resize.disconnect(); theme.disconnect();
      document.removeEventListener('visibilitychange', visibility);
      reduce.removeEventListener('change', motion);
      window.removeEventListener('scroll', onPageScroll);
      canvas.removeEventListener('pointerdown', onDown);
      canvas.removeEventListener('pointermove', onMove);
      canvas.removeEventListener('pointerup', onUp);
      canvas.removeEventListener('pointercancel', onUp);
      canvas.removeEventListener('pointerleave', onLeave);
      canvas.removeEventListener('dragstart', noDrag);
      canvas.style.cursor = '';
      held.dragging = false;
      redraw.current = () => {};
    };
  }, [align, fill]);

  // Sideways drags turn the globe; up and down still scroll the page on a touch screen.
  return <canvas ref={canvasRef} aria-hidden className="absolute inset-0 h-full w-full select-none" style={{ touchAction: 'pan-y' }} />;
}
