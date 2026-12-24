// Post-load reconciliation (D-082): a source file compared with the results exported from Oracle after a load, by the
// template's key fields (never by row position). The source keys are compared as they were sent to Oracle: after the
// template's defaults and the active approved transformation rules (a 00123 loaded as 123 is found as 123). Separate from validation, which checks source data before the load.
// Both files stay as uploaded; each reconciliation is kept (history) with its full result, encrypted.
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { audit, Sandbox } from '@datawiz/core';
import { engine } from '@datawiz/hdl';
import { readTable } from '@datawiz/files-mcp/src/readers.js';
import { tableWorkbook } from '@datawiz/files-mcp/src/workbooks.js';
import { AccessError, allow } from './access.js';
import { createConfiguration, grid, toCsvText } from './configuration.js';

const { normalizeFields, readDate, mapRecords, transform, sameValue, explainDifferences, suggestHeaders } = engine;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const bad = (m, s = 400) => new AccessError(m, s);
const norm = s => String(s ?? '').toLowerCase().replace(/[^a-z0-9]/g, '');
const cleanPath = p => {
  const path = String(p ?? '').replace(/\\/g, '/');
  if (!path || path.includes('..') || /^([a-z]:|\/)/i.test(path) || path.startsWith('work/')) throw bad('choose a file uploaded to the project');
  return path;
};

export function createRecon({ store, user, dataRoot }) {
  const T = fn => store.withTenant(user.tenant_id, fn);
  const who = `user:${user.id}`;
  const box = () => new Sandbox(user.tenant_id, dataRoot);
  const cfg = createConfiguration({ store, user, dataRoot });

  async function readFile(path) {
    let buf;
    try { buf = readFileSync(box().resolve(path)); } catch { throw bad(`${path} is not in the project's files`, 404); }
    const t = grid(await readTable(box().resolve(path)));
    if (!t.columns.length) throw bad(`${path} has no header row`);
    return { ...t, sha256: createHash('sha256').update(buf).digest('hex') };
  }
  /** Which column holds each key field: given by the person, else the approved mapping (source), else the same name. */
  function keyColumns(fields, columns, given = {}, mapped = []) {
    const out = {}, missing = [];
    for (const f of fields) {
      const g = given?.[f.field_name];
      const byMap = mapped.find(m => m.field === f.field_name && m.source && columns.includes(m.source))?.source;
      const byName = columns.find(c => norm(c) === norm(f.field_name) || (f.column_name && norm(c) === norm(f.column_name)));
      const col = g && columns.includes(g) ? g : byMap || byName;
      if (col) out[f.field_name] = col; else missing.push(f.field_name);
    }
    return { out, missing };
  }
  const keyValue = (f, v) => {
    const s = String(v ?? '').trim();
    if (f.data_type === 'date' && s) { const d = readDate(v instanceof Date ? v : s, f.date_format); if (d) return `${d.y}-${d.m}-${d.d}`; }
    return s.toUpperCase();
  };

  async function reconcile(b) {
    allow(user, 'work');
    const t = await cfg.getTemplate(b.template_id);
    const fields = normalizeFields(t.fields), keys = fields.filter(f => f.key);
    if (!keys.length) throw bad(`${t.name} has no key fields; mark the fields that identify a record as Key under Set up > Templates`, 409);
    const sp = cleanPath(b.source_path), tp = cleanPath(b.target_path);
    const [src, tgt] = [await readFile(sp), await readFile(tp)];
    const maps = (await cfg.headerMaps(t.id)).filter(m => m.approved_by);
    const approved = maps.find(m => m.mappings.every(x => !x.source || src.columns.includes(x.source)))?.mappings ?? [];
    const sk = keyColumns(keys, src.columns, b.source_keys, approved);
    const tk = keyColumns(keys, tgt.columns, b.target_keys);
    // A key the template or an approved rule fills (a fixed value, a default) need not be in the client's file.
    const filled = await cfg.filledByRules(t.id);
    sk.missing = sk.missing.filter(n => { const f = keys.find(k => k.field_name === n); return f.input_type !== 'fixed' && !f.default_value && !filled.has(n); });
    // Columns that only nearly match are proposed, and a person confirms them.
    const near = (miss, cols, out) => { for (const x of suggestHeaders(keys, cols)) if (miss.includes(x.field) && x.source && !Object.values(out).includes(x.source)) out[x.field] = x.source; };
    if (sk.missing.length || tk.missing.length) { near(sk.missing, src.columns, sk.out); near(tk.missing, tgt.columns, tk.out); }
    if (sk.missing.length || tk.missing.length) throw Object.assign(bad(`choose the columns for ${[...new Set([...sk.missing, ...tk.missing])].join(', ')} (${sk.missing.length ? 'source' : 'Oracle results'} file)`, 422),
      { code: 'NEED_COLUMNS', extra: { source_columns: src.columns, target_columns: tgt.columns, source_keys: sk.out, target_keys: tk.out, keys: keys.map(f => f.field_name) } });
    const ix = (cols, map) => keys.map(f => cols.indexOf(map[f.field_name]));
    const si = ix(src.columns, sk.out), ti = ix(tgt.columns, tk.out);
    const kOf = (r, idx) => keys.map((f, j) => keyValue(f, r[idx[j]])).join('\u0001');
    const show = (r, idx) => keys.map((f, j) => String(r[idx[j]] ?? '')).join(' / ');
    // The source keys as DataWiz sends them: every mapped column goes through the rules, since a rule may read another field.
    const mappings = Object.entries({ ...keyColumns(fields, src.columns, {}, approved).out, ...sk.out }).map(([field, source]) => ({ field, source }));
    const snap = await cfg.snapshot(t.id);
    const tr = transform(mapRecords(src, mappings), snap.trules, { xrefs: snap.xrefs, actions: snap.actions, fields: t.fields });
    const changed = new Set(tr.changes.map(c => `${c.row}\u0001${c.field}`));
    const sent = (r, k) => keys.map((f, j) => (f.input_type === 'fixed' ? f.fixed_value : changed.has(`${k + 2}\u0001${f.field_name}`) ? tr.records[k][f.field_name] : r[si[j]]));
    const all = keys.map((_, j) => j);
    const target = new Map();
    tgt.rows.forEach((r, k) => { const key = kOf(r, ti); if (key.replace(/\u0001/g, '') && !target.has(key)) target.set(key, k); });
    // Every other field both files hold is compared too, with the source value as DataWiz sends it.
    const oc = keyColumns(fields.filter(f => !f.key), tgt.columns).out, given = new Set(mappings.map(m => m.field)), changedF = new Set(tr.changes.map(c => c.field));
    const compared = fields.filter(f => oc[f.field_name] && (f.input_type === 'fixed' || given.has(f.field_name) || changedF.has(f.field_name))).map(f => ({ f, at: tgt.columns.indexOf(oc[f.field_name]) }));
    const diffs = [], iso = v => (v instanceof Date ? v.toISOString().slice(0, 10) : String(v ?? '').trim());
    const seen = new Map(), records = []; let converted = 0;
    src.rows.forEach((r, k) => {
      const row = k + 2;
      if (!kOf(r, si).replace(/\u0001/g, '')) { records.push([row, `row ${row}`, 'No key']); return; }
      const out = sent(r, k), key = kOf(out, all), was = show(r, si), now = show(out, all);
      const dup = seen.has(key); seen.set(key, true);
      if (was !== now) converted++;
      const hit = target.get(key), off = hit === undefined ? [] : compared.map(({ f, at }) => [f, f.input_type === 'fixed' ? f.fixed_value : tr.records[k][f.field_name], tgt.rows[hit][at]]).filter(([f, a, o]) => !sameValue(f, a, o)).map(([f, a, o]) => [f.field_name, iso(a), iso(o)]);
      diffs.push(...off);
      records.push([row, was === now ? now : `${now} (in the file: ${was})`, target.has(key) ? (dup ? 'Matched (duplicate in source)' : off.length ? 'Matched, values differ' : 'Matched') : 'Missing in Oracle', off, hit === undefined ? r.map(iso).join(', ') : '']);
    });
    const srcKeys = new Set(seen.keys()), extra = [];
    tgt.rows.forEach((r, k) => { const key = kOf(r, ti); if (key.replace(/\u0001/g, '') && !srcKeys.has(key)) extra.push([k + 2, show(r, ti)]); });
    const count = s => records.filter(r => r[2] === s).length;
    const differ = records.filter(r => r[3]?.length).length, matched = count('Matched') + count('Matched (duplicate in source)') + count('Matched, values differ');
    const summary = { template: t.name, source_records: src.rows.length, target_records: tgt.rows.length, matched, values_differ: differ, fields_compared: compared.map(x => x.f.field_name), missing: count('Missing in Oracle'), no_key: count('No key'),
      duplicates_in_source: records.filter(r => r[2] !== 'No key').length - seen.size,
      keys_transformed: converted, extra_in_target: extra.length, success_percent: src.rows.length ? Math.round((matched / src.rows.length) * 10000) / 100 : 0,
      source_sha256: src.sha256, target_sha256: tgt.sha256 };
    const name = String(b.name ?? '').trim().slice(0, 120) || `${t.name} ${new Date().toISOString().slice(0, 10)}`;
    return T(async tx => {
      const r = (await tx.query(`insert into dw.cfg_reconciliation (tenant_id, template_id, name, source_file, target_file, keys, summary, result_enc, created_by) values ($1,$2,$3,$4,$5,$6,$7,$8,$9) returning id, created_at`,
        [tx.tenantId, t.id, name, sp, tp, JSON.stringify({ fields: keys.map(f => f.field_name), source: sk.out, target: tk.out }), JSON.stringify(summary),
          await tx.enc('cfg_reconciliation.result', JSON.stringify({ records, extra, findings: explainDifferences(diffs) })), who])).rows[0];
      await audit(tx, who, 'reconciliation.run', r.id, { template: t.name, source: sp, target: tp, matched, missing: summary.missing });
      return { id: r.id, name, created_at: r.created_at, summary, keys: { source: sk.out, target: tk.out } };
    });
  }
  async function history() {
    return T(async tx => ({ reconciliations: (await tx.query(`select r.id, r.name, r.source_file, r.target_file, r.keys, r.summary, r.created_by, r.created_at, t.name template_name
      from dw.cfg_reconciliation r join dw.cfg_template t on t.id = r.template_id order by r.created_at desc limit 200`)).rows }));
  }
  async function load(rid) {
    if (!UUID.test(String(rid))) throw bad('reconciliation id must be a UUID');
    return T(async tx => {
      const r = (await tx.query('select r.*, t.name template_name from dw.cfg_reconciliation r join dw.cfg_template t on t.id = r.template_id where r.id = $1', [rid])).rows[0];
      if (!r) throw bad('reconciliation not found', 404);
      return { ...r, result: JSON.parse(await tx.dec('cfg_reconciliation.result', r.result_enc)), result_enc: undefined };
    });
  }
  async function get(rid, q) {
    const r = await load(rid), status = q.get('status'), search = (q.get('search') || '').trim().toLowerCase();
    const page = Math.max(1, +q.get('page') || 1), size = Math.min(500, Math.max(10, +q.get('size') || 50));
    const rows = status === 'Extra in Oracle' ? r.result.extra.map(([row, key]) => [row, key, 'Extra in Oracle']) : r.result.records.filter(x => !status || x[2] === status || (status === 'Matched, values differ' && x[3]?.length));
    const list = rows.filter(x => !search || x[1].toLowerCase().includes(search) || String(x[0]) === search);
    return { id: r.id, name: r.name, template: r.template_name, source_file: r.source_file, target_file: r.target_file, keys: r.keys, summary: r.summary, findings: r.result.findings || [], created_at: r.created_at, created_by: r.created_by,
      total: list.length, page, size, rows: list.slice((page - 1) * size, page * size).map(([row, key, st, off, line]) => ({ row, key, status: st, differences: (off || []).map(([field, sent, oracle]) => ({ field, sent, oracle })), line: line || '' })) };
  }
  async function download(rid, kind) {
    allow(user, 'work');
    const r = await load(rid);
    await T(tx => audit(tx, who, 'reconciliation.downloaded', rid, { kind }));
    if (kind === 'missing') {
      const rows = r.result.records.filter(x => x[2] === 'Missing in Oracle');
      return { name: `${r.name} missing records.csv`, type: 'text/csv; charset=utf-8', buffer: Buffer.from(toCsvText(['Source row', `Record (${r.keys.fields.join(' / ')})`, 'Status', 'Source line'], rows.map(x => [x[0], x[1], x[2], x[4] || ''])), 'utf8') };
    }
    const s = r.summary;
    const buf = await tableWorkbook({ title: `Reconciliation: ${r.name} (${r.template_name})`, summary: { 'Template': r.template_name, 'Source file': r.source_file, 'Oracle results file': r.target_file, 'Key fields': r.keys.fields.join(', '),
      'Total source records': s.source_records, 'Total target records': s.target_records, 'Matched records': s.matched, 'Missing records': s.missing, 'Records with different values': s.values_differ ?? '', 'Fields compared': (s.fields_compared || []).join(', '), 'Extra in Oracle': s.extra_in_target, 'Success percentage': `${s.success_percent}%` },
      sheets: [{ name: 'Source records', columns: ['Source row', 'Record', 'Status'], widths: [10, 40, 28], rows: r.result.records.map(x => x.slice(0, 3)) },
        { name: 'Differences', columns: ['Source row', 'Record', 'Field', 'Sent to Oracle', 'In Oracle'], widths: [10, 34, 24, 30, 30], rows: r.result.records.flatMap(x => (x[3] || []).map(d => [x[0], x[1], ...d])) },
        { name: 'What differs and why', columns: ['Field', 'Records', 'Likely reason'], widths: [26, 10, 90], rows: (r.result.findings || []).map(x => [x.field, x.count, x.why]) },
        { name: 'Missing records', columns: ['Source row', 'Record', 'Status', 'Source line'], widths: [10, 40, 28, 70], rows: r.result.records.filter(x => x[2] === 'Missing in Oracle').map(x => [x[0], x[1], x[2], x[4] || '']) },
        { name: 'Extra in Oracle', columns: ['Oracle file row', 'Record'], widths: [14, 40], rows: r.result.extra }] });
    return { name: `${r.name} reconciliation.xlsx`, type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', buffer: buf };
  }
  return { reconcile, history, get, download };
}
