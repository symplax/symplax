'use client';

import { useEffect, useRef } from 'react';
import gsap from 'gsap';

export default function Globe() {
  const globeRef = useRef<SVGSVGElement>(null);

  useEffect(() => {
    const ctx = gsap.context(() => {
      // Pulsating nodes
      gsap.to('.globe-node', {
        scale: 1.5,
        opacity: 0.3,
        duration: 2,
        repeat: -1,
        stagger: 0.5,
        ease: 'power2.out',
      });

      // Rotation animation
      gsap.to('.globe-inner', {
        rotation: 360,
        duration: 60,
        repeat: -1,
        ease: 'none',
      });
    }, globeRef);

    return () => ctx.revert();
  }, []);

  return (
    <div className="relative w-full aspect-square max-w-[500px] mx-auto flex items-center justify-center overflow-hidden">
      <svg
        ref={globeRef}
        viewBox="0 0 100 100"
        className="w-full h-full text-primary/20 drop-shadow-[0_0_30px_rgba(var(--primary),0.1)]"
      >
        <circle cx="50" cy="50" r="48" fill="none" stroke="currentColor" strokeWidth="0.5" strokeDasharray="2 2" className="globe-inner" />
        <circle cx="50" cy="50" r="38" fill="none" stroke="currentColor" strokeWidth="0.2" />
        <circle cx="50" cy="50" r="28" fill="none" stroke="currentColor" strokeWidth="0.2" />
        
        {/* Longitudinal/Latitudinal Lines */}
        <path d="M50 2 V98" stroke="currentColor" strokeWidth="0.1" />
        <path d="M2 50 H98" stroke="currentColor" strokeWidth="0.1" />
        
        {/* Nodes */}
        {[
          { x: 30, y: 40 },
          { x: 70, y: 30 },
          { x: 50, y: 70 },
          { x: 80, y: 60 },
          { x: 20, y: 65 },
        ].map((node, i) => (
          <g key={i}>
             <circle cx={node.x} cy={node.y} r="2" fill="currentColor" className="text-primary" />
             <circle cx={node.x} cy={node.y} r="4" fill="currentColor" className="text-primary globe-node" opacity="0.5" />
          </g>
        ))}
      </svg>
      {/* Glow Effect */}
      <div className="absolute inset-0 bg-radial-gradient from-primary/10 via-transparent to-transparent pointer-events-none" />
    </div>
  );
}
