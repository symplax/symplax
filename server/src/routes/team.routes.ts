import { Router } from 'express';
import { z } from 'zod';
import { prisma } from '../lib/prisma';
import { authenticate, AuthRequest } from '../middleware/auth';
import { sendEmail } from '../lib/email';
import { getTeamInviteTemplate, getTeamJoinedTemplate, getRoleChangedTemplate } from '../templates/email-templates';
import { getIO } from '../lib/socket';
import { Response } from 'express';
import { PLAN_LIMITS } from '../lib/plan-limits';
import { checkPlanLimit } from '../middleware/premium.middleware';
import { getEffectivePlan } from '../lib/effective-plan';
import { audit } from '../lib/audit';
import { closeSessionsForUserOnServers } from '../lib/console-session';
import { emailWillBeSent } from '../lib/instance';

const router = Router();

const FRONTEND_URL = process.env.FRONTEND_URL || 'http://localhost:3000';

// ── GET /teams/invite/:token - public preview (no auth required) ─────────────

router.get('/invite/:token', async (req, res) => {
  const { token } = req.params;

  const invite = await prisma.teamInvite.findUnique({
    where: { token },
    include: { team: { include: { owner: { select: { name: true } } } } },
  });

  if (!invite || invite.acceptedAt || invite.expiresAt < new Date()) {
    return void res.status(404).json({ error: 'Invite not found or expired' });
  }

  res.json({
    invite: {
      id: invite.id,
      email: invite.email,
      role: invite.role,
      teamName: invite.team.name,
      inviterName: invite.team.owner.name,
      expiresAt: invite.expiresAt,
    },
  });
});

// All routes below require authentication
router.use(authenticate);
const INVITE_TTL_DAYS = 7;

function slugify(name: string) {
  return name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
}

function makeUniqueSlug(base: string) {
  return `${base}-${Math.random().toString(36).slice(2, 7)}`;
}

// ── Role guard helper ────────────────────────────────────────────────────────

async function requireTeamRole(
  teamId: string,
  userId: string,
  minRole: 'VIEWER' | 'DEVELOPER' | 'ADMIN' | 'OWNER',
  res: Response
): Promise<{ member: any; isOwner: boolean } | null> {
  const team = await prisma.team.findUnique({ where: { id: teamId } });
  if (!team) { res.status(404).json({ error: 'Team not found' }); return null; }

  if (team.ownerId === userId) return { member: null, isOwner: true };

  const member = await prisma.teamMember.findUnique({
    where: { teamId_userId: { teamId, userId } },
  });
  if (!member) { res.status(403).json({ error: 'Not a team member' }); return null; }

  const RANKS: Record<string, number> = { VIEWER: 1, DEVELOPER: 2, ADMIN: 3, OWNER: 4 };
  if (RANKS[member.role] < RANKS[minRole]) {
    res.status(403).json({ error: 'Insufficient permissions' });
    return null;
  }
  return { member, isOwner: false };
}

// ── POST /teams - create a team ──────────────────────────────────────────────

router.post('/', async (req: AuthRequest, res) => {
  const schema = z.object({ name: z.string().min(2).max(50) });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) return void res.status(400).json({ error: parsed.error.issues[0].message });

  const userId = req.user!.userId;

  // Only TEAM plan users can create teams. getEffectivePlan, not a raw
  // user.plan read - a VPS purchase's Team management grants access without
  // ever touching user.plan (see effective-plan.ts), and reading it directly
  // here would block that user from ever creating a team at all.
  const effectivePlan = await getEffectivePlan(userId);
  const limits = PLAN_LIMITS[effectivePlan] as any;
  if (limits.teamMembers === 0) {
    return void res.status(403).json({
      error: 'PLAN_LIMIT_REACHED',
      resource: 'teamMembers',
      currentPlan: effectivePlan,
      upgradeRequired: 'TEAM',
    });
  }

  const { name } = parsed.data;
  let slug = slugify(name);

  const existing = await prisma.team.findUnique({ where: { slug } });
  if (existing) slug = makeUniqueSlug(slug);

  const team = await prisma.team.create({
    data: {
      name,
      slug,
      ownerId: userId,
      members: {
        create: { userId, role: 'ADMIN' },
      },
    },
    include: { members: { include: { user: { select: { id: true, name: true, email: true, avatar: true } } } } },
  });

  audit({ userId, action: 'team_created', status: 'success', message: `Team "${name}" created`, ipAddress: req.ip });

  res.status(201).json({ team });
});

// ── GET /teams/me - teams the current user belongs to ───────────────────────

router.get('/me', async (req: AuthRequest, res) => {
  const userId = req.user!.userId;

  const [owned, memberships] = await Promise.all([
    prisma.team.findMany({
      where: { ownerId: userId },
      include: { _count: { select: { members: true } } },
    }),
    prisma.teamMember.findMany({
      where: { userId },
      include: {
        team: { include: { _count: { select: { members: true } } } },
      },
    }),
  ]);

  const teams = [
    ...owned.map(t => ({ ...t, role: 'OWNER' })),
    ...memberships
      .filter(m => m.team.ownerId !== userId)
      .map(m => ({ ...m.team, role: m.role })),
  ];

  res.json({ teams });
});

// ── GET /teams/:id - team detail + members ───────────────────────────────────

router.get('/:id', async (req: AuthRequest, res) => {
  const { id } = req.params;
  const userId = req.user!.userId;

  const guard = await requireTeamRole(id, userId, 'VIEWER', res);
  if (!guard) return;

  const team = await prisma.team.findUnique({
    where: { id },
    include: {
      owner: { select: { id: true, name: true, email: true, avatar: true } },
      members: {
        include: { user: { select: { id: true, name: true, email: true, avatar: true } } },
        orderBy: { joinedAt: 'asc' },
      },
      invites: {
        where: { acceptedAt: null, expiresAt: { gt: new Date() } },
        select: { id: true, email: true, role: true, createdAt: true, expiresAt: true, token: true },
        orderBy: { createdAt: 'desc' },
      },
    },
  });

  // The invite link is what lets someone join, so only the owner and admins get it (to copy and
  // send, which is the only way to invite anyone on an install with no mail set up). The raw
  // token is never sent on its own.
  const canInvite = !!guard.isOwner || guard.member?.role === 'ADMIN';
  if (team) {
    (team as any).invites = team.invites.map(({ token, ...invite }) => ({
      ...invite,
      ...(canInvite ? { link: `${FRONTEND_URL}/invite/${token}` } : {}),
    }));
  }

  res.json({ team });
});

// ── POST /teams/:id/invite - send an invite ──────────────────────────────────

router.post('/:id/invite', async (req: AuthRequest, res) => {
  const { id } = req.params;
  const userId = req.user!.userId;

  const guard = await requireTeamRole(id, userId, 'ADMIN', res);
  if (!guard) return;

  const schema = z.object({
    email: z.string().trim().toLowerCase().email(),
    role: z.enum(['ADMIN', 'DEVELOPER', 'VIEWER']).default('DEVELOPER'),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) return void res.status(400).json({ error: parsed.error.issues[0].message });

  // Kept in lower case and matched without regard to case: accounts are stored as
  // they were typed at sign-up, so an invite to John.Doe@x.com has to reach the
  // account john.doe@x.com, and the reverse.
  const { email, role } = parsed.data;

  // Check not already a member
  const existing = await prisma.user.findFirst({ where: { email: { equals: email, mode: 'insensitive' } } });
  if (existing) {
    const alreadyMember = await prisma.teamMember.findFirst({
      where: { teamId: id, userId: existing.id },
    });
    if (alreadyMember) return void res.status(409).json({ error: 'User is already a team member' });
  }

  // Check plan limit
  const team = await prisma.team.findUnique({
    where: { id },
    include: { owner: true, _count: { select: { members: true } } },
  });
  if (!team) return void res.status(404).json({ error: 'Team not found' });

  // getEffectivePlan(team.ownerId), not team.owner.plan directly - an owner
  // whose Team access comes from a VPS purchase would otherwise resolve to
  // Free's 0-member limit and be unable to invite anyone to their own team.
  const { PLAN_LIMITS } = await import('../lib/plan-limits');
  const ownerEffectivePlan = await getEffectivePlan(team.ownerId);
  const limits = PLAN_LIMITS[ownerEffectivePlan] || PLAN_LIMITS.FREE;
  const maxMembers = (limits as any).teamMembers ?? 0;
  if (maxMembers !== 999999 && team._count.members >= maxMembers) {
    return void res.status(403).json({
      error: 'PLAN_LIMIT_REACHED',
      resource: 'maxTeamMembers',
      currentPlan: ownerEffectivePlan,
      limit: maxMembers,
      current: team._count.members,
      upgradeRequired: 'TEAM',
    });
  }

  // Revoke any existing pending invite for this email
  await prisma.teamInvite.deleteMany({ where: { teamId: id, email: { equals: email, mode: 'insensitive' }, acceptedAt: null } });

  const expiresAt = new Date(Date.now() + INVITE_TTL_DAYS * 86400000);
  const invite = await prisma.teamInvite.create({
    data: { teamId: id, email, role, expiresAt },
  });

  const inviter = await prisma.user.findUnique({ where: { id: userId }, select: { name: true } });
  const acceptUrl = `${FRONTEND_URL}/invite/${invite.token}`;

  await sendEmail({
    to: email,
    subject: `${inviter?.name} invited you to join ${team.name} on Symplax`,
    html: getTeamInviteTemplate(inviter?.name || 'Someone', team.name, role, acceptUrl),
  });

  audit({ userId, action: 'team_member_invited', status: 'success', message: `Invited ${email} to "${team.name}" as ${role}`, ipAddress: req.ip });

  // emailSent false means nothing was sent (no mail set up on this install), so the dashboard
  // hands the admin the link to pass on themselves.
  res.status(201).json({ invite: { id: invite.id, email, role, expiresAt }, inviteUrl: acceptUrl, emailSent: emailWillBeSent() });
});

// ── POST /teams/invite/:token/accept - accept an invite ──────────────────────

class InviteAlreadyUsed extends Error {}

router.post('/invite/:token/accept', async (req: AuthRequest, res) => {
  const { token } = req.params;
  const userId = req.user!.userId;
  const user = await prisma.user.findUnique({ where: { id: userId } });

  const invite = await prisma.teamInvite.findUnique({
    where: { token },
    include: { team: true },
  });

  if (!invite || invite.acceptedAt || invite.expiresAt < new Date()) {
    return void res.status(404).json({ error: 'Invite not found or expired' });
  }

  if (!user || invite.email.toLowerCase() !== user.email.toLowerCase()) {
    return void res.status(403).json({ error: 'This invite was sent to a different email address' });
  }

  const alreadyMember = await prisma.teamMember.findUnique({
    where: { teamId_userId: { teamId: invite.teamId, userId } },
  });
  if (alreadyMember) return void res.status(409).json({ error: 'Already a member of this team' });

  // Claimed and joined in one step. Two accepts at once (a double click, two tabs)
  // both passed the checks above, and the second failed on the unique member row
  // with a 500. Only the request that marks the invite accepted goes on.
  try {
    await prisma.$transaction(async (tx) => {
      const claimed = await tx.teamInvite.updateMany({
        where: { id: invite.id, acceptedAt: null },
        data: { acceptedAt: new Date() },
      });
      if (claimed.count === 0) throw new InviteAlreadyUsed();
      await tx.teamMember.create({ data: { teamId: invite.teamId, userId, role: invite.role } });
    });
  } catch (err: any) {
    if (err instanceof InviteAlreadyUsed || err?.code === 'P2002') {
      return void res.status(409).json({ error: 'Already a member of this team' });
    }
    console.error('[Teams] accepting an invite failed:', err);
    return void res.status(500).json({ error: 'Could not accept the invite. Try again.' });
  }

  // Notify team owner
  const owner = await prisma.user.findUnique({ where: { id: invite.team.ownerId }, select: { name: true, email: true } });
  if (owner?.email) {
    sendEmail({
      to: owner.email,
      subject: `${user?.name || invite.email} joined ${invite.team.name}`,
      html: getTeamJoinedTemplate(
        owner.name || 'there',
        user?.name || '',
        invite.email,
        invite.team.name,
        invite.role,
        `${FRONTEND_URL}/dashboard/settings?tab=team`,
      ),
    }).catch(() => {});
  }

  audit({ userId, action: 'team_invite_accepted', status: 'success', message: `Joined team "${invite.team.name}" as ${invite.role}`, ipAddress: req.ip });

  res.json({ success: true, teamId: invite.teamId, teamName: invite.team.name });
});

// ── PATCH /teams/:id - rename team ──────────────────────────────────────────

router.patch('/:id', async (req: AuthRequest, res) => {
  const { id } = req.params;
  const userId = req.user!.userId;
  const { name } = req.body as { name?: string };

  if (!name?.trim()) return res.status(400).json({ error: 'Name is required' });

  const team = await prisma.team.findUnique({ where: { id } });
  if (!team) return res.status(404).json({ error: 'Team not found' });
  if (team.ownerId !== userId) return res.status(403).json({ error: 'Only the owner can rename the team' });

  const updated = await prisma.team.update({ where: { id }, data: { name: name.trim() } });

  // Notify all members in real-time
  const members = await prisma.teamMember.findMany({ where: { teamId: id }, select: { userId: true } });
  const io = getIO();
  members.forEach(({ userId: memberId }) => {
    io.to(`user-${memberId}`).emit('team:renamed', { teamId: id, name: name.trim() });
  });

  res.json({ success: true, team: updated });
});

// ── PATCH /teams/:id/members/:memberId - change role ────────────────────────

router.patch('/:id/members/:memberId', checkPlanLimit('rbac', (req) => req.params.id), async (req: AuthRequest, res) => {
  const { id, memberId } = req.params;
  const userId = req.user!.userId;

  const guard = await requireTeamRole(id, userId, 'ADMIN', res);
  if (!guard) return;

  const schema = z.object({ role: z.enum(['ADMIN', 'DEVELOPER', 'VIEWER']) });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) return void res.status(400).json({ error: parsed.error.issues[0].message });

  const member = await prisma.teamMember.findUnique({ where: { id: memberId } });
  if (!member || member.teamId !== id) return void res.status(404).json({ error: 'Member not found' });

  // Cannot change the owner's role
  const team = await prisma.team.findUnique({ where: { id } });
  if (member.userId === team?.ownerId) return void res.status(403).json({ error: 'Cannot change owner role' });

  const updated = await prisma.teamMember.update({
    where: { id: memberId },
    data: { role: parsed.data.role },
    include: { user: { select: { id: true, name: true, email: true, avatar: true } } },
  });

  if (parsed.data.role !== 'ADMIN') await endConsolesOnTeamServers(updated.user.id, id, 'role-changed');

  // Real-time: push role change to the affected member instantly
  try {
    getIO().to(`user-${updated.user.id}`).emit('team:role-updated', {
      teamId: id,
      teamName: team?.name,
      role: parsed.data.role,
    });
  } catch {}

  // Notify the affected member via email
  if (updated.user.email && updated.user.id !== userId) {
    sendEmail({
      to: updated.user.email,
      subject: `Your role in ${team?.name} was updated`,
      html: getRoleChangedTemplate(
        updated.user.name || updated.user.email,
        team?.name || 'your team',
        member.role,
        parsed.data.role,
        `${FRONTEND_URL}/dashboard`,
      ),
    }).catch(() => {});
  }

  audit({ userId, action: 'team_role_changed', status: 'success', message: `${updated.user.name || updated.user.email} role changed to ${parsed.data.role} in "${team?.name}"`, ipAddress: req.ip });

  res.json({ member: updated });
});

// ── DELETE /teams/:id/members/:memberId - remove member ─────────────────────

router.delete('/:id/members/:memberId', async (req: AuthRequest, res) => {
  const { id, memberId } = req.params;
  const userId = req.user!.userId;

  const member = await prisma.teamMember.findUnique({ where: { id: memberId } });
  if (!member || member.teamId !== id) return void res.status(404).json({ error: 'Member not found' });

  const team = await prisma.team.findUnique({ where: { id } });
  if (member.userId === team?.ownerId) return void res.status(403).json({ error: 'Cannot remove the team owner' });

  // Any member (VIEWER included) may remove themselves to leave the team.
  // Removing someone else still requires ADMIN - check that only in that case,
  // since requireTeamRole('ADMIN') would otherwise reject self-removal before
  // we even know it's a self-removal.
  const isSelf = member.userId === userId;
  if (!isSelf) {
    const guard = await requireTeamRole(id, userId, 'ADMIN', res);
    if (!guard) return;
  }

  // Fetch remaining member IDs before delete so we can notify everyone
  const allMembers = await prisma.teamMember.findMany({ where: { teamId: id }, select: { userId: true } });

  await prisma.teamMember.delete({ where: { id: memberId } });
  await endConsolesOnTeamServers(member.userId, id, 'removed-from-team');

  const io = getIO();
  // Tell the removed member they've been kicked
  io.to(`user-${member.userId}`).emit('team:removed', { teamId: id, teamName: team?.name });
  // Tell remaining members to refresh their view
  allMembers
    .filter(m => m.userId !== member.userId)
    .forEach(({ userId: uid }) => io.to(`user-${uid}`).emit('team:member-left', { teamId: id, memberId: member.userId }));

  audit({ userId, action: 'team_member_removed', status: 'success', message: `Member removed from "${team?.name}"`, ipAddress: req.ip });

  res.json({ success: true });
});

// ── DELETE /teams/:id/invites/:inviteId - revoke pending invite ──────────────

router.delete('/:id/invites/:inviteId', async (req: AuthRequest, res) => {
  const { id, inviteId } = req.params;
  const userId = req.user!.userId;

  const guard = await requireTeamRole(id, userId, 'ADMIN', res);
  if (!guard) return;

  await prisma.teamInvite.deleteMany({ where: { id: inviteId, teamId: id } });
  res.json({ success: true });
});

// ── DELETE /teams/:id - delete team (owner only) ─────────────────────────────

/**
 * End the root consoles someone has open on a team's servers. A console is for owners
 * and admins, and must not outlive being one: it ends when the person is demoted or
 * removed, rather than whenever they close the tab.
 */
async function endConsolesOnTeamServers(userId: string, teamId: string, reason: string) {
  try {
    const servers = await prisma.server.findMany({ where: { teamId }, select: { id: true } });
    await closeSessionsForUserOnServers(userId, servers.map((x) => x.id), reason);
  } catch (e) {
    console.error('[Team] Could not end consoles after a membership change:', e);
  }
}

/** Most of each kind a refusal lists. The rest are counted, so the message stays readable. */
const BLOCKER_LIST_LIMIT = 25;

/**
 * What a team still owns. Servers are the root of it: an app or a database lives
 * on a server, so a team with no servers has nothing else, and a team with servers
 * has at least those. Apps and databases are listed too because "you have 2 servers"
 * does not tell someone which of their things would be affected.
 *
 * Rows already being removed are left out of the apps and databases, the way the
 * rest of the dashboard hides them. A server is always listed.
 */
async function teamBlockers(teamId: string) {
  const [servers, apps, databases, serverCount, appCount, databaseCount] = await Promise.all([
    prisma.server.findMany({ where: { teamId }, select: { id: true, name: true }, orderBy: { name: 'asc' }, take: BLOCKER_LIST_LIMIT }),
    prisma.deployment.findMany({
      where: { server: { teamId }, status: { not: 'deleting' } },
      select: { id: true, name: true, server: { select: { name: true } } },
      orderBy: { name: 'asc' }, take: BLOCKER_LIST_LIMIT,
    }),
    prisma.database.findMany({
      where: { server: { teamId }, status: { not: 'deleting' } },
      select: { id: true, name: true, engine: true, server: { select: { name: true } } },
      orderBy: { name: 'asc' }, take: BLOCKER_LIST_LIMIT,
    }),
    prisma.server.count({ where: { teamId } }),
    prisma.deployment.count({ where: { server: { teamId }, status: { not: 'deleting' } } }),
    prisma.database.count({ where: { server: { teamId }, status: { not: 'deleting' } } }),
  ]);
  return {
    servers: servers.map((x) => ({ id: x.id, name: x.name })),
    apps: apps.map((x) => ({ id: x.id, name: x.name, server: x.server.name })),
    databases: databases.map((x) => ({ id: x.id, name: x.name, engine: x.engine, server: x.server.name })),
    counts: { servers: serverCount, apps: appCount, databases: databaseCount },
  };
}

const blockedResponse = (b: Awaited<ReturnType<typeof teamBlockers>>) => ({
  error: 'This team still owns servers, apps or databases.',
  message: 'This team still owns servers, apps or databases. Remove them first, then delete the team.',
  code: 'TEAM_HAS_RESOURCES',
  resources: b,
});

router.delete('/:id', async (req: AuthRequest, res) => {
  const { id } = req.params;
  const userId = req.user!.userId;

  const team = await prisma.team.findUnique({
    where: { id },
    include: { members: { select: { userId: true } } },
  });
  if (!team) return void res.status(404).json({ error: 'Team not found' });
  if (team.ownerId !== userId) return void res.status(403).json({ error: 'Only the owner can delete a team' });

  // Deleting a team used to leave its servers behind with no team, so they quietly
  // became personal servers of whoever had added them, along with every app and
  // database on them, and nothing recorded that it had happened. Refuse instead,
  // and say what is in the way.
  const blockers = await teamBlockers(id);
  if (blockers.counts.servers > 0 || blockers.counts.apps > 0 || blockers.counts.databases > 0) {
    return void res.status(409).json(blockedResponse(blockers));
  }

  // Grab member IDs before deletion so we can still emit to them
  const memberIds = team.members.map(m => m.userId);

  // Conditional on there being no servers at the moment of the delete, so one
  // connected between the check above and here is not orphaned by it.
  const { count } = await prisma.team.deleteMany({ where: { id, servers: { none: {} } } });
  if (count === 0) {
    const again = await teamBlockers(id);
    if (again.counts.servers > 0 || again.counts.apps > 0 || again.counts.databases > 0) {
      return void res.status(409).json(blockedResponse(again));
    }
    return void res.status(404).json({ error: 'Team not found' });
  }

  // Notify all members in real-time
  const io = getIO();
  memberIds.forEach(memberId => {
    io.to(`user-${memberId}`).emit('team:deleted', { teamId: id, teamName: team.name });
  });

  audit({ userId, action: 'team_deleted', status: 'warning', message: `Team "${team.name}" permanently deleted`, ipAddress: req.ip });

  res.json({ success: true });
});

export default router;
