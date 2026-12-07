'use client';

import { useEffect, useRef, useState } from 'react';
import { Icon } from '@iconify/react';

// ── icons ──────────────────────────────────────────────────────────────────────
const I = (d: string) => (
  <svg width="13" height="13" fill="none" stroke="currentColor" strokeWidth="2"
    strokeLinecap="round" strokeLinejoin="round" viewBox="0 0 24 24">
    <path d={d}/>
  </svg>
);
const icons = {
  rocket:   () => I('M4.5 16.5c-1.5 1.5-1.5 4 0 5.5m5.5-5.5 5-5M15 4l5 5-10 10-3-3 8-12z'),
  terminal: () => <svg width="13" height="13" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" viewBox="0 0 24 24"><rect x="3" y="3" width="18" height="18" rx="2"/><path d="M8 9l3 3-3 3M13 15h3"/></svg>,
  server:   () => <svg width="13" height="13" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" viewBox="0 0 24 24"><rect x="2" y="3" width="20" height="7" rx="1"/><rect x="2" y="14" width="20" height="7" rx="1"/><circle cx="6" cy="6.5" r="1" fill="currentColor"/><circle cx="6" cy="17.5" r="1" fill="currentColor"/></svg>,
  git:      () => <svg width="13" height="13" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" viewBox="0 0 24 24"><circle cx="6" cy="6" r="3"/><circle cx="6" cy="18" r="3"/><circle cx="18" cy="9" r="3"/><path d="M6 9v6M6 9c4 0 9-1 9-3"/></svg>,
  lock:     () => I('M5 11V7a7 7 0 0114 0v4M3 11h18v10a2 2 0 01-2 2H5a2 2 0 01-2-2V11z'),
  docker:   () => <Icon icon="mdi:docker" width="15" height="15" />,
  deploy:   () => <Icon icon="mdi:rocket-launch" width="13" height="13" />,
  archive:  () => I('M21 8v13H3V8M1 3h22v5H1zM10 12h4'),
  activity: () => I('M22 12h-4l-3 9L9 3l-3 9H2'),
  key:      () => I('M21 2l-2 2m-7.61 7.61a5.5 5.5 0 1 1-7.778 7.778 5.5 5.5 0 0 1 7.777-7.777zm0 0L15.5 7.5m0 0 3 3L22 7l-3-3m-3.5 3.5L19 4'),
  globe:    () => I('M12 2a10 10 0 1 0 0 20A10 10 0 0 0 12 2zM2 12h20M12 2a15 15 0 0 1 0 20M12 2a15 15 0 0 0 0 20'),
};

const FEATURES = [
  { icon: icons.deploy,   label: 'Deploy Apps',   sub: 'One-click deploys'       },
  { icon: icons.git,      label: 'GitHub CI/CD',  sub: 'Auto on every push'      },
  { icon: icons.terminal, label: 'Live Logs',      sub: 'Real-time streaming'     },
  { icon: icons.server,   label: 'VPS Control',   sub: 'Full root access'        },
  { icon: icons.activity, label: 'Metrics',        sub: 'CPU & memory live'       },
  { icon: icons.lock,     label: 'SSL & HTTPS',   sub: 'Auto certificates'       },
  { icon: icons.docker,   label: 'Docker',        sub: 'Container orchestration' },
  { icon: icons.archive,  label: 'Backups',        sub: 'Scheduled & on-demand'   },
];

// Ellipse orbit - wider horizontally so card gaps look consistent
// (cards are ~138px wide × ~55px tall, so rx/ry ratio compensates)
// RY bumped from 220 - the buddy image's own rendered half-height (~210px)
// left almost no gap to the top/bottom cards specifically, so they read as
// touching it (confirmed live) even though the left/right cards, further
// out along RX, had real clearance already.
const RX = 280, RY = 280;
const CARDS = FEATURES.map((f, i) => {
  const angle = (i / FEATURES.length) * 2 * Math.PI - Math.PI / 2;
  return { ...f, x: Math.round(Math.cos(angle) * RX), y: Math.round(Math.sin(angle) * RY), delay: i * 0.4 };
});

interface Particle { id: number; x: number; y: number; size: number; delay: number; duration: number; }

const DARK = {
  bg:            'linear-gradient(160deg,#050d08 0%,#080f0d 55%,#050d08 100%)',
  grid:          'rgba(34,197,94,0.28)',
  glow:          'radial-gradient(circle,rgba(34,197,94,0.14) 0%,rgba(16,185,129,0.05) 45%,transparent 70%)',
  ring:          'rgba(34,197,94,0.1)',
  dotFill:       '#22c55e',
  particleColors:['rgba(34,197,94,0.5)','rgba(16,185,129,0.42)','rgba(74,222,128,0.38)','rgba(255,255,255,0.16)'],
  cardBg:        'rgba(4,10,6,0.62)',
  cardBorder:    'rgba(34,197,94,0.2)',
  cardShadow:    '0 4px 20px rgba(0,0,0,0.45),inset 0 1px 0 rgba(255,255,255,0.04),0 0 14px rgba(34,197,94,0.05)',
  cardText:      'rgba(255,255,255,0.88)',
  cardSub:       'rgba(255,255,255,0.36)',
  iconColor:     '#4ade80',
};
const LIGHT = {
  bg:            'linear-gradient(160deg,#f0fbf2 0%,#e8f5ea 55%,#f0fbf2 100%)',
  grid:          'rgba(34,197,94,0.14)',
  glow:          'radial-gradient(circle,rgba(34,197,94,0.09) 0%,rgba(16,185,129,0.04) 45%,transparent 70%)',
  ring:          'rgba(34,197,94,0.18)',
  dotFill:       '#16a34a',
  particleColors:['rgba(34,197,94,0.35)','rgba(16,185,129,0.3)','rgba(74,222,128,0.25)','rgba(0,0,0,0.07)'],
  cardBg:        'rgba(255,255,255,0.72)',
  cardBorder:    'rgba(34,197,94,0.28)',
  cardShadow:    '0 4px 20px rgba(0,0,0,0.08),inset 0 1px 0 rgba(255,255,255,0.9),0 0 14px rgba(34,197,94,0.06)',
  cardText:      'rgba(15,23,42,0.85)',
  cardSub:       'rgba(15,23,42,0.45)',
  iconColor:     '#16a34a',
};

// Natural design dimensions: orbit extends RX+cardHalfW each side, RY+cardHalfH each side.
// Padded ~15% beyond the orbit's actual footprint on purpose - the top/bottom
// cards were sitting flush against the container edge otherwise (confirmed
// live). Bumping this scales the whole composition (buddy + orbit + cards)
// down together, which both adds edge margin and shrinks the image slightly.
const BASE_W = 840, BASE_H = 640;

export default function AuthHeroAnimation() {
  const containerRef = useRef<HTMLDivElement>(null);
  const [particles, setParticles] = useState<Particle[]>([]);
  const [isDark, setIsDark]       = useState(true);
  const [scale, setScale]         = useState(1);

  // sync with document theme
  useEffect(() => {
    const check = () => setIsDark(document.documentElement.classList.contains('dark'));
    check();
    const obs = new MutationObserver(check);
    obs.observe(document.documentElement, { attributes: true, attributeFilter: ['class'] });
    return () => obs.disconnect();
  }, []);

  useEffect(() => {
    setParticles(Array.from({ length: 28 }, (_, i) => ({
      id: i, x: ((i*43+7)%88)+6, y: ((i*67+19)%88)+6,
      size: (i%3)+1.5, delay: (i*0.25)%5, duration: 4+(i%4),
    })));
  }, []);

  // scale orbit + cards down when container is smaller than design size (zoom, small screens)
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const obs = new ResizeObserver(([entry]) => {
      const { width, height } = entry.contentRect;
      setScale(Math.min(width / BASE_W, height / BASE_H, 1));
    });
    obs.observe(el);
    return () => obs.disconnect();
  }, []);

  const t = isDark ? DARK : LIGHT;

  return (
    <div ref={containerRef}
      className="relative w-full h-full flex items-center justify-center select-none"
      style={{
        background: t.bg,
        transition: 'background 0.4s ease',
        WebkitMaskImage: 'radial-gradient(ellipse 105% 102% at 50% 50%, black 72%, transparent 100%)',
        maskImage:        'radial-gradient(ellipse 105% 102% at 50% 50%, black 72%, transparent 100%)',
      }}
    >
      <style>{`
        @keyframes bg-glow {
          0%,100%{ opacity:.2; transform:scale(1); }
          50%    { opacity:.36; transform:scale(1.07); }
        }
        @keyframes particle-rise {
          0%,100%{ transform:translateY(0);     opacity:.2; }
          50%    { transform:translateY(-20px); opacity:.52; }
        }
        @keyframes grid-breathe {
          0%,100%{ opacity:.04; }
          50%    { opacity:.075; }
        }
        @keyframes ring-spin {
          from{ transform:translate(-50%,-50%) rotate(0deg); }
          to  { transform:translate(-50%,-50%) rotate(360deg); }
        }
        @keyframes dot-pulse {
          0%,100%{ opacity:.25; }
          50%    { opacity:.7; }
        }
      `}</style>

      {/* grid */}
      <svg className="absolute inset-0 w-full h-full pointer-events-none"
        style={{ animation:'grid-breathe 7s ease-in-out infinite' }}>
        <defs>
          <pattern id="g" width="44" height="44" patternUnits="userSpaceOnUse">
            <path d="M44 0L0 0 0 44" fill="none" stroke={t.grid} strokeWidth=".5"/>
          </pattern>
        </defs>
        <rect width="100%" height="100%" fill="url(#g)"/>
      </svg>

      {/* particles */}
      {particles.map(p => (
        <div key={p.id} className="absolute rounded-full pointer-events-none"
          style={{ left:`${p.x}%`, top:`${p.y}%`, width:p.size, height:p.size,
            background: t.particleColors[p.id % t.particleColors.length],
            animation:`particle-rise ${p.duration}s ${p.delay}s ease-in-out infinite` }}/>
      ))}

      {/* bg radial glow */}
      <div className="absolute rounded-full pointer-events-none" style={{
        width:440, height:440,
        background: t.glow,
        animation:'bg-glow 5.5s ease-in-out infinite',
      }}/>

      {/* ── scaled orbit + cards + buddy ── */}
      <div style={{
        position:'absolute', inset:0,
        display:'flex', alignItems:'center', justifyContent:'center',
        transform:`scale(${scale})`, transformOrigin:'center center',
      }}>
        {/* orbit ring */}
        <svg className="absolute pointer-events-none"
          style={{ top:'50%', left:'50%', transform:'translate(-50%,-50%)', overflow:'visible', zIndex:6 }}
          width="0" height="0" viewBox="0 0 0 0">
          <ellipse cx="0" cy="0" rx={RX} ry={RY}
            fill="none" stroke={t.ring} strokeWidth="1" strokeDasharray="5 12"/>
          {CARDS.map((c,i) => (
            <circle key={i} cx={c.x} cy={c.y} r="3"
              fill={t.dotFill} opacity=".5"
              style={{ animation:`dot-pulse ${2.2+(i*0.18)%1.2}s ${c.delay}s ease-in-out infinite`,
                filter:'drop-shadow(0 0 4px #22c55e)' }}/>
          ))}
        </svg>

        {/* feature cards */}
        {CARDS.map((c, i) => (
          <div key={i} className="absolute pointer-events-none z-20"
            style={{
              top: '50%', left: '50%',
              transform: `translate(calc(-50% + ${c.x}px), calc(-50% + ${c.y}px))`,
            }}>
            <div style={{
              width: 138,
              background: t.cardBg,
              backdropFilter: 'blur(16px)',
              WebkitBackdropFilter: 'blur(16px)',
              border: `1px solid ${t.cardBorder}`,
              borderRadius: 11,
              padding: '8px 10px',
              boxShadow: t.cardShadow,
              transition: 'background 0.4s ease, border-color 0.4s ease',
            }}>
              <div style={{ display:'flex', alignItems:'center', gap:6, marginBottom:3 }}>
                <span style={{ color: t.iconColor, display:'flex', alignItems:'center', flexShrink:0 }}>
                  {c.icon()}
                </span>
                <span style={{ fontSize:10.5, fontWeight:700, color: t.cardText, letterSpacing:'-0.01em', lineHeight:1 }}>
                  {c.label}
                </span>
              </div>
              <p style={{ fontSize:9.5, color: t.cardSub, lineHeight:1.4, margin:0 }}>{c.sub}</p>
            </div>
          </div>
        ))}

        {/* Buddy */}
        <div style={{position:'relative',zIndex:10}}>
          <div style={{
            position:'absolute',bottom:-10,left:'50%',transform:'translateX(-50%)',
            width:120,height:24,borderRadius:'50%',
            background:'radial-gradient(ellipse,rgba(34,197,94,0.35) 0%,transparent 70%)',
            filter:'blur(6px)',
          }}/>
          <img src="/symplax-buddy.webp" alt="Symplax Buddy" width={280}
            style={{display:'block',userSelect:'none',pointerEvents:'none'}}
            draggable={false}
          />
        </div>
      </div>

    </div>
  );
}
