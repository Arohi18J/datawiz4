// Field-level reconciliation (D-112): every value the client supplied, set beside the value Oracle holds after the load.
// It reads Oracle only (by each record's own key, on the record's own date), keeps every reconciliation as its own version
// (encrypted, in parts of 200 records), shows progress, and can be continued where it stopped. Load success and
// reconciliation success are counted apart. Used by configured.js, which hands in its own steps.
import { audit } from '@datawiz/core';
import { flex, client } from '@datawiz/hdl';
import { readTable } from '@datawiz/files-mcp/src/readers.js';
import { AccessError, allow } from './access.js';
import { grid, toCsvText } from './configuration.js';
import { oracleLists } from './instancecheck.js';
import { COMPONENTS, EQUIVALENCES, RESULT, compareValue, equivalences, flatRow, idNames, locate, oracleValue, dayOf } from './fieldcompare.js';

const bad = (m, s = 400) => new AccessError(m, s);
const BATCH = 200, KEYS = 20, AT_ONCE = 4, UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const S = v => (v == null ? '' : String(v)), U = v => S(v).trim().toUpperCase(), today = () => new Date().toISOString().slice(0, 10);
const running = new Set(); // reconciliations this process is working on: any other "running" one was cut off
export const COMPARE_COLUMNS = ['Record Key', 'Attribute', 'Source Value', 'Oracle Value', 'Comparison Result', 'Rule or reason', 'Business object', 'Source row'];
export const errorCode = m => /\b((?:ORA|FND|PER|HRC|HRX|PAY|JBO|ANC|CMP|IRC|WLF|PJF)[-_][A-Z0-9_-]*\d[\w-]*)/.exec(S(m))?.[1] ?? '';

export function createFieldRecon({ T, who, user, cfg, box, runOf, componentsOf, allSteps, stepsFor, stepResult, source, mapped, transformed, reconciliation, loads, lookupVia, connected }) {
  const nameOfWho = async list => T(async tx => new Map((await tx.query("select 'user:' || id::text who, display_name from dw.app_user where 'user:' || id::text = any($1)", [[...new Set(list.filter(Boolean))]])).rows.map(r => [r.who, r.display_name])));

  /** The client's own file of a part, as it was uploaded (before any correction on screen): { columns, rows, at(field), file }. */
  async function original(c, st) {
    const s = st.source.summary, note = s.client;
    if (note?.made_from) return { derived: note.made_from };
    if (note) {
      const { templates } = await cfg.listTemplates(), root = (() => { let t = templates.find(x => x.id === c.id); while (t?.parent_id && templates.some(x => x.id === t.parent_id)) t = templates.find(x => x.id === t.parent_id); return t; })();
      const i = templates.indexOf(root), tree = templates.filter((t, k) => k === i || (k > i && !templates.slice(i + 1, k + 1).some(x => x.depth <= root.depth)));
      const plan = await cfg.planOf(tree, { every: true }), part = plan?.parts.find(p => p.template_id === c.id), abs = box().resolve(note.file), t = grid(/csv$/i.test(note.file) ? await readTable(abs) : await readTable(abs, { sheet: note.sheet }));
      const index = part ? client.sheetIndex(part, t) : {};
      return { file: `${note.file}, sheet ${note.sheet}`, columns: t.columns, rows: t.rows, at: f => index[f] ?? -1 };
    }
    const all = [...(s.history ?? []), { file: s.file, version: s.version ?? 1 }], first = all.filter(x => !/ \(edited v\d+[^)]*\)\.csv$/.test(x.file)).at(-1) ?? all.at(-1);
    const t = grid(await readTable(box().resolve(first.file))), m = new Map(st.mapping.summary.mappings.filter(x => x.source).map(x => [x.field, x.source]));
    return { file: first.file, columns: t.columns, rows: t.rows, at: f => (m.has(f) ? t.columns.indexOf(m.get(f)) : -1) };
  }

  /** Everything to compare, in a fixed order: the records DataWiz sent, with the values as supplied and as written. */
  async function plan(run, ctx) {
    const rec = await reconciliation(run.id, ctx), all = await allSteps(run.id), comps = await componentsOf(run), out = [], tops = new Map(), sources = [];
    const whoIs = new Set();
    for (const c of comps) {
      const st = stepsFor(all, c.key); if (!st.source || !st.mapping?.summary.approved_by || !st.transform) continue;
      const t = await cfg.getTemplate(c.id), tr = await transformed(c, st), log = await stepResult(run.id, 'transform', c.key), orig = await original(c, st), how = new Map();
      for (const x of log?.changes ?? []) { const k = `${x.row}|${x.field}`; if (!how.has(k)) how.set(k, []); how.get(k).push(x); if (x.approved_by) whoIs.add(x.approved_by); }
      const lines = new Map(rec.records.filter(r => r.component === c.name).map(r => [r.row, r])), fields = t.fields.map(f => ({ ...f, name: f.field_name, component: c.object_name }));
      sources.push({ component: c.name, orig, st });
      const ids = new Map();
      for (const r of tr) {
        const line = lines.get(r.__row), objKey = COMPONENTS[c.object_name] ? { Grade: 'GradeCode', Job: 'JobCode', Position: 'PositionCode', Location: 'LocationCode', Organization: 'Name', Worker: 'PersonNumber' }[COMPONENTS[c.object_name].object] : null;
        // The key of the record itself, or of the parent the row names by source key.
        const link = Object.keys(r).filter(f => /\(SourceSystemId\)$/.test(f)).map(f => tops.get(U(r[f]))).find(Boolean), top = objKey ? S(COMPONENTS[c.object_name].child ? r[objKey] || link : r[objKey]).trim() : S(link);
        if (r.SourceSystemId) { ids.set(U(r.SourceSystemId), top); }
        const values = [];
        for (const f of fields) {
          if (f.input_type === 'fixed') continue;
          const i = orig.at ? orig.at(f.name) : -1, given = i >= 0 ? S(orig.rows[r.__row - 2]?.[i]) : orig.derived ? '' : '', sent = S(r[f.name]); if (!given.trim()) continue;
          values.push({ f, given, sent, how: how.get(`${r.__row}|${f.name}`) ?? [] });
        }
        out.push({ component: c.name, object: c.object_name, operation: t.operation || 'MERGE', row: r.__row, key: line?.key ?? `row ${r.__row}`, status: line?.status ?? '', again: !!line?.again, reason: line?.reason ?? '', top, rec: r, values, date: dayOf(r.EffectiveStartDate || r.DateFrom || r.DateStart || r.StartDate || '') });
      }
      for (const [k, v] of ids) if (!tops.has(k)) tops.set(k, v);
    }
    const names = await nameOfWho([...whoIs]);
    const words = list => list.map(x => `${x.rule}${x.approved_by ? ` (approved by ${names.get(x.approved_by) ?? 'an approver'})` : ''}`).join('; ');
    for (const r of out) for (const v of r.values) v.how = v.how.length ? words(v.how) : v.sent !== v.given ? 'Corrected on screen by a person (see the change log)' : '';
    return { records: out, sources, rec };
  }
  const basis = async runId => { const ls = await loads(runId), all = await allSteps(runId); return JSON.stringify([ls.map(l => [l.id, l.status]), all.hdl?.summary.zip.sha256 ?? null]); };
  const active = r => !['Not written yet', 'Left out (errors)', 'Duplicate not written', 'In HDL file', 'Failed in Oracle'].includes(r.status);

  async function compareBatch(list, tools) {
    const { ctx, nameOf, same, readErr } = tools, groups = new Map(), items = new Map(), refs = new Set();
    for (const r of list) { const M = COMPONENTS[r.object]; if (!M || !r.top) continue; const d = /^\d{4}-\d\d-\d\d$/.test(r.date) && !M.undated && r.date <= '4712-12-31' ? r.date : today(), k = `${M.object}|${d}`; r.asOf = d; if (!groups.has(k)) groups.set(k, new Set()); groups.get(k).add(r.top); }
    const calls = [...groups].flatMap(([k, set]) => { const keys = [...set], n = []; for (let i = 0; i < keys.length; i += KEYS) n.push([k, keys.slice(i, i + KEYS)]); return n; }); let at = 0;
    await Promise.all(Array.from({ length: Math.min(AT_ONCE, calls.length) }, async () => { while (at < calls.length) {
      const [k, keys] = calls[at++], [object, date] = k.split('|'), r = await ctx.oracle.call('read_records', { object, keys, date });
      if (r.unavailable) { for (const x of keys) readErr.set(`${k}|${U(x)}`, r.message); continue; }
      refs.add(r.reference); const key = r.key; for (const x of keys) items.set(`${k}|${U(x)}`, r.items.filter(i => U(i[key]) === U(x))); for (const u of r.unreadable) readErr.set(`${k}|${U(u.key)}`, u.message);
    } }));
    const out = [];
    for (const r of list) {
      const M = COMPONENTS[r.object], base = { component: r.component, object: r.object, row: r.row, key: r.key, as_of: r.asOf ?? null };
      const none = (why, result = RESULT.unknown) => r.values.map(v => [v.f.name, v.given, '', result, why]);
      const k = M && r.top ? `${M.object}|${r.asOf}|${U(r.top)}` : null, err = !M ? `Oracle has no REST service that shows ${r.object} records to DataWiz` : !r.top ? 'The row names no key to find the record by' : readErr.get(k);
      if (err) { out.push({ ...base, state: 'unverified', note: err, oracle: null, lines: none(err) }); continue; }
      const hit = await locate(r.object, r.rec, items.get(k) ?? [], nameOf);
      if (r.operation === 'DELETE') { const gone = !hit; out.push({ ...base, state: gone ? 'matched' : 'mismatched', note: gone ? 'Deleted: Oracle no longer has it' : 'Oracle still has this record', oracle: hit?.row ? flatRow(r.object, hit) : null, lines: [['(record)', 'to be deleted', gone ? 'not in Oracle' : 'still in Oracle', gone ? RESULT.same : RESULT.diff, gone ? 'Deleted' : '']] }); continue; }
      if (!hit) { out.push({ ...base, state: 'missing', note: `Oracle has no such record on ${r.asOf}`, oracle: null, lines: none('The record is not in Oracle', RESULT.missing) }); continue; }
      if (hit.several) { const why = `Oracle has ${hit.several} records with these keys, so DataWiz cannot tell which one is this row`; out.push({ ...base, state: 'unverified', note: why, oracle: null, lines: none(why) }); continue; }
      // Several changes on one day: Oracle's service shows the day's last one only.
      const seq = S(r.rec.EffectiveSequence).trim(), got = S(hit.row.EffectiveSequence); let why = null;
      if (seq && got && seq !== got) why = `Oracle's service shows change ${got} of that day; this row is change ${seq}`;
      const lines = [];
      for (const v of r.values) {
        const o = why ? { known: false, why } : await oracleValue(r.object, v.f.name, hit, nameOf, flex.flexOf);
        const f = { name: v.f.name, component: r.object, type: v.f.data_type, date_format: v.f.date_format }; let c = compareValue(v.given, v.sent, o, f, same, v.how);
        if (o.onlyIfSame && c.result === RESULT.diff) c = { result: RESULT.unknown, rule: o.onlyIfSame };
        lines.push([v.f.name, v.given, o.known && o.value != null ? S(o.value) : '', c.result, c.rule]);
      }
      const has = x => lines.some(l => l[3] === x);
      out.push({ ...base, state: has(RESULT.diff) || has(RESULT.missing) ? 'mismatched' : has(RESULT.exact) || has(RESULT.same) ? 'matched' : 'unverified', note: why ?? '', oracle: flatRow(r.object, hit), lines });
    }
    return { records: out, refs: [...refs] };
  }

  const tally = () => ({ records: 0, matched: 0, mismatched: 0, missing: 0, unverified: 0, values: 0, exact: 0, equivalent: 0, value_mismatch: 0, value_missing: 0, value_unverified: 0 });
  function count(t, r) { t.records++; t[r.state]++; for (const l of r.lines) { t.values++; t[{ [RESULT.exact]: 'exact', [RESULT.same]: 'equivalent', [RESULT.diff]: 'value_mismatch', [RESULT.missing]: 'value_missing', [RESULT.unknown]: 'value_unverified' }[l[3]]]++; } }
  const readPart = async (reconId, n) => T(async tx => { const r = (await tx.query('select body_enc from dw.field_recon_part where recon_id = $1 and part = $2', [reconId, n])).rows[0]; return r ? JSON.parse(await tx.dec(`field_recon_part:${reconId}`, r.body_enc)) : null; });
  const partsOf = async reconId => T(async tx => (await tx.query('select part from dw.field_recon_part where recon_id = $1 order by part', [reconId])).rows.map(r => r.part));

  async function work(row, run, ctx, p) {
    const lookup = lookupVia(ctx), list = oracleLists(lookup), maps = new Map();
    const nameOf = idNames(list);
    const todo = p.records.filter(active), tools = { ctx, nameOf, same: equivalences(await listEquivalences().then(x => x.rows)), readErr: new Map() }, t = tally(), refs = new Set(), done = new Set(await partsOf(row.id));
    for (const n of done) { const b = await readPart(row.id, n); b.records.forEach(r => count(t, r)); b.refs.forEach(x => refs.add(x)); }
    for (let n = 0; n * BATCH < todo.length; n++) {
      if (done.has(n)) continue;
      const b = await compareBatch(todo.slice(n * BATCH, (n + 1) * BATCH), tools);
      b.records.forEach(r => count(t, r)); b.refs.forEach(x => refs.add(x));
      await T(async tx => {
        await tx.query('insert into dw.field_recon_part (tenant_id, recon_id, part, records, body_enc) values ($1,$2,$3,$4,$5) on conflict do nothing', [tx.tenantId, row.id, n, b.records.length, await tx.enc(`field_recon_part:${row.id}`, JSON.stringify(b))]);
        await tx.query('update dw.field_recon set progress = progress || $2::jsonb where id = $1', [row.id, JSON.stringify({ done: Math.min(todo.length, (n + 1) * BATCH), of: todo.length })]);
      });
    }
    const st = s => p.records.filter(r => r.status === s).length, info = await ctx.oracle.call('connection_info', {}).catch(() => null), reconciled = t.matched + t.mismatched;
    const loaded = p.records.filter(active).length, again = p.records.filter(r => r.again).length, failed = st('Failed in Oracle') + again; // refused before and waiting to be sent again: still not loaded
    const summary = { total: p.records.length, submitted: loaded + failed + st('In HDL file') - again, loaded, failed, skipped: st('Left out (errors)') + st('Duplicate not written') + st('Not written yet'), waiting: st('In HDL file') - again, reconciled, matched: t.matched, mismatched: t.mismatched, missing: t.missing, unverified: t.unverified,
      load_pct: pct(loaded, loaded + failed), recon_pct: pct(t.matched, loaded), values: { total: t.values, exact: t.exact, equivalent: t.equivalent, mismatch: t.value_mismatch, missing: t.value_missing, unverified: t.value_unverified },
      environment: info?.configured ? { host: hostOf(info.pod_url), type: info.environment } : null, references: [...refs], read_errors: [...new Set(tools.readErr.values())].slice(0, 10), finished_at: new Date().toISOString(), by: user.display_name };
    await T(async tx => { await tx.query("update dw.field_recon set status = 'completed', summary = $2, finished_at = now() where id = $1", [row.id, JSON.stringify(summary)]); await audit(tx, who, 'configured.reconciled', run.id, { version: row.version, records: t.records, matched: t.matched, mismatched: t.mismatched, missing: t.missing, unverified: t.unverified }); });
    return summary;
  }
  const hostOf = u => { try { return new URL(u).host; } catch { return S(u); } };
  // Rounded down, so 100% is only ever shown when everything matched.
  const pct = (a, b) => (b ? Math.floor((a / b) * 1000) / 10 : null);

  /** Starts a reconciliation, or continues the last one when it was cut off and nothing was loaded since. */
  async function start(runId, ctx, { wait = false } = {}) {
    allow(user, 'work');
    const run = await runOf(runId), ls = await loads(runId);
    if (!ls.some(l => l.finished_at)) throw bad('nothing has been loaded to Oracle in this migration yet', 409);
    if (!ctx?.oracle || !(await connected(ctx))) throw bad('connect the Oracle instance in Set up to read the records back', 409);
    const now = await basis(runId), last = (await list(runId)).at(0);
    if (last?.status === 'running') return { id: last.id, version: last.version, status: 'running' };
    const again = last && last.status === 'failed' && last.progress.basis === now ? last : null;
    const row = await T(async tx => (again ? (await tx.query("update dw.field_recon set status = 'running', progress = progress - 'error' where id = $1 returning id, version", [again.id])).rows[0]
      : (await tx.query("insert into dw.field_recon (tenant_id, run_id, version, progress, created_by) select $1, $2, coalesce(max(version), 0) + 1, $3::jsonb, $4 from dw.field_recon where run_id = $2 returning id, version", [tx.tenantId, runId, JSON.stringify({ done: 0, of: null, basis: now }), who])).rows[0]));
    running.add(row.id);
    const job = (async () => {
      try { return await work(row, run, ctx, await plan(run, ctx)); }
      catch (e) { await T(tx => tx.query("update dw.field_recon set status = 'failed', progress = progress || $2::jsonb where id = $1", [row.id, JSON.stringify({ error: S(e.message).slice(0, 300) })])).catch(() => {}); throw e; }
      finally { running.delete(row.id); }
    })();
    if (wait) await job; else job.catch(() => {});
    return { id: row.id, version: row.version, status: wait ? 'completed' : 'running', continued: !!again };
  }
  async function list(runId) {
    await runOf(runId);
    const rows = await T(async tx => (await tx.query('select id, version, status, progress, summary, created_by, created_at, finished_at from dw.field_recon where run_id = $1 order by version desc', [runId])).rows);
    return rows.map(r => (r.status === 'running' && !running.has(r.id) ? { ...r, status: 'failed', progress: { ...r.progress, error: 'it stopped when DataWiz was closed; run it again to continue' } } : r));
  }
  const chosen = async (runId, id) => { const all = await list(runId), r = id ? all.find(x => x.id === id) : all.find(x => x.status === 'completed'); if (id && !UUID.test(id)) throw bad('choose a reconciliation'); if (id && !r) throw bad('that reconciliation is not part of this migration', 404); return r ?? null; };
  async function* each(reconId) { for (const n of await partsOf(reconId)) for (const r of (await readPart(reconId, n)).records) yield r; }
  /** The screen's view: the versions, and one page of compared values, filtered. */
  async function view(runId, q) {
    const versions = await list(runId), r = await chosen(runId, q.get('version')), page = Math.max(1, +q.get('page') || 1), size = Math.min(200, Math.max(10, +q.get('size') || 50)), result = q.get('result'), object = q.get('component'), search = S(q.get('search')).trim().toLowerCase();
    const rows = []; let total = 0; const components = new Set();
    if (r) for await (const x of each(r.id)) { components.add(x.component); if (object && x.component !== object) continue; for (const l of x.lines) { if (result ? l[3] !== result : false) continue; if (search && ![x.key, l[0], l[1], l[2]].some(v => S(v).toLowerCase().includes(search))) continue; if (total >= (page - 1) * size && rows.length < size) rows.push({ component: x.component, row: x.row, key: x.key, attribute: l[0], source: l[1], oracle: l[2], result: l[3], rule: l[4] }); total++; } }
    return { versions: versions.map(({ progress: { basis: _b, ...progress }, ...v }) => ({ ...v, progress })), selected: r?.id ?? null, summary: r?.summary ?? null, rows, total, page, size, components: [...components], results: Object.values(RESULT) };
  }
  async function csv(runId, id) {
    allow(user, 'work'); const r = await chosen(runId, id); if (!r) throw bad('run the reconciliation first', 409);
    const lines = []; for await (const x of each(r.id)) for (const l of x.lines) lines.push([x.key, l[0], l[1], l[2], l[3], l[4], x.component, x.row]);
    await T(tx => audit(tx, who, 'configured.report_downloaded', runId, { kind: 'field-comparison.csv', version: r.version }));
    return { version: r.version, text: toCsvText(COMPARE_COLUMNS, lines) };
  }

  // ---------------------------------------------------------------- equivalences: said, approved and listed in the report
  async function listEquivalences() {
    const rows = await T(async tx => (await tx.query('select * from dw.cfg_equivalence order by kind, component, field, created_at')).rows), off = k => rows.some(r => r.kind === k && !r.active && !r.component && !r.field);
    return { rows, kinds: Object.entries(EQUIVALENCES).map(([kind, e]) => ({ kind, ...e, on: e.on && !off(kind) })) };
  }
  async function saveEquivalence(b) {
    allow(user, 'approve');
    const kind = S(b.kind); if (!EQUIVALENCES[kind]) throw bad('choose the kind of equivalence');
    const a = [S(b.component).trim().slice(0, 80), S(b.field).trim().slice(0, 240), kind, kind === 'value' ? S(b.source_value).slice(0, 240) : '', kind === 'value' ? S(b.oracle_value).slice(0, 240) : ''];
    if (kind === 'value' && (!a[1] || !a[3] || !a[4])) throw bad('give the attribute, the client\'s value and Oracle\'s value');
    return T(async tx => {
      const r = (await tx.query(`insert into dw.cfg_equivalence (tenant_id, component, field, kind, source_value, oracle_value, active, created_by, approved_by, approved_at) values ($1,$2,$3,$4,$5,$6,$7,$8,$8,now())
        on conflict (tenant_id, component, field, kind, source_value, oracle_value) do update set active = excluded.active, approved_by = excluded.approved_by, approved_at = now() returning id, active`, [tx.tenantId, ...a, b.active !== false, who])).rows[0];
      await audit(tx, who, 'config.equivalence_saved', kind, { component: a[0], field: a[1], active: r.active }); return r;
    });
  }

  /** The sheets of the reconciliation report (walkthrough §3). */
  async function sheets(run, ctx, { id = null, maxLines = 100000 } = {}) {
    const p = await plan(run, ctx), r = await chosen(run.id, id), ls = await loads(run.id), notRun = 'No field-level reconciliation has been run yet. Open the migration\'s Reconciliation tab and press Reconcile with Oracle.';
    const cmp = [], ora = [], cols = new Map(), missing = [], mism = []; let total = 0;
    if (r) for await (const x of each(r.id)) {
      if (x.oracle) { for (const k of Object.keys(x.oracle)) if (!cols.has(k)) cols.set(k, cols.size); ora.push(x); }
      for (const l of x.lines) { total++; if (cmp.length < maxLines) cmp.push([x.key, l[0], l[1], l[2], l[3], l[4], x.component, x.row]); }
      if (x.state === 'missing') missing.push([x.key, x.component, x.row, x.as_of, x.note]);
      if (x.state === 'mismatched') for (const l of x.lines) if ([RESULT.diff, RESULT.missing].includes(l[3])) mism.push([x.key, l[0], l[1], l[2], l[3], x.component, x.row]);
    }
    const heads = []; for (const s of p.sources) for (const h of s.orig.columns ?? []) if (!heads.includes(h)) heads.push(h);
    const src = p.sources.flatMap(s => (s.orig.rows ?? []).map((row, k) => [s.component, s.orig.file, k + 2, ...heads.map(h => { const i = s.orig.columns.indexOf(h); return i < 0 ? '' : S(row[i]); })]));
    const fails = [];
    for (const l of ls) if (l.finished_at && ctx?.oracle) for (let offset = 0; offset < 100000; offset += 500) {
      const g = await ctx.oracle.call('get_results', { run_id: run.id, submission_id: l.id, status: 'failed', limit: 500, offset }).catch(e => ({ records: [], error: e.message }));
      if (g.error) fails.push([l.load, l.request_id ?? '', '', '', '', `The load's messages could not be read: ${g.error}`]);
      for (const f of g.records ?? []) fails.push([l.load, l.request_id ?? '', f.object, f.key, errorCode(f.message), f.message ?? 'Oracle gave no message']); if ((g.records ?? []).length < 500) break;
    }
    const left = p.records.filter(x => ['Left out (errors)', 'Duplicate not written', 'Not written yet'].includes(x.status)).map(x => [x.key, x.component, x.row, x.status, x.reason]);
    const at = v => (v ? new Date(v).toISOString().slice(0, 19).replace('T', ' ') : ''), s = r?.summary;
    const ev = [['Oracle environment', s?.environment ? `${s.environment.host} (${s.environment.type})` : 'not recorded'], ...ls.map(l => [`Load ${l.load}`, `Oracle request ${l.request_id ?? 'not recorded'}, sent ${at(l.submitted_at)} UTC, finished ${at(l.finished_at) || 'not yet'}, ${l.status}, HDL file sha256 ${l.zip_sha256}`]),
      ...(r ? [['Reconciliation', `version ${r.version}, ${r.status}, by ${s?.by ?? ''}`], ['Read from Oracle (UTC)', `${at(r.created_at)} to ${at(r.finished_at)}`], ...(s?.references ?? []).slice(0, 200).map(x => ['How it was read (read only)', x]), ...(s?.read_errors ?? []).map(x => ['Could not be read', x])] : [['Reconciliation', notRun]]),
      ['How values are compared', 'Exact Match: the same text. Configured Equivalent: only through a rule listed here or an approved mapping, named in the row. Anything else is a Mismatch. Unable to Verify: Oracle\'s service does not show the value.'],
      ...(await listEquivalences()).kinds.filter(k => k.on).map(k => ['Equivalence in use', `${k.label} (${k.example})`]), ...(await listEquivalences()).rows.filter(k => k.active).map(k => ['Equivalence added', `${EQUIVALENCES[k.kind].label}${k.field ? `, ${k.component} ${k.field}` : ''}${k.kind === 'value' ? `: "${k.source_value}" means "${k.oracle_value}"` : ''}`])];
    const cs = [...cols.keys()];
    return { recon: r, summary: s, totals: { total: p.records.length }, sheets: [
      { name: 'Client Source Data', note: 'The client\'s file exactly as it was uploaded, before any mapping, correction or rule.', columns: ['Business object', 'File', 'Source row', ...heads], rows: src },
      { name: 'Oracle Data', note: r ? 'Each record as Oracle returned it, on the date of the source row. Names are Oracle\'s own.' : notRun, columns: ['Business object', 'Source row', 'Record Key', 'Read as of', ...cs], rows: ora.map(x => [x.component, x.row, x.key, x.as_of, ...cs.map(c => (x.oracle[c] == null ? '' : S(x.oracle[c])))]) },
      { name: 'Field-Level Comparison', status: 4, note: !r ? notRun : total > cmp.length ? `Shows ${cmp.length} of ${total} compared values. Download the full comparison as CSV from the Reconciliation tab.` : '', columns: COMPARE_COLUMNS, widths: [24, 30, 30, 30, 22, 60, 20, 10], rows: cmp },
      { name: 'Missing Records', note: r ? 'Records Oracle reported as loaded, or that DataWiz sent, that Oracle does not return.' : notRun, columns: ['Record Key', 'Business object', 'Source row', 'Read as of', 'Reason'], widths: [24, 22, 10, 14, 70], rows: missing },
      { name: 'Mismatched Records', status: 4, note: r ? '' : notRun, columns: ['Record Key', 'Attribute', 'Source Value', 'Oracle Value', 'Comparison Result', 'Business object', 'Source row'], widths: [24, 30, 30, 30, 22, 20, 10], rows: mism },
      { name: 'Load Failures', note: 'What Oracle refused, load by load. Records DataWiz left out before a load are on the Not Submitted sheet.', columns: ['Load', 'Oracle request', 'Business object', 'Record Key', 'Oracle error code', 'Oracle message'], widths: [8, 16, 22, 24, 20, 90], rows: fails },
      { name: 'Reconciliation Evidence', columns: ['Evidence', 'Detail'], widths: [34, 120], rows: ev },
      { name: 'Not Submitted', columns: ['Record Key', 'Business object', 'Source row', 'Status', 'Reason'], widths: [24, 22, 10, 24, 80], rows: left }] };
  }
  return { start, view, csv, sheets, list, basis, listEquivalences, saveEquivalence };
}
