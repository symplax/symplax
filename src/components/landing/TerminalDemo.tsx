'use client';

import { useEffect, useRef, useState } from 'react';
import gsap from 'gsap';
import { Terminal } from 'lucide-react';
import { Space_Grotesk } from 'next/font/google';

const spaceGrotesk = Space_Grotesk({ subsets: ['latin'], weight: ['400', '700'] });

const COMMANDS = [
  { text: 'symplax deploy --node=us-east-1', type: 'input' },
  { text: '⠋ Checking node reachability...', type: 'output' },
  { text: '✔ Node us-east-1 is online', type: 'success' },
  { text: '⠋ Pulling docker images...', type: 'output' },
  { text: '✔ Images synchronized', type: 'success' },
  { text: '⠋ Hardening internal firewall...', type: 'output' },
  { text: '✔ Security layer active', type: 'success' },
  { text: '🚀 Deployment successful: https://app.symplax.io', type: 'success' },
];

export default function TerminalDemo() {
  const [lines, setLines] = useState<any[]>([]);
  const containerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const ctx = gsap.context(() => {
      const tl = gsap.timeline({ repeat: -1, repeatDelay: 3 });

      COMMANDS.forEach((cmd, i) => {
        tl.call(() => {
          setLines((prev) => [...prev, cmd]);
        }, undefined, i * 0.8 + (cmd.type === 'input' ? 0.5 : 0));
      });

      // Reset
      tl.call(() => {
        setLines([]);
      }, undefined, COMMANDS.length * 0.8 + 2);
    }, containerRef);

    return () => ctx.revert();
  }, []);

  return (
    <div ref={containerRef} className="w-full max-w-2xl mx-auto rounded-xl overflow-hidden border border-border bg-black shadow-2xl">
      <div className="bg-muted/50 px-4 py-2 border-b border-border/50 flex items-center justify-between">
        <div className="flex gap-1.5">
          <div className="w-3 h-3 rounded-full bg-[#ff5f56]" />
          <div className="w-3 h-3 rounded-full bg-[#ffbd2e]" />
          <div className="w-3 h-3 rounded-full bg-[#27c93f]" />
        </div>
        <div className="flex items-center gap-2 text-[10px] font-bold uppercase tracking-[0.2em] text-[#bccbb9]/40">
          <Terminal className="h-3 w-3" />
          bash: symplax-cli
        </div>
        <div className="w-12" />
      </div>
      <div className="p-6 font-mono text-sm sm:text-base h-[320px] overflow-y-auto custom-scrollbar">
        {lines.map((line, i) => (
          <div key={i} className={`mb-2 leading-relaxed ${line.type === 'success' ? 'text-primary' : line.type === 'input' ? 'text-white' : 'text-[#bccbb9]/60'}`}>
            {line.type === 'input' && <span className="text-primary mr-2">$</span>}
            {line.text}
          </div>
        ))}
        <div className="w-2 h-5 bg-primary inline-block animate-pulse align-middle ml-1" />
      </div>
    </div>
  );
}
