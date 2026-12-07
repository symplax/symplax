'use client';

import { useEffect, useState } from 'react';

const API_URL = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001/api';

export interface InstanceInfo {
  mode: 'hosted' | 'selfhosted';
  /** Plans, the wallet and buying servers: the hosted product only. */
  billing: boolean;
  email: boolean;
  /** A fresh self-hosted install with no account yet: sign-up makes its admin. */
  needsSetup: boolean;
  openSignup: boolean;
  /** Whether GitHub is set up here, so people can deploy from their repositories. */
  github?: boolean;
  /** The agent version this install carries, so a server page can say its agent is behind. */
  agentVersion?: string;
  /** Whether the Feedback button has anywhere to send to. Absent from an older API, which means yes. */
  feedback?: boolean;
}

// A self-hosted build can say so at build time, so billing never flashes up
// before the API answers. The API's answer is still what counts.
const BUILT_SELF_HOSTED = process.env.NEXT_PUBLIC_SYMPLAX_MODE === 'selfhosted';
const GUESS: InstanceInfo = {
  mode: BUILT_SELF_HOSTED ? 'selfhosted' : 'hosted',
  billing: !BUILT_SELF_HOSTED,
  email: !BUILT_SELF_HOSTED,
  needsSetup: false,
  openSignup: !BUILT_SELF_HOSTED,
  feedback: !BUILT_SELF_HOSTED,
};

let cached: InstanceInfo | null = null;
let inflight: Promise<InstanceInfo> | null = null;

function load(): Promise<InstanceInfo> {
  if (cached) return Promise.resolve(cached);
  inflight ??= fetch(`${API_URL}/instance`)
    .then((r) => (r.ok ? r.json() : GUESS))
    .then((info: InstanceInfo) => (cached = info))
    .catch(() => GUESS)
    .finally(() => { inflight = null; });
  return inflight;
}

/** What kind of Symplax this is. Fetched once per page load and shared. */
export function useInstance(): InstanceInfo {
  const [info, setInfo] = useState<InstanceInfo>(cached ?? GUESS);
  useEffect(() => {
    let alive = true;
    load().then((i) => { if (alive) setInfo(i); });
    return () => { alive = false; };
  }, []);
  return info;
}

/**
 * True once the API's real answer is in (not the build-time GUESS). A page that
 * shows or hides something by the real mode, rather than just styling by it,
 * waits for this so it does not flash the wrong state before the fetch lands.
 */
export function useInstanceReady(): boolean {
  const [ready, setReady] = useState(cached !== null);
  useEffect(() => {
    if (cached !== null) { setReady(true); return; }
    let alive = true;
    load().then(() => { if (alive) setReady(true); });
    return () => { alive = false; };
  }, []);
  return ready;
}

/** Forget the cached answer, e.g. after the admin account is made. */
export function refreshInstance() {
  cached = null;
}
