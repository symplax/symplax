'use client';

import React, { useState, useEffect, useId } from 'react';

export const BUDDY_POSES = [
  'idle',
  'walking',
  'waving',
  'thinking',
  'deploying',
  'fixing-server',
  'holding-shield',
  'sleeping',
  'celebrating',
  'confused',
  'carrying-docker',
  'flying-rocket',
  'reading-logs',
  'magnifying',
  'holding-cloud',
  'typing',
  'error',
  'success',
  'loading',
  'warning',
  'empty',
  'searching',
  'building',
  'maintenance',
  'excited',
  'scheduling',
  'server',
  'apps',
  'database',
  'backups',
  'team',
  'ssh-key',
  'onboarding-question',
  'vps-shopping',
  'email-verified',
  'rocket-server',
  'api-key',
  'workers',
] as const;

export type BuddyPose = (typeof BUDDY_POSES)[number];

interface BuddyProps {
  pose?: BuddyPose;
  size?: number;
  className?: string;
  animate?: boolean;
}

const FLOAT_KEYFRAMES = `
@keyframes buddy-float {
  0%, 100% { transform: translateY(0px); }
  50% { transform: translateY(-8px); }
}
`;

export function Buddy({
  pose = 'idle',
  size = 180,
  className,
  animate = false,
}: BuddyProps) {
  const styleId = useId();
  // Tracks load failure only - the src itself is derived straight from
  // `pose` every render. A previous version stored src in useState seeded
  // from the initial pose, which meant switching poses on an already-mounted
  // Buddy (e.g. across screens in the same modal) never updated the image,
  // since useState's initial value is ignored on re-renders.
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    setFailed(false);
  }, [pose]);

  const src = failed ? '/symplax-buddy.webp' : `/buddy/${pose}.webp`;

  const handleError = () => {
    setFailed(true);
  };

  const animationStyle: React.CSSProperties = animate
    ? {
        animation: 'buddy-float 3s ease-in-out infinite',
        display: 'block',
        userSelect: 'none',
        pointerEvents: 'none',
      }
    : {
        display: 'block',
        userSelect: 'none',
        pointerEvents: 'none',
      };

  return (
    <>
      {animate && (
        <style
          // eslint-disable-next-line react/no-danger
          dangerouslySetInnerHTML={{ __html: FLOAT_KEYFRAMES }}
          data-buddy-style={styleId}
        />
      )}
      <img
        src={src}
        alt={`Symplax Buddy — ${pose}`}
        width={size}
        style={animationStyle}
        className={className}
        draggable={false}
        onError={handleError}
      />
    </>
  );
}
