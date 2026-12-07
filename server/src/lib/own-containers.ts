/**
 * Symplax's own containers, which a scan of a server must never offer: on a self-hosted install
 * the API, dashboard and database run beside the apps, and adopting one would let it be stopped
 * or deleted like an app. The builder that makes images on the server is ours too.
 *
 * Applied where the API hands scan results out, so it covers every agent version and scans that
 * are already stored.
 */
import { isSelfHosted } from './instance';

// Both places the images have lived: installs that have not moved yet still run from the old one.
const OUR_IMAGE = /^ghcr\.io\/(symplax|lazy-code-x01)\/symplax-(api|web)(?=[:@]|$)/i;
const OUR_BUILDER = 'buildx_buildkit_sx-local';
/** Compose names them symplax-api-1 and so on. On the hosted product these names belong to whoever chose them. */
const OUR_COMPOSE_NAME = /^symplax-(api|web|postgres)(-\d+)?$/;

export function isSymplaxOwnContainer(name: string, image?: string | null, env: NodeJS.ProcessEnv = process.env): boolean {
  if (OUR_IMAGE.test(image ?? '')) return true;
  if (name.startsWith(OUR_BUILDER)) return true;
  return isSelfHosted(env) && OUR_COMPOSE_NAME.test(name);
}
