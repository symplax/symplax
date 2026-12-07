'use client';

import { useState } from 'react';
import { BUDDY_POSES, BuddyPose } from '@/components/mascot';

export default function BuddyPreviewPage() {
  const [failed, setFailed] = useState<Set<BuddyPose>>(new Set());

  const markFailed = (pose: BuddyPose) =>
    setFailed((prev) => new Set([...prev, pose]));

  return (
    <div className="min-h-screen bg-background p-8">
      <div className="mx-auto max-w-5xl">
        <h1 className="mb-1 text-2xl font-bold">Buddy Pose Preview</h1>
        <p className="mb-8 text-sm text-muted-foreground">
          {BUDDY_POSES.length - failed.size} / {BUDDY_POSES.length} poses loaded
        </p>
        <div className="grid grid-cols-4 gap-4 sm:grid-cols-5 md:grid-cols-6 lg:grid-cols-7">
          {BUDDY_POSES.map((pose) => {
            const missing = failed.has(pose);
            return (
              <div
                key={pose}
                className={`flex flex-col items-center gap-2 rounded-xl border p-3 ${
                  missing
                    ? 'border-dashed border-muted-foreground/20 opacity-40'
                    : 'border-primary/20 bg-primary/5'
                }`}
              >
                <img
                  src={`/buddy/${pose}.webp`}
                  alt={pose}
                  width={80}
                  height={80}
                  className="object-contain"
                  onError={() => markFailed(pose)}
                />
                <span className="text-center text-[10px] font-medium leading-tight text-muted-foreground">
                  {pose}
                </span>
                <span className={`h-1.5 w-1.5 rounded-full ${missing ? 'bg-muted-foreground/30' : 'bg-primary'}`} />
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}
