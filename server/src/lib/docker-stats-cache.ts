interface DockerStatsEntry {
  docker: Record<string, { total: string; active: string; size: string; reclaimable: string }>;
  disk: { size: string; used: string; avail: string; pct: string };
  ts: number;
}

// In-memory store keyed by serverId. Agent sends dockerDf every 5 min.
const cache = new Map<string, DockerStatsEntry>();

const MAX_AGE_MS = 7 * 60 * 1000; // 7 min - slightly above agent's 5-min cadence

export function setDockerStatsCache(serverId: string, docker: any, disk: any): void {
  if (!docker || !disk) return;
  cache.set(serverId, { docker, disk, ts: Date.now() });
}

export function getDockerStatsCache(serverId: string): DockerStatsEntry | null {
  const entry = cache.get(serverId);
  if (!entry) return null;
  if (Date.now() - entry.ts > MAX_AGE_MS) return null;
  return entry;
}

export function invalidateDockerStatsCache(serverId: string): void {
  cache.delete(serverId);
}
