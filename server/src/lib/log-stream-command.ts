/**
 * The command a live log stream runs over SSH.
 *
 * It goes to a shell on somebody's server, so nothing a caller sent reaches it unchecked:
 * the container name has to be one Docker would accept, which leaves no space, quote or
 * separator to end the command with, and the line count is a number in a range.
 */
export const CONTAINER_NAME = /^[a-zA-Z0-9][a-zA-Z0-9_.-]*$/;

/** Null when the name is not a container name. */
export function logStreamCommand(container: unknown, tail: unknown): string | null {
  if (typeof container !== 'string' || !CONTAINER_NAME.test(container)) return null;
  // 0 is valid, meaning "no history, only new lines". Anything else is kept between 10 and 5000.
  const asked = Number(tail);
  const lines = asked === 0 ? 0 : Math.min(Math.max(Math.trunc(asked) || 200, 10), 5000);
  return `docker logs -f --tail ${lines} --timestamps ${container} 2>&1`;
}
