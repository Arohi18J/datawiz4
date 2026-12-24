// Configured migrations (D-081, D-082): source files processed only by the selected template, its child components and
// the project's approved configuration. Per component, each step enforced here on the server, in order:
//   source → header mapping (an approver approves it) → pre-validation → approved transformations → validation
// then, for the whole migration, HDL (parents before children; a child whose parent is not written is left out) and the
// existing submit gate and Oracle load (POST /api/runs/:id/approvals and /continue), reconciliation and BIP.
// Source files are never changed: each is read again at each step (and must still be the same file); a corrected file
// is uploaded as a new file (a new version of the component's source) and the earlier file stays as it was.
// Transformations build derived records and every change is recorded. Step results are stored encrypted (dw.cfg_run_step).
import { createHash } from 'node:crypto';
import { mkdirSync, readdirSync, rmSync, writeFileSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { audit, Sandbox } from '@datawiz/core';
import { engine, zip, parentIdField, standardValues, classify, LEARNING_LOAD2, isTwoLoad, isRestObject, selfPacedRequests, SELF_PACED, deleteRefusal } from '@datawiz/hdl';
import { readTable } from '@datawiz/files-mcp/src/readers.js';
import { archiveHdlDir, repointHdlRows } from '@datawiz/files-mcp/src/hdlversions.js';
import { tableWorkbook } from '@datawiz/files-mcp/src/workbooks.js';
import { AccessError, allow } from './access.js';
import { createConfiguration, grid, toCsvText } from './configuration.js';
import { createFieldRecon, errorCode } from './fieldrecon.js';
import { createClientFiles } from './clientfiles.js';
import { checkParts, explainFailures, fieldFor, KIND_LABEL, withoutContract } from './instancecheck.js';
import { proveInOracle, proofSql, PROOF_OBJECTS } from './proof.js';

const { normalizeFields, checkMapping, mapRecords, transform, validateRecords, buildDat, spacesRemoved, datesWritten } = engine;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const STAGES = ['ingest', 'discover', 'scope', 'verify', 'fix', 'map', 'transform', 'upload', 'results'];
const PHASES = ['source', 'mapping', 'prevalidate', 'transform', 'validate'];
const bad = (m, s = 400) => new AccessError(m, s);
const sha = b => createHash('sha256').update(b).digest('hex');
const refOf = run => (run.run_no ? `DW-${String(run.run_no).padStart(4, '0')}` : String(run.id).slice(0, 8));
const digestOf = v => sha(JSON.stringify(v));
const sk = (step, key) => (key ? `${step}:${key}` : step);
const cleanPath = p => {
  const path = String(p ?? '').replace(/\\/g, '/');
  if (!path || path.includes('..') || /^([a-z]:|\/)/i.test(path) || path.startsWith('work/')) throw bad('choose a source file uploaded to the project');
  return path;
};

/** What a person can do about an issue (shown beside it and in the error report). Deterministic; never changes data. */
export function resolutionOf(i, f, source) {
  // The client's own column (from the approved mapping) when known; the template's column name otherwise.
  const name = source || f?.column_name, col = name ? ` (client column "${name}")` : '';
  switch (i.check) {
    case 'mandatory': return `Fill in ${i.field}${col} in the source file, or have an approver activate a default or transformation rule that fills it.`;
    case 'max_length': return `Shorten ${i.field} to the length Oracle takes${f?.length ? ` (${f.length} characters)` : ''} in the source file.`;
    case 'data_type': return f?.data_type === 'date' || /date/i.test(i.message) ? `Write ${i.field} as a date in ${f?.date_format || 'the template\'s date format'}, or add an approved date-format rule.` : `Correct ${i.field} to the expected type in the source file.`;
    case 'lookup': return `Use a code from Oracle's approved list for ${i.field}, map the legacy value in Cross reference, or import and approve the missing Oracle value.`;
    case 'xref': return `Add an approved cross-reference mapping for "${i.value}" in Cross reference, or correct the source value.`;
    case 'duplicate': return i.severity === 'skip' ? 'Nothing to do: one of the identical rows is written to the file.' : 'Keep one of these rows or correct their key. DataWiz removes copies only when the duplicate rule says to keep one, and only rows that are identical.';
    case 'date_compare': return 'Correct the dates in the source file so the comparison in the rule holds.';
    case 'date_continuity': return 'Make each period start the day after the previous one ends (no gaps or overlaps) for this record.';
    case 'cross_record': return 'Only the allowed number of such rows per record may exist (for example one HIRE per person); correct the action codes or keys.';
    case 'conditional': return `When the rule's condition holds, ${i.field} is required: fill it in the source file.`;
    case 'sheet_missing': return 'Add a row for this person on that sheet of the workbook and upload it again, or take the person out of the workbook.';
    case 'sheet_link': return 'Correct the number so it matches the other sheet, or add the missing row there, and upload the workbook again.';
    case 'sheet_twice': return 'Keep one row for this person on the sheet and upload the workbook again.';
    case 'parent': return 'Load the parent record in the same migration (and correct its errors), or remove this row from the source.';
    default: return `Correct ${i.field || 'the value'} in the source file as the rule says.`;
  }
}

const ERROR_KINDS = ['Template', 'Mapping', 'Validation', 'Transformation', 'HDL generation', 'Oracle load', 'Reconciliation'];
/** The kind of a DataWiz check: how the file is built, a mapping, a rule's result, or the value itself. */
const errorCategory = check => (/^sheet_|^flex_template|operation/.test(check ?? '') ? 'Template' : /^xref/.test(check ?? '') ? 'Mapping' : /^(transform|formula)/.test(check ?? '') ? 'Transformation' : check === 'parent' ? 'HDL generation' : 'Validation');
export function createConfigured({ store, user, dataRoot }) {
  const T = fn => store.withTenant(user.tenant_id, fn);
  const who = `user:${user.id}`;
  const box = () => new Sandbox(user.tenant_id, dataRoot);
  const cfg = createConfiguration({ store, user, dataRoot });

  async function runOf(runId, tx) {
    if (!UUID.test(String(runId))) throw bad('run id must be a UUID');
    const q = async t => (await t.query("select id, run_no, name, source_folder, current_stage, status, created_by, created_at, mode, cfg_template_id, cfg_header_map_id from dw.migration_run where id = $1", [runId])).rows[0];
    const run = tx ? await q(tx) : await T(q);
    if (!run) throw bad('migration not found', 404);
    if (run.mode !== 'configured') throw bad('this migration is not a configured migration', 409);
    return run;
  }
  // ---------------------------------------------------------------- components
  /** The run's template and its child components (depth-first, by sequence), each with its key (null for the run's own template). */
  async function componentsOf(run) {
    const all = (await cfg.listTemplates()).templates, out = [];
    const start = all.findIndex(t => t.id === run.cfg_template_id);
    if (start < 0) { const t = await cfg.getTemplate(run.cfg_template_id); return [{ id: t.id, key: null, name: t.name, object_name: t.object_name, dat_file: t.dat_file, parent_id: null, depth: 0 }]; }
    const d0 = all[start].depth;
    for (let i = start; i < all.length && (i === start || all[i].depth > d0); i++) out.push({ id: all[i].id, key: i === start ? null : all[i].id, name: all[i].name, object_name: all[i].object_name, dat_file: all[i].dat_file, parent_id: i === start ? null : all[i].parent_id, depth: all[i].depth - d0 });
    return out;
  }
  async function componentOf(run, cid) {
    const comps = await componentsOf(run);
    if (!cid || cid === run.cfg_template_id) return comps[0];
    const c = comps.find(x => x.id === cid);
    if (!c) throw bad('that template is not a component of this migration', 404);
    return c;
  }
  const allSteps = runId => T(async tx => Object.fromEntries((await tx.query('select step, summary, done_by, done_at from dw.cfg_run_step where run_id = $1', [runId])).rows.map(r => [r.step, r])));
  const stepsFor = (all, key) => Object.fromEntries([...PHASES, 'hdl'].map(p => [p, p === 'hdl' ? all.hdl : all[sk(p, key)]]).filter(([, v]) => v));
  const steps = async (runId, key = null) => stepsFor(await allSteps(runId), key);
  async function stepResult(runId, step, key = null) {
    return T(async tx => {
      const s = sk(step, key), r = (await tx.query('select result_enc from dw.cfg_run_step where run_id = $1 and step = $2', [runId, s])).rows[0];
      return r?.result_enc ? JSON.parse(await tx.dec(`cfg_run_step.${step}`, r.result_enc)) : null;
    });
  }
  async function putStep(tx, runId, step, summary, result, key = null) {
    await tx.query(`insert into dw.cfg_run_step (tenant_id, run_id, step, summary, result_enc, done_by) values ($1,$2,$3,$4,$5,$6)
      on conflict (tenant_id, run_id, step) do update set summary = excluded.summary, result_enc = excluded.result_enc, done_by = excluded.done_by, done_at = now()`,
      [tx.tenantId, runId, sk(step, key), JSON.stringify(summary), result == null ? null : await tx.enc(`cfg_run_step.${step}`, JSON.stringify(result)), who]);
  }
  // A later step depends on the earlier ones: redoing a step clears the steps after it for that component, and the HDL
  // of the whole migration. A run whose HDL is cleared goes back to preparation: its files no longer count for the submit gate.
  const LATER = { source: ['mapping', 'prevalidate', 'transform', 'validate'], mapping: ['prevalidate', 'transform', 'validate'], prevalidate: ['transform', 'validate'], transform: ['validate'], validate: [] };
  async function clearAfter(tx, runId, step, key = null) {
    await tx.query('delete from dw.cfg_run_step where run_id = $1 and step = any($2::text[])', [runId, LATER[step].map(s => sk(s, key))]);
    await reopen(tx, runId);
  }
  async function reopen(tx, runId) {
    const had = (await tx.query("delete from dw.cfg_run_step where run_id = $1 and step = 'hdl' returning 1", [runId])).rowCount;
    if (!had) return;
    await tx.query('update dw.hdl_file set superseded_at = now() where run_id = $1 and superseded_at is null', [runId]);
    await tx.query("update dw.run_stage_state set status = 'pending', detail = '{}'::jsonb where run_id = $1 and stage = 'transform'", [runId]);
    await tx.query("update dw.run_stage_state set status = 'running', finished_at = null where run_id = $1 and stage = 'map'", [runId]);
    await tx.query("update dw.migration_run set current_stage = 'map', status = 'active', updated_at = now() where id = $1", [runId]);
    await audit(tx, who, 'configured.hdl_withdrawn', runId, { reason: 'an earlier step was redone' });
  }
  function editable(run) {
    if (run.status === 'cancelled') throw bad('this migration was stopped; start a new one', 409);
    if (['upload', 'results', 'closed'].includes(run.current_stage)) throw bad('this migration was already sent to Oracle; start a new migration to change it', 409);
  }

  /** A component's source table, read again from the project's folder; refused if the file changed since it was uploaded. */
  async function readSource(path, expectSha) {
    let buf;
    try { buf = readFileSync(box().resolve(path)); } catch { throw bad(`the source file ${path} is not in the project's files`, 404); }
    if (expectSha && expectSha !== sha(buf)) throw bad('the source file changed since it was uploaded. Upload the new file as a corrected file; the original stays as it was', 409);
    const t = grid(await readTable(box().resolve(path)));
    return { columns: t.columns, rows: t.rows, sha256: sha(buf), bytes: buf.length };
  }
  const source = (st) => readSource(st.source.summary.file, st.source.summary.sha256);
  const sourceSummary = (path, src, t, prev) => ({ file: path, sha256: src.sha256, bytes: src.bytes, rows: src.rows.length, headers: src.columns, template: t.name, object: t.object_name, dat_file: t.dat_file,
    version: (prev?.version ?? 0) + 1, history: prev ? [...(prev.history ?? []), { version: prev.version ?? 1, file: prev.file, sha256: prev.sha256, rows: prev.rows, replaced_at: new Date().toISOString(), replaced_by: who }] : [] });

  // ---------------------------------------------------------------- start, component files, corrected files
  async function start(b) {
    allow(user, 'work');
    const t = await cfg.getTemplate(b.template_id);
    const path = cleanPath(b.path);
    if (!b.client) { const set = await CF.recognise(t.id, path); if (set) return CF.start(t, path, set, b.name); }
    const src = await readSource(path);
    if (!src.columns.length || !src.rows.length) throw bad('the file has no header row or no records');
    const name = String(b.name ?? '').trim().slice(0, 120) || `${t.name} ${new Date().toISOString().slice(0, 10)}`;
    return T(async tx => {
      await tx.query("select pg_advisory_xact_lock(hashtext('dw.run_no:' || $1::text))", [tx.tenantId]);
      const r = (await tx.query(`insert into dw.migration_run (tenant_id, name, source_folder, created_by, run_no, object_name, mode, cfg_template_id, current_stage)
        values ($1,$2,$3,$4,(select coalesce(max(run_no), 0) + 1 from dw.migration_run where tenant_id = $1),$5,'configured',$6,'map') returning id, run_no`,
        [tx.tenantId, name.length >= 3 ? name : `${name} migration`, path, who, t.object_name, t.id])).rows[0];
      for (const s of STAGES) await tx.query('insert into dw.run_stage_state (run_id, tenant_id, stage, status) values ($1,$2,$3,$4)', [r.id, tx.tenantId, s,
        STAGES.indexOf(s) < STAGES.indexOf('map') ? 'done' : s === 'map' ? 'running' : 'pending']);
      await putStep(tx, r.id, 'source', { ...sourceSummary(path, src, t, null), ...(b.client ? { client: b.client } : {}) }, null);
      await audit(tx, who, 'configured.started', r.id, { template: t.name, file: path, sha256: src.sha256, rows: src.rows.length });
      return { run_id: r.id, ref: refOf(r) };
    });
  }
  /**
   * A component's file: a child component's first file, or a corrected file for any component (a new version; the
   * earlier file is kept as it was). The approved mapping stays if every mapped column is still in the new file.
   */
  async function setSource(runId, b) {
    allow(user, 'work');
    const run = await runOf(runId); editable(run);
    const c = await componentOf(run, b.component), t = await cfg.getTemplate(c.id);
    const path = cleanPath(b.path);
    if (!b.client) { const set = await CF.recognise(run.cfg_template_id, path, c.id); if (set) return CF.replace(run, path, set); }
    const src = await readSource(path);
    if (!src.columns.length || !src.rows.length) throw bad('the file has no header row or no records');
    const st = await steps(runId, c.key), prev = st.source?.summary ?? null;
    if (prev && prev.sha256 === src.sha256) throw bad('this is the same file as the current one; nothing changed', 409);
    const keepMapping = !!st.mapping && st.mapping.summary.mappings.every(m => !m.source || src.columns.includes(m.source));
    return T(async tx => {
      await putStep(tx, runId, 'source', { ...sourceSummary(path, src, t, prev), ...(b.client ? { client: b.client } : {}) }, null, c.key);
      await clearAfter(tx, runId, keepMapping ? 'mapping' : 'source', c.key);
      if (keepMapping) {
        const m = st.mapping.summary;
        await putStep(tx, runId, 'mapping', { ...m, unmapped_columns: src.columns.filter(h => !m.mappings.some(x => x.source === h)) }, null, c.key);
        await tx.query('update dw.cfg_run_step set done_by = $3 where run_id = $1 and step = $2', [runId, sk('mapping', c.key), st.mapping.done_by]);
      }
      await audit(tx, who, prev ? 'configured.source_replaced' : 'configured.component_added', runId, { component: t.name, file: path, sha256: src.sha256, rows: src.rows.length, previous: prev?.file ?? null, mapping_kept: keepMapping });
      return { component: t.name, version: (prev?.version ?? 0) + 1, rows: src.rows.length, mapping_kept: keepMapping };
    });
  }
  /** The corrected table as the component's next version (a new CSV beside the upload; the upload is never changed). */
  function writeVersion(runId, c, st, columns, rows) {
    const version = (st.source.summary.version ?? 1) + 1, current = st.source.summary.file;
    const stem = current.replace(/\.[^./]*$/, '').replace(/ \(edited v\d+( \w+)?\)$/, '');
    let path = `${stem} (edited v${version}).csv`;
    const text = toCsvText(columns, rows);
    try { writeFileSync(box().resolve(path, { mustExist: false }), text, { flag: 'wx' }); }
    catch (e) {
      if (e.code !== 'EEXIST') throw e;
      path = `${stem} (edited v${version} ${runId.slice(0, 8)}${c.key ? c.key.slice(0, 4) : ''}${Date.now().toString(36)}).csv`;
      writeFileSync(box().resolve(path, { mustExist: false }), text, { flag: 'wx' });
    }
    return path;
  }
  /**
   * Values corrected on screen. The uploaded file is never changed: the corrected table is written as a new CSV and
   * attached as the component's next version, then checked again as far as it had been checked before.
   */
  async function editRecord(runId, b) {
    allow(user, 'work');
    const run = await runOf(runId); editable(run);
    const c = await componentOf(run, b.component), st = await steps(runId, c.key);
    if (!st.source) throw bad('upload this component\'s file first', 409);
    if (st.source.summary.client) return CF.edit(run, c, st, b);
    const src = await source(st), row = Number(b.row), at = row - 2;
    if (!Number.isInteger(row) || at < 0 || at >= src.rows.length) throw bad('there is no such row in the file');
    if (b.version != null && Number(b.version) !== (st.source.summary.version ?? 1)) throw bad('the file has changed since you opened this row; open it again', 409);
    const values = src.rows[at].map(v => (v == null ? '' : String(v))), changed = [];
    for (const [col, v] of Object.entries(b.values ?? {})) {
      const i = src.columns.indexOf(col);
      if (i < 0) throw bad(`the file has no column "${col}"`);
      const next = String(v ?? '');
      if (next.length > 4000) throw bad(`${col} is too long`, 413);
      if (next !== values[i]) { values[i] = next; changed.push(col); }
    }
    if (!changed.length) throw bad('nothing was changed', 409);
    const rows = src.rows.map((r, k) => (k === at ? values : r));
    const path = writeVersion(runId, c, st, src.columns, rows);
    const out = await setSource(runId, { component: b.component, path });
    // Column names only: values are client data and stay out of the audit trail.
    await T(tx => audit(tx, who, 'configured.record_edited', runId, { component: c.name, row, columns: changed, version: out.version }));
    const fieldOf = h => st.mapping?.summary.mappings.find(m => m.source === h)?.field ?? null;
    await logEdit(runId, c, changed.map(h => { const i = src.columns.indexOf(h); return { column: h, field: fieldOf(h), from: src.rows[at][i] == null ? '' : String(src.rows[at][i]), to: values[i], row }; }));
    let rechecked = null;
    if (out.mapping_kept && st.prevalidate) {
      await prevalidate(runId, { component: b.component }); rechecked = 'prevalidate';
      if (st.transform) { await applyTransformations(runId, { component: b.component }); rechecked = 'validate'; }
    }
    return { ...out, row, changed, rechecked };
  }
  /** A value a person typed on screen, kept (encrypted) with the quick fixes: who changed what, from what, to what (D-110). */
  async function logEdit(runId, c, items) {
    const log = (await stepResult(runId, 'fixes')) ?? [];
    log.push({ at: new Date().toISOString(), by: user.display_name, edit: true, items: items.map(i => ({ part: c.name, sheet: null, column: i.column, field: i.field, from: i.from, to: i.to, rows: 1, row_list: [i.row] })) });
    await T(tx => putStep(tx, runId, 'fixes', { batches: log.length, changes: log.reduce((n, x) => n + x.items.length, 0) }, log.slice(-200)));
  }
  async function removeComponent(runId, b) {
    allow(user, 'work');
    const run = await runOf(runId); editable(run);
    const c = await componentOf(run, b.component);
    if (!c.key) throw bad('the migration\'s own template cannot be removed; start a new migration instead', 409);
    return T(async tx => {
      await tx.query('delete from dw.cfg_run_step where run_id = $1 and step = any($2::text[])', [runId, PHASES.map(p => sk(p, c.key))]);
      await reopen(tx, runId);
      await audit(tx, who, 'configured.component_removed', runId, { component: c.name });
      return { removed: true };
    });
  }

  // ---------------------------------------------------------------- mapping
  async function suggest(runId, cid) {
    const run = await runOf(runId), c = await componentOf(run, cid), st = await steps(runId, c.key);
    if (!st.source) throw bad('upload this component\'s file first', 409);
    const src = await source(st);
    return cfg.matchColumns({ template_id: c.id, headers: st.source.summary.headers, rows: src.columns.length === st.source.summary.headers.length ? src.rows.slice(0, 500) : [] });
  }
  const mapDigest = (t, mappings) => digestOf({ mappings, defaults: t.fields.filter(f => f.default_value).map(f => ({ field: f.field_name, value: f.default_value })), fixed: t.fields.filter(f => f.input_type === 'fixed').map(f => ({ field: f.field_name, value: f.fixed_value })) });
  async function setMapping(runId, b) {
    allow(user, 'work');
    const run = await runOf(runId); editable(run);
    const c = await componentOf(run, b.component), st = await steps(runId, c.key), t = await cfg.getTemplate(c.id);
    if (!st.source) throw bad('upload this component\'s file first', 409);
    const headers = st.source.summary.headers;
    let mappings = b.mappings, from = null;
    if (b.header_map_id) {
      const m = (await cfg.headerMaps(t.id)).find(x => x.id === b.header_map_id);
      if (!m) throw bad('that saved mapping is not for this template', 404);
      if (!m.approved_by) throw bad('that saved mapping is not approved yet', 409);
      mappings = m.mappings; from = m.id;
    }
    mappings = (Array.isArray(mappings) ? mappings : []).map(m => ({ field: String(m.field ?? ''), source: m.source ? String(m.source) : null }))
      .filter(m => t.fields.some(f => f.field_name === m.field));
    const filled = await cfg.filledByRules(t.id);
    const problems = checkMapping(t.fields, mappings, headers, filled);
    const defaults = t.fields.filter(f => f.default_value).map(f => ({ field: f.field_name, value: f.default_value }));
    const fixed = t.fields.filter(f => f.input_type === 'fixed').map(f => ({ field: f.field_name, value: f.fixed_value }));
    const trimmed = (await CF.spaces(c, st) ?? spacesRemoved(await source(st), mappings)).length;
    const summary = { mappings, problems, defaults, fixed, ...(trimmed ? { spaces_removed: trimmed } : {}), filled_by_rules: [...filled], from_saved: from, digest: mapDigest(t, mappings), approved_by: null, approved_at: null,
      unmapped_columns: headers.filter(h => !mappings.some(m => m.source === h)) };
    return T(async tx => {
      await clearAfter(tx, runId, 'mapping', c.key);
      await putStep(tx, runId, 'mapping', summary, null, c.key);
      if (!c.key) await tx.query("update dw.migration_run set cfg_header_map_id = $2, status = 'active', updated_at = now() where id = $1", [runId, from]);
      await audit(tx, who, 'mapping.edited', runId, { configured: true, component: t.name, digest: summary.digest, problems: problems.length });
      return summary;
    });
  }
  async function approveMapping(runId, b) {
    allow(user, 'approve');
    const run = await runOf(runId); editable(run);
    const c = await componentOf(run, b.component), st = await steps(runId, c.key), m = st.mapping?.summary;
    if (!m) throw bad('set the column mapping first', 409);
    if (m.problems.length) throw bad(`the mapping is not complete: ${m.problems.slice(0, 4).join('; ')}`, 409);
    if (b.expected_digest && b.expected_digest !== m.digest) throw bad('the mapping changed since you looked; reload and review it again', 409);
    return T(async tx => {
      const fe = (await tx.query('select require_four_eyes from dw.tenant_settings')).rows[0]?.require_four_eyes ?? true;
      if (fe && st.mapping.done_by === who) throw bad('four-eyes rule: the person who set the mapping cannot approve it; ask another approver', 409);
      const summary = { ...m, approved_by: who, approved_by_name: user.display_name, approved_at: new Date().toISOString() };
      await putStep(tx, runId, 'mapping', summary, null, c.key);
      await tx.query('update dw.cfg_run_step set done_by = $3 where run_id = $1 and step = $2', [runId, sk('mapping', c.key), st.mapping.done_by]);
      let saved = null;
      if (b.save_as) {
        const name = String(b.save_as).trim().slice(0, 120);
        const r = await tx.query(`insert into dw.cfg_header_map (tenant_id, template_id, name, mappings, headers, created_by, approved_by, approved_at) values ($1,$2,$3,$4,$5,$6,$7,now())
          on conflict (tenant_id, template_id, name) do update set mappings = excluded.mappings, headers = excluded.headers, approved_by = excluded.approved_by, approved_at = now() returning id`,
          [tx.tenantId, c.id, name, JSON.stringify(m.mappings), JSON.stringify(st.source.summary.headers), st.mapping.done_by, who]);
        saved = { id: r.rows[0].id, name };
      }
      await audit(tx, who, 'configured.mapping_approved', runId, { component: c.name, digest: m.digest, saved: saved?.name ?? null });
      return { approved: true, saved };
    });
  }

  // ---------------------------------------------------------------- records through the steps
  /** Values whose cross reference exists but waits for approval: they are never sent as they are, and never changed unapproved. */
  const waitingIssues = tr => tr.missing.filter(m => m.pending).map(m => ({ row: m.row, record: `row ${m.row}`, field: m.field, rule: m.rule, check: 'xref_approval', value: m.value, severity: 'error', suggestion: m.suggestion,
    message: `The ${m.xlookup} cross reference maps "${m.value}" to "${m.suggestion}", but no approver has approved that mapping yet, so the value was left as the client sent it` }));
  async function mapped(c, st) {
    const m = st.mapping?.summary;
    if (!m?.approved_by) throw bad(`${c.name}: an approver approves the column mapping first`, 409);
    const t = await cfg.getTemplate(c.id);
    if (mapDigest(t, m.mappings) !== m.digest) throw bad(`${c.name}: the template changed since the mapping was approved; set and approve the mapping again`, 409);
    const src = await source(st);
    return { t, records: mapRecords(src, m.mappings), src, mapping: m };
  }
  async function prevalidate(runId, b = {}) {
    allow(user, 'work');
    const run = await runOf(runId); editable(run);
    const c = await componentOf(run, b.component), st = await steps(runId, c.key);
    const { t, records } = await mapped(c, st);
    const snap = await cfg.snapshot(t.id);
    const touched = new Set([...snap.trules.map(r => r.field), ...t.fields.filter(f => f.xlookup).map(f => f.field_name)]);
    const v = CF.merge(validateRecords(records, t, snap.vrules, { xrefs: snap.xrefs, oracleValues: await cfg.oracleValueSets(), standardValues, stage: 'pre', filled: await cfg.filledByRules(t.id), touched }), await CF.sheetIssues(run, c, records), records.length);
    return T(async tx => {
      await clearAfter(tx, runId, 'prevalidate', c.key);
      await putStep(tx, runId, 'prevalidate', { ...v.summary, config_digest: snap.digest, rules: snap.vrules.length }, { issues: v.issues }, c.key);
      await audit(tx, who, 'configured.prevalidated', runId, { component: c.name, ...v.summary });
      return v.summary;
    });
  }
  /** Applies the active, approved transformation rules to derived records, then validates the result (the gate before HDL). */
  async function applyTransformations(runId, b = {}) {
    allow(user, 'work');
    const run = await runOf(runId); editable(run);
    const c = await componentOf(run, b.component), st = await steps(runId, c.key);
    if (!st.prevalidate) throw bad('run the pre-validation first', 409);
    const { t, records, src, mapping: mp } = await mapped(c, st);
    const snap = await cfg.snapshot(t.id);
    if (snap.digest !== st.prevalidate.summary.config_digest) throw bad('the template, rules or cross references changed since the pre-validation; run it again', 409);
    const tr = transform(records, snap.trules, { xrefs: snap.xrefs, actions: snap.actions, pending: snap.pending, fields: t.fields });
    const v = CF.merge(validateRecords(tr.records, t, snap.vrules, { xrefs: snap.xrefs, oracleValues: await cfg.oracleValueSets(), standardValues, stage: 'final' }), [...waitingIssues(tr), ...await CF.sheetIssues(run, c, records)], records.length);
    // The change log holds every difference between the client's file and the HDL: also spaces taken off and dates written
    // out in full. What the column mapping covers (those, template defaults) rests on the mapping's approval (D-110).
    const covered = x => (x.approved_by ? x : { ...x, basis: 'mapping', approved_by: mp.approved_by, approved_at: mp.approved_at });
    tr.changes = [...(await CF.spaces(c, st) ?? spacesRemoved(src, mp.mappings)), ...tr.changes, ...datesWritten(t, tr.records)].map(covered);
    const basis = { at: new Date().toISOString(), by: who, by_name: user.display_name, source_file: st.source.summary.client?.file ?? st.source.summary.file, source_version: st.source.summary.version ?? 1, source_sha256: st.source.summary.sha256, mapping_digest: mp.digest, mapping_approved_by: mp.approved_by, mapping_approved_at: mp.approved_at, config_digest: snap.digest };
    const tsum = { records: records.length, changes: tr.changes.length, changed_records: new Set(tr.changes.map(x => x.row)).size, applied: tr.applied, missing_mappings: tr.missing.length, waiting_approval: tr.missing.filter(m => m.pending).length,
      rules: snap.trules.map(r => ({ id: r.id, name: r.name, field: r.field, operation: r.operation, approved_by: r.approved_by })), config_digest: snap.digest };
    return T(async tx => {
      await clearAfter(tx, runId, 'transform', c.key);
      await putStep(tx, runId, 'transform', tsum, { changes: tr.changes, missing: tr.missing, basis }, c.key);
      await putStep(tx, runId, 'validate', { ...v.summary, config_digest: snap.digest }, { issues: v.issues }, c.key);
      await audit(tx, who, 'configured.transformed', runId, { component: c.name, changes: tr.changes.length, rules: tsum.rules.map(r => r.name) });
      await audit(tx, who, 'configured.validated', runId, { component: c.name, ...v.summary });
      return { transform: tsum, validate: v.summary };
    });
  }

  // ---------------------------------------------------------------- HDL
  /**
   * A fix round's rows, widened: when Oracle refuses a record it loads none of its children (a refused Worker brings no
   * name, email or assignment), so every child row of a record in the round is in the round too, down the whole tree.
   * items: [{ c, t, records }] parents before children. Returns a Map key → Set of rows.
   */
  // A contract sits under the work relationship in Oracle's list of parts, but its rows belong to one assignment's work terms (D-123).
  const TIES = { Contract: ['WorkTerms', 'AssignmentId(SourceSystemId)'] };
  /** Parts in the order their parents are decided: a tied part after the one it belongs to. */
  const tiedLast = items => [...items].sort((a, b) => !!TIES[a.t.object_name] - !!TIES[b.t.object_name]);
  function parentOf(p, items) {
    const t = TIES[p.t.object_name], x = t && p.records.some(r => String(r[t[1]] ?? '').trim()) && items.find(i => i.t.object_name === t[0]);
    return x ? { parent: x, by: t[1] } : { parent: p.c.parent_id ? items.find(i => i.c.id === p.c.parent_id) ?? null : null, by: null };
  }
  function widenRound(items, rows) {
    const out = new Map(items.map(p => [p.c.key || 'main', new Set((rows[p.c.key || 'main'] ?? []).map(Number))]));
    const keyOf = (r, link) => link.map(f => String(r[f] ?? '').trim().toUpperCase()).join('\u0001');
    for (const p of tiedLast(items)) {
      const { parent, by } = parentOf(p, items); if (!parent) continue;
      const inRound = out.get(parent.c.key || 'main'), mine = out.get(p.c.key || 'main');
      if (!inRound.size) continue;
      const pRecs = parent.records.filter(r => inRound.has(r.__row));
      const pkeys = normalizeFields(parent.t.fields).filter(f => f.key).map(f => f.field_name), have = new Set(p.t.fields.map(f => f.field_name));
      const link = by ? [] : pkeys.filter(k => have.has(k)), idField = by ?? (link.length ? null : parentIdField(parent.t.object_name, [...have], p.t.object_name));
      if (link.length) { const ks = new Set(pRecs.map(r => keyOf(r, link))); for (const r of p.records) if (ks.has(keyOf(r, link))) mine.add(r.__row); }
      else if (idField) { const ks = new Set(pRecs.map(r => String(r.SourceSystemId ?? '').trim().toUpperCase()).filter(Boolean)); for (const r of p.records) if (ks.has(String(r[idField] ?? '').trim().toUpperCase())) mine.add(r.__row); }
      // No way to tell which child rows belong to the refused parent: send them all again rather than lose any.
      else for (const r of p.records) mine.add(r.__row);
    }
    return out;
  }
  /** Per component (with a file): derived records, rows with blocking errors, and rows whose parent is not written. */
  async function prepare(run, opts = {}) {
    const all = await allSteps(run.id), comps = (await componentsOf(run)).filter(c => all[sk('source', c.key)]);
    const out = [], cache = {};
    for (const c of comps) {
      const st = stepsFor(all, c.key);
      if (!st.validate) throw bad(`${c.name}: apply the transformations and validate first`, 409);
      const { t, records } = await mapped(c, st);
      const snap = await cfg.snapshot(t.id);
      if (snap.digest !== st.validate.summary.config_digest) throw bad(`${c.name}: the configuration changed since the validation; apply the transformations again`, 409);
      const tr = transform(records, snap.trules, { xrefs: snap.xrefs, actions: snap.actions, pending: snap.pending, fields: t.fields });
      const v = CF.merge(validateRecords(tr.records, t, snap.vrules, { xrefs: snap.xrefs, oracleValues: await cfg.oracleValueSets(), standardValues, stage: 'final' }), [...waitingIssues(tr), ...await CF.sheetIssues(run, c, records, cache)], records.length);
      const global = v.issues.filter(i => i.severity === 'error' && i.row == null);
      if (global.length) throw bad(`${c.name}: the file cannot be written: ${global[0].message}`, 409);
      const errRows = new Set(v.issues.filter(i => i.severity === 'error' && i.row != null).map(i => i.row));
      // Rows whose value is not in Oracle, when the person chose to leave them out (Check against Oracle).
      for (const r of opts.leaveOut?.get(c.key || 'main') ?? []) errRows.add(r);
      const skipRows = new Set(v.issues.filter(i => i.severity === 'skip' && !errRows.has(i.row)).map(i => i.row));
      out.push({ c, t, records: tr.records, errRows, skipRows, parentMissing: new Map(), note: null, loaded: 0, loadedRecs: [] });
    }
    // A fix round after a load sends only the records Oracle refused, with all their children (the others are in Oracle already).
    if (opts.onlyRows) {
      const round = widenRound(out, opts.onlyRows);
      for (const p of out) {
        const only = round.get(p.c.key || 'main'), loaded = p.records.filter(r => !only.has(r.__row));
        for (const r of loaded) { p.errRows.delete(r.__row); p.skipRows.delete(r.__row); }
        p.records = p.records.filter(r => only.has(r.__row)); p.loaded = loaded.length; p.loadedRecs = loaded;
      }
    }
    CF.holdBack(out, cache);
    // Parent-child: a child row is written only if its parent (same key values, in this migration) is written too.
    const written = new Map(); // template id → Set of parent-key strings
    for (const p of tiedLast(out)) {
      const { parent, by } = parentOf(p, out);
      if (parent) {
        const pkeys = normalizeFields(parent.t.fields).filter(f => f.key).map(f => f.field_name), mine = new Set(p.t.fields.map(f => f.field_name));
        const link = by ? [] : pkeys.filter(k => mine.has(k));
        // No shared key: Oracle links them by the parent's SourceSystemId, written in the child's "…Id(SourceSystemId)" field.
        const idField = by ?? (link.length ? null : parentIdField(parent.t.object_name, [...mine], p.t.object_name));
        const byId = idField && p.records.some(r => String(r[idField] ?? '').trim()) && parent.records.some(r => String(r.SourceSystemId ?? '').trim());
        if (byId) {
          const have = written.get(parent.c.id).byLink(['SourceSystemId']);
          for (const r of p.records) if (!p.errRows.has(r.__row) && !p.skipRows.has(r.__row)) { const v = String(r[idField] ?? '').trim(); if (!v || !have.has(v.toUpperCase())) p.parentMissing.set(r.__row, v ? `${idField} ${v}: the parent ${parent.c.name} record is not in this load (missing or left out with errors)` : `${idField} is empty, so this row names no parent ${parent.c.name} record`); }
        } else if (!link.length) p.note = `${p.c.name} shares no key field with ${parent.c.name}, so DataWiz cannot check that each row's parent is in this load; Oracle checks it when loading.`;
        else {
          const have = written.get(parent.c.id).byLink(link);
          for (const r of p.records) if (!p.errRows.has(r.__row) && !p.skipRows.has(r.__row)) { const k = link.map(f => String(r[f] ?? '').trim().toUpperCase()).join('\u0001'); if (!have.has(k)) p.parentMissing.set(r.__row, `${link.map(f => `${f} ${r[f] ?? ''}`).join(', ')}: the parent ${parent.c.name} record is not in this load (missing or left out with errors)`); }
        }
      } else if (p.c.parent_id) p.note = `${p.c.name}'s parent component has no file in this migration; Oracle checks that each parent already exists.`;
      const keepRecs = p.records.filter(r => !p.errRows.has(r.__row) && !p.skipRows.has(r.__row) && !p.parentMissing.has(r.__row));
      p.keep = keepRecs;
      // A parent loaded in an earlier round is in Oracle: its children may go now.
      written.set(p.c.id, { byLink: link => new Set([...keepRecs, ...p.loadedRecs].map(r => link.map(f => String(r[f] ?? '').trim().toUpperCase()).join('\u0001'))) });
    }
    return out;
  }
  /**
   * Oracle's rules between two parts of a record (D-113): every dated change of an assignment is needed on its work terms
   * too, and a position's grades start on the position's own date. Issues of the child part's rows.
   */
  async function treeIssues(run, c, records) {
    const [other, link, words] = { Assignment: ['WorkTerms', 'WorkTermsAssignmentId(SourceSystemId)', 'work terms'], PositionGrade: ['Position', 'PositionId(SourceSystemId)', 'position'], Contract: ['WorkTerms', 'AssignmentId(SourceSystemId)', 'assignment'] }[c.object_name] ?? [];
    if (!other || !records.some(r => r[link] && r.EffectiveStartDate)) return [];
    const p = (await componentsOf(run)).find(x => x.object_name === other), st = p && stepsFor(await allSteps(run.id), p.key); if (!st?.source || !st.mapping?.summary.approved_by) return [];
    const up = await mapped(p, st), fmt = t => normalizeFields(t.fields).find(f => f.field_name === 'EffectiveStartDate')?.date_format, day = (r, f) => { const d = engine.readDate(r.EffectiveStartDate, f); return d ? d.y * 10000 + d.m * 100 + d.d : null; };
    if (!up.records.some(r => r.SourceSystemId && r.EffectiveStartDate)) return [];
    const uf = fmt(up.t), mf = fmt(await cfg.getTemplate(c.id)), have = new Map();
    for (const r of up.records) { const k = String(r.SourceSystemId ?? '').trim().toUpperCase(), d = day(r, uf); if (!k || d == null) continue; if (!have.has(k)) have.set(k, new Set()); have.get(k).add(d); }
    const out = [];
    for (const r of records) { const k = String(r[link] ?? '').trim().toUpperCase(), d = day(r, mf), s = have.get(k); if (s && d != null && !s.has(d)) out.push({ row: r.__row, record: String(r.SourceSystemId ?? r[link]), field: 'EffectiveStartDate', rule: 'Oracle', check: 'date_sequence', message: `the ${words} ${r[link]} has no record starting ${r.EffectiveStartDate}; Oracle needs the same start date on both`, value: String(r.EffectiveStartDate), severity: 'error' }); }
    return out;
  }
  /** People with more than one assignment in the working copy: how many, their numbers, and how many dated rows. */
  async function assignments(runId) {
    const run = await runOf(runId), cs = await componentsOf(run), all = await allSteps(run.id), read = async o => { const c = cs.find(x => x.object_name === o), st = c && stepsFor(all, c.key); return st?.source && st.mapping?.summary.approved_by ? (await mapped(c, st)).records : []; };
    const U = v => String(v ?? '').trim().toUpperCase(), person = r => r.PersonNumber || r['PersonId(SourceSystemId)'] || '', rows = await read('Assignment');
    if (!rows.length) return [];
    // An assignment names its work terms, those their work relationship, and that the person.
    const jobs = new Map((await read('WorkRelationship')).map(r => [U(r.SourceSystemId), person(r)])), terms = new Map((await read('WorkTerms')).map(r => [U(r.SourceSystemId), person(r) || jobs.get(U(r['PeriodOfServiceId(SourceSystemId)']))])), by = new Map();
    for (const r of rows) {
      const p = String(person(r) || terms.get(U(r['WorkTermsAssignmentId(SourceSystemId)'])) || ''), a = String(r.AssignmentNumber || r.SourceSystemId || ''); if (!p || !a) continue;
      if (!by.has(p)) by.set(p, { person: p, numbers: new Set(), rows: 0 }); const x = by.get(p); x.numbers.add(a); x.rows++;
    }
    return [...by.values()].filter(x => x.numbers.size > 1).map(x => ({ person: x.person, assignments: x.numbers.size, changes: x.rows - x.numbers.size, numbers: [...x.numbers] }));
  }
  async function generateHdl(runId, b = {}, ctx = null) {
    allow(user, 'work');
    const run = await runOf(runId); editable(run);
    // Check against Oracle first (read only): values Oracle does not hold are shown with what it has, before anything is written.
    const check = ctx ? await currentCheck(run, ctx) : null;
    let leaveOut = null;
    if (check?.groups?.length) {
      if (!['leave_out', 'send'].includes(b.oracle_missing)) throw Object.assign(bad(`${check.groups.length} value${check.groups.length === 1 ? ' is' : 's are'} not in Oracle (${check.groups.slice(0, 3).map(g => `${g.kind_label} "${g.value}"`).join(', ')}${check.groups.length > 3 ? '…' : ''}). Choose a value Oracle has for each, or leave those rows out`, 409), { code: 'NOT_IN_ORACLE', extra: { missing: check.groups.length } });
      if (b.oracle_missing === 'leave_out') { leaveOut = new Map(); for (const g of check.groups) { const k = g.component_key || 'main'; if (!leaveOut.has(k)) leaveOut.set(k, new Set()); for (const r of g.rows) leaveOut.get(k).add(r); } }
    }
    const round = (await allSteps(runId)).round?.summary ?? null;
    let parts = await prepare(run, { leaveOut, onlyRows: round && b.all_rows !== true ? round.rows : null });
    // Oracle Learning (D-103): courses and offerings load first; sections and activities follow in load 2, once load 1 is in.
    const learningLoad = isTwoLoad(parts[0].t.object_name) ? (round?.learning_load === 2 ? 2 : 1) : null;
    const held = learningLoad === 1 ? parts.filter(p => LEARNING_LOAD2.has(p.t.object_name)) : [];
    if (held.length) parts = parts.filter(p => !held.includes(p));
    // Deleting (D-114): only what Oracle lets a file delete, and only when the person says exactly how many records.
    const del = parts.filter(p => p.t.operation === 'DELETE');
    if (del.length) {
      const known = await cfg.confirmedOperations(); for (const p of del) { const why = deleteRefusal(p.t.object_name, known.get(p.t.object_name)); if (why) throw bad(why, 409); }
      const n = del.reduce((k, p) => k + p.keep.length, 0), words = `DELETE ${n}`;
      if (n && String(b.confirm_delete ?? '').trim().toUpperCase() !== words) throw Object.assign(bad(`This file deletes ${n} record${n === 1 ? '' : 's'} from Oracle. A deleted record cannot be brought back. Type ${words} to write the file; an approver still approves it before it is sent.`, 409), { extra: { confirm_delete: { records: n, words, sample: del.flatMap(p => p.keep.slice(0, 20).map(r => normalizeFields(p.t.fields).filter(f => f.key).map(f => r[f.field_name]).filter(Boolean).join(' / '))) } } });
    }
    const leftOut = parts.reduce((n, p) => n + p.errRows.size + p.parentMissing.size, 0);
    const total = parts.reduce((n, p) => n + p.records.length, 0);
    if (leftOut && !b.valid_only) throw Object.assign(bad(`${leftOut} records have errors${parts.some(p => p.parentMissing.size) ? ' or no parent in this load' : ''}. Fix them on screen (press a row number, or Check against Oracle), or choose to write only the ${total - parts.reduce((n, p) => n + p.skipRows.size, 0) - leftOut} valid records (the others are listed in the reconciliation as not loaded)`, 409), { code: 'HAS_ERRORS' });
    if (leftOut && b.confirm !== true) throw bad(`confirm that ${leftOut} records with errors are left out of the HDL file`, 400);
    if (round && b.all_rows !== true ? !parts.some(p => p.keep.length) : !parts[0].keep.length) throw bad(`no ${parts[0].c.name} record is valid, so there is nothing to write`, 409);
    // One .dat per file name; components that share a file follow each other, parents first.
    const files = new Map();
    // Redwood self-paced learning (D-104) goes by REST: the file holds the exact requests the Oracle component sends, one per item.
    const rest = isRestObject(parts[0].t.object_name);
    // Content is sent as the pod's own self-paced items carry it (provider numbers per content type), looked up read-only now
    // so the approved file is exactly what is sent.
    const providers = rest && ctx?.oracle && await connected(ctx) ? (await ctx.oracle.call('learning_content_providers', {}).catch(() => null))?.providers ?? {} : {};
    if (rest) { if (parts[0].keep.length) files.set(SELF_PACED.json, { object: SELF_PACED.object, text: `${JSON.stringify(selfPacedRequests(parts[0].keep, providers), null, 2)}\n`, items: parts[0].keep.length }); }
    // The source system owner of this migration's keys, for child lines that name their parent by source key (D-106).
    const owner = parts.flatMap(p => [...p.keep, ...(p.loadedRecs || [])]).map(r => String(r.SourceSystemOwner ?? '').trim()).find(Boolean) || null;
    if (!rest) for (const p of parts) if (p.keep.length) { if (!files.has(p.t.dat_file)) files.set(p.t.dat_file, { object: p.t.object_name, text: '' }); files.get(p.t.dat_file).text += buildDat(p.t, p.keep, { owner }); }
    const dir = `work/${runId}/hdl`, absDir = box().resolve(dir, { mustExist: false });
    mkdirSync(absDir, { recursive: true });
    const moved = archiveHdlDir(absDir, dir); // the earlier version is kept under hdl/versions/, so it can still be downloaded
    const z = zip([...files].map(([name, f]) => ({ name, data: f.text }))), zipName = `DataWiz_${runId.slice(0, 8)}.zip`;
    for (const [name, f] of files) writeFileSync(join(absDir, name), f.text, 'utf8');
    writeFileSync(join(absDir, zipName), z);
    const lineCount = s => (s.startsWith('{') ? JSON.parse(s).items.length : s.split('\n').filter(Boolean).length);
    const comps = parts.map(p => ({ id: p.c.id, name: p.c.name, object: p.t.object_name, dat_file: p.t.dat_file, operation: p.t.operation || 'MERGE', records: p.records.length, written: p.keep.length, removed: p.skipRows.size,
      left_out: p.errRows.size + p.parentMissing.size, no_parent: p.parentMissing.size, note: p.note }));
    const summary = { ...(rest ? { rest: { resource: SELF_PACED.resource, items: parts[0].keep.length } } : {}), ...(learningLoad ? { learning_load: learningLoad, held_for_load2: held.map(p => ({ name: p.c.name, records: p.records.length })) } : {}), ...(round && b.all_rows !== true && !round.learning_load ? { fix_round: round.round, only_refused: true } : {}), ...(check ? { oracle_check: { missing: check.groups.length, choice: b.oracle_missing ?? null, checked: check.checked } } : {}), records: total, written: comps.reduce((n, c) => n + c.written, 0), left_out: leftOut, removed: comps.reduce((n, c) => n + c.removed, 0), valid_only: !!leftOut, dat_file: parts[0].t.dat_file,
      lines: [...files.values()].reduce((n, f) => n + lineCount(f.text), 0), files: [...files].map(([name, f]) => ({ name, lines: lineCount(f.text) })), components: comps,
      zip: { path: `${dir}/${zipName}`, sha256: sha(z), bytes: z.length } };
    const result = { left_out: [...parts[0].errRows], components: Object.fromEntries(parts.map(p => [p.c.key || 'main', { errors: [...p.errRows], removed: [...p.skipRows], no_parent: Object.fromEntries(p.parentMissing) }])) };
    return T(async tx => {
      await repointHdlRows(tx, runId, moved);
      await tx.query('update dw.hdl_file set superseded_at = now() where run_id = $1 and superseded_at is null', [runId]);
      for (const [name, f] of files) await tx.query('insert into dw.hdl_file (tenant_id, run_id, object_name, file_name, line_count, sha256, storage_path) values ($1,$2,$3,$4,$5,$6,$7)', [tx.tenantId, runId, f.object, name, lineCount(f.text), sha(f.text), `${dir}/${name}`]);
      await tx.query("insert into dw.hdl_file (tenant_id, run_id, object_name, file_name, line_count, sha256, storage_path) values ($1,$2,'(zip)',$3,$4,$5,$6)", [tx.tenantId, runId, zipName, summary.lines, sha(z), `${dir}/${zipName}`]);
      await putStep(tx, runId, 'hdl', summary, result);
      // The run now waits at the existing submit gate: an approver approves this exact zip, then Load to Oracle sends it.
      const detail = { zip: summary.zip, results: Object.fromEntries(comps.map(c => [c.object, { records: c.records, written: c.written, rejected: c.left_out }])), notes: comps.map(c => c.note).filter(Boolean), configured: true };
      await tx.query("update dw.run_stage_state set status = 'done', finished_at = now() where run_id = $1 and stage = 'map'", [runId]);
      await tx.query("update dw.run_stage_state set status = 'waiting_approval', started_at = coalesce(started_at, now()), detail = $2::jsonb where run_id = $1 and stage = 'transform'", [runId, JSON.stringify(detail)]);
      await tx.query("update dw.migration_run set current_stage = 'transform', status = 'waiting_approval', updated_at = now() where id = $1", [runId]);
      await audit(tx, who, 'hdl.written', runId, { configured: true, files: [...[...files].map(([name, f]) => ({ file: name, sha256: sha(f.text) })), { file: zipName, sha256: sha(z) }], left_out: leftOut });
      return summary;
    });
  }

  // ---------------------------------------------------------------- Check against Oracle, quick fixes, load fix rounds (D-096)
  // A list of values is asked for by its type, all its codes at once; other kinds by one value or a page of the list.
  // A list of values with no REST answer is read from Oracle's own HCM_LOOKUPS table through the project's BI Publisher
  // query runner, when one is set in Settings (read only, the same route as the BIP reconciliation).
  const lookupVia = ctx => async (kind, value, offset = 0) => {
    const r = await ctx.oracle.call('lookup_reference', { kind, ...(kind === 'lookup' ? { value: String(value), limit: 200, offset } : value != null ? { value: String(value), limit: 5 } : { limit: 200, offset }) });
    if (kind !== 'lookup' || offset || (!r?.unavailable && r?.items?.length)) return r;
    const path = (await store.getSettings(user.tenant_id).catch(() => ({}))).bip_report_path;
    if (!path || !/^[A-Z0-9_]{1,60}$/i.test(String(value))) return { ...r, unavailable: true, message: `${r?.message || 'no answer'}; no BI Publisher query runner is set in Settings` };
    try {
      const q = await ctx.oracle.call('run_bip_query', { report_path: path, sql: `SELECT LOOKUP_CODE, MEANING, ENABLED_FLAG FROM HCM_LOOKUPS WHERE LOOKUP_TYPE = '${String(value).toUpperCase()}' ORDER BY LOOKUP_CODE`, max_rows: 500 });
      const at = n => q.columns.findIndex(c => String(c).toUpperCase() === n);
      const items = q.rows.map(x => ({ LookupType: String(value).toUpperCase(), LookupCode: x[at('LOOKUP_CODE')], Meaning: x[at('MEANING')], EnabledFlag: x[at('ENABLED_FLAG')] })).filter(x => x.LookupCode);
      return items.length ? { kind, items, has_more: false, via: 'bip' } : { kind, items: [], unavailable: true, message: `Oracle has no ${value} codes` };
    } catch (e) { return { kind, items: [], unavailable: true, message: `the BI Publisher query runner did not answer (${String(e.message).slice(0, 120)})` }; }
  };
  /** The records of each checked component as they will be written (after the approved transformations). */
  async function partsOf(run, { need = 'prevalidate' } = {}) {
    const all = await allSteps(run.id), comps = (await componentsOf(run)).filter(c => all[sk('source', c.key)]), parts = [], round = all.round?.summary ?? null;
    for (const c of comps) {
      const st = stepsFor(all, c.key);
      if (!st[need === 'all' ? 'validate' : need] || !st.mapping?.summary?.approved_by) continue;
      const { t, records } = await mapped(c, st);
      const snap = await cfg.snapshot(t.id);
      const tr = transform(records, snap.trules, { xrefs: snap.xrefs, actions: snap.actions, pending: snap.pending, fields: t.fields });
      const m = st.mapping.summary.mappings;
      parts.push({ c, t, component: { id: c.id, key: c.key, name: c.name }, object: t.object_name, fields: t.fields, records: tr.records, st, snapDigest: snap.digest, round: round?.round ?? 0,
        column: f => m.find(x => x.field === f)?.source ?? null });
    }
    // In a fix round only the records not yet in Oracle are checked (the refused ones and all their children).
    if (round && need !== 'all') { const w = widenRound(parts, round.rows); for (const p of parts) { const only = w.get(p.component.key || 'main'); p.records = p.records.filter(r => only.has(r.__row)); } }
    return parts;
  }
  const basisOf = parts => digestOf(parts.map(p => [p.component.key, p.st.source.summary.sha256, p.st.mapping.summary.digest, p.snapDigest, p.round]));
  async function connected(ctx) {
    if (process.env.DATAWIZ_CHECK_ON_POD === 'off' || !ctx?.oracle) return false;
    const c = await ctx.oracle.call('connection_info', {}).catch(() => null);
    return !!(c?.configured || c?.pod_url);
  }
  // Values already corrected away in this migration (the Was of Changes made in DataWiz) are never offered again for that
  // column: they were flagged, by the check or by Oracle, so offering them again only sends the person round in circles (D-106).
  async function dropTried(runId, groups) {
    const tried = new Map();
    for (const b of (await stepResult(runId, 'fixes')) ?? []) for (const i of b.undo || b.undone ? [] : b.items ?? []) { if (!i.field || i.from == null) continue; if (!tried.has(i.field)) tried.set(i.field, new Set()); tried.get(i.field).add(up(i.from)); }
    // And what Oracle refused in this very load, for the same column: never offered as the way out of another refusal.
    for (const g of groups ?? []) if (g.field && g.value && String(g.id ?? '').startsWith('load:')) { if (!tried.has(g.field)) tried.set(g.field, new Set()); tried.get(g.field).add(up(g.value)); }
    for (const g of groups ?? []) {
      const t = tried.get(g.field); if (!t || !g.options) continue;
      const before = g.options.length; g.options = g.options.filter(o => !t.has(up(o.value)));
      if (g.options.length < before) { g.tried_left_out = before - g.options.length; if (g.option_count) g.option_count -= g.tried_left_out; }
      if (g.suggestion && t.has(up(g.suggestion))) g.suggestion = null;
    }
    return groups;
  }
  async function runCheck(run, ctx, parts) {
    const r = await checkParts(parts, lookupVia(ctx));
    // A value Oracle already refused in a load of this migration, still in the rows: flagged now, not after the next load (D-107).
    const refused = (await stepResult(run.id, 'refused')) ?? [];
    for (const x of refused) {
      const p = parts.find(q => (q.component.key ?? null) === (x.component_key ?? null)); if (!p) continue;
      const bare = x.status === 'needs_contract' ? withoutContract(parts, x.value) : null, rows = p.records.filter(rec => up(rec[x.field]) === up(x.value) && (!bare || bare.has(rec.__row))).map(rec => rec.__row); if (!rows.length) continue;
      if (r.groups.some(g => g.field === x.field && up(g.value) === up(x.value) && (g.component_key ?? null) === (x.component_key ?? null))) continue;
      r.groups.push({ id: `${p.component.key || 'main'}:${x.field}:${up(x.value)}:refused`, component: p.component.id, component_key: p.component.key, component_name: p.component.name, field: x.field, column: p.column(x.field),
        kind: x.kind, kind_label: x.kind_label, value: x.value, rows, count: rows.length, set: x.set, status: 'refused_before', options: x.options ?? [], option_count: x.option_count, suggestion: null, can_load_first: false, load_object: null, how_to_add: null,
        message: `Oracle refused "${x.value}" for ${x.kind_label || x.field}${x.load ? ` in load ${x.load}` : ''} of this migration: ${x.message} ${x.explain && x.explain !== x.message ? x.explain : ''} ${x.status === 'needs_contract' ? 'Fill the Contract sheet for these people and upload the workbook again, or pick another employer.' : 'Sending it again would be refused again: pick another value.'}`.replace(/\s+/g, ' ').trim() });
    }
    r.summary.missing = r.groups.length; r.summary.rows = new Set(r.groups.flatMap(g => g.rows.map(x => `${g.component_key}:${x}`))).size;
    await dropTried(run.id, r.groups);
    const out = { ...r, connected: true, basis: basisOf(parts), at: new Date().toISOString() };
    await T(async tx => {
      await putStep(tx, run.id, 'oracle', { ...r.summary, unavailable: r.unavailable, basis: out.basis, at: out.at }, out);
      await audit(tx, who, 'configured.oracle_checked', run.id, { values: r.summary.values_checked, missing: r.summary.missing, kinds_unavailable: r.unavailable.map(u => u.kind) });
    });
    return out;
  }
  /** The latest check, run again when the files, mapping or configuration changed since. null when no instance is connected. */
  async function currentCheck(run, ctx) {
    if (!(await connected(ctx))) return null;
    const parts = await partsOf(run, { need: 'validate' });
    if (!parts.length) return null;
    const saved = (await allSteps(run.id)).oracle;
    if (saved?.summary?.basis === basisOf(parts)) return stepResult(run.id, 'oracle');
    return runCheck(run, ctx, parts);
  }
  /** Check against Oracle on request (read only): what is missing, where, and what Oracle has instead. */
  async function oracleCheck(runId, ctx) {
    allow(user, 'work');
    const run = await runOf(runId);
    if (!(await connected(ctx))) return { connected: false, groups: [], unavailable: [], summary: { values_checked: 0, missing: 0, rows: 0 },
      message: 'No Oracle instance is connected to this project, so values cannot be checked against it. An admin saves and tests the connection in Settings; until then DataWiz checks the Oracle values imported in Set up.' };
    const parts = await partsOf(run);
    if (!parts.length) throw bad('approve the column mapping and run the pre-validation first', 409);
    return runCheck(run, ctx, parts);
  }
  /**
   * Quick fixes: a value replaced in every row that has it (or in the rows named), for one or more fields at once. The
   * upload is never changed: the corrected table is the component's next version, checked again as far as before.
   * fixes: [{ component, field, to, from?, rows? }].
   */
  async function applyFixes(runId, b) {
    allow(user, 'work');
    const run = await runOf(runId); editable(run);
    const fixes = (Array.isArray(b.fixes) ? b.fixes : []).slice(0, 200).map(f => ({ component: f.component || null, field: String(f.field ?? ''), to: String(f.to ?? '').trim(), clear: f.clear === true,
      from: f.from != null ? String(f.from).trim() : null, was: f.was ? String(f.was).trim().slice(0, 400) : null, rows: Array.isArray(f.rows) ? f.rows.map(Number).filter(Number.isInteger).slice(0, 100000) : null }));
    if (!fixes.length) throw bad('choose at least one fix');
    for (const f of fixes) { if (!f.to && !f.clear) throw bad(`choose the value for ${f.field}`); if (f.to.length > 240) throw bad(`the value for ${f.field} is too long`, 413); if (f.from == null && !f.rows?.length) throw bad(`say which rows of ${f.field} to change`); }
    const byComp = new Map(); for (const f of fixes) { const k = f.component || run.cfg_template_id; if (!byComp.has(k)) byComp.set(k, []); byComp.get(k).push(f); }
    const done = [], skipped = [];
    // Parts that come from a client workbook are fixed on their sheets, all together, so every sheet stays in step.
    const wb = [];
    for (const [cid, list] of [...byComp]) {
      const c = await componentOf(run, cid), st = await steps(runId, c.key);
      if (st.source?.summary.client) { wb.push({ c, fixes: list }); byComp.delete(cid); }
    }
    if (wb.length) { const x = await CF.bulk(run, wb); done.push(...x.changed); skipped.push(...x.skipped); }
    for (const [cid, list] of byComp) {
      const c = await componentOf(run, cid), st = await steps(runId, c.key);
      if (!st.source) throw bad(`${c.name}: upload its file first`, 409);
      if (!st.mapping?.summary) throw bad(`${c.name}: set the column mapping first`, 409);
      const src = await source(st), t = await cfg.getTemplate(c.id), snap = await cfg.snapshot(t.id);
      const records = transform(mapRecords(src, st.mapping.summary.mappings), snap.trules, { xrefs: snap.xrefs, actions: snap.actions, pending: snap.pending, fields: t.fields }).records;
      const rows = src.rows.map(r => r.map(v => (v == null ? '' : String(v))));
      let n = 0;
      for (const f of list) {
        const col = st.mapping.summary.mappings.find(m => m.field === f.field)?.source;
        if (!col) { skipped.push({ component: c.name, field: f.field, reason: `${f.field} is not taken from a column of ${c.name}'s file (a default, fixed value or rule fills it); change it in Set up` }); continue; }
        const i = src.columns.indexOf(col);
        const want = f.rows ? new Set(f.rows) : new Set(records.filter(r => String(r[f.field] ?? '').trim().toUpperCase() === f.from.toUpperCase()).map(r => r.__row));
        let k = 0;
        for (const row of want) { const at = row - 2; if (at < 0 || at >= rows.length) continue; if (rows[at][i] !== f.to) { rows[at][i] = f.to; k++; } }
        done.push({ component: c.name, field: f.field, column: col, rows: k, from: f.from ?? f.was ?? null, to: f.to }); n += k;
      }
      if (!n) continue;
      const path = writeVersion(runId, c, st, src.columns, rows);
      const out = await setSource(runId, { component: c.id === run.cfg_template_id ? null : c.id, path });
      // Field names and counts only: the values are client data and stay out of the audit trail.
      await T(tx => audit(tx, who, 'configured.values_replaced', runId, { component: c.name, fields: list.map(f => f.field), rows: n, version: out.version, reason: b.reason ? String(b.reason).slice(0, 60) : 'quick fix' }));
      if (out.mapping_kept && st.prevalidate) { await prevalidate(runId, { component: c.key ? c.id : null }); if (st.transform) await applyTransformations(runId, { component: c.key ? c.id : null }); }
    }
    if (!done.some(d => d.rows)) throw bad(skipped.length ? `nothing was changed: ${skipped[0].reason}` : 'nothing was changed: no row has that value any more', 409);
    // The change log shown on screen (values encrypted like the files; the summary holds counts only).
    const log = (await stepResult(runId, 'fixes')) ?? [];
    const at = new Date().toISOString();
    if (b.undo_of) for (const x of log) if (x.at === b.undo_of) x.undone = true;
    log.push({ at, by: user.display_name, ...(b.undo_of ? { undo: true } : {}), items: done.filter(d => d.rows).map(d => ({ part: d.component, sheet: d.sheet ?? null, column: d.column, field: d.field, from: d.from, to: d.to, rows: d.rows })) });
    await T(tx => putStep(tx, runId, 'fixes', { batches: log.length, changes: log.reduce((n, x) => n + x.items.length, 0) }, log.slice(-200)));
    return { changed: done, skipped, rows: done.reduce((n, d) => n + d.rows, 0), at };
  }
  /**
   * The HDL file as it will go to Oracle, readable on screen: one table per business object section (METADATA line =
   * columns, MERGE/DELETE lines = rows), the first `lines` rows of each. Values changed in DataWiz are marked.
   */
  async function hdlView(runId, q) {
    await runOf(runId);
    const h = (await allSteps(runId)).hdl?.summary; if (!h) throw bad('generate the HDL file first', 409);
    const n = Math.min(1000, Math.max(5, +q.get('lines') || 20)), dir = h.zip.path.replace(/\/[^/]*$/, '');
    const fixed = new Map(); for (const b of (await stepResult(runId, 'fixes')) ?? []) for (const i of b.items) { if (!fixed.has(i.field)) fixed.set(i.field, new Set()); fixed.get(i.field).add(String(i.to)); }
    const split = l => l.split(/(?<!\\)\|/);
    const files = [];
    for (const f of h.files || [{ name: h.dat_file }]) {
      let text; try { text = readFileSync(box().resolve(`${dir}/${f.name}`), 'utf8'); } catch { throw bad(`${f.name} is no longer in the project's files; generate the HDL again`, 404); }
      if (/\.json$/i.test(f.name)) { // REST requests (D-104): one row per item, the attributes it sends
        const j = JSON.parse(text), flat = it => ({ ...Object.fromEntries(Object.entries(it.body).filter(([, v]) => typeof v !== 'object')), ...(it.body.content?.[0] ? Object.fromEntries(Object.entries(it.body.content[0]).map(([k, v]) => [`content.${k}`, v])) : {}),
          ...(it.audience ? { audience: it.audience.sourceTypeId ? `user group ${it.audience.sourceTypeId}` : `person ${it.audience.person_number}` } : {}) });
        const rows = j.items.map(flat), columns = [...new Set(rows.flatMap(r => Object.keys(r)))];
        files.push({ name: f.name, sections: [{ object: j.resource, columns, rows: rows.slice(0, n).map(r => ['POST', ...columns.map(c => (r[c] == null ? '' : String(r[c])))]), total: rows.length, changed: [] }] });
        continue;
      }
      const sections = []; let cur = null;
      for (const line of text.split(/\r?\n/)) {
        if (!line.trim() || line.startsWith('COMMENT')) continue;
        const v = split(line);
        if (v[0] === 'METADATA') { cur = { object: v[1], columns: v.slice(2), rows: [], total: 0, changed: [] }; sections.push(cur); continue; }
        if (!cur || v[1] !== cur.object) continue;
        cur.total++;
        if (cur.rows.length < n) {
          const vals = v.slice(2); cur.rows.push([v[0], ...vals]);
          vals.forEach((x, i) => { const col = cur.columns[i]; if (x && fixed.get(col)?.has(x)) cur.changed.push(`${cur.rows.length - 1}|${i}`); });
        }
      }
      files.push({ name: f.name, sections });
    }
    return { files, lines: n, zip_sha256: h.zip.sha256, written: h.written, fix_round: h.fix_round ?? null, learning_load: h.learning_load ?? null, generated_at: (await allSteps(runId)).hdl.done_at };
  }
  /** Every quick fix made on screen in this migration, newest first: what was changed, from what, to what, in how many rows. */
  /** Every load of this migration to Oracle, oldest first (D-105): when, which HDL file, and Oracle's counts. */
  async function loads(runId) { allow(user, 'work'); await runOf(runId); return loadRows(runId); }
  const LOAD_ENDED = ['completed', 'completed_with_errors', 'failed', 'stopped'];
  /** Every load of the migration for its page: how it ended and Oracle's own counts (D-122). */
  async function loadResults(runId) {
    const ls = await loadRows(runId); if (!ls.length) return [];
    const v = new Map((await T(async tx => (await tx.query("select sha256 from dw.hdl_file where run_id = $1 and object_name = '(zip)' order by created_at", [runId])).rows)).map((h, i) => [h.sha256, i + 1]));
    return ls.map(l => ({ load: l.load, id: l.id, status: l.status, finished: LOAD_ENDED.includes(l.status), submitted_at: l.submitted_at, finished_at: l.finished_at, objects: l.objects, total: l.total, loaded: l.loaded, failed: l.failed, hdl_version: v.get(l.zip_sha256) ?? null }));
  }
  async function loadRows(runId) {
    return T(async tx => (await tx.query(`select s.id, s.status, s.request_id, s.zip_sha256, s.submitted_at, s.finished_at, s.transport,
        coalesce((select sum(total) from dw.bo_status b where b.submission_id = s.id), 0)::int total, coalesce((select sum(loaded) from dw.bo_status b where b.submission_id = s.id), 0)::int loaded,
        coalesce((select sum(failed) from dw.bo_status b where b.submission_id = s.id), 0)::int failed,
        (select string_agg(distinct b.object_name, ', ') from dw.bo_status b where b.submission_id = s.id) objects
      from dw.data_set_submission s where s.run_id = $1 order by s.submitted_at, s.id`, [runId])).rows.map((x, i) => ({ load: i + 1, ...x })));
  }
  async function fixLog(runId) {
    await runOf(runId);
    return { batches: ((await stepResult(runId, 'fixes')) ?? []).reverse() };
  }

  /** After a load: the records Oracle refused, explained, with a fix to approve for each group (looked up read-only in Oracle). */
  async function failuresOf(run, ctx, submission = null) {
    const out = [];
    for (let offset = 0; offset < 20000; offset += 500) {
      const r = await ctx.oracle.call('get_results', { run_id: run.id, ...(submission ? { submission_id: submission } : {}), status: 'failed', limit: 500, offset });
      for (const x of r.records || []) out.push(x);
      if ((r.records || []).length < 500) break;
    }
    return out;
  }
  async function loadFixes(runId, ctx, { submission = null } = {}) {
    allow(user, 'work');
    const run = await runOf(runId);
    if (!submission && !['results', 'closed'].includes(run.current_stage)) throw bad('load fixes are shown once Oracle has finished loading this migration', 409);
    const refused = await failuresOf(run, ctx, submission);
    if (!refused.length) return { failed: 0, groups: [], guidance: [], unmatched: [], not_found: [] };
    const parts = await partsOf(run, { need: 'all' });
    // Oracle names a refused record by its source system ID or by its key: find the row it came from.
    const index = new Map();
    for (const p of parts) {
      const keys = p.fields.filter(f => f.key).map(f => f.field_name);
      const first = p.fields.find(f => f.field_name)?.field_name; // lines written with user keys are named by their first value
      for (const r of p.records) for (const k of [r.SourceSystemId, ...keys.map(f => r[f]), keys.length > 1 ? keys.map(f => r[f]).join('|') : null, first ? r[first] : null]) {
        const v = String(k ?? '').trim().toUpperCase(); if (!v) continue;
        const ik = `${p.object}\u0001${v}`; if (!index.has(ik)) index.set(ik, { part: p, record: r });
      }
    }
    const failures = [], notFound = [], tops = {}; // tops: the rows Oracle itself named
    for (const x of refused) {
      const hit = index.get(`${x.object}\u0001${String(x.key ?? '').replace(/ \(line \d+\)$/, '').trim().toUpperCase()}`);
      if (!hit) { notFound.push({ object: x.object, key: x.key, message: x.message }); continue; }
      (tops[hit.part.component.key || 'main'] ||= new Set()).add(hit.record.__row);
      for (const m of String(x.message ?? '').split(' | ').filter(Boolean)) {
        // Oracle names the refused record by its top (the Worker) while the attribute is on one of its parts (the
        // assignment): find that part's row among the record's children, so the fix lands where the value is.
        const attr = classify(m)?.attribute;
        if (attr && !fieldFor(hit.part.fields, attr)) {
          const tree = widenRound(parts, { [hit.part.component.key || 'main']: [hit.record.__row] });
          const has = p => p !== hit.part && fieldFor(p.fields, attr) && p.records.some(r => tree.get(p.component.key || 'main')?.has(r.__row));
          // The part whose own column holds the value first: DataWiz fills the others from it (D-120).
          const sub = parts.find(p => has(p) && !/\(filled by DataWiz\)$/.test(p.column(fieldFor(p.fields, attr)) ?? '(filled by DataWiz)')) ?? parts.find(has);
          if (sub) { for (const r of sub.records.filter(r => tree.get(sub.component.key || 'main').has(r.__row))) failures.push({ part: sub, record: r, message: m, siblings: sub.records.filter(x => x.SourceSystemId && x.SourceSystemId === r.SourceSystemId) }); continue; }
        }
        failures.push({ part: hit.part, record: hit.record, message: m, siblings: hit.record.SourceSystemId ? hit.part.records.filter(x => x.SourceSystemId === hit.record.SourceSystemId) : [] });
      }
    }
    const r = await explainFailures(failures, lookupVia(ctx), await cfg.oracleValueSets());
    // Oracle stops at a record's first error: another refused record with the same employer would only fail on it next time (D-120).
    for (const g of r.groups) if (g.status === 'not_ready' || g.status === 'needs_contract') {
      const p = parts.find(x => (x.component.key || null) === (g.component_key || null));
      const tree = widenRound(parts, Object.fromEntries(Object.entries(tops).map(([k, v]) => [k, [...v]]))).get(g.component_key || 'main');
      const bare = g.status === 'needs_contract' ? withoutContract(parts, g.value) : null;
      for (const x of p?.records ?? []) if (tree?.has(x.__row) && up(x[g.field]) === up(g.value) && !g.rows.includes(x.__row) && (!bare || bare.has(x.__row))) { g.rows.push(x.__row); g.count++; }
      g.rows.sort((a, b) => a - b);
    }
    await dropTried(runId, r.groups);
    // Keep what Oracle refused, value by value, so the check before the next load flags it if it is still there (D-107).
    try {
      const sub = submission ?? (await loads(runId)).at(-1)?.id, ld = (await loads(runId)).find(l => l.id === sub);
      const kept = (await stepResult(runId, 'refused')) ?? [], key = x => `${x.component_key ?? ''}|${x.field}|${up(x.value)}`, have = new Map(kept.map(x => [key(x), x]));
      for (const g of r.groups) if (g.field && g.value && !((have.get(key(g))?.load ?? 0) > (ld?.load ?? 0))) have.set(key(g), { component_key: g.component_key ?? null, field: g.field, value: g.value, message: g.message, explain: g.explain, status: g.status ?? null, load: ld?.load ?? null, at: ld?.submitted_at ?? null,
        options: (g.options ?? []).slice(0, 30), option_count: g.option_count ?? null, kind: g.kind, kind_label: g.kind_label, set: g.set ?? null });
      if (have.size !== kept.length || r.groups.length) await T(tx => putStep(tx, runId, 'refused', { values: have.size }, [...have.values()]));
    } catch { /* keeping them is a help, never a reason to fail */ }
    const rows = Object.fromEntries(Object.entries(tops).map(([k, v]) => [k, new Set(v)])); for (const f of failures) { const k = f.part.component.key || 'main'; (rows[k] ||= new Set()).add(f.record.__row); }
    return { failed: refused.length, ...r, not_found: notFound, refused_rows: Object.fromEntries(Object.entries(rows).map(([k, v]) => [k, [...v]])), round: ((await allSteps(runId)).round?.summary?.round ?? 0) + 1 };
  }
  /**
   * Oracle Learning load 2 (D-103): once Oracle has loaded the courses and offerings (load 1), the same migration builds a
   * second file with the sections and activities and their parent offerings again, as Oracle's CourseV3 guide asks.
   */
  async function startLearningLoad2(runId) {
    allow(user, 'work');
    const run = await runOf(runId);
    if (run.status === 'cancelled') throw bad('this migration was stopped', 409);
    if (!['results', 'closed'].includes(run.current_stage)) throw bad('load 2 starts once Oracle has finished loading the courses and offerings (load 1)', 409);
    const all = await allSteps(runId), h = all.hdl?.summary;
    if (h?.learning_load !== 1) throw bad('this migration has no Learning load 1 to follow (load 2 is for sections and activities of CourseV3)', 409);
    if (all.round) throw bad('a round is already open in this migration', 409);
    const parts = await prepare(run), offerings = parts.find(p => p.t.object_name === 'OfferingV3');
    if (!offerings || !parts.some(p => LEARNING_LOAD2.has(p.t.object_name) && p.records.length)) throw bad('this migration has no sections or activities to load', 409);
    // Offerings Oracle refused in load 1 cannot carry sections: they go too, and Oracle's answer for them shows in the results.
    const rows = { [offerings.c.key || 'main']: offerings.records.map(r => r.__row) };
    return T(async tx => {
      await putStep(tx, runId, 'round', { round: 1, rows, refused: 0, learning_load: 2, opened_at: new Date().toISOString(), opened_by: user.display_name }, null);
      await tx.query("delete from dw.cfg_run_step where run_id = $1 and step = any(array['hdl','oracle'])", [runId]);
      await tx.query('update dw.hdl_file set superseded_at = now() where run_id = $1 and superseded_at is null', [runId]);
      await tx.query("update dw.run_stage_state set status = 'pending', detail = '{}'::jsonb, started_at = null, finished_at = null where run_id = $1 and stage = any(array['transform','upload','results','closed'])", [runId]);
      await tx.query("update dw.run_stage_state set status = 'running', finished_at = null where run_id = $1 and stage = 'map'", [runId]);
      await tx.query("update dw.migration_run set current_stage = 'map', status = 'active', updated_at = now() where id = $1", [runId]);
      await audit(tx, who, 'configured.learning_load2_started', runId, { offerings: offerings.records.length });
      return { learning_load: 2, offerings: offerings.records.length };
    });
  }
  /**
   * Opens the same migration again for the records Oracle refused: fixes are made on screen, a new HDL file carries only
   * those records, and it goes through the same submit approval before Load to Oracle. Earlier loads stay in the history.
   */
  async function reopenForFixes(runId, ctx) {
    allow(user, 'work');
    const run = await runOf(runId);
    if (run.status === 'cancelled') throw bad('this migration was stopped', 409);
    if (!['results', 'closed'].includes(run.current_stage)) throw bad('a migration is opened for fixes once Oracle has finished loading it', 409);
    const lf = await loadFixes(runId, ctx);
    // The round also carries the rows left out of the last file (errors, values not in Oracle, no parent): nothing is lost.
    const last = await stepResult(runId, 'hdl'), rows = Object.fromEntries(Object.entries(lf.refused_rows ?? {}).map(([k, v]) => [k, new Set(v)]));
    for (const [k, x] of Object.entries(last?.components ?? {})) for (const r of [...(x.errors ?? []), ...Object.keys(x.no_parent ?? {}).map(Number)]) (rows[k] ||= new Set()).add(r);
    lf.refused_rows = Object.fromEntries(Object.entries(rows).map(([k, v]) => [k, [...v].sort((a, b) => a - b)]));
    const refusedCount = Object.values(lf.refused_rows).reduce((n, r) => n + r.length, 0);
    const total = refusedCount;
    if (!total) { const u = await unexplained(run, ctx, null, lf.failed ?? 0); if (u.count) throw bad(`Oracle refused ${u.count} record${u.count === 1 ? '' : 's'} in this load (${u.objects.join(', ')}) without saying which, so DataWiz can't tell which rows to send again. The error report for this load lists what Oracle said; check the load in Oracle (Data Exchange > Import and Load Data).`, 409); }
    if (!total) throw bad(lf.failed ? 'DataWiz could not tie the refused records to rows of this migration\'s files; see the load results' : 'Oracle refused no record, so there is nothing to fix', 409);
    return T(async tx => {
      await putStep(tx, runId, 'round', { round: lf.round, rows: lf.refused_rows, refused: total, opened_at: new Date().toISOString(), opened_by: user.display_name }, null);
      await tx.query("delete from dw.cfg_run_step where run_id = $1 and step = any(array['hdl','oracle'])", [runId]);
      await tx.query('update dw.hdl_file set superseded_at = now() where run_id = $1 and superseded_at is null', [runId]);
      await tx.query("update dw.run_stage_state set status = 'pending', detail = '{}'::jsonb, started_at = null, finished_at = null where run_id = $1 and stage = any(array['transform','upload','results','closed'])", [runId]);
      await tx.query("update dw.run_stage_state set status = 'running', finished_at = null where run_id = $1 and stage = 'map'", [runId]);
      await tx.query("update dw.migration_run set current_stage = 'map', status = 'active', updated_at = now() where id = $1", [runId]);
      await audit(tx, who, 'configured.reopened_for_fixes', runId, { round: lf.round, refused: total });
      return { round: lf.round, refused: total };
    });
  }
  /** Ends a fix round without loading: the migration goes back to working on every row of its files. */
  async function cancelRound(runId) {
    allow(user, 'work');
    const run = await runOf(runId); editable(run);
    const r = (await allSteps(runId)).round?.summary; if (!r) throw bad('this migration has no fix round open', 409);
    return T(async tx => {
      await tx.query("delete from dw.cfg_run_step where run_id = $1 and step = any(array['round','hdl','oracle'])", [runId]);
      await tx.query('update dw.hdl_file set superseded_at = now() where run_id = $1 and superseded_at is null', [runId]);
      await audit(tx, who, 'configured.fix_round_cancelled', runId, { round: r.round });
      return { cancelled: r.round };
    });
  }
  /**
   * The value is really new: a starter file for a migration that loads it first (locations, jobs, grades, departments,
   * positions), with the new codes filled in. Needs a project template for that object. Nothing is loaded by this.
   */
  async function createFirst(runId, b) {
    allow(user, 'work');
    const run = await runOf(runId);
    const OBJ = { location: 'Location', job: 'Job', grade: 'Grade', department: 'Organization', position: 'Position' };
    const object = OBJ[b.kind];
    if (!object) throw bad(`${KIND_LABEL[b.kind] ?? 'this value'} cannot be loaded with HDL: create it in Oracle's setup screens, then check again`, 409);
    const values = [...new Set((Array.isArray(b.values) ? b.values : []).map(v => String(v ?? '').trim()).filter(Boolean))].slice(0, 500);
    if (!values.length) throw bad('name the new values');
    const all = (await cfg.listTemplates()).templates;
    const tpl = all.find(t => t.object_name === object && t.depth === 0) || all.find(t => t.object_name === object || (object === 'Organization' && t.object_name === 'Department'));
    if (!tpl) throw bad(`this project has no ${object} template yet. Add one in Set up > Templates (from the library), then try again`, 409);
    const t = await cfg.getTemplate(tpl.id);
    const KEY = { location: /^LocationCode$/, job: /^JobCode$/, grade: /^GradeCode$/, department: /^(Name|DepartmentName|OrganizationName)$/, position: /^PositionCode$/ }[b.kind];
    const NAME = { location: /^LocationName$/, job: /^Name$/, grade: /^GradeName$/, position: /^Name$/ }[b.kind];
    const cols = t.fields.filter(f => f.input_type !== 'fixed'), keyF = cols.find(f => KEY.test(f.field_name)), nameF = NAME && cols.find(f => NAME.test(f.field_name));
    if (!keyF) throw bad(`the ${t.name} template has no ${KEY.source.replace(/[\^$()]/g, '').split('|')[0]} field`, 409);
    const header = cols.map(f => f.column_name || f.field_name);
    const rows = values.map(v => cols.map(f => (f === keyF || f === nameF ? v : '')));
    const path = `new values/${refOf(run)} new ${object.toLowerCase()}s ${Date.now().toString(36)}.csv`;
    mkdirSync(box().resolve('new values', { mustExist: false }), { recursive: true });
    writeFileSync(box().resolve(path, { mustExist: false }), toCsvText(header, rows), { flag: 'wx' });
    const started = await start({ template_id: t.id, path, name: `New ${object.toLowerCase()}s for ${refOf(run)}` });
    await T(tx => audit(tx, who, 'configured.create_first', runId, { object, values: values.length, migration: started.ref }));
    return { ...started, file: path, template: t.name, values: values.length,
      next: `Fill in the other columns of ${path} (or correct them on screen), load ${started.ref} first, then check ${refOf(run)} against Oracle again.` };
  }

  // ---------------------------------------------------------------- views
  function nextOf(st) { return !st.source ? 'upload' : !st.mapping ? 'mapping' : !st.mapping.summary.approved_by ? 'approve_mapping' : !st.prevalidate ? 'prevalidate' : !st.validate ? 'transform' : 'ready'; }
  async function view(runId, ctx) {
    const run = await runOf(runId), all = await allSteps(runId), comps = await componentsOf(run), t = await cfg.getTemplate(run.cfg_template_id);
    const s = (k, key = null) => { const r = all[sk(k, key)]; return r ? { ...r.summary, done_by: r.done_by, done_at: r.done_at } : null; };
    const gate = await T(async tx => (await tx.query("select decision, decided_by, artifact_sha256, created_at from dw.approval where run_id = $1 and gate = 'submit' order by created_at desc, id desc limit 1", [runId])).rows[0] ?? null);
    let loading = null;
    if (['upload', 'results', 'closed'].includes(run.current_stage) && ctx?.oracle) { try { loading = await ctx.oracle.call('get_status', { run_id: runId }); } catch (e) { loading = { error: e.message }; } }
    const conn = ctx?.oracle ? await ctx.oracle.call('connection_info', {}).catch(() => null) : null;
    const components = [];
    for (const c of comps) {
      const st = stepsFor(all, c.key), ct = c.key ? await cfg.getTemplate(c.id) : t;
      components.push({ ...c, operation: ct.operation, fields: ct.fields, attached: !!st.source, next: nextOf(st),
        steps: { source: s('source', c.key), mapping: s('mapping', c.key), prevalidate: s('prevalidate', c.key), transform: s('transform', c.key), validate: s('validate', c.key) } });
    }
    const attached = components.filter(c => c.attached), pending = attached.find(c => c.next !== 'ready');
    const hdl = s('hdl');
    const next = pending ? (pending.key ? 'components' : pending.next) : !hdl ? 'hdl'
      : run.current_stage === 'transform' ? (gate?.decision === 'approved' && gate.artifact_sha256 === hdl.zip.sha256 ? 'load' : 'approve_submit') : run.current_stage === 'closed' ? 'done' : 'loading';
    const main = components[0];
    return { loads: await loadResults(runId), run: { id: run.id, ref: refOf(run), name: run.name, stage: run.current_stage, status: run.status, created_at: run.created_at, created_by: run.created_by },
      template: { id: t.id, name: t.name, object_name: t.object_name, dat_file: t.dat_file, operation: t.operation, fields: t.fields },
      steps: { ...main.steps, hdl }, components, submit_gate: gate, next, loading, oracle_check: s('oracle'), fix_round: s('round'), fixes: s('fixes'), prereq: s('prereq'),
      learning: isRestObject(t.object_name) ? { rest: true, resource: SELF_PACED.resource, items: hdl?.rest?.items ?? null, loaded: ['results', 'closed'].includes(run.current_stage) } : isTwoLoad(t.object_name) ? { two_load: true, load: s('round')?.learning_load === 2 ? 2 : 1, held: hdl?.held_for_load2 ?? [], can_start_load2: hdl?.learning_load === 1 && !s('round') && ['results', 'closed'].includes(run.current_stage) && run.status !== 'cancelled' } : null,
      oracle: conn ? { configured: !!conn.pod_url || !!conn.configured, environment: conn.environment ?? null } : null,
      can: { work: ['consultant', 'approver', 'admin'].includes(user.role), approve: ['approver', 'admin'].includes(user.role) } };
  }
  /** The first rows of a component's file as sent, and (once mapped) as the template's fields: what DataWiz will process. */
  async function preview(runId, q) {
    const run = await runOf(runId), c = await componentOf(run, q.get('component')), st = await steps(runId, c.key);
    if (!st.source) throw bad('upload this component\'s file first', 409);
    const src = await source(st), n = Math.min(1000, Math.max(5, +q.get('rows') || 20));
    const out = { component: c.name, columns: src.columns, rows: src.rows.slice(0, n).map(r => r.map(v => (v == null ? '' : String(v)))), total: src.rows.length, file: st.source.summary.file, version: st.source.summary.version ?? 1 };
    if (st.mapping) { const recs = mapRecords(src, st.mapping.summary.mappings).slice(0, n); out.fields = st.mapping.summary.mappings.filter(m => m.source).map(m => m.field); out.mapped = recs.map(r => [r.__row, ...out.fields.map(f => r[f] ?? '')]);
      // After the transformations: the rows as they will be written, with what was changed. Shown only for the configuration that was applied.
      if (st.transform) { const snap = await cfg.snapshot(c.id); if (snap.digest === st.transform.summary.config_digest) {
        const F = snap.template.fields, tr = transform(recs, snap.trules, { xrefs: snap.xrefs, actions: snap.actions, pending: snap.pending, fields: F });
        out.result_fields = F.filter(f => f.input_type === 'fixed' || tr.records.some(r => r[f.field_name])).map(f => f.field_name); const fx = new Map(F.filter(f => f.input_type === 'fixed').map(f => [f.field_name, f.fixed_value]));
        out.result = tr.records.map(r => [r.__row, ...out.result_fields.map(f => fx.get(f) ?? r[f] ?? '')]); out.changed = [...new Set(tr.changes.map(x => `${x.row}|${x.field}`))]; } } }
    return out;
  }
  /** Paginated issues (pre-validation or validation), filterable; or the change log; or the missing cross references; or records. */
  async function details(runId, q) {
    const run = await runOf(runId), c = await componentOf(run, q.get('component'));
    const kind = q.get('kind') || 'validate', page = Math.max(1, +q.get('page') || 1), size = Math.min(500, Math.max(10, +q.get('size') || 50));
    if (kind === 'records') return { kind, ...(await records(run, c, q, page, size)) };
    const search = (q.get('search') || '').toLowerCase(), sev = q.get('severity'), field = q.get('field'), type = q.get('type');
    let rows;
    if (kind === 'changes' || kind === 'missing') { const r = await stepResult(runId, 'transform', c.key); rows = r ? r[kind] : []; }
    else { const r = await stepResult(runId, kind === 'pre' ? 'prevalidate' : 'validate', c.key); rows = r ? r.issues : []; }
    const filtered = rows.filter(x => (!sev || x.severity === sev) && (!field || x.field === field) && (!type || x.check === type) && (!search || JSON.stringify(x).toLowerCase().includes(search)));
    const fields = [...new Set(rows.map(x => x.field).filter(Boolean))].sort();
    const byMessage = {}; if (kind === 'validate' || kind === 'pre') for (const x of rows) { const k = `${x.field}: ${x.message}`; byMessage[k] = (byMessage[k] || 0) + 1; }
    return { kind, component: c.name, total: filtered.length, page, size, rows: filtered.slice((page - 1) * size, page * size), fields, types: [...new Set(rows.map(x => x.check).filter(Boolean))].sort(),
      groups: Object.entries(byMessage).sort((a, b) => b[1] - a[1]).slice(0, 30).map(([k, n]) => ({ issue: k, count: n })) };
  }
  /**
   * Every source row of a component with its original values (as sent), its status and its issues: Error (a blocking
   * error), Review (warnings only) or Valid. From the final validation when there is one, otherwise the pre-validation.
   */
  async function recordRows(run, c) {
    const st = await steps(run.id, c.key);
    if (!st.source || !st.mapping) return { rows: [], columns: [], stage: null };
    const stage = st.validate ? 'validate' : st.prevalidate ? 'prevalidate' : null;
    const res = stage ? await stepResult(run.id, stage, c.key) : null;
    const src = await source(st), t = await cfg.getTemplate(c.id), F = new Map(t.fields.map(f => [f.field_name, f]));
    const note = st.source.summary.client, cols = note ? src.columns : st.mapping.summary.mappings.filter(m => m.source).map(m => m.source), linkAt = note?.link ? src.columns.indexOf(note.link) : -1, idx = cols.map(h => src.columns.indexOf(h));
    const keyF = normalizeFields(t.fields).filter(f => f.key).map(f => f.field_name), keySrc = keyF.map(k => st.mapping.summary.mappings.find(m => m.field === k)?.source).filter(Boolean).map(h => src.columns.indexOf(h));
    const srcOf = new Map(st.mapping.summary.mappings.filter(m => m.source).map(m => [m.field, m.source]));
    const by = new Map(); for (const i of res?.issues ?? []) if (i.row != null) { if (!by.has(i.row)) by.set(i.row, []); by.get(i.row).push(i); }
    const rows = src.rows.map((r, k) => {
      const row = k + 2, iss = by.get(row) ?? [];
      const status = !stage ? 'Not checked' : iss.some(i => i.severity === 'error') ? 'Error' : iss.some(i => i.severity === 'skip') ? 'Removed' : iss.length ? 'Review' : 'Valid';
      return { row, key: String(r[linkAt] ?? '') || keySrc.map(i => String(r[i] ?? '')).filter(Boolean).join(' / ') || `row ${row}`, status, values: Object.fromEntries(cols.map((h, j) => [h, r[idx[j]] == null ? '' : String(r[idx[j]])])),
        issues: iss.map(i => ({ type: i.check, field: i.field, value: i.value, message: i.message, severity: i.severity, rule: i.rule, suggestion: i.suggestion ?? '', resolution: resolutionOf(i, F.get(i.field), srcOf.get(i.field)) })) };
    });
    return { rows, columns: cols, stage, component: c.name, global: (res?.issues ?? []).filter(i => i.row == null) };
  }
  const filterRecords = (rows, q) => {
    const status = q.get('status'), type = q.get('type'), field = q.get('field'), search = (q.get('search') || '').trim().toLowerCase();
    return rows.filter(r => (!status || r.status === status) && (!type || r.issues.some(i => i.type === type)) && (!field || r.issues.some(i => i.field === field))
      && (!search || r.key.toLowerCase().includes(search) || String(r.row) === search || Object.values(r.values).some(v => v.toLowerCase() === search)));
  };
  async function records(run, c, q, page, size) {
    const all = await recordRows(run, c), list = filterRecords(all.rows, q);
    const counts = { Valid: 0, Error: 0, Review: 0, Removed: 0, 'Not checked': 0 }; for (const r of all.rows) counts[r.status]++;
    return { component: c.name, stage: all.stage, columns: all.columns, counts, total: list.length, page, size, rows: list.slice((page - 1) * size, page * size),
      types: [...new Set(all.rows.flatMap(r => r.issues.map(i => i.type)))].sort(), global: all.global,
      fields: [...new Set(all.rows.flatMap(r => r.issues.map(i => i.field)).filter(Boolean))].sort() };
  }
  /** The record-level error report as CSV: one line per issue (a valid record has one line without an issue). */
  async function recordsCsv(runId, q) {
    allow(user, 'work');
    const run = await runOf(runId), c = await componentOf(run, q.get('component')), all = await recordRows(run, c), list = filterRecords(all.rows, q);
    const head = ['Business object', 'Source row', 'Record', 'Validation status', 'Error type', 'Field', 'Value', 'Error message', 'Suggested resolution', 'Applicable rule', ...all.columns.map(h => `Original: ${h}`)];
    const lines = [];
    for (const r of list) {
      const orig = all.columns.map(h => r.values[h]);
      if (!r.issues.length) lines.push([c.name, r.row, r.key, r.status, '', '', '', '', '', '', ...orig]);
      for (const i of r.issues) lines.push([c.name, r.row, r.key, r.status, i.type, i.field, i.value, i.message, i.resolution, i.rule, ...orig]);
    }
    await T(tx => audit(tx, who, 'configured.report_downloaded', runId, { kind: 'records.csv', component: c.name }));
    return { name: `${refOf(run)} ${c.name} validation results.csv`, text: toCsvText(head, lines) };
  }
  /** The transformed records as they will be written: the output to review before the HDL is generated. */
  async function outputCsv(runId, q) {
    allow(user, 'work');
    const run = await runOf(runId), c = await componentOf(run, q.get('component')), st = await steps(runId, c.key);
    if (!st.transform) throw bad('apply the transformations first', 409);
    const snap = await cfg.snapshot(c.id); if (snap.digest !== st.transform.summary.config_digest) throw bad('the configuration changed; apply the transformations again', 409);
    const F = snap.template.fields, tr = transform(mapRecords(await source(st), st.mapping.summary.mappings), snap.trules, { xrefs: snap.xrefs, actions: snap.actions, pending: snap.pending, fields: F });
    await T(tx => audit(tx, who, 'configured.report_downloaded', runId, { kind: 'output.csv', component: c.name }));
    return { name: `${refOf(run)} ${c.name} after transformation.csv`, text: toCsvText(['Source row', ...F.map(f => f.field_name)], tr.records.map(r => [r.__row, ...F.map(f => (f.input_type === 'fixed' ? f.fixed_value : r[f.field_name] ?? ''))])) };
  }
  /** Source to target: every source row (written, left out with its reasons) and, after the load, Oracle's result. */
  async function reconciliation(runId, ctx) {
    const run = await runOf(runId), all = await allSteps(runId);
    if (!all.source) throw bad('nothing to reconcile yet', 409);
    const hd = all.hdl ? await stepResult(runId, 'hdl') : null;
    let oracle = null;
    if (['results', 'closed'].includes(run.current_stage) && ctx?.oracle) { try { for (let offset = 0; offset < 100000; offset += 500) { const g = await ctx.oracle.call('get_results', { run_id: runId, status: 'failed', limit: 500, offset }); oracle = oracle ? { ...g, records: [...oracle.records, ...(g.records ?? [])] } : g; if ((g.records ?? []).length < 500) break; } } catch (e) { oracle = { error: e.message }; } }
    const failed = new Map((oracle?.records ?? []).filter(r => r.status === 'failed').map(r => [String(r.key), r.message]));
    const records = [];
    // Oracle takes or refuses a client's record as a whole: the parts of a refused person are refused with them.
    const comps = await componentsOf(run), asg = comps.find(c => c.object_name === 'Assignment'), asgSt = asg && stepsFor(all, asg.key), personOf = new Map();
    if (failed.size && asgSt?.source?.summary.client) { const s = await source(asgSt), p = s.columns.indexOf('Person Number'), n = s.columns.indexOf('Assignment Number'); if (p >= 0 && n >= 0) for (const r of s.rows) personOf.set(String(r[n]), String(r[p])); }
    for (const c of comps) {
      const st = stepsFor(all, c.key); if (!st.source || !st.mapping?.summary.approved_by) continue;
      const t = await cfg.getTemplate(c.id), key = normalizeFields(t.fields).filter(f => f.key).map(f => f.field_name);
      const v = await stepResult(runId, 'validate', c.key), part = hd?.components?.[c.key || 'main'] ?? (c.key ? null : { errors: hd?.left_out ?? [], no_parent: {} });
      const left = new Set([...(part?.errors ?? []), ...Object.keys(part?.no_parent ?? {}).map(Number)]);
      const removed = new Set(part?.removed ?? []);
      const reasons = new Map(); for (const i of v?.issues ?? []) if (i.severity === 'error' && i.row != null) { if (!reasons.has(i.row)) reasons.set(i.row, []); reasons.get(i.row).push(`${i.field}: ${i.message}`); }
      for (const [row, why] of Object.entries(part?.no_parent ?? {})) { if (!reasons.has(+row)) reasons.set(+row, []); reasons.get(+row).push(why); }
      const inHdl = !!st.hdl && (hd?.components ? !!hd.components[c.key || 'main'] : !c.key);
      const src = await source(st), linkAt = st.source.summary.client?.link ? src.columns.indexOf(st.source.summary.client.link) : -1;
      for (const r of mapRecords(src, st.mapping.summary.mappings)) {
        const link = linkAt < 0 ? '' : String(src.rows[r.__row - 2]?.[linkAt] ?? ''), k = link || key.map(f => r[f]).filter(Boolean).join(' / ') || `row ${r.__row}`;
        // A part refused on its own (one email) is named by its source key; the rest of the person is loaded.
        const fk = failed.has(String(r.SourceSystemId ?? '')) ? String(r.SourceSystemId) : failed.has(k) ? k : link && failed.has(personOf.get(link)) ? personOf.get(link) : [...failed.keys()].find(x => key.some(f => x === r[f]));
        const status = !inHdl ? 'Not written yet' : removed.has(r.__row) ? 'Duplicate not written' : left.has(r.__row) ? 'Left out (errors)' : oracle?.finished ? (fk ? 'Failed in Oracle' : 'Loaded') : 'In HDL file';
        records.push({ component: c.name, object: c.object_name, record: r, row: r.__row, key: k, status, reason: left.has(r.__row) ? (reasons.get(r.__row) || []).join('; ') : status === 'Failed in Oracle' ? failed.get(fk) ?? '' : '' });
      }
    }
    // Oracle can refuse a whole file without naming one record. Its counts then say what happened: nothing of that file is
    // in Oracle, so no row may be shown as loaded (D-122). Rows an earlier load of this migration loaded stay loaded.
    const sum = k => (oracle?.objects ?? []).reduce((n, o) => n + (o[k] || 0), 0), unnamed = oracle?.finished ? Math.max(0, sum('failed') - failed.size) : 0;
    if (oracle?.finished && ['failed', 'stopped'].includes(oracle.status) && !sum('loaded')) {
      const rd = all.round?.summary; let sent = null;
      if (rd?.rows) { const items = []; for (const c of comps) if (records.some(r => r.component === c.name)) items.push({ c, t: await cfg.getTemplate(c.id), records: records.filter(r => r.component === c.name).map(r => r.record) }); const w = widenRound(items, rd.rows); sent = new Map(items.map(p => [p.c.name, w.get(p.c.key || 'main')])); }
      for (const r of records) if (r.status === 'Loaded' && (!sent || sent.get(r.component)?.has(r.row))) { r.status = 'Failed in Oracle'; r.reason = oracle.status === 'stopped' ? 'The load was stopped before Oracle loaded this record' : 'Oracle loaded nothing from this file and did not name this record'; }
    }
    // During a fix round the latest load is an earlier one: what it loaded stays loaded, and what it refused is waiting (D-112).
    const round = all.round?.summary;
    if (round?.rows && !round.learning_load && !['results', 'closed'].includes(run.current_stage)) {
      const items = []; for (const c of comps) if (records.some(r => r.component === c.name)) items.push({ c, t: await cfg.getTemplate(c.id), records: records.filter(r => r.component === c.name).map(r => r.record) });
      const w = widenRound(items, round.rows), key = new Map(items.map(p => [p.c.name, w.get(p.c.key || 'main')]));
      for (const r of records) { if (!key.get(r.component)?.has(r.row)) { if (r.status !== 'Duplicate not written') { r.status = 'Loaded'; r.reason = ''; } } else if (r.status === 'Not written yet') { r.status = 'Failed in Oracle'; r.reason = r.reason || 'Refused in the last load; being corrected in a fix round'; } else if (r.status === 'In HDL file') r.again = true; } // refused before, waiting to be sent again
    }
    const count = s => records.filter(r => r.status === s).length;
    const main = stepsFor(all, null);
    const summary = { source_rows: records.length, mapped_fields: main.mapping?.summary.mappings.filter(m => m.source).length ?? 0, written: all.hdl?.summary.written ?? 0,
      left_out: count('Left out (errors)'), pending: count('In HDL file') + count('Not written yet'), duplicates: count('Duplicate not written'), loaded: count('Loaded'), failed_in_oracle: count('Failed in Oracle'), oracle: oracle?.objects ?? null, load_finished: !!oracle?.finished, unnamed };
    return { summary, records, missing: records.filter(r => !['Loaded', 'In HDL file', 'Duplicate not written'].includes(r.status)) };
  }
  /**
   * Proof from Oracle (D-107): every record of this migration that Oracle was sent, read back from the instance (read only)
   * and compared with what was sent. Kept as the 'proof' step, so the dashboard shows the last proof without asking again.
   */
  async function proof(runId, ctx) {
    allow(user, 'work');
    if (!ctx?.oracle || !(await connected(ctx))) throw bad('connect the Oracle instance in Set up to read the records back', 409);
    const ls = await loads(runId); if (!ls.some(l => l.finished_at)) throw bad('nothing has been loaded to Oracle in this migration yet', 409);
    const rec = await reconciliation(runId, ctx), sent = rec.records.filter(r => !['Not written yet', 'Left out (errors)', 'Duplicate not written'].includes(r.status));
    const checkable = sent.filter(r => PROOF_OBJECTS.includes(r.object)), other = sent.length - checkable.length;
    const p = await proveInOracle(checkable, lookupVia(ctx));
    const rows = p.rows.map(r => ({ component: r.component, object: r.object, row: r.row, key: r.key, status: r.status, state: r.state, oracle_id: r.oracle_id ?? '', from: r.from ?? '', to: r.to ?? '', active: r.status ?? '', note: r.note, checks: r.checks ?? [],
      source_id: String(r.record?.SourceSystemId ?? '').trim() }));
    const out = { at: p.at, summary: { ...p.summary, children_not_read: other, more: p.more }, rows };
    await T(async tx => { await putStep(tx, runId, 'proof', { ...out.summary, at: out.at }, out); await audit(tx, who, 'configured.proof_read', runId, out.summary); });
    return out;
  }
  async function proofOf(runId) { return (await stepResult(runId, 'proof')) ?? null; }

  /**
   * The migration's dashboard (D-107): how it went, from what DataWiz already keeps (nothing is sent to Oracle; the results of
   * each load are the ones DataWiz collected then): records and parts, every load and its success, what Oracle refused most,
   * what was corrected in DataWiz, the versions made, the last proof from Oracle, and how long it took.
   */
  async function dashboard(runId, ctx) {
    allow(user, 'work');
    const run = await runOf(runId), all = await allSteps(runId), comps = await componentsOf(run), t = await cfg.getTemplate(run.cfg_template_id);
    const ls = await loads(runId), fixes = (await stepResult(runId, 'fixes')) ?? [], pf = await proofOf(runId), oc = all.oracle?.summary ?? null;
    const hdlGens = await T(async tx => (await tx.query("select created_at, line_count, sha256 from dw.hdl_file where run_id = $1 and object_name = '(zip)' order by created_at", [runId])).rows);
    const vOf = new Map(hdlGens.map((h, i) => [h.sha256, i + 1]));
    const zipOf = await T(async tx => new Map((await tx.query('select id, zip_sha256 from dw.data_set_submission where run_id = $1', [runId])).rows.map(r => [r.id, r.zip_sha256])));
    // What Oracle refused, by kind of problem, across every load (from the results DataWiz collected for each).
    const reasons = new Map(), perLoad = [];
    for (const l of ls) {
      let refused = [];
      if (l.failed && ctx?.oracle) { const r = await ctx.oracle.call('get_results', { run_id: runId, submission_id: l.id, status: 'failed', limit: 500 }).catch(() => null); refused = r?.records ?? []; }
      const kinds = new Map();
      for (const x of refused) for (const m of String(x.message ?? '').split(/\s*\|\s*/).filter(Boolean)) {
        const c = classify(m), k = /not a source system owner/i.test(m) ? 'Missing source system owner in the HDL file' : /ORA-01400/i.test(m) ? 'A technical problem in Oracle (ORA-01400)' : c?.title ?? 'Other message from Oracle';
        kinds.set(k, (kinds.get(k) ?? 0) + 1);
        const e = reasons.get(k) ?? { title: k, count: 0, loads: new Set(), example: m.slice(0, 220) }; e.count++; e.loads.add(l.load); reasons.set(k, e);
      }
      perLoad.push({ load: l.load, at: l.submitted_at, finished_at: l.finished_at, status: l.status, total: l.total, loaded: l.loaded, failed: l.failed, objects: l.objects, hdl_version: vOf.get(zipOf.get(l.id)) ?? null,
        rate: l.total ? Math.floor((l.loaded / l.total) * 100) : null, top: [...kinds].sort((a, b) => b[1] - a[1]).slice(0, 3).map(([title, n]) => ({ title, n })) });
    }
    const parts = comps.map(c => ({ c, st: stepsFor(all, c.key) })).filter(x => x.st.source).map(({ c, st }) => ({ name: c.name, object: c.object_name, rows: st.source.summary?.rows ?? null, valid: st.validate?.summary?.valid ?? null, errors: st.validate?.summary?.with_errors ?? null }));
    const items = fixes.flatMap(b => (b.items ?? []).map(i => ({ ...i, at: b.at, by: b.by })));
    const byColumn = new Map(); for (const i of items) { const k = `${i.sheet || i.part || ''} · ${i.column || i.field}`; byColumn.set(k, (byColumn.get(k) ?? 0) + (i.rows || 1)); }
    // Values changed more than once in the same column: the back-and-forth DataWiz now prevents (D-106).
    const flips = new Map(); for (const i of items) { const k = `${i.field}|${String(i.to ?? '').toUpperCase()}`; flips.set(k, (flips.get(k) ?? 0) + 1); }
    const repeated = [...flips.values()].filter(n => n > 1).length;
    const first = ls[0], lastL = ls.at(-1), sourceRows = parts.reduce((n, p) => n + (p.rows || 0), 0);
    // What went well (D-107): records in Oracle (proven when read back, else counted from the loads), how many got there
    // after fixes, the best load, and Oracle's progress load by load.
    const mainRows = parts[0]?.rows ?? sourceRows, mainObj = parts[0]?.object;
    const proven = (pf?.rows ?? []).filter(x => ['matched', 'differs'].includes(x.state) && (!mainObj || x.object === mainObj));
    // Counted record by record from the latest state, so a record sent in two loads is never counted twice (D-112).
    const now = await reconciliation(runId, ctx).catch(() => null), nowIn = s => (now?.records ?? []).filter(r => s.includes(r.status)).length, mainC = parts[0]?.name;
    const loadedMain = (now?.records ?? []).filter(r => r.component === mainC && r.status === 'Loaded').length, recons = await FR.list(runId), rc = recons.find(x => x.status === 'completed'), floor = (a, b) => (b ? Math.floor((a / b) * 1000) / 10 : null);
    const cLoaded = nowIn(['Loaded']), cAgain = (now?.records ?? []).filter(r => r.again).length, cFailed = nowIn(['Failed in Oracle']) + cAgain;
    const counts = { total: now?.records.length ?? sourceRows, submitted: cLoaded + cFailed, loaded: cLoaded, failed: cFailed, sent_again: cAgain, pending: nowIn(['In HDL file', 'Not written yet']) - cAgain, left_out: nowIn(['Left out (errors)', 'Duplicate not written']), load_pct: floor(cLoaded, cLoaded + cFailed),
      reconciled: rc?.summary.reconciled ?? null, matched: rc?.summary.matched ?? null, mismatched: rc?.summary.mismatched ?? null, missing: rc?.summary.missing ?? null, unverified: rc?.summary.unverified ?? null, recon_pct: rc?.summary.recon_pct ?? null, recon_at: rc?.finished_at ?? null, recon_version: rc?.version ?? null,
      recon_old: !!rc && rc.progress.basis !== await FR.basis(runId), latest: lastL ? lastL.status : all.hdl ? 'hdl_ready' : 'preparing' };
    const inOracleNow = pf ? proven.length : Math.round(loadedMain);
    let cum = 0; for (const l of perLoad) { cum += l.loaded; l.cumulative = Math.min(cum, sourceRows || cum); }
    const best = perLoad.filter(l => l.total).sort((a, b) => b.rate - a.rate || b.loaded - a.loaded)[0] ?? null;
    const loadedEver = ls.reduce((n, l) => n + l.loaded, 0), refusals = ls.reduce((n, l) => n + l.failed, 0);
    const start = run.created_at, end = lastL?.finished_at ?? lastL?.submitted_at ?? null;
    const timeline = [{ at: start, what: 'Migration started', kind: 'start' },
      ...hdlGens.map((h, i) => ({ at: h.created_at, what: `HDL version ${i + 1} generated (${h.line_count} lines)`, kind: 'hdl' })),
      ...fixes.map(b => ({ at: b.at, what: `${(b.items ?? []).length} fix${(b.items ?? []).length === 1 ? '' : 'es'} made by ${b.by}`, kind: 'fix' })),
      ...ls.map(l => ({ at: l.submitted_at, what: `Load ${l.load}: ${l.loaded} of ${l.total} loaded${l.failed ? `, ${l.failed} refused` : ''}`, kind: l.failed ? (l.loaded ? 'partial' : 'failed') : 'loaded' })),
      ...(pf ? [{ at: pf.at, what: `Read back from Oracle: ${pf.summary.found} of ${pf.summary.checked} records there`, kind: 'proof' }] : [])].filter(x => x.at).sort((a, b) => new Date(a.at) - new Date(b.at));
    return {
      run: { ref: refOf(run), name: run.name, template: t?.name, object: t?.object_name, stage: run.current_stage, status: run.status, created_at: run.created_at, created_by: run.created_by },
      kpi: { source_rows: sourceRows, parts: parts.length, loads: ls.length, loaded_ever: loadedEver, refusals, first_load_rate: first?.total ? Math.floor((first.loaded / first.total) * 100) : null,
        last_load_rate: lastL?.total ? Math.floor((lastL.loaded / lastL.total) * 100) : null, fix_rounds: all.round?.summary?.round ?? 0, changes: items.length, rows_changed: items.reduce((n, i) => n + (i.rows || 1), 0), repeated_changes: repeated,
        hdl_versions: hdlGens.length, in_oracle: pf?.summary?.found ?? null, checked_in_oracle: pf?.summary?.checked ?? null, matched_in_oracle: pf?.summary?.matched ?? null, proof_at: pf?.at ?? null,
        duration_ms: end ? new Date(end) - new Date(start) : null, oracle_check: oc ? { values: oc.values_checked, problems: oc.missing } : null,
        done: !!lastL && lastL.failed === 0 && ['completed'].includes(lastL.status) },
      success: { records: mainRows, in_oracle: inOracleNow, proven: !!pf, still_to_load: Math.max(0, (mainRows || 0) - inOracleNow), rate: mainRows ? Math.floor((inOracleNow / mainRows) * 100) : null,
        after_fixes: Math.max(0, inOracleNow - (first?.loaded ?? 0)), best_load: best ? { load: best.load, rate: best.rate, loaded: best.loaded, total: best.total } : null,
        object: mainObj, loaded: proven.slice(0, 50).map(x => ({ key: x.key, oracle_id: x.oracle_id, from: x.from, matched: x.state === 'matched' })) },
      counts, parts, loads: perLoad, reasons: [...reasons.values()].map(r => ({ ...r, loads: [...r.loads] })).sort((a, b) => b.count - a.count),
      columns: [...byColumn].sort((a, b) => b[1] - a[1]).slice(0, 8).map(([column, rows]) => ({ column, rows })), timeline: timeline.slice(-40)
    };
  }

  /**
   * The error report for the client (D-101): one line per thing to correct, in the client's own sheet, row and column
   * words, with what is wrong in plain words, how to fix it, the value Oracle would take and other values the instance
   * has. Before the load it holds DataWiz's checks and the Check against Oracle; after a load, Oracle's refusals too.
   * A last column is left empty for the client's corrected value.
   */
  // Refusals Oracle counted without naming the record (a whole file or object refused): its own messages, read only (D-105).
  async function unexplained(run, ctx, submission, explained) {
    const sum = await ctx.oracle.call('get_results', { run_id: run.id, ...(submission ? { submission_id: submission } : {}), limit: 1 }).catch(() => null);
    const failed = (sum?.objects ?? []).reduce((n, o) => n + (o.failed || 0), 0);
    if (!sum?.finished || failed <= explained) return { count: 0, messages: [] };
    const lm = await ctx.oracle.call('load_messages', { run_id: run.id, ...(submission ? { submission_id: submission } : {}), limit: 300 }).catch(e => ({ messages: [], error: e.message }));
    return { count: failed - explained, messages: lm.messages ?? [], error: lm.error ?? null, objects: (sum.objects ?? []).filter(o => o.failed && !o.record_detail).map(o => `${o.object} (${o.failed})`) };
  }
  const fileRows = (u, add) => {
    if (!u.count) return;
    if (u.messages.length) for (const m of u.messages) add(m.object, m.line ? `HDL file line ${m.line}` : '', m.source_system_id ?? '', m.text);
    else add(u.objects.join(', '), '', '', `Oracle refused ${u.count} record${u.count === 1 ? '' : 's'} (${u.objects.join(', ')}) without naming ${u.count === 1 ? 'it' : 'them'}${u.error ? `, and its messages could not be read now (${u.error})` : ' and gave no message DataWiz could read'}. Open the load in Oracle (Data Exchange > Import and Load Data) for the details.`);
  };
  async function errorReport(run, v, title, ctx, { load = null } = {}) {
    const lines = [], attached = v.components.filter(c => c.attached);
    // One load to Oracle (D-105): only what Oracle refused in that load, from the results DataWiz collected then. The
    // row's value may have been corrected since: the fix log says from what to what, and when.
    if (load) {
      const lf = await loadFixes(run.id, ctx, { submission: load.id });
      // The value as it was when this load was sent: read from the version of the client's file in use then (every
      // version is kept), so a value corrected since is shown as it was sent, beside what it is now.
      const files = new Map();
      const fileThen = async c => {
        const m = c.steps.source; if (!m) return null;
        const all = [...(m.history ?? []), { version: m.version ?? 1, file: m.file, sha256: m.sha256, replaced_at: null }].sort((a, b) => (a.version ?? 0) - (b.version ?? 0));
        const v = all.find(x => x.replaced_at && new Date(x.replaced_at) > new Date(load.submitted_at)) ?? all.at(-1);
        if (!files.has(v.file)) files.set(v.file, await readSource(v.file).catch(() => null));
        return files.get(v.file);
      };
      const since = async (c, row, column, now) => {
        const f = await fileThen(c), i = f ? f.columns.indexOf(column) : -1, then = i >= 0 ? String(f.rows[row - 2]?.[i] ?? '').trim() : null;
        if (then == null) return { sent: now, note: '' };
        return { sent: then, note: then.toUpperCase() === String(now ?? '').trim().toUpperCase() ? 'Not changed since this load' : `Changed in DataWiz since this load: now ${now || '(blank)'}` };
      };
      const opts2 = g => (g.options ?? []).slice(0, 10).map(o => o.label).join('; ');
      const row = (c, r, key, column, value, problem, howto, suggested, others, note) => lines.push([lines.length + 1, 'Error', (c.steps.source?.client?.sheet ? `${c.steps.source.client.sheet} sheet` : c.name), r ?? '', key ?? '', column ?? '', value ?? '', problem, howto ?? '', suggested ?? '', others ?? '', note ?? '']);
      for (const g of lf.groups ?? []) {
        const c = attached.find(x => (x.key || null) === (g.component_key || null)) ?? attached[0], keys = await keyByRow(run, c);
        for (const r of g.rows) { const ch = await since(c, r, g.column || g.field, g.value); row(c, r, keys.get(r), g.column || g.field, ch.sent, g.message, g.explain, g.suggestion, opts2(g), ch.note); }
      }
      for (const g of lf.guidance ?? []) { const c = attached.find(x => x.name === g.component_name) ?? attached[0], keys = await keyByRow(run, c); for (const r of g.rows) row(c, r, keys.get(r), g.field ?? '', '', g.example, [g.explain, ...(g.steps ?? [])].filter(Boolean).join(' '), '', '', ''); }
      for (const u of lf.unmatched ?? []) { const c = attached.find(x => x.name === u.component_name) ?? attached[0]; row(c, u.row, '', '', '', u.message, "Check this record against Oracle's message.", '', '', ''); }
      for (const n of lf.not_found ?? []) row(attached[0], '', n.key, '', '', n.message ?? '', `Oracle refused ${n.object} ${n.key}; it is no longer in this migration's files.`, '', '', '');
      // Refused without a record named: Oracle's own messages for the file, so the report is never empty when Oracle refused something.
      const u = await unexplained(run, ctx, load.id, lf.failed ?? 0);
      fileRows(u, (object, where, record, text) => lines.push([lines.length + 1, 'Error', object, where, record, '', '', text, 'Oracle refused this in the load; correct the record in your file, or ask the consultant to check it in Oracle.', '', '', '']));
      return tableWorkbook({ title: `Errors from load ${load.load}: ${title}`, summary: {
        'What this is': `Every record Oracle refused in load ${load.load} of this migration, one line each, as Oracle reported it then.`,
        'Load': `${load.load} of this migration, sent ${new Date(load.submitted_at).toISOString().slice(0, 16).replace('T', ' ')} UTC`, 'Records sent': load.total, 'Loaded': load.loaded, 'Refused by Oracle': load.failed,
        'Errors': lines.length, 'Prepared': new Date().toISOString().slice(0, 16).replace('T', ' ') },
        sheets: [{ name: `Errors from load ${load.load}`, columns: ['#', 'Type', 'Sheet / part', 'Row in the sheet', 'Record', 'Column', 'Value sent', "What's wrong", 'How to fix it', 'Suggested value', 'Other values Oracle has', 'Since this load'],
          widths: [6, 10, 22, 10, 18, 22, 22, 55, 55, 20, 50, 40], rows: lines }] });
    }
    const where = c => { const cl = c.steps.source?.client; return cl?.sheet ? `${cl.sheet} sheet` : c.name; };
    const colOf = c => f => (c.steps.mapping?.mappings ?? []).find(m => m.field === f)?.source ?? f;
    const opts = g => (g.options ?? []).slice(0, 10).map(o => o.label).join('; ');
    // What kind of error it is (walkthrough §4), Oracle's own code for it, the attribute's Oracle name and where it stands.
    const attrOf = (c, column) => (c.steps.mapping?.mappings ?? []).find(m => m.source === column)?.field ?? column ?? '';
    const add = (c, row, key, column, value, problem, howto, suggested, others, found, severity = 'Error', category = found === 'Oracle load' ? 'Oracle load' : 'Validation') =>
      lines.push([lines.length + 1, severity, where(c), row ?? '', key ?? '', column ?? '', value ?? '', problem, howto ?? '', suggested ?? '', others ?? '', found, '', category, c.object ?? c.object_name ?? c.name, attrOf(c, column), found === 'Oracle load' ? errorCode(problem) : '', 'Open', refOf(run)]);
    for (const c of attached) {
      const rr = await recordRows(run, c), col = colOf(c);
      for (const r of rr.rows) for (const i of r.issues) {
        if (!['error', 'warning'].includes(i.severity)) continue;
        add(c, r.row, r.key, i.field ? col(i.field) : '', i.value, i.message, i.resolution, i.suggestion ?? '', '', 'DataWiz check', i.severity === 'error' ? 'Error' : 'Please check', errorCategory(i.type));
      }
    }
    // Rows that could not be written to the HDL file because their parent is not in it.
    for (const c of attached) { const np = (await stepResult(run.id, 'hdl'))?.components?.[c.key || 'main']?.no_parent ?? {}, keys = Object.keys(np).length ? await keyByRow(run, c) : null; for (const [row, why] of Object.entries(np)) add(c, +row, keys.get(+row), '', '', why, 'Send the parent record too, or correct its errors.', '', '', 'HDL generation', 'Error', 'HDL generation'); }
    // Values the Oracle instance does not have (the latest Check against Oracle, as saved: nothing is asked again here).
    const oc = run.current_stage === 'map' ? await stepResult(run.id, 'oracle') : null;
    for (const g of oc?.groups ?? []) {
      const c = attached.find(x => (x.key || null) === (g.component_key || null)) ?? attached[0], keys = await keyByRow(run, c);
      for (const row of g.rows) add(c, row, keys.get(row), g.column || g.field, g.value, g.message,
        g.status === 'set_mismatch' && g.set_from_bu ? `Use a ${g.kind_label} from the ${g.set} set, the set ${g.set_from_bu} uses in Oracle (the values listed are; those marked "used by" are already accepted there).`
          : g.status === 'set_mismatch' ? `Use a ${g.kind_label} from the ${g.set} set (the suggested values are), or have "${g.value}" loaded into ${g.set} first. If ${g.in_sets} is the right set, change ${g.set_column || g.set_field} instead.`
          : g.status === 'needs_contract' ? 'Fill the Contract sheet (one row per Assignment Number, with the length of the contract) and upload the workbook again, or use an employer that does not work with contracts.'
          : g.status === 'not_ready' ? 'Use an employer that is set up for payroll (the suggested values are), or have the Oracle administrator finish the set-up of this one.'
          : g.status === 'date_mismatch' ? `Use a value Oracle holds on the row's date (the suggested values are), or change the row's date.`
          : g.how_to_add && !g.suggestion ? g.how_to_add : `Use a value the Oracle instance has${g.lookup_type ? ` in its ${g.lookup_type} list` : ''}.`, g.suggestion, opts(g), 'Check against Oracle');
    }
    // After a load: what Oracle refused, tied back to the rows, with the instance's values.
    if (['results', 'closed'].includes(run.current_stage) && ctx?.oracle) {
      const lf = await loadFixes(run.id, ctx).catch(() => null);
      for (const g of lf?.groups ?? []) {
        const c = attached.find(x => (x.key || null) === (g.component_key || null)) ?? attached[0], keys = await keyByRow(run, c);
        for (const row of g.rows) add(c, row, keys.get(row), g.column || g.field, g.value, g.message, g.explain, g.suggestion, opts(g), 'Oracle load');
      }
      for (const g of lf?.guidance ?? []) {
        const c = attached.find(x => x.name === g.component_name) ?? attached[0], keys = await keyByRow(run, c);
        for (const row of g.rows) add(c, row, keys.get(row), g.field ? colOf(c)(g.field) : '', '', g.example, [g.explain, ...(g.steps ?? [])].filter(Boolean).join(' '), '', '', 'Oracle load');
      }
      for (const u of lf?.unmatched ?? []) { const c = attached.find(x => x.name === u.component_name) ?? attached[0]; add(c, u.row, '', '', '', u.message, 'Check this record against Oracle\'s message.', '', '', 'Oracle load'); }
      for (const n of lf?.not_found ?? []) add(attached[0], '', n.key, '', '', n.message ?? '', `Oracle refused ${n.object} ${n.key}; DataWiz could not tie it to a row of this migration's files.`, '', '', 'Oracle load');
      const u = lf ? await unexplained(run, ctx, null, lf.failed ?? 0) : { count: 0, messages: [] };
      fileRows(u, (object, where, record, text) => lines.push([lines.length + 1, 'Error', object, where, record, '', '', text, 'Oracle refused this in the load; correct the record in your file, or ask the consultant to check it in Oracle.', '', '', 'Oracle load', '', 'Oracle load', object, '', errorCode(text), 'Open', refOf(run)]));
    }
    // Values that differ in Oracle after the load, from the latest reconciliation.
    const rec = await FR.view(run.id, new URLSearchParams({ size: '200' }));
    if (rec.selected) for (const result of ['Mismatch', 'Missing in Oracle']) for (let page = 1; page <= 50; page++) {
      const p = await FR.view(run.id, new URLSearchParams({ version: rec.selected, result, size: '200', page: String(page) }));
      for (const x of p.rows) { const c = attached.find(k => k.name === x.component) ?? attached[0]; add(c, x.row, x.key, colOf(c)(x.attribute), x.source, x.result === 'Mismatch' ? `Oracle holds "${x.oracle}" for ${x.attribute}` : `Oracle has no value for ${x.attribute}`, 'Check which value is right. If the file is right, send the record again; if Oracle is right, nothing needs loading.', '', '', 'Reconciliation', 'Error', 'Reconciliation'); }
      if (page * 200 >= p.total) break;
    }
    // Refusals of earlier loads, and whether the record is in Oracle by now.
    const past = [], ls = await loads(run.id);
    if (ls.length && ctx?.oracle) {
      const now = await reconciliation(run.id, ctx), state = new Map(); for (const r of now.records) { const k = String(r.key); if (state.get(k) !== 'Failed in Oracle') state.set(k, r.status); if (r.record?.SourceSystemId) state.set(String(r.record.SourceSystemId), r.status); }
      for (const l of ls.filter(x => x.failed)) for (let offset = 0; offset < 5000; offset += 500) {
        const g = await ctx.oracle.call('get_results', { run_id: run.id, submission_id: l.id, status: 'failed', limit: 500, offset }).catch(() => ({ records: [] }));
        for (const f of g.records ?? []) { const st = state.get(String(f.key)); past.push([l.load, f.object, f.key, errorCode(f.message), f.message ?? 'Oracle gave no message', st === 'Loaded' ? 'Resolved: loaded later' : 'Open', refOf(run)]); }
        if ((g.records ?? []).length < 500) break;
      }
    }
    const errs = lines.filter(l => l[1] === 'Error').length, by = n => lines.filter(l => l[1] === 'Error' && l[13] === n).length;
    const fixed = ((await stepResult(run.id, 'fixes')) ?? []).flatMap(b => (b.items ?? []).map(i => [String(b.at ?? '').slice(0, 16).replace('T', ' '), b.by ?? '', i.sheet || i.part || '', i.column || i.field || '', i.from ?? '', i.to ?? '', i.rows ?? ''])).map((r, k) => [k + 1, ...r]);
    return tableWorkbook({ title: `Errors to correct: ${title}`, summary: {
      'What this is': 'Every value DataWiz or Oracle could not accept, one line each. Correct the value in your file (same sheet, row and column), or write the right value in the last column, and send the file back.',
      'Errors': errs, 'To check (warnings)': lines.length - errs, 'Rows affected': new Set(lines.map(l => `${l[2]}|${l[3]}`)).size,
      'Stage': ['results', 'closed'].includes(run.current_stage) ? 'After the load to Oracle' : 'Before the load to Oracle', 'Corrected in DataWiz': fixed.length, '## Errors by kind': '', ...Object.fromEntries(ERROR_KINDS.map(k => [`${k} errors`, by(k)])), 'Resolved since an earlier load': past.filter(p => /^Resolved/.test(p[5])).length, 'Prepared': new Date().toISOString().slice(0, 16).replace('T', ' ') },
      sheets: [{ name: 'Errors to correct', columns: ['#', 'Type', 'Sheet / part', 'Row in the sheet', 'Record', 'Column', 'Value sent', "What's wrong", 'How to fix it', 'Suggested value', 'Other values Oracle has', 'Found by', 'Your corrected value', 'Category', 'Business object', 'Oracle attribute', 'Oracle error code', 'Resolution status', 'Migration'],
        widths: [6, 12, 22, 10, 18, 22, 22, 55, 55, 20, 50, 16, 22, 18, 22, 30, 18, 18, 14], rows: lines },
      ...(past.length ? [{ name: 'Refused in each load', status: 5, columns: ['Load', 'Business object', 'Record', 'Oracle error code', 'Oracle message', 'Resolution status', 'Migration'], widths: [8, 22, 24, 20, 80, 24, 14], rows: past }] : []),
      // What was already corrected in DataWiz, oldest first: errors fixed on screen stay visible to the client (D-106).
      ...(fixed.length ? [{ name: 'Corrected in DataWiz', columns: ['#', 'When (UTC)', 'By', 'Sheet', 'Column', 'Was', 'Now', 'Rows'], widths: [6, 18, 16, 22, 22, 30, 30, 8], rows: fixed }] : [])] });
  }
  async function keyByRow(run, c) { const rr = await recordRows(run, c); return new Map(rr.rows.map(r => [r.row, r.key])); }
  async function report(runId, kind, ctx, opts = {}) {
    allow(user, 'work');
    const run = await runOf(runId), v = await view(runId, ctx), title = `${v.run.ref} ${v.run.name} (${v.template.name})`;
    const attached = v.components.filter(c => c.attached);
    let book;
    if (kind === 'validation') {
      const sheets = [], rec = [];
      for (const c of attached) {
        const rr = await recordRows(run, c);
        for (const r of rr.rows) { if (!r.issues.length) rec.push([c.name, r.row, r.key, r.status, '', '', '', '', '', '', JSON.stringify(r.values)]); for (const i of r.issues) rec.push([c.name, r.row, r.key, r.status, i.type, i.field, i.value, i.message, i.resolution, i.rule, JSON.stringify(r.values)]); }
        const pre = await stepResult(runId, 'prevalidate', c.key);
        if (pre) sheets.push({ name: `Pre-validation ${c.name.split(' - ').pop()}`, columns: ['Source row', 'Record', 'Field', 'Value', 'Message', 'Severity', 'Rule', 'Check'], widths: [10, 22, 22, 24, 60, 10, 24, 16], rows: pre.issues.map(i => [i.row ?? '', i.record, i.field, i.value, i.message, i.severity, i.rule, i.check]) });
      }
      book = await tableWorkbook({ title: `Validation: ${title}`, summary: { 'Template': v.template.name, 'Components': attached.map(c => c.name).join(', '), 'Records': attached.reduce((n, c) => n + (c.steps.source?.rows ?? 0), 0),
        'Errors': attached.reduce((n, c) => n + (c.steps.validate?.errors ?? c.steps.prevalidate?.errors ?? 0), 0), 'Valid records': attached.reduce((n, c) => n + (c.steps.validate?.valid ?? 0), 0) },
        sheets: [{ name: 'Validation results', columns: ['Business object', 'Source row', 'Record', 'Validation status', 'Error type', 'Field', 'Value', 'Error message', 'Suggested resolution', 'Applicable rule', 'Original field values'],
          widths: [16, 10, 20, 12, 14, 20, 20, 50, 60, 22, 60], rows: rec }, ...sheets] });
    } else if (kind === 'transformations') {
      const ch = [], miss = [], seen = new Set();
      const all = []; for (const c of attached) { const tr = await stepResult(runId, 'transform', c.key); all.push({ c, tr, keys: tr ? await keyByRow(run, c) : new Map() }); for (const x of tr?.changes ?? []) if (x.approved_by) seen.add(x.approved_by); }
      const people = await T(async tx => new Map((await tx.query("select 'user:' || id::text who, display_name from dw.app_user where 'user:' || id::text = any($1)", [[...seen]])).rows.map(r => [r.who, r.display_name]))), when = v => (v ? new Date(v).toISOString().slice(0, 19).replace('T', ' ') : '');
      for (const { c, tr, keys } of all) {
        for (const x of tr?.changes ?? []) ch.push([c.name, x.row, keys.get(x.row) ?? '', x.field, x.before, x.after, x.rule, x.rule_id ?? (x.basis === 'mapping' ? `column mapping ${String(tr.basis?.mapping_digest ?? '').slice(0, 12)}` : ''), x.approved_by ? `${people.get(x.approved_by) ?? x.approved_by}, ${when(x.approved_at)}` : '', when(tr.basis?.at), tr.basis ? `file version ${tr.basis.source_version}` : '']);
        for (const m of tr?.missing ?? []) miss.push([c.name, m.row, m.field, m.xlookup, m.value, m.country, m.rule, m.pending ? 'Mapping waits for approval' : 'No mapping', m.suggestion ?? '']);
      }
      const typed = ((await stepResult(runId, 'fixes')) ?? []).flatMap(f => f.items.map(i => [when(f.at), f.by, i.sheet || i.part, i.column || i.field, i.from ?? '(chosen rows)', i.to, i.rows, (i.row_list ?? []).join(', '), f.undone ? 'Undone later' : f.undo ? 'Undo' : f.edit ? 'Typed on screen' : 'Fix chosen on screen']));
      book = await tableWorkbook({ title: `Transformations: ${title}`, summary: { 'Values changed by approved rules and mappings': ch.length, 'Values a person corrected on screen': typed.length, 'Values with no approved cross reference (left as sent)': miss.length, 'Rules applied': [...new Set(attached.flatMap(c => (c.steps.transform?.rules ?? []).map(r => r.name)))].join(', '),
        'The client\'s file': 'Kept exactly as uploaded. DataWiz changes a value only through a rule or mapping an approver approved, or when a person chooses a correction; each change is listed here.' },
        sheets: [{ name: 'Changes', note: 'A suggestion is never an approval: only approved rules and mappings are listed here, with who approved them.', columns: ['Business object', 'Source row', 'Record', 'Attribute', 'Original value', 'Transformed value', 'Rule', 'Mapping rule ID', 'Approved by, when (UTC)', 'Transformed at (UTC)', 'Migration version'], widths: [16, 10, 20, 26, 28, 28, 30, 38, 34, 20, 16], rows: ch },
          { name: 'Corrections by people', columns: ['When (UTC)', 'Who', 'Part', 'Column', 'Original value', 'New value', 'Rows changed', 'Row numbers', 'How'], widths: [20, 20, 22, 26, 28, 28, 12, 24, 22], rows: typed },
          { name: 'Missing mappings', columns: ['Business object', 'Source row', 'Field', 'Xlookup', 'Legacy value (kept)', 'Country', 'Rule', 'Status', 'Suggested value (not applied)'], widths: [16, 10, 22, 18, 26, 10, 24, 26, 26], rows: miss }] });
    } else if (kind === 'reconciliation') {
      // Read back now when it is quick (or never done since the last load); a large one is started from the Reconciliation tab.
      const ls = await loads(runId).catch(() => []), last = (await FR.list(runId)).find(x => x.status === 'completed'), fresh = last && last.progress.basis === await FR.basis(runId); let why = '';
      if (!fresh && ls.some(l => l.finished_at)) {
        const rows = attached.reduce((n, c) => n + (c.steps.source?.rows ?? 0), 0);
        if (rows <= 1000) { try { await FR.start(runId, ctx, { wait: true }); } catch (e) { why = `Oracle could not be read now: ${e.message}`; } } else why = `${rows} records: run Reconcile with Oracle on the Reconciliation tab, then download this report again`;
      }
      const x = await FR.sheets(run, ctx), rec = await reconciliation(runId, ctx), sm = x.summary, at = v => (v ? new Date(v).toISOString().slice(0, 16).replace('T', ' ') : ''), pc = v => (v == null ? '' : `${v}%`), n = k => rec.records.filter(q => q.status === k).length;
      const loaded = n('Loaded'), failed = n('Failed in Oracle'), sent = loaded + failed;
      const sqlRows = []; for (const obj of [...new Set(rec.records.map(q => q.object))]) { const these = rec.records.filter(q => q.object === obj); for (const q of proofSql(obj, [...new Set(these.map(z => z.key).filter(Boolean))], [...new Set(these.map(z => String(z.record?.SourceSystemId ?? '')).filter(Boolean))])) sqlRows.push([q.what, q.sql]); }
      // A query runner report set in Settings: the key map rows from BI Publisher too (read only).
      let bip = null; const path = (await store.getSettings(user.tenant_id).catch(() => ({}))).bip_report_path;
      if (path && ctx?.oracle && sqlRows.length) { try { const q = await ctx.oracle.call('run_bip_query', { report_path: path, sql: sqlRows[0][1], max_rows: 2000 }); bip = { columns: q.columns, rows: q.rows }; } catch (e) { bip = { error: e.message }; } }
      book = await tableWorkbook({ title: `Reconciliation: ${title}`, summary: {
        '## The migration': '', 'Migration name': `${v.run.ref} ${v.run.name}`, 'Business object': attached.map(c => c.name).join(', '), 'Migration version': `file version ${v.steps.source?.version ?? 1}, ${ls.length} load${ls.length === 1 ? '' : 's'}`, 'Reconciliation version': x.recon ? `${x.recon.version}, ${at(x.recon.finished_at)} UTC` : why || 'not run yet', ...(why && x.recon ? { Note: `${why}. The figures are from reconciliation version ${x.recon.version}.` } : {}),
        '## Load to Oracle': '', 'Total source records': rec.records.length, 'Records submitted': sent, 'Records loaded': loaded, 'Records failed': failed, 'Records skipped (left out before the load)': n('Left out (errors)') + n('Duplicate not written'), 'Records waiting': n('In HDL file') + n('Not written yet'), 'Load success': pc(sent ? Math.floor(loaded / sent * 1000) / 10 : null),
        '## Reconciliation with Oracle': '', 'Records reconciled': sm?.reconciled ?? '', 'Records matched': sm?.matched ?? '', 'Records mismatched': sm?.mismatched ?? '', 'Missing records': sm?.missing ?? '', 'Records not verifiable': sm?.unverified ?? '', 'Reconciliation success (matched of loaded)': pc(sm?.recon_pct),
        '## Values compared': '', 'Exact Match': sm?.values.exact ?? '', 'Configured Equivalent': sm?.values.equivalent ?? '', 'Mismatch': sm?.values.mismatch ?? '', 'Missing in Oracle': sm?.values.missing ?? '', 'Unable to Verify': sm?.values.unverified ?? '',
        'How to read this': 'Load success says what Oracle accepted. Reconciliation success says how many loaded records hold the client\'s value in every attribute Oracle shows; values Oracle does not show are marked Unable to Verify. They are counted apart.' },
        sheets: [...x.sheets,
          { name: 'Loads', status: 2, columns: ['Load', 'Sent (UTC)', 'Result', 'Records', 'Loaded', 'Refused', 'Objects'], widths: [8, 18, 22, 10, 10, 10, 30], rows: ls.map(l => [l.load, at(l.submitted_at), l.status, l.total, l.loaded, l.failed, l.objects ?? '']) },
          { name: 'Check in BI Publisher', code: 1, note: 'Read-only queries to run in BI Publisher to see the same records. The first reads HDL\'s own key map: one row per source system ID Oracle created.', columns: ['What it shows', 'SQL'], widths: [36, 110], rows: sqlRows },
          ...(bip?.rows ? [{ name: 'BI Publisher rows', columns: bip.columns, rows: bip.rows }] : bip?.error ? [{ name: 'BI Publisher rows', columns: ['Note'], rows: [[`The query runner did not answer: ${bip.error}`]] }] : [])] });
    } else if (kind === 'errors') {
      const load = opts.load ? (await loads(runId)).find(l => l.id === opts.load) : null;
      if (opts.load && !load) throw bad('that load is not part of this migration', 404);
      if (load && !['completed', 'completed_with_errors', 'failed', 'stopped'].includes(load.status)) throw bad(`load ${load.load} has not finished yet`, 409);
      book = await errorReport(run, v, title, ctx, { load });
      if (load) { await T(tx => audit(tx, who, 'configured.report_downloaded', runId, { kind, load: load.load })); return { name: `${v.run.ref} errors from load ${load.load}.xlsx`, buf: book, load }; }
    } else throw bad('report is errors, validation, transformations or reconciliation');
    await T(tx => audit(tx, who, 'configured.report_downloaded', runId, { kind }));
    return { name: `${v.run.ref} ${kind}.xlsx`, buf: book };
  }
  async function list() {
    return T(async tx => (await tx.query(`select r.id, r.run_no, r.name, r.current_stage, r.status, r.created_at, r.created_by, t.name template_name, t.object_name,
        (select summary from dw.cfg_run_step s where s.run_id = r.id and s.step = 'source') source, (select summary from dw.cfg_run_step s where s.run_id = r.id and s.step = 'validate') validate,
        (select summary from dw.cfg_run_step s where s.run_id = r.id and s.step = 'hdl') hdl, (select count(*)::int from dw.cfg_run_step s where s.run_id = r.id and s.step like 'source:%') children
      from dw.migration_run r left join dw.cfg_template t on t.id = r.cfg_template_id where r.mode = 'configured' order by r.created_at desc limit 200`)).rows
      .map(r => ({ id: r.id, ref: refOf(r), name: r.name, stage: r.current_stage, status: r.status, created_at: r.created_at, template: r.template_name, object: r.object_name, components: 1 + r.children,
        file: r.source?.client?.file ?? r.source?.file ?? null, records: r.source?.rows ?? null, errors: r.validate?.errors ?? null, valid: r.validate?.valid ?? null, written: r.hdl?.written ?? null })));
  }

  const M = { treeIssues, logEdit, start, setSource, removeComponent, setMapping, approveMapping, prevalidate, applyTransformations };
  const CF = createClientFiles({ T, who, user, cfg, box, M, runOf, componentOf, componentsOf, allSteps, stepsFor, steps, source });
  /**
   * For the help on the results (helpers.js), read only: every issue of a component's latest check (validation after the transformations,
   * else the pre-validation), with its step summary, the template and the approved mapping. Nothing is changed.
   */
  async function issuesFor(runId, cid, stage = null) {
    const run = await runOf(runId), c = await componentOf(run, cid), st = await steps(runId, c.key);
    const use = stage === 'pre' ? 'prevalidate' : stage === 'validate' ? 'validate' : st.validate ? 'validate' : st.prevalidate ? 'prevalidate' : null;
    if (!use || !st[use]) throw bad('validate this component first (Pre-Validate or Transform)', 409);
    const r = await stepResult(runId, use, c.key);
    return { run: { id: run.id, ref: refOf(run) }, component: c.name, stage: use, summary: st[use].summary, issues: r?.issues ?? [], template: await cfg.getTemplate(c.id), mappings: st.mapping?.summary.mappings ?? [] };
  }
  // ---------------------------------------------------------------- prerequisites in the same migration (D-105)
  // A value Oracle does not hold (a location, job, grade, department or position) can be loaded first in this migration:
  // DataWiz stages it from the template of its object (code, name, and an effective start date no later than the first
  // row that uses it, so it is in Oracle on every date those rows need), writes the prerequisite HDL file, which an
  // approver approves and a person loads like any other, and once Oracle has it, the dependent load (Worker…) is checked
  // again and its HDL generated, waiting at its own submit approval. Business units, legal employers and sets are not
  // loaded with HDL: they are staged as "create in Oracle", and the same migration goes on once Oracle has them.
  const PRE_OBJ = { location: 'Location', job: 'Job', grade: 'Grade', department: 'Organization', position: 'Position' };
  const PRE_KEY = { location: /^LocationCode$/, job: /^JobCode$/, grade: /^GradeCode$/, department: /^(Name|DepartmentName|OrganizationName)$/, position: /^PositionCode$/ };
  const PRE_NAME = { location: /^LocationName$/, job: /^Name$/, grade: /^GradeName$/, position: /^Name$/ };
  const MANUAL = { business_unit: 'Setup and Maintenance > Manage Business Unit', legal_employer: 'Setup and Maintenance > Manage Legal Entity (marked as legal employer)', set: 'Setup and Maintenance > Manage Reference Data Sets' };
  const slash = iso => String(iso).slice(0, 10).replace(/-/g, '/');
  const up = v => String(v ?? '').trim().toUpperCase();
  async function prereqTemplate(kind) {
    const object = PRE_OBJ[kind]; if (!object) return null;
    const all = (await cfg.listTemplates()).templates;
    const tpl = all.find(t => t.object_name === object && t.depth === 0) || all.find(t => t.object_name === object || (object === 'Organization' && t.object_name === 'Department'));
    return tpl ? cfg.getTemplate(tpl.id) : null;
  }
  // The fields a person fills in for a prerequisite: required, not fixed, with what DataWiz already knows filled in.
  function prereqFields(t, kind, value, from, set = null) {
    const F = engine.normalizeFields(t.fields).filter(f => f.input_type !== 'fixed');
    const keyF = F.find(f => PRE_KEY[kind].test(f.field_name)), nameF = PRE_NAME[kind] && F.find(f => PRE_NAME[kind].test(f.field_name));
    // Loaded into the set the records name (D-106), so Oracle finds it where they look for it.
    const known = f => (f === keyF ? value : f === nameF ? value : /^EffectiveStartDate$/.test(f.field_name) ? slash(from) : set && /^SetCode$/.test(f.field_name) ? set : f.default_value || '');
    return F.filter(f => f.required || f === keyF || f === nameF || /^EffectiveStartDate$/.test(f.field_name) || (set && /^SetCode$/.test(f.field_name))).map(f => ({ field: f.field_name, label: f.column_name || f.field_name, value: known(f),
      required: f.required || f === keyF, fixed_by_datawiz: f === keyF, data_type: f.data_type, oracle_lookup: f.oracle_lookup || null, description: f.description || '' }));
  }
  const prereqOf = async runId => (await allSteps(runId)).prereq?.summary ?? null;
  /** What loading a missing value first takes: the group's rows and dates, and the fields to fill for it. */
  async function prereqForm(runId, b, ctx) {
    allow(user, 'work');
    const run = await runOf(runId); editable(run);
    const check = ctx ? await currentCheck(run, ctx) : null, g = check?.groups?.find(x => x.id === b.group);
    if (!g) throw bad('that value is no longer flagged by the check against Oracle; check again', 409);
    const from = g.dates?.from ?? new Date().toISOString().slice(0, 10);
    if (MANUAL[g.kind]) return { group: g.id, kind: g.kind, kind_label: g.kind_label, value: g.value, manual: true, where: MANUAL[g.kind], from, rows: g.count, options: g.options.length };
    const t = await prereqTemplate(g.kind);
    if (!t) return { group: g.id, kind: g.kind, kind_label: g.kind_label, value: g.value, manual: false, no_template: `this project has no ${PRE_OBJ[g.kind] ?? g.kind} template yet. Add one in Set up > Templates (from the library), then try again`, from, rows: g.count };
    return { group: g.id, kind: g.kind, kind_label: g.kind_label, value: g.value, manual: false, object: t.object_name, template: t.name, from, rows: g.count, set: g.set ?? null, fields: prereqFields(t, g.kind, g.value, from, g.set ?? null) };
  }
  /** Stages a missing value as a prerequisite of this migration (b: { group, values: { field: value } }). */
  async function stagePrereq(runId, b, ctx) {
    const form = await prereqForm(runId, b, ctx);
    if (form.no_template) throw bad(form.no_template, 409);
    const cur = (await prereqOf(runId)) ?? { items: [], status: 'staged' };
    if (cur.status === 'sent') throw bad('the prerequisites of this migration are being loaded now; wait for Oracle to finish', 409);
    const items = cur.status === 'staged' ? cur.items.filter(i => !(i.kind === form.kind && up(i.value) === up(form.value))) : [];
    const item = { id: `${form.kind}:${up(form.value)}`, kind: form.kind, kind_label: form.kind_label, value: form.value, from: form.from, rows: form.rows, staged_by: user.display_name, staged_at: new Date().toISOString() };
    if (form.manual) Object.assign(item, { manual: true, where: form.where });
    else {
      const vals = b.values && typeof b.values === 'object' ? b.values : {}, rec = { __row: 1 };
      for (const f of form.fields) { const v = f.fixed_by_datawiz ? form.value : String(vals[f.field] ?? f.value ?? '').trim(); if (v.length > 240) throw bad(`${f.label} is too long`, 413); rec[f.field] = v; }
      const missing = form.fields.filter(f => f.required && !rec[f.field]);
      if (missing.length) throw bad(`fill in ${missing.map(f => f.label).join(', ')} for ${form.kind_label} "${form.value}"`, 400);
      // Its start date may be earlier than DataWiz proposed, never later than the first row that uses it.
      const start = engine.readDate(rec.EffectiveStartDate, 'YYYY/MM/DD');
      if (rec.EffectiveStartDate && !start) throw bad('the effective start date is not a date (use YYYY/MM/DD)');
      const startIso = start && `${start.y}-${String(start.m).padStart(2, '0')}-${String(start.d).padStart(2, '0')}`;
      if (start) rec.EffectiveStartDate = slash(startIso);
      if (start && startIso > form.from) throw bad(`the effective start date must be on or before ${slash(form.from)}, the first date a row uses "${form.value}"; otherwise Oracle would not hold it on that date`, 400);
      const t = await prereqTemplate(form.kind);
      const v = (validateRecords([rec], t, [], { stage: 'final', standardValues }).issues ?? []).filter(i => i.severity !== 'warning');
      Object.assign(item, { object: t.object_name, template_id: t.id, template: t.name, dat_file: t.dat_file, record: Object.fromEntries(Object.entries(rec).filter(([k]) => k !== '__row')), issues: Array.isArray(v) ? v.slice(0, 20).map(i => i.message) : [] });
    }
    items.push(item);
    return T(async tx => {
      await putStep(tx, runId, 'prereq', { items, status: 'staged', history: cur.history ?? [] }, null);
      await audit(tx, who, 'configured.prereq_staged', runId, { kind: item.kind, value: item.value, from: item.from, manual: !!item.manual, rows: item.rows });
      return { staged: item, items };
    });
  }
  async function unstagePrereq(runId, b) {
    allow(user, 'work');
    const run = await runOf(runId); editable(run);
    const cur = await prereqOf(runId);
    if (!cur || cur.status !== 'staged') throw bad('nothing is staged to load first', 409);
    const items = cur.items.filter(i => i.id !== b.id);
    return T(async tx => { await putStep(tx, runId, 'prereq', { ...cur, items }, null); await audit(tx, who, 'configured.prereq_removed', runId, { id: b.id }); return { items }; });
  }
  /** The prerequisite HDL file: the staged values only, one .dat per object, waiting at the usual submit approval. */
  async function prereqHdl(runId) {
    allow(user, 'work');
    const run = await runOf(runId); editable(run);
    const cur = await prereqOf(runId), items = (cur?.status === 'staged' ? cur.items : []).filter(i => !i.manual);
    if (!items.length) throw bad('stage at least one value to load first (Check against Oracle > Load it first)', 409);
    const files = new Map(), comps = [];
    for (const i of items) {
      const t = await cfg.getTemplate(i.template_id);
      if (!files.has(t.dat_file)) { files.set(t.dat_file, { object: t.object_name, t, recs: [] }); comps.push({ id: t.id, name: t.name, object: t.object_name, dat_file: t.dat_file, operation: 'MERGE', records: 0, written: 0, removed: 0, left_out: 0, no_parent: 0, note: null }); }
      files.get(t.dat_file).recs.push({ ...i.record }); comps.find(c => c.dat_file === t.dat_file).records++; comps.find(c => c.dat_file === t.dat_file).written++;
    }
    for (const f of files.values()) f.text = buildDat(f.t, f.recs);
    const dir = `work/${runId}/hdl`, absDir = box().resolve(dir, { mustExist: false });
    mkdirSync(absDir, { recursive: true });
    const moved = archiveHdlDir(absDir, dir);
    const z = zip([...files].map(([name, f]) => ({ name, data: f.text }))), zipName = `DataWiz_${runId.slice(0, 8)}_prerequisites.zip`;
    for (const [name, f] of files) writeFileSync(join(absDir, name), f.text, 'utf8');
    writeFileSync(join(absDir, zipName), z);
    const lines = s => s.split('\n').filter(Boolean).length;
    const summary = { prereq: { items: items.map(i => ({ id: i.id, kind: i.kind, kind_label: i.kind_label, value: i.value, from: i.from, object: i.object })) },
      written: items.length, left_out: 0, removed: 0,
      lines: [...files.values()].reduce((n, f) => n + lines(f.text), 0), files: [...files].map(([name, f]) => ({ name, lines: lines(f.text) })), components: comps, zip: { path: `${dir}/${zipName}`, sha256: sha(z), bytes: z.length } };
    return T(async tx => {
      await repointHdlRows(tx, runId, moved);
      await tx.query('update dw.hdl_file set superseded_at = now() where run_id = $1 and superseded_at is null', [runId]);
      for (const [name, f] of files) await tx.query('insert into dw.hdl_file (tenant_id, run_id, object_name, file_name, line_count, sha256, storage_path) values ($1,$2,$3,$4,$5,$6,$7)', [tx.tenantId, runId, f.object, name, lines(f.text), sha(f.text), `${dir}/${name}`]);
      await tx.query("insert into dw.hdl_file (tenant_id, run_id, object_name, file_name, line_count, sha256, storage_path) values ($1,$2,'(zip)',$3,$4,$5,$6)", [tx.tenantId, runId, zipName, summary.lines, sha(z), `${dir}/${zipName}`]);
      await putStep(tx, runId, 'hdl', summary, { left_out: [], components: {} });
      await putStep(tx, runId, 'prereq', { ...cur, status: 'generated', zip_sha256: summary.zip.sha256 }, null);
      // The same submit gate as every load: an approver approves this exact zip, then a person presses Load to Oracle.
      const detail = { zip: summary.zip, results: Object.fromEntries(comps.map(c => [c.object, { records: c.records, written: c.written, rejected: 0 }])), notes: ['Prerequisites of this migration: loaded first, then the migration goes on.'], configured: true, prereq: true };
      await tx.query("update dw.run_stage_state set status = 'done', finished_at = now() where run_id = $1 and stage = 'map'", [runId]);
      await tx.query("update dw.run_stage_state set status = 'waiting_approval', started_at = coalesce(started_at, now()), detail = $2::jsonb where run_id = $1 and stage = 'transform'", [runId, JSON.stringify(detail)]);
      await tx.query("update dw.migration_run set current_stage = 'transform', status = 'waiting_approval', updated_at = now() where id = $1", [runId]);
      await audit(tx, who, 'hdl.written', runId, { configured: true, prerequisites: items.map(i => `${i.kind}:${i.value}`), files: [...[...files].map(([name, f]) => ({ file: name, sha256: sha(f.text) })), { file: zipName, sha256: sha(z) }] });
      return summary;
    });
  }
  /**
   * After Oracle has loaded the prerequisites: the migration goes back to its dependent load, in the same run. The values
   * are checked against Oracle again (now date by date), and when nothing is left to fix the HDL is generated at once and
   * waits at its submit approval. Nothing is approved or sent here.
   */
  async function resumeAfterPrereq(runId, ctx) {
    allow(user, 'work');
    const run = await runOf(runId);
    if (run.status === 'cancelled') throw bad('this migration was stopped', 409);
    const all = await allSteps(runId), h = all.hdl?.summary, cur = all.prereq?.summary;
    if (!h?.prereq || !cur) throw bad('this migration has no prerequisite load to follow', 409);
    if (!['results', 'closed'].includes(run.current_stage)) throw bad('the migration goes on once Oracle has finished loading the prerequisites', 409);
    let res = null; try { res = await ctx.oracle.call('get_results', { run_id: runId, limit: 500 }); } catch (e) { res = { error: e.message }; }
    if (res?.finished === false) throw bad('Oracle is still loading the prerequisites', 409);
    const failed = (res?.objects ?? []).reduce((n, o) => n + (o.failed || 0), 0), loaded = (res?.objects ?? []).reduce((n, o) => n + (o.loaded || 0), 0);
    const done = { at: new Date().toISOString(), items: h.prereq.items, loaded, failed, refused: (res?.records ?? []).filter(r => r.status === 'failed').slice(0, 50).map(r => ({ object: r.object, key: r.key, message: r.message })) };
    await T(async tx => {
      await putStep(tx, runId, 'prereq', { items: [], status: failed ? 'partly_loaded' : 'loaded', last: done, history: [...(cur.history ?? []), done] }, null);
      await tx.query("delete from dw.cfg_run_step where run_id = $1 and step = any(array['hdl','oracle'])", [runId]);
      await tx.query('update dw.hdl_file set superseded_at = now() where run_id = $1 and superseded_at is null', [runId]);
      await tx.query("update dw.run_stage_state set status = 'pending', detail = '{}'::jsonb, started_at = null, finished_at = null where run_id = $1 and stage = any(array['transform','upload','results','closed'])", [runId]);
      await tx.query("update dw.run_stage_state set status = 'running', finished_at = null where run_id = $1 and stage = 'map'", [runId]);
      await tx.query("update dw.migration_run set current_stage = 'map', status = 'active', updated_at = now() where id = $1", [runId]);
      await audit(tx, who, 'configured.prereq_resumed', runId, { loaded, failed, values: h.prereq.items.map(i => `${i.kind}:${i.value}`) });
    });
    // The dependent load, at once: checked again against Oracle, and generated if nothing is left to fix.
    let check = null, generated = null, next;
    try { check = await oracleCheck(runId, ctx); } catch (e) { check = { error: e.message }; }
    if (failed) next = `Oracle refused ${failed} of the prerequisites. The migration is back at its own load: pick an existing value for the rows that use them, or stage them again.`;
    else if (check?.groups?.length) next = `${check.groups.length} value${check.groups.length === 1 ? ' is' : 's are'} still not in Oracle on the rows' dates; fix them below, then generate the HDL file.`;
    else {
      try { generated = await generateHdl(runId, {}, ctx); next = 'The prerequisites are in Oracle. The HDL file of this migration is generated again and waits for its submit approval.'; }
      catch (e) { next = `The prerequisites are in Oracle. ${e.message}`; }
    }
    return { resumed: true, loaded, failed, generated: !!generated, hdl: generated ? { zip: generated.zip, lines: generated.lines, components: generated.components } : null, check: check?.summary ?? null, next };
  }
  /** Field-level reconciliation with Oracle (D-112). */
  const transformed = async (c, st) => { const { t, records } = await mapped(c, st), snap = await cfg.snapshot(t.id); return transform(records, snap.trules, { xrefs: snap.xrefs, actions: snap.actions, pending: snap.pending, fields: t.fields }).records; };
  const FR = createFieldRecon({ T, who, user, cfg, box, runOf, componentsOf, allSteps, stepsFor, stepResult, source, mapped, transformed, reconciliation, loads, lookupVia, connected });
  return { assignments, treeIssues, recon: FR, lookup: lookupVia, dashboard, proof, proofOf, start, setSource, allParts: CF.allParts, editRecord, oracleCheck, applyFixes, loadFixes, reopenForFixes, startLearningLoad2, cancelRound, fixLog, hdlView, loads, createFirst, prereqForm, stagePrereq, unstagePrereq, prereqHdl, resumeAfterPrereq, removeComponent, suggest, setMapping, approveMapping, prevalidate, applyTransformations, generateHdl, view, preview, details, recordsCsv, outputCsv, reconciliation, report, list, issuesFor };
}
