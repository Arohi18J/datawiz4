// The read-only rule for queries sent to BI Publisher (D-080), shared by oracle-hcm-mcp (which enforces it before
// anything is sent) and the orchestrator (which tells the person why at once).
/** One SELECT (or WITH ... SELECT): nothing that writes, locks, runs code or reaches outside the database. Why not, or null. */
export function checkReadOnlySql(sql) {
  const s = String(sql).replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/--[^\n]*/g, ' ').replace(/'(?:[^']|'')*'/g, "''").trim().replace(/;\s*$/, '');
  if (!s) return 'the query is empty';
  if (!/^(select|with)\b/i.test(s)) return 'only SELECT queries can be run';
  if (s.includes(';')) return 'one statement only';
  const bad = s.match(/\b(insert|update|delete|merge|drop|alter|create|grant|revoke|truncate|rename|execute|exec|begin|declare|call|commit|rollback|savepoint|lock|dbms_\w+|utl_\w+|sys\.\w+|httpuritype|xmltype|dblink)\b|@\w/i);
  return bad ? `"${bad[0]}" is not allowed in a read-only report query` : null;
}
