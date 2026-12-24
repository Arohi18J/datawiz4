// The guided, template-driven migration (D-077): which business objects can be loaded and how, the Excel template, the
// validation summary and report, proceeding with valid records only, exit and reprepare, and reconciliation.
// Built on the pipeline's own stages and gates: nothing here approves, submits or changes Oracle.
import { audit, catalogFor } from '@datawiz/core';
import { objectGuide, operationsFor, supportOf, templateColumns } from '@datawiz/hdl';
import { templateWorkbook, validationWorkbook, reconciliationWorkbook } from '@datawiz/files-mcp/src/workbooks.js';

const err = (message, status) => Object.assign(new Error(message), { status });
const pct = (a, b) => (b ? Math.round((a / b) * 1000) / 10 : 0);

export function createGuided({ store, user }) {
  const T = fn => store.withTenant(user.tenant_id, fn);
  const catalog = () => T(tx => catalogFor(tx));

  /** Every business object, how far it is supported, and the operations it offers. */
  async function objects() { return objectGuide(await catalog()); }

  /** The Excel template for an object and operation (business-friendly columns; DataWiz writes the HDL from it). */
  async function template(object, operation = 'create') {
    const cat = await catalog();
    if (!cat.objects[object]) throw err(supportOf(object) ? `${supportOf(object).label ?? object} is not supported yet` : `unknown business object ${object}`, 404);
    if (!operationsFor(cat, object).includes(operation)) throw err(`${object} records can only be created with DataWiz for now`, 409);
    const t = await templateWorkbook(cat, object, operation);
    await T(tx => audit(tx, `user:${user.id}`, 'template.downloaded', object, { operation }));
    return t;
  }

  /**
   * Validation in numbers, and every finding per record: total records, records without errors (eligible), records with
   * errors, records with warnings only. A finding about the whole file (a required column missing) counts for every record.
   */
  async function findings(ctx, runId) {
    const v = await ctx.pipeline.fixReview(runId);
    if (v.run.current_stage !== 'fix' || !v.review?.issues) throw err('the validation results are shown once the records are checked (the fixes step)', 409);
    const files = v.review.files ?? [];
    const per = [];
    let total = 0, withErrors = 0, warnOnly = 0;
    for (const f of files) {
      const n = (await ctx.files.call('sample_rows', { path: f.path, n: 1 })).total;
      const mine = v.review.issues.filter(i => i.file_path === f.path);
      const recs = sev => { const s = new Set(); for (const i of mine.filter(i => i.severity === sev)) { if (i.records?.length) i.records.forEach(r => s.add(r)); else if (i.affected_rows >= n) for (let r = 1; r <= n; r++) s.add(r); } return s; };
      const e = recs('error'), w = recs('warning');
      total += n; withErrors += e.size; warnOnly += [...w].filter(r => !e.has(r)).length;
      per.push({ path: f.path, object: f.object, total: n, error_records: [...e].sort((a, b) => a - b), warning_records: [...w].filter(r => !e.has(r)).length });
    }
    const errors = v.review.issues.filter(i => i.severity === 'error'), warnings = v.review.issues.filter(i => i.severity === 'warning');
    return { run: v.run, round: v.review.rounds ?? 0, issues: v.review.issues, files: per,
      summary: { total, valid: total - withErrors, with_errors: withErrors, warnings_only: warnOnly, eligible: total - withErrors, errors: errors.length, warnings: warnings.length } };
  }

  /** The validation report as Excel: one line per record and finding, with the value, the problem and the fix. */
  async function validationReport(ctx, runId) {
    const f = await findings(ctx, runId);
    const lines = [];
    for (const i of f.issues) {
      const recs = (i.records?.length ? i.records : []).slice(0, 5000);
      const keyOf = {}, valOf = {};
      for (let k = 0; k < recs.length; k += 100) {
        const part = recs.slice(k, k + 100);
        const r = await ctx.files.call('sample_rows', { path: i.file_path, records: part }).catch(() => null);
        if (!r) continue;
        r.records.forEach((n, j) => { const row = r.rows[j]; keyOf[n] = row[r.columns[0]]; valOf[n] = i.column ? row[i.column] : null; });
      }
      const base = { column: i.column ?? i.needs_value ?? '', description: `${i.title}. ${i.detail ?? ''}`.trim(), suggestion: i.recommendation ?? '', severity: i.severity, file: i.file_path.split('/').pop(), code: i.code };
      if (!recs.length) lines.push({ ...base, row: 'all', record: '(whole file)', value: '' });
      for (const n of recs) lines.push({ ...base, row: n + 1, record: keyOf[n] ?? `record ${n}`, value: valOf[n] ?? '' });
    }
    lines.sort((a, b) => (a.row === 'all' ? -1 : b.row === 'all' ? 1 : a.row - b.row));
    const s = f.summary;
    const buffer = await validationWorkbook({ title: `Validation report: ${f.run.name ?? 'migration'}`,
      summary: { 'Business object': f.run.object_name ?? '', Operation: f.run.operation ?? '', 'Total records': s.total, 'Valid records': s.valid, 'Records with errors': s.with_errors,
        'Records with warnings only': s.warnings_only, 'Eligible to load': s.eligible, 'Source row': 'the row in your spreadsheet (row 1 holds the headings)', Created: new Date().toISOString().slice(0, 16).replace('T', ' ') + ' UTC' },
      findings: lines });
    await T(tx => audit(tx, `user:${user.id}`, 'validation.report_downloaded', runId, { findings: lines.length }));
    return { buffer, file_name: `DataWiz_validation_${runId.slice(0, 8)}.xlsx` };
  }

  /**
   * Proceed with valid records only. Without confirm: what would be included and left out, and what that means. With
   * confirm (and the round the person looked at): the records with errors are left out as a recorded fix round; the rest is
   * checked again, so records that depended on a left-out record are reported rather than loaded. Never silent.
   */
  async function validOnly(ctx, runId, { confirm = false, expected_round } = {}) {
    const f = await findings(ctx, runId);
    const out = f.files.filter(x => x.error_records.length);
    const preview = { included: f.summary.eligible, excluded: f.summary.with_errors, total: f.summary.total,
      files: f.files.map(x => ({ path: x.path, object: x.object, total: x.total, excluded: x.error_records.length, excluded_records: x.error_records.slice(0, 200) })),
      impact: [`${f.summary.with_errors} of ${f.summary.total} records have errors and will not be loaded in this migration.`,
        'They stay in the validation report; correct them and load them in a new migration.',
        'The remaining records are checked again: a record that refers to a left-out record is reported before anything is sent.'],
      round: f.round };
    if (!out.length) return { ...preview, nothing_to_exclude: true };
    if (!confirm) return preview;
    if (expected_round == null || Number(expected_round) !== f.round) throw err('the findings changed since you looked; review the counts again', 409);
    await T(tx => audit(tx, `user:${user.id}`, 'records.valid_only', runId, { excluded: f.summary.with_errors, included: f.summary.eligible }));
    const r = await ctx.pipeline.chooseFixes(runId, { expected_round: f.round, exclude_records: out.map(x => ({ path: x.path, records: x.error_records })),
      ignore: [], codes: [] });
    return { ...preview, applied: true, steps: r };
  }

  /** Exit and reprepare the file: the run is paused (nothing is lost or sent) and a new migration can take the corrected file. */
  async function reprepare(ctx, runId, note) {
    const run = (await ctx.storeTools.call('get_run_state', { run_id: runId })).run;
    if (!run.guided) throw err('exit and reprepare is part of the guided migration', 409);
    if (!['scope', 'verify', 'fix', 'map'].includes(run.current_stage)) throw err('a migration can be paused to reprepare its file before the HDL file is approved', 409);
    const r = await ctx.pipeline.pause(runId, note || 'Exited to reprepare the file');
    return { ...r, next: { object_name: run.object_name, operation: run.operation, previous_run_id: runId } };
  }

  /**
   * Reconciliation: source records, records sent, loaded, failed, left out, to investigate; record by record with Oracle's
   * outcome; and, for objects DataWiz can look up, whether each loaded record is now found in Oracle (independently verified).
   */
  async function reconciliation(ctx, runId) {
    const run = (await ctx.storeTools.call('get_run_state', { run_id: runId })).run;
    const src = await T(async tx => (await tx.query("select coalesce(sum(row_count), 0)::int n from dw.source_file where run_id = $1 and path not like 'work/%'", [runId])).rows[0].n);
    const tr = await T(async tx => (await tx.query("select detail from dw.run_stage_state where run_id = $1 and stage = 'transform'", [runId])).rows[0]?.detail ?? {});
    const fix = await T(async tx => (await tx.query("select detail from dw.run_stage_state where run_id = $1 and stage = 'fix'", [runId])).rows[0]?.detail ?? {});
    const kept = (fix.last_fix?.outputs || []).reduce((n, o) => n + (o.rows_out ?? 0), 0), cameIn = (fix.last_fix?.outputs || []).reduce((n, o) => n + (o.rows_in ?? 0), 0);
    const leftOutAtFix = cameIn ? cameIn - kept : 0;
    const written = Object.values(tr.results || {}).reduce((n, x) => n + (x.written ?? 0), 0);
    const rejected = Object.values(tr.results || {}).reduce((n, x) => n + (x.rejected?.length ?? 0), 0);
    const sub = await T(async tx => (await tx.query('select content_id, request_id, status, submitted_at, finished_at from dw.data_set_submission where run_id = $1 order by submitted_at desc limit 1', [runId])).rows[0] ?? null);
    let res = null;
    if (sub) res = await ctx.oracle.call('get_results', { run_id: runId, limit: 500 }).catch(e => ({ finished: false, message: e.message }));
    const records = [];
    if (res?.finished) {
      for (let off = 0; ; off += 500) {
        const page = off ? await ctx.oracle.call('get_results', { run_id: runId, limit: 500, offset: off }) : res;
        records.push(...page.records); if (page.records.length < 500 || records.length >= 20000) break;
      }
    }
    const loaded = res?.finished ? res.objects.reduce((n, o) => n + o.loaded, 0) : 0, failed = res?.finished ? res.objects.reduce((n, o) => n + o.failed, 0) : 0;
    // Independent verification: each loaded record is looked up in Oracle (read only), for objects DataWiz can look up.
    const kind = supportOf(run.object_name)?.oracle_kind;
    let verified = null;
    if (res?.finished && kind && loaded) {
      verified = { checked: 0, found: 0, not_found: 0, unavailable: false };
      for (const r of records.filter(x => x.status === 'loaded').slice(0, 200)) {
        const key = String(r.key ?? '').replace(/ \(line \d+\)$/, '');
        const hit = await ctx.oracle.call('lookup_reference', { kind, value: key, limit: 5 }).catch(() => ({ unavailable: true }));
        if (hit.unavailable) { verified.unavailable = true; break; }
        verified.checked++;
        const ok = (hit.items || []).some(x => Object.values(x).map(String).includes(key));
        r.verified = ok ? 'found in Oracle' : 'not found'; ok ? verified.found++ : verified.not_found++;
      }
    }
    const investigate = (res?.finished ? Math.max(0, written - loaded - failed) : 0) + (verified?.not_found ?? 0);
    const summary = {
      source_records: src, left_out_before_load: leftOutAtFix + rejected, submitted: sub ? written : 0, accepted_by_oracle: sub && sub.content_id ? written : 0,
      loaded, failed, to_investigate: investigate, success_pct: pct(loaded, sub ? written : 0),
      verified_in_oracle: verified ? verified.found : null, verification: verified ? (verified.unavailable ? 'Oracle could not be asked; the counts are Oracle\'s load results' : `${verified.found} of ${verified.checked} loaded records looked up and found in Oracle`) : (kind ? 'after the load' : 'not available for this object: the counts are Oracle\'s load results'),
      content_id: sub?.content_id ?? null, request_id: sub?.request_id ?? null, submission_status: sub?.status ?? null, finished: !!res?.finished
    };
    const rows = records.map(r => ({ source_key: r.key, oracle_key: r.status === 'loaded' ? String(r.key ?? '').replace(/ \(line \d+\)$/, '') : '', status: r.status === 'loaded' ? 'Loaded' : 'Failed',
      verified: r.verified ?? (r.status === 'loaded' ? (kind ? 'not checked' : 'n/a') : ''), error: r.message ?? '', action: r.status === 'loaded' ? '' : 'Correct the record and load it again in a new migration (DataWiz proposes corrections on the results step).' }));
    return { run: { id: run.id, name: run.name, object_name: run.object_name, operation: run.operation, stage: run.current_stage }, summary, records: rows,
      notes: ['Accepted means Oracle received the file; loaded means Oracle\'s import and load finished for the record; verified means DataWiz looked the record up in Oracle afterwards.',
        'BI Publisher reports are not used: none is deployed on this pod. Verification uses Oracle\'s REST lookups (read only).'] };
  }

  async function reconciliationReport(ctx, runId) {
    const r = await reconciliation(ctx, runId);
    const s = r.summary;
    const buffer = await reconciliationWorkbook({ title: `Reconciliation: ${r.run.name ?? 'migration'}`,
      summary: { 'Business object': r.run.object_name ?? '', Operation: r.run.operation ?? '', 'Source records': s.source_records, 'Left out before loading': s.left_out_before_load,
        'Submitted to Oracle': s.submitted, 'Accepted by Oracle': s.accepted_by_oracle, 'Loaded': s.loaded, 'Failed': s.failed, 'To investigate': s.to_investigate, 'Success %': s.success_pct,
        'Verified in Oracle': s.verified_in_oracle ?? 'n/a', 'Verification': s.verification, 'Content ID': s.content_id ?? '', 'Load request ID': s.request_id ?? '' },
      records: r.records });
    await T(tx => audit(tx, `user:${user.id}`, 'reconciliation.downloaded', runId, { records: r.records.length }));
    return { buffer, file_name: `DataWiz_reconciliation_${runId.slice(0, 8)}.xlsx` };
  }

  /** The fields of an object's template: required or not, format, characters allowed, length and examples. */
  async function fields(object, operation = 'create') {
    const cat = await catalog();
    if (!cat.objects[object]) throw err(`unknown business object ${object}`, 404);
    if (!operationsFor(cat, object).includes(operation)) throw err(`${object} can't be updated by DataWiz yet`, 409);
    return { object, operation, columns: templateColumns(cat, object, operation).map(({ codes, ...c }) => ({ ...c, codes: codes.slice(0, 50), code_count: codes.length })) };
  }

  return { objects, template, fields, findings, validationReport, validOnly, reprepare, reconciliation, reconciliationReport };
}
