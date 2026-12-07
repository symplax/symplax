'use client';

import { motion } from 'framer-motion';

// Buddy cut into two independently-animated pieces at the neck seam, instead
// of a single flat pose image. Cut from the "idle" pose specifically because
// it's the only one where both hands stay clear of the neckline with no held
// props - most of the other poses have a raised hand crossing into the head's
// region or a held object baked into the scene, which would either get
// severed by the cut or drag unrelated scenery along with the body piece.
//
// This isn't a real multi-joint skeletal rig (that needs layered source art
// built for it from the start, e.g. in Spline/Rive) - it's two pieces with
// independent, slightly desynced motion, which is what's actually achievable
// from a single flattened illustration.
const TOTAL_H = 1536;
const HEAD_H = 608;
const BODY_TOP = 560;
const BODY_H = TOTAL_H - BODY_TOP;

interface BuddyRigProps {
  size?: number;
  className?: string;
}

export function BuddyRig({ size = 140, className }: BuddyRigProps) {
  const width = size;
  const height = size * (TOTAL_H / 1024);

  return (
    <div
      className={className}
      style={{ position: 'relative', width, height, pointerEvents: 'none', userSelect: 'none' }}
    >
      {/* Translate-only, no rotate/scale - either of those pulls the head and
          body apart at the seam mid-motion even though they line up exactly
          at rest (confirmed via a side-by-side static render against the
          original uncut pose). Keeping motion small and vertical-only is
          what actually keeps the two pieces reading as one character. */}
      <motion.img
        src="/buddy/rig-head.webp"
        alt=""
        draggable={false}
        animate={{ y: [0, -3, 0] }}
        transition={{ duration: 3.2, repeat: Infinity, ease: 'easeInOut' }}
        style={{
          position: 'absolute',
          top: 0,
          left: 0,
          width: '100%',
          height: `${(HEAD_H / TOTAL_H) * 100}%`,
          zIndex: 2,
        }}
      />
      <motion.img
        src="/buddy/rig-body.webp"
        alt=""
        draggable={false}
        style={{
          position: 'absolute',
          top: `${(BODY_TOP / TOTAL_H) * 100}%`,
          left: 0,
          width: '100%',
          height: `${(BODY_H / TOTAL_H) * 100}%`,
          zIndex: 1,
        }}
      />
    </div>
  );
}
