/**
 * The relay for downloading a backup kept on a server's own disk; see
 * lib/local-backup-stream. Both sides are authorised by the one-time token:
 * the browser's download cannot carry the dashboard's login, and the agent
 * also has to name the server the backup is on.
 */
import { Router } from 'express';
import { agentArrives, browserArrives } from '../lib/local-backup-stream';

const router = Router();
const TOKEN = /^[a-f0-9]{48}$/;

router.get('/:token', (req, res) => {
  if (!TOKEN.test(req.params.token)) return res.status(404).end();
  browserArrives(req.params.token, res);
});

router.put('/:token/upload', (req, res) => {
  if (!TOKEN.test(req.params.token)) return res.status(404).end();
  agentArrives(req.params.token, String(req.header('x-server-id') || ''), req, res);
});

export default router;
