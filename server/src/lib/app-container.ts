/**
 * The Docker container an app runs in, as a restart has to name it.
 *
 * Symplax names what it runs symplax_app_<id>. An imported container was never renamed,
 * so it is found by the name (or id) it was imported with. A converted app has been
 * moved onto Symplax's name, though it still carries the old one.
 *
 * What was imported comes from the browser's request, so anything that is not a container
 * name, or that is the name of something Symplax runs itself, is refused.
 */
const CONTAINER_SHAPE = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,254}$/;

/** The same names discovery leaves out, so none of them is ever an imported container. */
const SYMPLAX_OWN = /^(symplax_app_|symplax_worker_|symplax-db-)/;

export function restartContainerName(app: {
  id: string;
  originType?: string | null;
  adoptionData?: unknown;
}): string | null {
  if (app.originType !== 'external') return `symplax_app_${app.id}`;

  const imported = (app.adoptionData ?? {}) as { name?: unknown; id?: unknown };
  const name = [imported.name, imported.id].find((v): v is string => typeof v === 'string' && v !== '');
  return name && CONTAINER_SHAPE.test(name) && !SYMPLAX_OWN.test(name) ? name : null;
}
