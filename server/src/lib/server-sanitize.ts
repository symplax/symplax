/**
 * Strip a server's secrets before it goes anywhere near a client.
 *
 * The Server model stores the SSH password, the SSH private key and the agent's
 * HMAC secret on the row. Both GET /servers and GET /servers/:id built their
 * response with `include` and no `select`, so all three were being serialised
 * into the API response - and, for the list, into the response cache as well.
 *
 * Nothing in the frontend reads any of them: adding a server posts its own
 * credentials up, it never reads them back. `publicKey` is not a secret, but it
 * is not used client-side either, so it goes too rather than leaving a key pair
 * half-present in the payload.
 *
 * Applied at the response boundary rather than as a `select` on each query on
 * purpose: a select would have to enumerate every column the dashboard reads,
 * and quietly dropping one is a UI bug that is easy to ship and hard to spot.
 * Prisma 5.22's `omit` would be the tidiest fix but needs a preview flag.
 */
export function stripServerSecrets<T extends Record<string, any>>(server: T): Partial<T> {
  const { password, privateKey, publicKey, agentSecret, ...safe } = server as any;
  return safe;
}

/**
 * The columns of a Server that must never reach a client, even encrypted.
 * One list, so the route guard and the schema guard in tests share it.
 */
export const SERVER_SECRET_FIELDS = ['password', 'privateKey', 'publicKey', 'agentSecret'] as const;

/**
 * What a response may carry of a server nested inside something else, such as a
 * deployment. A `select` rather than a strip, for the reason stripServerSecrets
 * gives for not using one at the top level, turned around: a nested object only
 * has to answer "which server is this app on", so the short list is the safe
 * default and a new column starts out excluded instead of leaking.
 *
 * `include: { server: true }` on a handler that serialises its result is how
 * GET /deployments/:id sent the encrypted password, private key and agent secret
 * of the server to anyone who could view the deployment, team members included.
 */
export const SERVER_PUBLIC_SELECT = {
  id: true,
  name: true,
  ipAddress: true,
  status: true,
  os: true,
} as const;

/**
 * Deployment columns that hold a secret and are never sent to a client.
 *
 * webhookSecret is the HMAC key GitHub signs push webhooks with. It was returned
 * by GET /deployments and GET /deployments/:id, and nothing in the dashboard reads
 * it, so anyone who could view a deployment, a team viewer included, could sign a
 * forged push and trigger a deploy.
 */
export const DEPLOYMENT_SECRET_FIELDS = ['webhookSecret'] as const;

/**
 * Deployment columns that only the owner and admins may see, per secret-access.ts.
 * deployHookSecret is the token inside the deploy-hook URL: anyone holding it can
 * trigger a deploy, so it is the same kind of power as the webhook secret, only one
 * the CI/CD tab shows on purpose.
 */
export const DEPLOYMENT_AUDIENCE_SECRET_FIELDS = ['deployHookSecret'] as const;

/**
 * Remove a deployment's secrets before it is serialised. The audience-only
 * fields are blanked, not deleted, unless the viewer may see them, so a client
 * reading `deployHookSecret` gets null rather than undefined.
 */
export function stripDeploymentSecrets<T extends Record<string, any>>(deployment: T, viewerMaySeeSecrets = false): Omit<T, 'webhookSecret'> {
  const { webhookSecret, ...safe } = deployment as any;
  if (!viewerMaySeeSecrets) {
    for (const f of DEPLOYMENT_AUDIENCE_SECRET_FIELDS) if (f in safe) safe[f] = null;
  }
  return safe;
}

/**
 * A managed database's own password column. The detail endpoint decrypts it for
 * the audience in secret-access.ts and for nobody else, and it is never needed on
 * a list, a create or a rename, all of which used to return the raw row.
 */
export const DATABASE_SECRET_FIELDS = ['password'] as const;
export function stripDatabaseSecrets<T extends Record<string, any>>(database: T): Omit<T, 'password'> {
  const { password, ...safe } = database as any;
  return safe;
}

/**
 * A bought VPS keeps its root password and the managed SSH private key (inside
 * the provider's raw response) on the row, encrypted. The dashboard reads neither.
 * providerRawData goes whole: it is the provider's payload plus our private key,
 * and nothing in the UI reads any part of it.
 */
export const VPS_INSTANCE_SECRET_FIELDS = ['rootPassword', 'providerRawData'] as const;
export function stripVpsInstanceSecrets<T extends Record<string, any>>(instance: T): Omit<T, 'rootPassword' | 'providerRawData'> {
  const { rootPassword, providerRawData, ...safe } = instance as any;
  return safe;
}

/**
 * An SSH key's private half. Servers authenticate with it from the API side by
 * key id, so the client never needs it, and a generated key is only ever used
 * through that id.
 */
export const SSH_KEY_SECRET_FIELDS = ['privateKey'] as const;
export function stripSshKeySecrets<T extends Record<string, any>>(key: T): Omit<T, 'privateKey'> {
  const { privateKey, ...safe } = key as any;
  return safe;
}
