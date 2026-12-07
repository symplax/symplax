import { Router } from 'express';
import { prisma } from '../lib/prisma';
import { authenticate, AuthRequest } from '../middleware/auth';

/**
 * Who is calling. A signed-in person gets their account; an API key also gets what it
 * is: its name, workspace, scopes and expiry. The CLI's login and whoami use this to
 * check a key before saving it.
 */
const router = Router();
router.use(authenticate);

router.get('/', async (req: AuthRequest, res) => {
  try {
    const user = await prisma.user.findUnique({ where: { id: req.user!.userId }, select: { name: true, email: true } });
    if (!user) return res.status(404).json({ error: 'User not found' });
    let key: any = null;
    if (req.apiKey) {
      const row = await (prisma as any).apiKey.findUnique({
        where: { id: req.apiKey.id },
        select: { name: true, prefix: true, scopes: true, expiresAt: true, team: { select: { id: true, name: true } } },
      });
      key = {
        name: row.name, prefix: row.prefix, scopes: row.scopes, expiresAt: row.expiresAt,
        workspace: row.team ? { type: 'team', id: row.team.id, name: row.team.name } : { type: 'personal' },
      };
    }
    res.json({ user, key });
  } catch (error) {
    console.error('Me error:', error);
    res.status(500).json({ error: 'Failed to load your account' });
  }
});

export default router;
