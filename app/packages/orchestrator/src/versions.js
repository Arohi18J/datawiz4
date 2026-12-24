// Every version of a migration's files and reports, for download again at any time (D-102, D-105).
// Inputs: every file a part of the migration was read from, the upload and each corrected copy DataWiz made (the source
// step keeps their history; the files are never changed or deleted). Audit log: the migration's own log as CSV, saved
// at each HDL generation and load, and downloadable as it is now.
// HDL: each generation's zip and .dat files (dw.hdl_file keeps every one; older files live under hdl/versions/).
// Reports: a copy is saved (dw.run_report) whenever a report is made and its content differs from the last saved copy of
// that kind, so the report as it was before a fix, after a load, and so on, can all be downloaded later.
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { Sandbox, audit } from '@datawiz/core';
import { unzip } from '@datawiz/hdl';
import { AccessError, allow } from './access.js';

const sha = b => createHash('sha256').update(b).digest('hex');
// What a report says, without the time it was made: Excel files carry their creation time inside (docProps), so those parts
// are left out of the comparison; anything else is compared byte for byte.
export function contentHash(buf) {
  if (buf.length > 4 && buf[0] === 0x50 && buf[1] === 0x4b) {
    try {
      const h = createHash('sha256');
      for (const e of unzip(buf).filter(e => !/^docProps\//i.test(e.name)).sort((a, b) => a.name.localeCompare(b.name))) h.update(e.name).update('\0').update(e.data).update('\0');
      return h.digest('hex');
    } catch { /* not a zip after all */ }
  }
  return sha(buf);
}
// The bytes on disk must be the version's own (D-105): a file made before DataWiz kept older files may have been written
// over by a later version under the same name. Fingerprints are cached by path, size and time.
const shaCache = new Map();
function shaOf(abs) {
  try { const st = statSync(abs), k = `${abs}|${st.size}|${st.mtimeMs}`; if (!shaCache.has(k)) { if (shaCache.size > 5000) shaCache.clear(); shaCache.set(k, sha(readFileSync(abs))); } return shaCache.get(k); } catch { return null; }
}
// Where a version's file may be kept: its own path, else any file of the run's HDL folders with the same fingerprint.
function findVersion(absPath, absHdlDir, want) {
  if (shaOf(absPath) === want) return absPath;
  const walk = d => { let out = []; try { for (const e of readdirSync(d, { withFileTypes: true })) out = e.isDirectory() ? out.concat(walk(join(d, e.name))) : out.concat(join(d, e.name)); } catch { /* none */ } return out; };
  return walk(absHdlDir).find(f => shaOf(f) === want) ?? null;
}
const safeName = n => String(n).replace(/[^A-Za-z0-9._ -]/g, '_').slice(0, 120);

export function createVersions({ store, user, dataRoot }) {
  const T = fn => store.withTenant(user.tenant_id, fn);
  const box = () => new Sandbox(user.tenant_id, dataRoot);
  const runExists = async runId => { if (!(await T(async tx => (await tx.query('select 1 from dw.migration_run where id = $1', [runId])).rows[0]))) throw new AccessError('migration not found', 404); };

  /** Saves a copy of a report that was just made, unless it is the same as the last saved copy of that kind. Never throws. */
  async function saveReport(runId, kind, label, { buffer, name }) {
    try {
      const hash = contentHash(buffer);
      return await T(async tx => {
        const last = (await tx.query('select id, content_hash from dw.run_report where run_id = $1 and kind = $2 order by created_at desc limit 1', [runId, kind])).rows[0];
        if (last?.content_hash === hash) return { id: last.id, saved: false };
        const when = new Date().toISOString().replace(/[:.]/g, '-');
        const path = `work/${runId}/reports/${when}_${safeName(name)}`;
        const abs = box().resolve(path, { mustExist: false });
        mkdirSync(dirname(abs), { recursive: true });
        writeFileSync(abs, buffer, { flag: 'wx' });
        const row = (await tx.query('insert into dw.run_report (tenant_id, run_id, kind, label, file_name, content_hash, sha256, bytes, storage_path, made_by) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) returning id',
          [user.tenant_id, runId, kind, label, name, hash, sha(buffer), buffer.length, path, user.display_name || `user:${user.id}`])).rows[0];
        return { id: row.id, saved: true };
      });
    } catch (e) { return { saved: false, error: e.message }; }
  }

  // The input files of each part, oldest first: the history kept by the source step, then the current one.
  async function inputsOf(tx, runId) {
    const steps = (await tx.query("select step, summary from dw.cfg_run_step where run_id = $1 and (step = 'source' or step like 'source:%') order by step", [runId])).rows;
    return steps.map(s => {
      const m = s.summary || {}, all = [...(m.history ?? []), { version: m.version ?? 1, file: m.file, sha256: m.sha256, rows: m.rows, current: true }];
      return { step: s.step, part: m.template ?? s.step, versions: all.filter(v => v.file).map((v, i) => ({ id: `input:${s.step}:${v.version ?? i + 1}`, version: v.version ?? i + 1, name: String(v.file).split('/').pop(),
        path: v.file, rows: v.rows ?? null, sha256: v.sha256 ?? null, current: !!v.current, replaced_at: v.replaced_at ?? null })) };
    });
  }
  /** The migration's audit log as CSV (oldest first): when, who, what, and the details DataWiz recorded. */
  async function auditCsv(runId) {
    allow(user, 'work'); await runExists(runId);
    const rows = await T(async tx => (await tx.query(`select l.at, coalesce(u.display_name, l.actor) as who, l.action, l.detail from dw.audit_log l left join dw.app_user u on l.actor = 'user:' || u.id::text
      where l.target = $1 or l.target like $1 || '/%' or (l.action like 'oracle.%' and l.target in (select id::text from dw.data_set_submission where run_id = $2::uuid)) order by l.id`, [runId, runId])).rows);
    const q = v => (/[",\n\r]/.test(String(v)) ? `"${String(v).replace(/"/g, '""')}"` : String(v));
    const text = [['When', 'Who', 'What', 'Details'], ...rows.map(r => [new Date(r.at).toISOString(), r.who ?? '', r.action, r.detail ? JSON.stringify(r.detail) : ''])].map(l => l.map(q).join(',')).join('\r\n');
    return { buffer: Buffer.from(`\ufeff${text}\r\n`, 'utf8'), name: `audit log ${runId.slice(0, 8)}.csv`, entries: rows.length };
  }
  /** Saves the audit log as it is now (a new version only when it changed). */
  async function snapshotAudit(runId) { try { const a = await auditCsv(runId); return saveReport(runId, 'audit', 'Audit log', a); } catch (e) { return { saved: false, error: e.message }; } }

  // A name of its own for each HDL version's download (DW-0056_HDL_v10_2026-12-22_2332.zip): every version used to download
  // as the same DataWiz_<id>.zip and Position.dat. Only the downloaded file's name changes; the .dat inside the zip keeps the
  // name Oracle needs (Position.dat), and the stored files are untouched.
  const refName = async runId => { const r = await T(async tx => (await tx.query('select run_no from dw.migration_run where id = $1', [runId])).rows[0]); return r?.run_no ? `DW-${String(r.run_no).padStart(4, '0')}` : String(runId).slice(0, 8); };
  const stamp = d => { const x = new Date(d); const p = n => String(n).padStart(2, '0'); return `${x.getFullYear()}-${p(x.getMonth() + 1)}-${p(x.getDate())}_${p(x.getHours())}${p(x.getMinutes())}`; };
  const hdlName = (ref, version, at, file) => (/\.zip$/i.test(file) ? `${ref}_HDL_v${version}_${stamp(at)}${/_prerequisites\.zip$/i.test(file) ? '_prerequisites' : ''}.zip` : `${ref}_HDL_v${version}_${file}`);

  /** Every version of the migration's inputs, HDL output and reports, newest first. */
  async function list(runId) {
    allow(user, 'work'); await runExists(runId);
    const { hdl, reports, inputs, loads } = await T(async tx => ({ inputs: await inputsOf(tx, runId),
      loads: (await tx.query(`select s.id, s.status, s.zip_sha256, s.submitted_at, s.finished_at,
          coalesce((select sum(total) from dw.bo_status b where b.submission_id = s.id), 0)::int total, coalesce((select sum(loaded) from dw.bo_status b where b.submission_id = s.id), 0)::int loaded,
          coalesce((select sum(failed) from dw.bo_status b where b.submission_id = s.id), 0)::int failed
        from dw.data_set_submission s where s.run_id = $1 order by s.submitted_at, s.id`, [runId])).rows,
      hdl: (await tx.query('select id, object_name, file_name, line_count, sha256, storage_path, created_at, superseded_at from dw.hdl_file where run_id = $1 order by created_at, object_name', [runId])).rows,
      reports: (await tx.query('select id, kind, label, file_name, bytes, storage_path, made_by, created_at from dw.run_report where run_id = $1 order by created_at desc', [runId])).rows
    }));
    const has = p => { try { return existsSync(box().resolve(p, { mustExist: false })); } catch { return false; } };
    let hdlDir = null; try { hdlDir = box().resolve(`work/${runId}/hdl`, { mustExist: false }); } catch { /* none */ }
    const kept = r => { try { return !!findVersion(box().resolve(r.storage_path, { mustExist: false }), hdlDir, r.sha256); } catch { return false; } };
    // Rows written together (one generation) share their created_at.
    const gens = new Map();
    for (const r of hdl) { const k = new Date(r.created_at).toISOString(); if (!gens.has(k)) gens.set(k, { created_at: r.created_at, zip: null, dat: [], current: !r.superseded_at, replaced_at: r.superseded_at }); const g = gens.get(k); if (r.object_name === '(zip)') g.zip = r; else g.dat.push(r); }
    const ref = await refName(runId);
    const versions = [...gens.values()].filter(g => g.zip).map((g, i) => ({
      version: i + 1, id: g.zip.id, created_at: g.created_at, current: g.current, replaced_at: g.replaced_at, lines: Number(g.zip.line_count), sha256: g.zip.sha256,
      zip: { id: g.zip.id, name: hdlName(ref, i + 1, g.created_at, g.zip.file_name), stored_name: g.zip.file_name, available: kept(g.zip) },
      dat: g.dat.map(d => ({ id: d.id, name: hdlName(ref, i + 1, g.created_at, d.file_name), stored_name: d.file_name, object: d.object_name, lines: Number(d.line_count), available: kept(d) }))
    })).reverse();
    // Which HDL version each load sent, by the zip's fingerprint.
    const vOf = new Map(versions.map(x => [x.sha256, x.version]));
    // Number report versions per kind (1 = the first one made).
    const count = {}, byKind = {};
    for (const r of [...reports].reverse()) { count[r.kind] = (count[r.kind] ?? 0) + 1; byKind[r.id] = count[r.kind]; }
    return {
      loads: loads.map((l, i) => ({ load: i + 1, id: l.id, status: l.status, submitted_at: l.submitted_at, finished_at: l.finished_at, total: l.total, loaded: l.loaded, failed: l.failed,
        hdl_version: vOf.get(l.zip_sha256) ?? null, finished: ['completed', 'completed_with_errors', 'failed', 'stopped'].includes(l.status) })).reverse(),
      inputs: inputs.map(p => ({ part: p.part, versions: p.versions.map(({ path, ...v }) => ({ ...v, available: has(path) })).reverse() })),
      hdl: versions,
      reports: reports.map(r => ({ id: r.id, kind: r.kind, label: r.label, version: byKind[r.id], latest: byKind[r.id] === count[r.kind], name: r.file_name, bytes: Number(r.bytes), made_by: r.made_by, created_at: r.created_at, available: has(r.storage_path) }))
    };
  }

  /** One saved file: an input version (input:<step>:<version>), an HDL zip or .dat (dw.hdl_file id) or a saved report (dw.run_report id). */
  async function file(runId, id) {
    allow(user, 'work');
    if (String(id).startsWith('input:')) {
      const v = (await T(tx => inputsOf(tx, runId))).flatMap(p => p.versions).find(x => x.id === id);
      if (!v) throw new AccessError('that input version is not part of this migration', 404);
      let abs; try { abs = box().resolve(v.path); } catch { abs = null; }
      if (!abs || !existsSync(abs)) throw new AccessError('this input file is no longer in the project\'s files', 410);
      const buffer = readFileSync(abs);
      await T(tx => audit(tx, `user:${user.id}`, 'input.version_downloaded', runId, { file: v.name, version: v.version, sha256: v.sha256 }));
      return { buffer, name: v.name, type: /\.xlsx$/i.test(v.name) ? 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' : /\.csv$/i.test(v.name) ? 'text/csv; charset=utf-8' : 'application/octet-stream' };
    }
    if (!/^[0-9a-f-]{36}$/i.test(String(id))) throw new AccessError('that version is not part of this migration', 404);
    const row = await T(async tx => (await tx.query("select file_name, storage_path, sha256, case when object_name = '(zip)' then 'zip' else 'dat' end as type from dw.hdl_file where run_id = $1 and id = $2", [runId, id])).rows[0]
      ?? (await tx.query("select file_name, storage_path, sha256, 'report' as type from dw.run_report where run_id = $1 and id = $2", [runId, id])).rows[0]);
    if (!row) throw new AccessError('that version is not part of this migration', 404);
    let abs; try { abs = box().resolve(row.storage_path, { mustExist: false }); } catch { abs = null; }
    // Never a different file under the same name: the bytes must have this version's fingerprint.
    if (abs && row.type !== 'report') { let dir = null; try { dir = box().resolve(`work/${runId}/hdl`, { mustExist: false }); } catch { /* none */ } abs = findVersion(abs, dir, row.sha256); }
    if (!abs || !existsSync(abs)) throw new AccessError('DataWiz did not keep this version: it was made before DataWiz kept older files, and a later version was written over it. Its load results and error report are still available under Loads to Oracle.', 410);
    const buffer = readFileSync(abs);
    await T(tx => audit(tx, `user:${user.id}`, row.type === 'report' ? 'report.version_downloaded' : 'hdl.downloaded', runId, { file: row.file_name, sha256: row.sha256, version: id }));
    const type = row.type === 'zip' ? 'application/zip' : row.type === 'dat' ? 'text/plain; charset=utf-8'
      : /\.xlsx$/i.test(row.file_name) ? 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' : /\.csv$/i.test(row.file_name) ? 'text/csv; charset=utf-8' : 'application/octet-stream';
    let name = row.file_name;
    if (row.type !== 'report') { const h = (await list(runId)).hdl.flatMap(v => [v.zip, ...v.dat]).find(x => x.id === id); if (h) name = h.name; }
    return { buffer, name, type };
  }

  return { saveReport, list, file, auditCsv, snapshotAudit };
}
