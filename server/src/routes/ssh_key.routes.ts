import { Router } from 'express';
import { z } from 'zod';
import { prisma } from '../lib/prisma';
import { authenticate, AuthRequest } from '../middleware/auth';
import { generateSshKeyPair } from '../lib/ssh-utils';
import { encrypt, decrypt } from '../lib/encryption';
import { audit } from '../lib/audit';
import { stripSshKeySecrets } from '../lib/server-sanitize';

const router = Router();

const sshKeySchema = z.object({
  name: z.string().min(1),
  publicKey: z.string().min(10),
});

// Get all SSH keys
router.get('/', authenticate, async (req: AuthRequest, res) => {
  try {
    const keys = await prisma.sshKey.findMany({
      where: { userId: req.user!.userId },
      orderBy: { createdAt: 'desc' },
    });
    res.json(keys.map((k) => stripSshKeySecrets(k)));
  } catch (error) {
    console.error('Get SSH keys error:', error);
    res.status(500).json({ error: 'Failed to fetch SSH keys' });
  }
});

// Add a new SSH key
router.post('/', authenticate, async (req: AuthRequest, res) => {
  try {
    const { name, publicKey, privateKey, isManaged } = req.body;

    const key = await (prisma.sshKey as any).create({
      data: {
        name,
        publicKey,
        privateKey: privateKey ? encrypt(privateKey) : null,
        isManaged: isManaged || false,
        userId: req.user!.userId,
      },
    });

    audit({ userId: req.user!.userId, action: 'ssh_key_added', status: 'success', message: `SSH key "${name}" added`, ipAddress: req.ip });

    res.status(201).json(stripSshKeySecrets(key));
  } catch (error) {
    if (error instanceof z.ZodError) {
      return res.status(400).json({ error: 'Validation error', details: error.errors });
    }
    console.error('Add SSH key error:', error);
    res.status(500).json({ error: 'Failed to add SSH key' });
  }
});

// Generate a new managed SSH key pair
router.post('/generate', authenticate, async (req: AuthRequest, res) => {
  try {
    const { name } = req.body;
    if (!name) return res.status(400).json({ error: 'Key name is required' });

    const { publicKey, privateKey } = generateSshKeyPair();

    const key = await (prisma.sshKey as any).create({
      data: {
        name,
        publicKey,
        privateKey: encrypt(privateKey),
        isManaged: true,
        userId: req.user!.userId,
      },
    });

    audit({ userId: req.user!.userId, action: 'ssh_key_added', status: 'success', message: `SSH key "${name}" generated`, ipAddress: req.ip });

    res.status(201).json(stripSshKeySecrets(key));
  } catch (error) {
    console.error('Generate SSH key error:', error);
    res.status(500).json({ error: 'Failed to generate SSH key' });
  }
});


router.delete('/:id', authenticate, async (req: AuthRequest, res) => {
  try {
    const { id } = req.params;

    const key = await prisma.sshKey.findUnique({
      where: { id },
    });

    if (!key || key.userId !== req.user!.userId) {
      return res.status(404).json({ error: 'SSH key not found' });
    }

    await prisma.sshKey.delete({
      where: { id },
    });

    audit({ userId: req.user!.userId, action: 'ssh_key_deleted', status: 'success', message: `SSH key "${key.name}" deleted`, ipAddress: req.ip });

    res.json({ message: 'SSH key deleted successfully' });
  } catch (error) {
    console.error('Delete SSH key error:', error);
    res.status(500).json({ error: 'Failed to delete SSH key' });
  }
});

export default router;
