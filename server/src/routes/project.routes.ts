import { Router } from 'express';
import { z } from 'zod';
import { prisma } from '../lib/prisma';
import { authenticate, AuthRequest } from '../middleware/auth';
import { checkPlanLimit } from '../middleware/premium.middleware';
import { cacheGet, cacheSet, cacheDel } from '../lib/cache';
import { serverAccessOr, serverWhereForAdmin } from '../lib/team-access';
import { checkDeveloperRoot, developerConfinement, MIN_AGENT_FOR_DEVELOPER_FILES } from '../lib/project-files';
import { meetsMinimumVersion } from '../lib/marketplace-catalog';

const router = Router();
router.use(authenticate);

// Projects have no team of their own, they inherit access from their server through the
// shared filters in team-access.ts. `role` restricts to DEVELOPER+ for mutating actions
// (create/delete/read-file/list-directory); leave it undefined for read-only access.

function serverAccessWhere(serverId: string, userId: string, role?: readonly ('ADMIN' | 'DEVELOPER')[]) {
  return { id: serverId, OR: serverAccessOr(userId, role) };
}

const DEVELOPER_ROLES = ['ADMIN', 'DEVELOPER'] as const;

/**
 * What a person may do in the file explorer on a server.
 *
 * Owners and admins browse anywhere the agent allows, as they always have. A developer
 * is confined to the project's own folder, and only if that folder is an app folder:
 * see project-files.ts for why a project at /root or /opt/symplax-agent was a way to read
 * root's keys and the agent's secret. Judged again on every request, not only when the
 * project was made, so a project created before this rule cannot be used to get around it.
 *
 * The agent enforces the confinement on the real path, symlinks resolved. An agent that
 * predates it would ignore the confinement and read anything, so a developer is refused
 * until the server's agent is updated.
 */
async function fileAccessFor(
  userId: string,
  project: { serverId: string; rootPath: string; server: { agentVersion: string | null } },
): Promise<
  | { ok: true; confine?: ReturnType<typeof developerConfinement> }
  | { ok: false; status: number; message: string }
> {
  const isAdmin = await prisma.server.findFirst({ where: serverWhereForAdmin(project.serverId, userId), select: { id: true } });
  if (isAdmin) return { ok: true };

  const root = checkDeveloperRoot(project.rootPath);
  if (!root.ok) {
    return { ok: false, status: 403, message: `${root.reason} An owner or admin can open this folder.` };
  }
  if (!meetsMinimumVersion(project.server.agentVersion, MIN_AGENT_FOR_DEVELOPER_FILES)) {
    return {
      ok: false,
      status: 409,
      message: `This server's agent must be updated to ${MIN_AGENT_FOR_DEVELOPER_FILES} before developers can browse files. An owner or admin can still browse.`,
    };
  }
  return { ok: true, confine: developerConfinement(root.root) };
}

// ── Validation ──────────────────────────────────────────────────────────────

const createProjectSchema = z.object({
  name: z.string().min(1).max(100),
  rootPath: z
    .string()
    .min(1)
    .refine((v) => v.startsWith('/'), 'rootPath must be an absolute path'),
  serverId: z.string().min(1),
});

const fileActionSchema = z.object({
  relativePath: z
    .string()
    .refine((v) => !v.startsWith('/'), 'relativePath must not be absolute')
    .refine((v) => !v.includes('..'), 'relativePath must not contain ..')
    .default(''),
});

// ── Create project ──────────────────────────────────────────────────────────

router.post('/', checkPlanLimit('maxProjects'), async (req: AuthRequest, res) => {
  try {
    const data = createProjectSchema.parse(req.body);

    const server = await prisma.server.findFirst({
      where: serverAccessWhere(data.serverId, req.user!.userId, DEVELOPER_ROLES),
      select: { id: true },
    });

    if (!server) {
      return res.status(404).json({ success: false, message: 'Server not found' });
    }

    // Owners and admins may root a project anywhere the agent allows. A developer may
    // root one only in an app folder.
    const isAdmin = await prisma.server.findFirst({ where: serverWhereForAdmin(data.serverId, req.user!.userId), select: { id: true } });
    if (!isAdmin) {
      const root = checkDeveloperRoot(data.rootPath);
      if (!root.ok) {
        return res.status(403).json({ success: false, message: `${root.reason} An owner or admin can open this folder.` });
      }
    }

    const project = await prisma.project.create({
      data: {
        name: data.name,
        rootPath: data.rootPath,
        serverId: data.serverId,
      },
    });

    await cacheDel(`projects:${req.user!.userId}:${project.serverId}`);
    return res.status(201).json({ success: true, project });
  } catch (error) {
    if (error instanceof z.ZodError) {
      return res
        .status(400)
        .json({ success: false, message: 'Validation error', details: error.errors });
    }
    console.error('Create project error:', error);
    return res.status(500).json({ success: false, message: 'Failed to create project' });
  }
});

// ── Batch project count for multiple servers ────────────────────────────────

router.get('/count-batch', async (req: AuthRequest, res) => {
  try {
    const { serverIds } = req.query as { serverIds?: string };
    if (!serverIds) return res.json({ count: 0 });

    const ids = serverIds.split(',').filter(Boolean).slice(0, 20);
    if (ids.length === 0) return res.json({ count: 0 });

    const userId = req.user!.userId;

    // Verify ownership in one query
    const accessible = await prisma.server.findMany({
      where: {
        id: { in: ids },
        OR: serverAccessOr(userId),
      },
      select: { id: true },
    });
    const accessibleIds = accessible.map((s) => s.id);

    const count = await prisma.project.count({ where: { serverId: { in: accessibleIds } } });
    res.json({ count });
  } catch (error) {
    console.error('Batch project count error:', error);
    res.status(500).json({ count: 0 });
  }
});

// ── List projects for a server ──────────────────────────────────────────────

router.get('/server/:serverId', async (req: AuthRequest, res) => {
  try {
    const { serverId } = req.params;
    const userId = req.user!.userId;
    const cacheKey = `projects:${userId}:${serverId}`;

    const cached = await cacheGet<any[]>(cacheKey);
    if (cached) return void res.json({ success: true, projects: cached });

    const server = await prisma.server.findFirst({
      where: serverAccessWhere(serverId, userId),
      select: { id: true },
    });

    if (!server) {
      return res.status(404).json({ success: false, message: 'Server not found' });
    }

    const projects = await prisma.project.findMany({
      where: { serverId },
      orderBy: { createdAt: 'desc' },
    });

    await cacheSet(cacheKey, projects, 60);
    return res.json({ success: true, projects });
  } catch (error) {
    console.error('List projects error:', error);
    return res.status(500).json({ success: false, message: 'Failed to list projects' });
  }
});

// ── Get single project ──────────────────────────────────────────────────────

router.get('/:id', async (req: AuthRequest, res) => {
  try {
    const project = await prisma.project.findFirst({
      where: { id: req.params.id, server: { OR: serverAccessOr(req.user!.userId) } },
      include: { server: { select: { id: true, userId: true, name: true, status: true } } },
    });

    if (!project) {
      return res.status(404).json({ success: false, message: 'Project not found' });
    }

    return res.json({ success: true, project });
  } catch (error) {
    console.error('Get project error:', error);
    return res.status(500).json({ success: false, message: 'Failed to fetch project' });
  }
});

// ── Delete project ──────────────────────────────────────────────────────────

router.delete('/:id', async (req: AuthRequest, res) => {
  try {
    const project = await prisma.project.findFirst({
      where: { id: req.params.id, server: { OR: serverAccessOr(req.user!.userId, DEVELOPER_ROLES) } },
      include: { server: { select: { userId: true } } },
    });

    if (!project) {
      return res.status(404).json({ success: false, message: 'Project not found' });
    }

    await prisma.project.delete({ where: { id: req.params.id } });
    await cacheDel(`projects:${req.user!.userId}:${project.serverId}`);
    return res.json({ success: true, message: 'Project deleted' });
  } catch (error) {
    console.error('Delete project error:', error);
    return res.status(500).json({ success: false, message: 'Failed to delete project' });
  }
});

// ── List directory (queue action) ───────────────────────────────────────────

router.post('/:id/list-directory', async (req: AuthRequest, res) => {
  try {
    const { relativePath } = fileActionSchema.parse(req.body);

    const project = await prisma.project.findFirst({
      where: { id: req.params.id, server: { OR: serverAccessOr(req.user!.userId, DEVELOPER_ROLES) } },
      include: { server: { select: { id: true, userId: true, agentVersion: true } } },
    });

    if (!project) {
      return res.status(404).json({ success: false, message: 'Project not found' });
    }

    const access = await fileAccessFor(req.user!.userId, project);
    if (!access.ok) return res.status(access.status).json({ success: false, message: access.message });

    const action = await prisma.serverAction.create({
      data: {
        serverId: project.serverId,
        type: 'server_list_directory',
        performedBy: req.user!.userId,
        payload: {
          projectRoot: project.rootPath,
          relativePath: relativePath || '',
          ...(access.confine ? { confine: access.confine } : {}),
        },
        status: 'pending',
      },
    });

    return res.json({ success: true, actionId: action.id });
  } catch (error) {
    if (error instanceof z.ZodError) {
      return res
        .status(400)
        .json({ success: false, message: 'Validation error', details: error.errors });
    }
    console.error('List directory error:', error);
    return res.status(500).json({ success: false, message: 'Failed to queue action' });
  }
});

// ── Read file (queue action) ────────────────────────────────────────────────

router.post('/:id/read-file', async (req: AuthRequest, res) => {
  try {
    const { relativePath } = fileActionSchema.parse(req.body);

    if (!relativePath) {
      return res
        .status(400)
        .json({ success: false, message: 'relativePath is required for read_file' });
    }

    const project = await prisma.project.findFirst({
      where: { id: req.params.id, server: { OR: serverAccessOr(req.user!.userId, DEVELOPER_ROLES) } },
      include: { server: { select: { id: true, userId: true, agentVersion: true } } },
    });

    if (!project) {
      return res.status(404).json({ success: false, message: 'Project not found' });
    }

    const access = await fileAccessFor(req.user!.userId, project);
    if (!access.ok) return res.status(access.status).json({ success: false, message: access.message });

    const action = await prisma.serverAction.create({
      data: {
        serverId: project.serverId,
        type: 'server_read_file',
        performedBy: req.user!.userId,
        payload: {
          projectRoot: project.rootPath,
          relativePath,
          ...(access.confine ? { confine: access.confine } : {}),
        },
        status: 'pending',
      },
    });

    return res.json({ success: true, actionId: action.id });
  } catch (error) {
    if (error instanceof z.ZodError) {
      return res
        .status(400)
        .json({ success: false, message: 'Validation error', details: error.errors });
    }
    console.error('Read file error:', error);
    return res.status(500).json({ success: false, message: 'Failed to queue action' });
  }
});

export default router;
