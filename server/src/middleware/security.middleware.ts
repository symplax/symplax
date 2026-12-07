import { Response, NextFunction } from 'express';
import { prisma } from '../lib/prisma';
import { AuthRequest } from './auth';

/* * * Middleware to ensure the user has recently (last 15m) re-authenticated * with their account password AND verified an OTP. */
export const requireMultiFactor = async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const userId = req.user?.userId;
    if (!userId) {
      return res.status(401).json({ error: 'Authentication required' });
    }

    // Check for active re-auth verification
    const reauth = await (prisma as any).verification.findFirst({
      where: {
        userId,
        type: 'password_reauth',
        expiresAt: { gt: new Date() }
      }
    });

    if (!reauth) {
      return res.status(403).json({ 
        error: 'REAUTH_REQUIRED', 
        message: 'Please re-authenticate with your account password first.' 
      });
    }

    // Check for active OTP verification
    const otpVerify = await (prisma as any).verification.findFirst({
      where: {
        userId,
        type: 'otp_verify',
        expiresAt: { gt: new Date() }
      }
    });

    if (!otpVerify) {
      return res.status(403).json({ 
        error: 'OTP_REQUIRED', 
        message: 'Security code verification required.' 
      });
    }

    next();
  } catch (error) {
    console.error('MFA Middleware error:', error);
    res.status(500).json({ error: 'Internal security check failed' });
  }
};
