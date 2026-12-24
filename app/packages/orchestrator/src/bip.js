// BIP reconciliation reports (D-080). After a load, DataWiz writes a SQL query that reads the loaded records back from
// Oracle's own tables (through Oracle's key map, so exactly this load's records), checks every table and column against
// the pod's data dictionary, runs it through the project's BI Publisher "query runner" report (read only) and compares
// Oracle's values with what was sent. People can also write or save their own queries (approvers and admins).
// The result is kept encrypted and becomes a shareable Excel report, apart from DataWiz's own reconciliation report.
import { createHash } from 'node:crypto';
import { audit } from '@datawiz/core';
import { ORACLE_TABLES, supportOf } from '@datawiz/hdl';
import { checkReadOnlySql } from '@datawiz/oracle-hcm-mcp/src/sqlguard.js';
import { bipWorkbook } from '@datawiz/files-mcp/src/workbooks.js';
import { AccessError, allow } from './access.js';

export const DEFAULT_REPORT_PATH = '/Custom/DataWiz/DataWiz Query Runner.xdo';
const MAX_ROWS = 5000, MAX_KEYS = 5000;
const PERSONAL = /national|ssn|passport|birth|dob|bank|account|iban|salary|amount|email|phone|address|tax/i;
const lit = v => `'${String(v ?? '').replace(/'/g, "''")}'`;
const refOf = run => (run.run_no ? `DW-${String(run.run_no).padStart(4, '0')}` : String(run.id).slice(0, 8));
const sha = s => createHash('sha256').update(s).digest('hex');
const inList = (expr, values) => { // Oracle allows 1000 items in one IN list
  const parts = []; for (let i = 0; i < values.length; i += 1000) parts.push(`${expr} IN (${values.slice(i, i + 1000).map(lit).join(', ')})`);
  return parts.length > 1 ? `(${parts.join(' OR ')})` : parts[0] || '1 = 0';
};

/**
 * The reconciliation query for a load. Create: the records are found through Oracle's key map (source system owner and
 * id → the row Oracle created). Update: by Oracle's user keys. Every date-effective row of each record is returned; the
 * comparison picks the one that starts on the date sent.
 */
export function reconQuery(map, { object, operation, owner, records, ref }) {
  const cols = Object.entries(map.columns);
  const marker = `/* datawiz:recon object=${object} cols=SourceSystemId:SOURCE_SYSTEM_ID,${cols.map(([a, c]) => `${a}:${c.alias}`).join(',')} run=${ref ?? ''} */`;
  const select = [operation === 'update' ? "NULL AS SOURCE_SYSTEM_ID" : 'km.SOURCE_SYSTEM_ID AS SOURCE_SYSTEM_ID', ...cols.map(([, c]) => `${c.sql} AS ${c.alias}`)].join(',\n       ');
  let from, where;
  if (operation === 'update') {
    from = [map.base, ...map.joins].join('\n  ');
    const keyed = records.map(r => map.user_keys.map(k => r.fields[k] ?? ''));
    const exprs = map.user_keys.map(k => map.columns[k].sql);
    where = keyed.length ? keyed.reduce((acc, ks, i) => { if (i % 1000 === 0) acc.push([]); acc[acc.length - 1].push(`(${ks.map(lit).join(', ')})`); return acc; }, [])
      .map(group => `(${exprs.join(', ')}) IN (${group.join(', ')})`).join('\n   OR ') : '1 = 0';
  } else {
    from = [`${ORACLE_TABLES.key_map.table} km`, `JOIN ${map.base} ON ${map.id} = km.SURROGATE_ID`, ...map.joins].join('\n  ');
    where = `km.OBJECT_NAME = ${lit(map.key_map_object)}\n  AND km.SOURCE_SYSTEM_OWNER = ${lit(owner)}\n  AND ${inList('km.SOURCE_SYSTEM_ID', records.map(r => r.ssid))}`;
  }
  return `${marker}\nSELECT ${select}\nFROM ${from}\nWHERE ${where}\nORDER BY 1, 2`;
}

/** The data dictionary query that shows which of the mapping's tables and columns exist on the pod. */
export function dictionaryQuery(map) {
  const tables = { ...map.tables, [ORACLE_TABLES.key_map.table]: ORACLE_TABLES.key_map.columns };
  return { tables, sql: `SELECT DISTINCT TABLE_NAME, COLUMN_NAME FROM ALL_TAB_COLUMNS WHERE ${inList('TABLE_NAME', Object.keys(tables))} ORDER BY TABLE_NAME, COLUMN_NAME` };
}

/** Values a person's saved query can use: :CONTENT_ID, :REQUEST_ID, :SOURCE_SYSTEM_OWNER (replaced with quoted values). */
export function bindParams(sql, p) {
  return String(sql).replace(/:(CONTENT_ID|REQUEST_ID|SOURCE_SYSTEM_OWNER)\b/g, (_, k) => lit(p[k.toLowerCase()] ?? ''));
}

/** Oracle's rows against what was sent: each sent record found or not, and each mapped field the same or not. */
export function compare(map, { operation, records }, result) {
  const cols = Object.entries(map.columns), idx = Object.fromEntries(result.columns.map((c, i) => [c.toUpperCase(), i]));
  const keyOf = operation === 'update' ? r => map.user_keys.map(k => r[map.columns[k].alias]).join('|') : r => r.SOURCE_SYSTEM_ID;
  const byKey = new Map();
  for (const row of result.rows) {
    const o = Object.fromEntries(Object.entries(idx).map(([c, i]) => [c, row[i] ?? '']));
    const k = keyOf(o); if (!byKey.has(k)) byKey.set(k, []); byKey.get(k).push(o);
  }
  const norm = v => String(v ?? '').trim();
  return records.map(rec => {
    const k = operation === 'update' ? map.user_keys.map(a => rec.fields[a] ?? '').join('|') : rec.ssid;
    const rows = byKey.get(k) || [];
    const sentStart = norm(rec.fields.EffectiveStartDate);
    const row = rows.find(r => sentStart && norm(r.START_DATE) === sentStart) || rows[rows.length - 1];
    const fields = cols.filter(([a]) => rec.fields[a] !== undefined && rec.fields[a] !== '').map(([a, c]) => ({
      attribute: a, label: c.label, sent: norm(rec.fields[a]), oracle: row ? norm(row[c.alias]) : '', same: !!row && norm(row[c.alias]).toUpperCase() === norm(rec.fields[a]).toUpperCase() }));
    const differ = fields.filter(f => !f.same);
    return { key: operation === 'update' ? map.user_keys.map(a => rec.fields[a]).join(' / ') : rec.ssid,
      outcome: !row ? 'Not found in Oracle' : differ.length ? `Differs: ${differ.map(f => f.label).join(', ')}` : 'Matches', found: !!row, matches: !!row && !differ.length, fields };
  });
}

export function createBip({ store, user }) {
  const T = fn => store.withTenant(user.tenant_id, fn);

  async function settings() {
    const st = await store.getSettings(user.tenant_id);
    return { report_path: st.bip_report_path ?? null, default_report_path: DEFAULT_REPORT_PATH, show_personal: st.bip_show_personal === true };
  }
  async function saveSettings(b) {
    allow(user, 'admin');
    const path = b.report_path == null || b.report_path === '' ? null : String(b.report_path).trim();
    if (path && !/^\/[A-Za-z0-9 _./-]{1,300}\.xdo$/.test(path)) throw new AccessError('the report path is the full catalog path of the .xdo report, for example /Custom/DataWiz/DataWiz Query Runner.xdo', 400);
    await T(async tx => {
      await tx.query('update dw.tenant_settings set bip_report_path = $1, bip_show_personal = $2, updated_by = $3, updated_at = now()', [path, b.show_personal === true, `user:${user.id}`]);
      await audit(tx, `user:${user.id}`, 'settings.bip', user.tenant_id, { report_path: path, show_personal: b.show_personal === true });
    });
    return settings();
  }

  async function queries(object) {
    return T(async tx => (await tx.query(`select q.id, q.name, q.object_name, q.sql_text, q.created_at, u.display_name as created_by from dw.bip_query q
      left join dw.app_user u on 'user:' || u.id::text = q.created_by where $1::text is null or q.object_name is null or q.object_name = $1 order by q.name`, [object ?? null])).rows);
  }
  async function saveQuery(b) {
    allow(user, 'approve');
    const name = String(b.name ?? '').trim().slice(0, 120), sql = String(b.sql ?? '').trim();
    if (!name) throw new AccessError('give the query a name', 400);
    const why = checkReadOnlySql(bindParams(sql, {})); if (why) throw new AccessError(`query refused: ${why}`, 400);
    return T(async tx => {
      const r = await tx.query(`insert into dw.bip_query (tenant_id, name, object_name, sql_text, created_by) values ($1, $2, $3, $4, $5)
        on conflict (tenant_id, name) do nothing returning id`, [user.tenant_id, name, b.object_name || null, sql, `user:${user.id}`]);
      if (!r.rowCount) throw new AccessError(`a saved query is already called ${name}`, 409);
      await audit(tx, `user:${user.id}`, 'bip.query_saved', r.rows[0].id, { name, sha256: sha(sql) });
      return { id: r.rows[0].id, name };
    });
  }
  async function deleteQuery(id) {
    allow(user, 'approve');
    if (!/^[0-9a-f-]{36}$/i.test(String(id))) throw new AccessError('no such query', 404);
    return T(async tx => {
      const r = await tx.query('delete from dw.bip_query where id = $1 returning name', [id]);
      if (!r.rowCount) throw new AccessError('no such query', 404);
      await audit(tx, `user:${user.id}`, 'bip.query_deleted', id, { name: r.rows[0].name });
      return { deleted: id };
    });
  }

  /** What the run's loaded records are and what DataWiz needs to write the query. */
  async function context(ctx, runId) {
    const run = (await ctx.storeTools.call('get_run_state', { run_id: runId })).run;
    const sub = await T(async tx => (await tx.query('select content_id, request_id, zip_sha256, status from dw.data_set_submission where run_id = $1 order by submitted_at desc limit 1', [runId])).rows[0] ?? null);
    const st = await store.getSettings(user.tenant_id);
    const object = run.object_name ?? null, map = object ? ORACLE_TABLES.objects[object] ?? null : null;
    return { run, sub, object, map, owner: st.source_system_owner ?? 'DATAWIZ', operation: run.operation === 'update' ? 'update' : 'create' };
  }
  async function sentRecords(ctx, c) {
    const r = await ctx.files.call('hdl_records', { run_id: c.run.id, sha256: c.sub.zip_sha256, component: c.object, max_records: MAX_KEYS });
    return r;
  }

  /** The BIP panel: settings, the query DataWiz writes for this load (if it can), saved queries, earlier results. */
  async function view(ctx, runId) {
    const c = await context(ctx, runId), s = await settings();
    let generated = null, why = null;
    if (!c.sub) why = 'Nothing has been sent to Oracle for this migration yet.';
    else if (!c.object) why = 'This migration was not started for one business object, so DataWiz cannot write the query; write your own below.';
    else if (!c.map) why = `DataWiz does not know which Oracle tables hold ${supportOf(c.object)?.label ?? c.object} yet; write your own query below.`;
    else {
      const recs = await sentRecords(ctx, c);
      generated = { sql: reconQuery(c.map, { object: c.object, operation: c.operation, owner: c.owner, records: recs.records, ref: refOf(c.run) }),
        records: recs.records.length, truncated: recs.truncated, tables: Object.keys(dictionaryQuery(c.map).tables) };
    }
    const results = await T(async tx => (await tx.query(`select r.id, r.query_name, r.generated, r.row_count, r.truncated, r.ran_at, u.display_name as ran_by
      from dw.bip_result r left join dw.app_user u on 'user:' || u.id::text = r.ran_by where r.run_id = $1 order by r.ran_at desc limit 20`, [runId])).rows);
    return { configured: !!s.report_path, report_path: s.report_path, default_report_path: DEFAULT_REPORT_PATH, object: c.object, operation: c.operation,
      content_id: c.sub?.content_id ?? null, request_id: c.sub?.request_id ?? null, generated, not_generated: why,
      can_edit: ['approver', 'admin'].includes(user.role), saved: await queries(c.object), results,
      params: ['CONTENT_ID', 'REQUEST_ID', 'SOURCE_SYSTEM_OWNER'] };
  }

  /** Checks the mapping's tables and columns on the pod (read only). */
  async function checkTables(ctx, runId) {
    allow(user, 'work');
    const c = await context(ctx, runId), s = await settings();
    if (!s.report_path) throw new AccessError('set the BI Publisher query runner report in Settings first', 409);
    if (!c.map) throw new AccessError('DataWiz has no table mapping for this business object', 409);
    const d = dictionaryQuery(c.map);
    const r = await ctx.oracle.call('run_bip_query', { report_path: s.report_path, sql: d.sql, max_rows: 5000 });
    const have = new Set(r.rows.map(x => `${String(x[0]).toUpperCase()}.${String(x[1]).toUpperCase()}`));
    const missing = Object.entries(d.tables).flatMap(([t, cs]) => cs.filter(col => !have.has(`${t}.${col}`)).map(col => `${t}.${col}`));
    await T(tx => audit(tx, `user:${user.id}`, 'bip.tables_checked', runId, { object: c.object, missing }));
    return { ok: !missing.length, checked: Object.values(d.tables).reduce((n, cs) => n + cs.length, 0), missing };
  }

  /** Runs DataWiz's query, a saved query or (approvers, admins) a person's own query, and keeps the result. */
  async function run(ctx, runId, b) {
    allow(user, 'work');
    const c = await context(ctx, runId), s = await settings();
    if (!s.report_path) throw new AccessError('set the BI Publisher query runner report in Settings first', 409);
    if (!c.sub) throw new AccessError('nothing has been sent to Oracle for this migration yet', 409);
    let sql, name, generated = false, recs = null;
    if (b.query_id) {
      const q = (await queries(null)).find(x => x.id === b.query_id); if (!q) throw new AccessError('no such saved query', 404);
      sql = q.sql_text; name = q.name;
    } else if (b.sql == null) {
      if (!c.map) throw new AccessError('DataWiz cannot write the query for this business object; write your own', 409);
      recs = await sentRecords(ctx, c);
      sql = reconQuery(c.map, { object: c.object, operation: c.operation, owner: c.owner, records: recs.records, ref: refOf(c.run) }); name = 'DataWiz reconciliation query'; generated = true;
    } else {
      if (!['approver', 'admin'].includes(user.role)) throw new AccessError('only approvers and admins can run a query they wrote; consultants run DataWiz\'s query or a saved one', 403);
      sql = String(b.sql); name = String(b.name ?? 'Custom query').slice(0, 120);
    }
    sql = bindParams(sql, { content_id: c.sub.content_id, request_id: c.sub.request_id, source_system_owner: c.owner });
    const why = checkReadOnlySql(sql); if (why) throw new AccessError(`query refused: ${why}`, 400);
    const wrapped = `SELECT * FROM (\n${sql.replace(/;\s*$/, '')}\n) WHERE ROWNUM <= ${MAX_ROWS + 1}`;
    const r = await ctx.oracle.call('run_bip_query', { report_path: s.report_path, sql: wrapped, max_rows: MAX_ROWS + 1 });
    const truncated = r.rows.length > MAX_ROWS, rows = r.rows.slice(0, MAX_ROWS);
    const comparison = generated ? compare(c.map, { operation: c.operation, records: recs.records }, { columns: r.columns, rows }) : null;
    const summary = comparison ? { sent: comparison.length, found: comparison.filter(x => x.found).length, matching: comparison.filter(x => x.matches).length,
      differing: comparison.filter(x => x.found && !x.matches).length, not_found: comparison.filter(x => !x.found).length } : null;
    const payload = { columns: r.columns, rows, comparison, summary, masked_sent: recs?.masked ?? [] };
    const id = await T(async tx => {
      const ins = await tx.query(`insert into dw.bip_result (tenant_id, run_id, query_name, generated, sql_sha256, sql_text, row_count, truncated, result_enc, ran_by)
        values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) returning id`, [user.tenant_id, runId, name, generated, sha(sql), sql, rows.length, truncated, await tx.enc('bip_result.result', JSON.stringify(payload)), `user:${user.id}`]);
      await audit(tx, `user:${user.id}`, 'bip.query_run', runId, { result_id: ins.rows[0].id, name, generated, sha256: sha(sql), rows: rows.length });
      return ins.rows[0].id;
    });
    return { id, name, generated, columns: r.columns, rows: rows.slice(0, 50), row_count: rows.length, truncated, summary, comparison: comparison?.slice(0, 50) ?? null, sql };
  }

  async function result(runId, resultId) {
    return T(async tx => {
      const q = await tx.query(`select r.*, u.display_name as ran_by_name from dw.bip_result r left join dw.app_user u on 'user:' || u.id::text = r.ran_by
        where r.run_id = $1 and ($2::uuid is null or r.id = $2::uuid) order by r.ran_at desc limit 1`, [runId, resultId || null]);
      const row = q.rows[0]; if (!row) throw new AccessError('no BIP result for this migration yet: run a query first', 404);
      return { ...row, payload: JSON.parse(await tx.dec('bip_result.result', row.result_enc)) };
    });
  }

  /** The shareable BIP reconciliation report (Excel). Personal columns are masked unless the project allows them. */
  async function report(ctx, runId, resultId) {
    allow(user, 'work');
    const r = await result(runId, resultId), c = await context(ctx, runId), s = await settings();
    const mask = !s.show_personal;
    const hide = new Set(mask ? r.payload.columns.map((col, i) => (PERSONAL.test(col) ? i : -1)).filter(i => i >= 0) : []);
    const rows = r.payload.rows.map(x => x.map((v, i) => (hide.has(i) && v ? '•••' : v)));
    const ref = refOf(c.run);
    const buffer = await bipWorkbook({
      title: `BIP reconciliation: ${c.run.name ?? ref}`,
      summary: { Migration: `${ref} ${c.run.name ?? ''}`.trim(), 'Business object': c.object ?? '', Operation: c.operation === 'update' ? 'Update existing records' : 'Create new records',
        'Content ID': c.sub?.content_id ?? '', 'Load request ID': c.sub?.request_id ?? '', Query: r.query_name, 'Written by': r.generated ? 'DataWiz' : 'A person (saved or own query)',
        'Run by': r.ran_by_name ?? '', 'Run at': new Date(r.ran_at).toISOString().replace('T', ' ').slice(0, 19) + ' UTC', 'Rows from Oracle': r.row_count + (r.truncated ? ' (first rows only)' : ''),
        ...(r.payload.summary ? { 'Records sent': r.payload.summary.sent, 'Found in Oracle': r.payload.summary.found, 'Matching what was sent': r.payload.summary.matching,
          'Differing from what was sent': r.payload.summary.differing, 'Not found in Oracle': r.payload.summary.not_found } : {}),
        Source: 'Read from Oracle HCM through BI Publisher (read only).', ...(hide.size ? { 'Personal columns': `${hide.size} masked` } : {}) },
      comparison: r.payload.comparison, columns: r.payload.columns, rows, sql: r.sql_text });
    await T(tx => audit(tx, `user:${user.id}`, 'bip.report_downloaded', runId, { result_id: r.id }));
    return { buffer, file_name: `DataWiz_BIP_reconciliation_${ref}.xlsx` };
  }

  return { settings, saveSettings, queries, saveQuery, deleteQuery, view, checkTables, run, report };
}
