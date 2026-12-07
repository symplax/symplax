import * as jwt from 'jsonwebtoken';
import { SignOptions } from 'jsonwebtoken';
import type { StringValue } from 'ms';

const JWT_SECRET = process.env.JWT_SECRET;
const JWT_EXPIRES_IN = (process.env.JWT_EXPIRES_IN || '7d') as StringValue;

if (!JWT_SECRET) {
  throw new Error('JWT_SECRET environment variable must be set — refusing to start with a guessable default.');
}

export interface TokenPayload {
  userId: string;
  email: string;
  isAdmin?: boolean;
}

export const generateToken = (payload: TokenPayload): string => {
  const options: SignOptions = { expiresIn: JWT_EXPIRES_IN, algorithm: 'HS256' };
  return jwt.sign(payload, JWT_SECRET as string, options);
};

export const verifyToken = (token: string): TokenPayload => {
  return jwt.verify(token, JWT_SECRET as string, { algorithms: ['HS256'] }) as TokenPayload;
};
