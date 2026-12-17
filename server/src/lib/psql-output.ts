/**
 * psql prints a statement's own status after the rows of an INSERT, UPDATE or DELETE ("UPDATE 1"), and the agent, which
 * reads the output as CSV, takes that line for one more row, or for the column names when there are no rows. An update
 * that matched nothing then came back looking like a row whose first value is "UPDATE 0".
 */
const STATUS = /^(INSERT \d+ \d+|UPDATE \d+|DELETE \d+|MERGE \d+)$/;

/** Only a statement that writes has such a line, so what a SELECT returns is never touched. */
const writes = (query: string) => {
  const first = query.replace(/^(\s+|--[^\n]*\n|\/\*[\s\S]*?\*\/)+/, '').match(/^[a-z]+/i)?.[0].toLowerCase();
  if (first === 'with') return /\b(insert|update|delete|merge)\b/i.test(query);
  return first === 'insert' || first === 'update' || first === 'delete' || first === 'merge';
};

export function withoutStatusLine(query: string, rows: any[], columns: string[]): { rows: any[]; columns: string[]; status?: string } {
  if (!writes(query) || !columns.length) return { rows, columns };
  if (!rows.length) {
    return columns.length === 1 && STATUS.test(columns[0]) ? { rows, columns: [], status: columns[0] } : { rows, columns };
  }
  const last = rows[rows.length - 1];
  const status = String(last[columns[0]]);
  if (!STATUS.test(status) || columns.slice(1).some((c) => last[c] !== null && last[c] !== undefined)) return { rows, columns };
  return { rows: rows.slice(0, -1), columns, status };
}
