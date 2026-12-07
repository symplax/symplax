import { prisma } from './prisma';
import { mayViewSecrets, mayViewDatabaseSecrets, type SecretAudienceFacts } from './secret-access';
import { callerMaySeeSecrets } from './request-context';

/**
 * Build a Prisma `where` filter that grants access to a server when:
 *   - personal workspace: server.userId === userId AND server.teamId IS NULL
 *   - team workspace:     server.teamId === teamId AND user is a member of that team
 * Pass teamId from the `x-team-id` request header. Returns null when the
 * caller is not a member of the requested team - callers must treat that
 * as access denied rather than falling back to an unscoped filter.
 */
export async function serverAccessFilter(userId: string, teamId: string | null) {
  if (!teamId) {
    return { userId, teamId: null };
  }
  const team = await prisma.team.findUnique({ where: { id: teamId } });
  if (!team) return null;
  const isOwner = team.ownerId === userId;
  const isMember = isOwner || !!(await prisma.teamMember.findUnique({
    where: { teamId_userId: { teamId, userId } },
  }));
  if (!isMember) return null;
  return { teamId };
}

/** The person's standing in a team: 'OWNER', their member role, or null when they are not in it. */
export async function teamRoleOf(userId: string, teamId: string): Promise<'OWNER' | 'ADMIN' | 'DEVELOPER' | 'VIEWER' | null> {
  const team = await prisma.team.findUnique({ where: { id: teamId }, select: { ownerId: true } });
  if (!team) return null;
  if (team.ownerId === userId) return 'OWNER';
  const member = await prisma.teamMember.findUnique({ where: { teamId_userId: { teamId, userId } }, select: { role: true } });
  return (member?.role as 'ADMIN' | 'DEVELOPER' | 'VIEWER' | undefined) ?? null;
}

/** Returns true if userId is the owner or a member of teamId. */
export async function isTeamMember(userId: string, teamId: string): Promise<boolean> {
  const team = await prisma.team.findUnique({ where: { id: teamId } });
  if (!team) return false;
  if (team.ownerId === userId) return true;
  return !!(await prisma.teamMember.findUnique({
    where: { teamId_userId: { teamId, userId } },
  }));
}

/**
 * Who has standing in a workspace, in one place.
 *
 * Every access filter is built from these, because the same mistake was made in every
 * hand-written copy: matching on the account that created something as if that were
 * ownership. Created something inside a team, then left it or been demoted, and the
 * creator clause still matched, so a removed member kept opening, redeploying and
 * deleting what they had made, and reading what it held.
 *
 * The rule is simple. A creator's own clause applies only to a PERSONAL resource, one
 * whose server belongs to no team. In a team, access comes from the team and only from
 * the team: its owner, or a member, and for anything that changes something a member
 * whose role allows it. A new filter should be built here, not written out again, and a
 * test fails if a `team: { ownerId` appears anywhere else.
 */
export type TeamRole = 'ADMIN' | 'DEVELOPER';
export const DEVELOPER_ROLES: readonly TeamRole[] = ['ADMIN', 'DEVELOPER'];
export const ADMIN_ROLES: readonly TeamRole[] = ['ADMIN'];

const membership = (userId: string, roles?: readonly TeamRole[]) =>
  ({ some: roles ? { userId, role: { in: [...roles] } } : { userId } });

/**
 * OR-clauses for a server. No `roles` means any member (read); pass DEVELOPER_ROLES to
 * change something, ADMIN_ROLES for what only admins may do.
 */
export function serverAccessOr(userId: string, roles?: readonly TeamRole[]): any[] {
  return [
    // Your own server. One that sits in a team is the team's, whoever connected it.
    { userId, teamId: null },
    { team: { ownerId: userId } },
    { team: { members: membership(userId, roles) } },
  ];
}

/** The same for anything that hangs off a server: a deployment, a database. */
export function resourceAccessOr(userId: string, roles?: readonly TeamRole[]): any[] {
  return [
    { userId, server: { teamId: null } },
    { server: { team: { ownerId: userId } } },
    { server: { team: { members: membership(userId, roles) } } },
  ];
}

/**
 * Any level of access to a server: its owner, the team's owner, or any team member.
 * Also what the socket layer uses, so the two cannot disagree.
 */
export function serverWhereForUser(serverId: string, userId: string) {
  return { id: serverId, OR: serverAccessOr(userId) };
}

/** DEVELOPER and up: for anything that changes something. */
export function serverWhereForDeveloper(serverId: string, userId: string) {
  return { id: serverId, OR: serverAccessOr(userId, DEVELOPER_ROLES) };
}

/**
 * Owner and admins only. Root console, and anything else that is root on a team's
 * server by another name.
 */
export function serverWhereForAdmin(serverId: string, userId: string) {
  return { id: serverId, OR: serverAccessOr(userId, ADMIN_ROLES) };
}

export function deploymentWhereForDeveloper(deploymentId: string, userId: string) {
  return { id: deploymentId, OR: resourceAccessOr(userId, DEVELOPER_ROLES) };
}

/** Same for read-only access - any team member including VIEWERs. */
export function deploymentWhereForUser(deploymentId: string, userId: string) {
  return { id: deploymentId, OR: resourceAccessOr(userId) };
}

/**
 * Database (and similarly-shaped child resources) have no teamId of their
 * own, they only track `userId` (the creator). Access follows the server they
 * live on: the creator's own clause counts only for a personal server, so a
 * database created in a team is the team's, not its creator's.
 */
export function databaseWhereForUser(databaseId: string, userId: string) {
  return { id: databaseId, OR: resourceAccessOr(userId) };
}

/** Same, but restricted to DEVELOPER+ - use for anything that mutates or destroys data
 * (delete, stop/start, backup/restore). VIEWERs should never match this filter. */
export function databaseWhereForDeveloper(databaseId: string, userId: string) {
  return { id: databaseId, OR: resourceAccessOr(userId, DEVELOPER_ROLES) };
}

/**
 * What the rule needs to know about each server, for one viewer. One query for any
 * number of servers, so a list does not ask once per row. Default deny: a server that
 * is not found is absent from the map, and callers read absence as no.
 */
async function loadSecretFacts(userId: string, serverIds: string[]): Promise<Map<string, SecretAudienceFacts>> {
  const facts = new Map<string, SecretAudienceFacts>();
  const unique = [...new Set(serverIds)];
  if (unique.length === 0) return facts;
  const servers = await prisma.server.findMany({
    where: { id: { in: unique } },
    select: {
      id: true,
      userId: true,
      teamId: true,
      team: { select: { ownerId: true, members: { where: { userId }, select: { role: true } } } },
    },
  });
  for (const s of servers) {
    facts.set(s.id, {
      viewerId: userId,
      serverOwnerId: s.userId,
      serverTeamId: s.teamId,
      teamOwnerId: s.team?.ownerId ?? null,
      viewerTeamRole: s.team?.members[0]?.role ?? null,
    });
  }
  return facts;
}

/**
 * Whether `userId` may see the secrets of resources on each of these servers.
 * See secret-access.ts for the rule. A server that is not found is false.
 */
export async function mayViewSecretsOnServers(userId: string, serverIds: string[]): Promise<Map<string, boolean>> {
  const result = new Map<string, boolean>();
  for (const id of new Set(serverIds)) result.set(id, false);
  // An API key without secrets:read sees no secret, whoever its owner is.
  if (!callerMaySeeSecrets()) return result;
  for (const [id, f] of await loadSecretFacts(userId, serverIds)) result.set(id, mayViewSecrets(f));
  return result;
}

export async function mayViewSecretsOnServer(userId: string, serverId: string): Promise<boolean> {
  return (await mayViewSecretsOnServers(userId, [serverId])).get(serverId) ?? false;
}

/** The same, for a database, whose creator is also let in while they can still manage it. */
export async function mayViewDatabaseSecretsFor(userId: string, database: { serverId: string; userId: string }): Promise<boolean> {
  if (!callerMaySeeSecrets()) return false;
  const f = (await loadSecretFacts(userId, [database.serverId])).get(database.serverId);
  return f ? mayViewDatabaseSecrets({ ...f, creatorId: database.userId }) : false;
}
