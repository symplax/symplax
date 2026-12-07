import { Response, NextFunction } from 'express';
import { AuthRequest } from './auth';

export const requireAdmin = (
  req: AuthRequest,
  res: Response,
  next: NextFunction
): void => {
  // This middleware should run AFTER the 'authenticate' middleware.
  // This ensures req.user is already populated by the time we check it.
  if (!req.user) {
    res.status(401).json({ error: 'Unauthorized: Please log in first' });
    return;
  }

  // Check the isAdmin flag we just added to the AuthRequest and JWT token
  if (!req.user.isAdmin) {
    res.status(403).json({ error: 'Forbidden: Admin access required' });
    return;
  }

  // If both checks pass, the user is an admin! 
  // Move on to the next middleware or the actual route handler.
  next();
};
