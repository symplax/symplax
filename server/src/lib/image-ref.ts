/**
 * Parse and normalise a Docker image reference a user typed.
 *
 * The marketplace never needed this: every image there is a literal written by
 * hand in the catalog and reviewed before it ships. A user-supplied reference
 * is the opposite, so it gets validated before it reaches a server.
 *
 * Deliberately strict about shape rather than clever about correctness. This
 * cannot tell you the image exists, only that the string is a plausible
 * reference, and anything past that is the registry's job to answer. The pull
 * failure message is more useful to the user than any guess made here.
 *
 * ## Why validate at all, when the agent never shells out
 *
 * Both `docker pull` and `docker run` are invoked with argument lists in the
 * agent, not through a shell, so a reference with a semicolon in it is not an
 * injection. Validation is still worth doing for a plainer reason: a typo
 * should fail in the form with a message, rather than three steps later as a
 * docker error buried in deploy logs.
 */

export interface ParsedImageRef {
  /** The full reference, with an explicit tag filled in if one was omitted. */
  normalized: string;
  /** Registry host, or null for Docker Hub's implicit default. */
  registry: string | null;
  /** Everything between the registry and the tag, e.g. "library/nginx". */
  repository: string;
  /** The tag, or null when the reference is digest-pinned. */
  tag: string | null;
  /** The digest, when pinned with "@sha256:...". */
  digest: string | null;
  /** True when the caller omitted a tag and ":latest" was assumed. */
  taggedByDefault: boolean;
}

/** A registry host: has a dot, or a port, or is literally localhost. */
const REGISTRY_HOST = /^(?:localhost|[a-zA-Z0-9-]+(?:\.[a-zA-Z0-9-]+)+)(?::\d{1,5})?$/;
const REPO_PATH = /^[a-z0-9]+(?:(?:[._]|__|[-]+)[a-z0-9]+)*(?:\/[a-z0-9]+(?:(?:[._]|__|[-]+)[a-z0-9]+)*)*$/;
const TAG = /^[a-zA-Z0-9_][a-zA-Z0-9._-]{0,127}$/;
const DIGEST = /^sha256:[a-f0-9]{64}$/;

export class InvalidImageRefError extends Error {}

export function parseImageRef(raw: string): ParsedImageRef {
  const input = (raw || '').trim();
  if (!input) throw new InvalidImageRefError('Enter an image name, for example nginx:latest.');
  if (/\s/.test(input)) throw new InvalidImageRefError('An image name cannot contain spaces.');

  let rest = input;
  let digest: string | null = null;

  // Digest first: it is unambiguous, and splitting it off means the tag parse
  // below never has to worry about the colon inside "sha256:".
  const at = rest.indexOf('@');
  if (at !== -1) {
    digest = rest.slice(at + 1);
    rest = rest.slice(0, at);
    if (!DIGEST.test(digest)) {
      throw new InvalidImageRefError('A digest must look like @sha256: followed by 64 hex characters.');
    }
  }

  // Split off a registry host before looking for a tag, because a host can
  // carry a port ("registry:5000/app") and that colon is not a tag separator.
  let registry: string | null = null;
  const firstSlash = rest.indexOf('/');
  if (firstSlash !== -1) {
    const candidate = rest.slice(0, firstSlash);
    if (REGISTRY_HOST.test(candidate)) {
      registry = candidate;
      rest = rest.slice(firstSlash + 1);
    }
  }

  let tag: string | null = null;
  const lastColon = rest.lastIndexOf(':');
  if (lastColon !== -1) {
    tag = rest.slice(lastColon + 1);
    rest = rest.slice(0, lastColon);
    if (!TAG.test(tag)) {
      throw new InvalidImageRefError(`"${tag}" is not a valid tag.`);
    }
  }

  const repository = rest;
  if (!REPO_PATH.test(repository)) {
    throw new InvalidImageRefError(
      `"${repository}" is not a valid image name. Image names are lowercase, for example ghcr.io/owner/app.`
    );
  }

  // A digest-pinned reference is already exact, so leave it alone. Otherwise
  // fill in the tag Docker would have assumed, because showing the user the
  // resolved reference is more honest than silently pulling something they did
  // not name.
  const taggedByDefault = !digest && !tag;
  if (taggedByDefault) tag = 'latest';

  const normalized =
    (registry ? `${registry}/` : '') + repository + (digest ? `@${digest}` : `:${tag}`);

  return { normalized, registry, repository, tag, digest, taggedByDefault };
}
