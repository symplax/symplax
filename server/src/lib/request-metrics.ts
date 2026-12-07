import { Request, Response, NextFunction } from 'express';

interface RequestSample {
  durationMs: number;
  isError: boolean;
}

const WINDOW = 500;
const samples: RequestSample[] = [];

export function requestMetricsMiddleware(req: Request, res: Response, next: NextFunction) {
  const start = Date.now();
  res.on('finish', () => {
    const durationMs = Date.now() - start;
    const isError = res.statusCode >= 400;
    if (samples.length >= WINDOW) samples.shift();
    samples.push({ durationMs, isError });
  });
  next();
}

export function getRequestMetrics() {
  if (samples.length === 0) return { avgResponseMs: 0, errorRatePct: 0, sampleCount: 0 };
  const total = samples.length;
  const sumMs = samples.reduce((acc, s) => acc + s.durationMs, 0);
  const errors = samples.filter(s => s.isError).length;
  return {
    avgResponseMs: Math.round(sumMs / total),
    errorRatePct: parseFloat(((errors / total) * 100).toFixed(2)),
    sampleCount: total,
  };
}
