import crypto from 'crypto';

// HMAC-signed userId, embedded in the `state` param of any redirect-based
// connect flow (GitHub OAuth, GitHub App install, ...). These callbacks are
// hit directly by the third party's server with no Symplax session attached,
// so this is how the callback recovers which user initiated it.
const STATE_SECRET = process.env.ENCRYPTION_KEY || '';
const STATE_MAX_AGE_MS = 10 * 60 * 1000; // 10 minutes

export function signState(userId: string): string {
  const payload = Buffer.from(JSON.stringify({ userId, iat: Date.now() })).toString('base64');
  const signature = crypto.createHmac('sha256', STATE_SECRET).update(payload).digest('hex');
  return `${payload}.${signature}`;
}

export function verifyState(state: string): { userId: string } | null {
  const [payload, signature] = state.split('.');
  if (!payload || !signature) return null;

  const expected = crypto.createHmac('sha256', STATE_SECRET).update(payload).digest('hex');
  const sigBuf = Buffer.from(signature, 'hex');
  const expectedBuf = Buffer.from(expected, 'hex');
  if (sigBuf.length !== expectedBuf.length || !crypto.timingSafeEqual(sigBuf, expectedBuf)) {
    return null;
  }

  try {
    const { userId, iat } = JSON.parse(Buffer.from(payload, 'base64').toString());
    if (!userId || typeof iat !== 'number' || Date.now() - iat > STATE_MAX_AGE_MS) return null;
    return { userId };
  } catch {
    return null;
  }
}
