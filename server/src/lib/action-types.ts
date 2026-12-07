// Agent actions that exist purely as a request/response transport (dispatch an
// RPC to the agent, read the result, done) rather than as a record of something
// a human did to their infrastructure. Opening the database console or tailing
// logs writes one of these per interaction, so they dominate the table by
// volume: measured 60,725 of 62,858 rows (96%), almost all `query_database`
// and `logs`.
//
// Excluded from anything that presents "activity" to a user, and pruned
// aggressively (see metrics-retention.service.ts) since nothing reads a
// completed one after the fact - every other consumer looks actions up by id
// or by in-flight status.
export const NOISE_ACTION_TYPES = [
  'query_database',
  'logs',
  'get_docker_stats',
  'server_list_directory',
  'server_read_file',
  'container_preflight_check',
  'detect_backup_targets',
  'server_scan_containers',
  'systemd_scan_services',
  'pm2_scan_readonly',
  // A discovery result is retained as the server's latest inventory, unlike
  // the individual transport-only scans above.
];
