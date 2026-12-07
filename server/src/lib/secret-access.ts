/**
 * Who may see a secret that belongs to something running on a server.
 *
 * One rule for every secret, so a new endpoint has one question to ask rather
 * than inventing an answer: the owner of the workspace the resource lives in, and
 * that workspace's admins.
 *
 *   - Personal workspace (the server belongs to no team): the server's owner.
 *   - Team workspace: the team's owner, and members whose role is ADMIN.
 *
 * Not DEVELOPER and not VIEWER, and not the person who happened to create the
 * resource. A developer can deploy, restart and run queries, which is what the role
 * is for, but being able to read a database password or sign a deploy hook is a
 * different power, and the creator of something inside a team does not own it.
 *
 * Kept free of any import so it can be tested exhaustively; the lookup that feeds
 * it is `mayViewSecretsOnServers` in team-access.ts.
 */
export interface SecretAudienceFacts {
  viewerId: string;
  /** Server.userId, the account that connected or bought it. */
  serverOwnerId: string;
  /** Server.teamId, or null for a personal server. */
  serverTeamId: string | null;
  /** Team.ownerId, or null when the server has no team. */
  teamOwnerId: string | null;
  /** The viewer's TeamMember.role on that team, or null when they are not a member. */
  viewerTeamRole: string | null;
}

export function mayViewSecrets(f: SecretAudienceFacts): boolean {
  if (!f.serverTeamId) return f.serverOwnerId === f.viewerId;
  if (f.teamOwnerId !== null && f.teamOwnerId === f.viewerId) return true;
  return f.viewerTeamRole === 'ADMIN';
}

/**
 * A database's password has one more person in its audience: whoever created it.
 *
 * They provisioned it and need its connection string to use it, and they should not
 * have to ask an admin for the password of a database they made. The exception is
 * for databases only, and only while the creator can still manage them: a creator who
 * has since been made a VIEWER, or has left the team, reads nothing, because the
 * reason for the exception is that they run the database, and a viewer does not.
 */
export interface DatabaseSecretFacts extends SecretAudienceFacts {
  /** Database.userId, the account that created it. */
  creatorId: string;
}

export function mayViewDatabaseSecrets(f: DatabaseSecretFacts): boolean {
  if (mayViewSecrets(f)) return true;
  if (f.creatorId !== f.viewerId) return false;
  // Personal workspace: the creator is the owner, and the owner was already let in above.
  if (!f.serverTeamId) return false;
  return f.viewerTeamRole === 'ADMIN' || f.viewerTeamRole === 'DEVELOPER';
}
