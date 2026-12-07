// Read by the recovery sweeper to find stranded attempts, and
// by server.routes.ts to gate concurrent recovery requests on the same server.
export const RECOVERY_ACTIVE_STATUSES = [
  'triggering_rescue',
  'waiting_for_rescue',
  'applying_fixes',
  'rebooting',
  'verifying',
] as const;
