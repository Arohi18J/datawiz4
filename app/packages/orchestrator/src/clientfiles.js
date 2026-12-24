// The client's filled-in workbook inside a configured migration (D-091). Its sheets become one source per component, with
// the technical columns filled in by DataWiz (packages/hdl/src/client.js says how). The workbook stays exactly as it was
// sent; the prepared tables are new files beside it. Used only by configured.js, which hands in its own steps.
import { createHash } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { audit } from '@datawiz/core';
import { client } from '@datawiz/hdl';
import { readTable } from '@datawiz/files-mcp/src/readers.js';
import { AccessError, allow } from './access.js';
import { grid, toCsvText } from './configuration.js';

const bad = (m, s = 400) => new AccessError(m, s);
const sha = b => createHash('sha256').update(b).digest('hex');
const sk = (step, key) => (key ? `${step}:${key}` : step);
const HDL_ONLY = /\(?SourceSystem(Owner|Id)\)?$/i;

export function createClientFiles({ T, who, user, cfg, box, M, runOf, componentOf, componentsOf, allSteps, stepsFor, steps, source }) {
  async function treeOf(templateId) {
    const { templates } = await cfg.listTemplates(), at = templates.findIndex(t => t.id === templateId), out = [];
    for (let i = at; i >= 0 && i < templates.length && (i === at || templates[i].depth > templates[at].depth); i++) out.push(templates[i]);
    return out;
  }
  const options = async () => ({ owner: (await T(async tx => (await tx.query('select source_system_owner from dw.tenant_settings')).rows[0]))?.source_system_owner || 'DATAWIZ' });

  /** The client sheets found in an uploaded file, or null when it is not a DataWiz client file for this template. */
  async function recognise(templateId, path, componentId = null) {
    if (!/\.(xlsx|xlsm|csv)$/i.test(path)) return null;
    let abs; try { abs = box().resolve(path); } catch { return null; }
    const tree = await treeOf(templateId), plan = tree.length ? await cfg.planOf(tree, { every: true }) : null;
    if (!plan) return null;
    const tables = {}, info = {}, csv = /csv$/i.test(path);
    const take = (part, sheet, t) => { const x = client.readSheet(part, t); if (x.rows.length) { tables[part.component] = { rows: x.rows }; info[part.component] = { sheet, unknown: x.unknown, missing: x.missing }; } };
    const first = await readTable(abs);
    if (csv) {
      const part = plan.sheets.find(p => (componentId ? p.template_id === componentId : p.component === plan.main)), t = grid(first);
      // A file in Oracle's own layout has the technical columns; a client file never does.
      if (!part || !Object.keys(part.fill).length || !client.isClientTable(part, t.columns)) return null;
      take(part, part.sheet, t);
    } else {
      for (const { name } of first.meta?.sheets ?? []) {
        const part = client.partOfSheet(plan, name); if (!part) continue;
        const t = grid(name === first.meta.sheet ? first : await readTable(abs, { sheet: name }));
        if (t.columns.some(h => HDL_ONLY.test(h)) || !client.knowsColumns(part, t.columns)) continue;
        take(part, name, t);
      }
    }
    if (!Object.keys(tables).length) return null;
    if (!componentId && !tables[plan.main]) throw bad(`the ${plan.sheets.find(p => p.component === plan.main)?.sheet ?? 'first'} sheet has no rows; fill it in first, because the other sheets refer to it`);
    return { plan, tables, info, whole: !csv && !!tables[plan.main] };
  }

  /** Writes the prepared table of each component as its own file; the same content gives the same file again. */
  function write(path, plan, filled) {
    const stem = path.replace(/\.[^./]*$/, ''), out = {};
    for (const [name, t] of Object.entries(filled)) {
      const text = toCsvText(t.columns, t.rows), p = plan.parts.find(x => x.component === name);
      const file = `${stem} - ${(p.sheet || p.title).replace(/[^A-Za-z0-9 _-]/g, '_')} (prepared ${sha(text).slice(0, 8)}).csv`;
      try { writeFileSync(box().resolve(file, { mustExist: false }), text, { flag: 'wx' }); } catch (e) { if (e.code !== 'EEXIST') throw e; }
      out[name] = { path: file, sha256: sha(Buffer.from(text, 'utf8')) };
    }
    return out;
  }
  function noteOf(path, plan, info, name) {
    const p = plan.parts.find(x => x.component === name), from = p.from && plan.parts.find(x => x.component === p.from);
    return { file: path, sheet: info[p.from ?? name]?.sheet ?? p.sheet ?? p.title, title: p.title, need: p.need, link: p.link?.label ?? null, made_from: from ? from.title : null, unknown: info[name]?.unknown ?? [], missing: info[name]?.missing ?? [] };
  }
  const ordered = (plan, filled) => plan.parts.filter(p => filled[p.component]).sort((a, b) => (b.component === plan.main) - (a.component === plan.main));
  async function attach(runId, path, plan, filled, info, files) {
    for (const p of ordered(plan, filled)) {
      const c = await componentOf(await runOf(runId), p.template_id), st = await steps(runId, c.key), f = files[p.component];
      let mapped = !!st.mapping;
      if (st.source?.summary.sha256 !== f.sha256) mapped = (await M.setSource(runId, { component: c.id, path: f.path, client: noteOf(path, plan, info, p.component) })).mapping_kept;
      if (!mapped) await M.setMapping(runId, { component: c.id, mappings: filled[p.component].mapping });
    }
  }

  async function start(t, path, { plan, tables, info }, name) {
    const filled = client.fillParts(plan, tables, await options()), files = write(path, plan, filled);
    const run = await M.start({ template_id: t.id, path: files[plan.main].path, name, client: noteOf(path, plan, info, plan.main) });
    await attach(run.run_id, path, plan, filled, info, files);
    return { ...run, parts: Object.keys(filled).length };
  }
  /** The client's tables a migration holds now (DataWiz's defaults taken out again) and their plan; null when it has none. */
  async function state(run) {
    const all = await allSteps(run.id), comps = await componentsOf(run), mine = comps.filter(c => all[sk('source', c.key)]?.summary.client);
    if (!mine.length) return null;
    const plan = await cfg.planOf(await treeOf(run.cfg_template_id), { every: true }), filled = {}, info = {};
    for (const c of mine) { const p = plan.parts.find(x => x.template_id === c.id); if (p) { filled[p.component] = await source(stepsFor(all, c.key)); info[p.component] = all[sk('source', c.key)].summary.client; } }
    const opts = await options();
    return { plan, opts, all, comps, info, tables: client.clientTables(plan, filled, opts) };
  }
  /** Checks every part again as far as it had been checked before. */
  async function recheck(runId, before) {
    let done = null;
    for (const c of await componentsOf(await runOf(runId))) {
      const was = stepsFor(before, c.key), now = await steps(runId, c.key);
      if (!was.prevalidate || !now.mapping?.summary.approved_by) continue;
      await M.prevalidate(runId, { component: c.id }); done ??= 'prevalidate';
      if (was.transform) { await M.applyTransformations(runId, { component: c.id }); done = 'validate'; }
    }
    return done;
  }
  /** A corrected workbook (it replaces every sheet sent before) or one more sheet (it joins the others). */
  async function replace(run, path, { plan, tables, info, whole }) {
    const cur = await state(run), before = await allSteps(run.id), next = whole ? tables : { ...(cur?.tables ?? {}), ...tables };
    if (!next[plan.main]) throw bad(`upload the ${plan.sheets.find(p => p.component === plan.main)?.sheet} sheet first; the other sheets refer to it`, 409);
    const filled = client.fillParts(plan, next, await options()), files = write(path, plan, filled);
    const had = new Map((cur?.comps ?? []).map(c => [c.id, before[sk('source', c.key)]?.summary]));
    const gone = (cur?.comps ?? []).filter(c => c.key && had.get(c.id)?.client && !ordered(plan, filled).some(p => p.template_id === c.id));
    if (cur && !gone.length && ordered(plan, filled).every(p => had.get(p.template_id)?.sha256 === files[p.component].sha256)) throw bad('this is the same data as the current file; nothing changed', 409);
    for (const c of gone) await M.removeComponent(run.id, { component: c.id });
    await attach(run.id, path, plan, filled, info, files);
    return { parts: Object.keys(filled).length, rows: next[plan.main].rows.length, mapping_kept: true, rechecked: await recheck(run.id, before) };
  }
  /** A value corrected on screen: what DataWiz had filled from it, on every sheet, follows. */
  async function edit(run, c, st, b) {
    if (b.version != null && Number(b.version) !== (st.source.summary.version ?? 1)) throw bad('the file has changed since you opened this row; open it again', 409);
    const { plan, tables, opts, all, info } = await state(run), part = plan.parts.find(p => p.template_id === c.id), at = Number(b.row) - 2, changed = [], log = [];
    if (part.from) throw bad(`DataWiz makes this part from the ${plan.parts.find(p => p.component === part.from).title} sheet; correct it there`, 409);
    const row = Number.isInteger(at) ? tables[part.component]?.rows[at] : null; if (!row) throw bad('there is no such row in the file');
    for (const [col, v] of Object.entries(b.values ?? {})) {
      const i = part.columns.findIndex(x => x.label === col), next = String(v ?? '').trim();
      if (i < 0) throw bad(col.endsWith(client.MADE) ? `${col.slice(0, -client.MADE.length)} is filled by DataWiz; correct the value it comes from` : `the file has no column "${col}"`);
      if (next.length > 4000) throw bad(`${col} is too long`, 413);
      if (next !== row[i]) { log.push({ column: col, field: part.columns[i].oracle, from: row[i], to: next, row: at + 2 }); row[i] = next; changed.push(col); }
    }
    if (!changed.length) throw bad('nothing was changed', 409);
    await M.logEdit(run.id, c, log);
    const filled = client.fillParts(plan, tables, opts), path = st.source.summary.client.file;
    await attach(run.id, path, plan, filled, info, write(path, plan, filled));
    // Column names only: values are client data and stay out of the audit trail.
    await T(tx => audit(tx, who, 'configured.record_edited', run.id, { component: c.name, row: Number(b.row), columns: changed }));
    return { component: c.name, row: Number(b.row), changed, mapping_kept: true, rechecked: await recheck(run.id, all) };
  }

  /**
   * Quick fixes in a client workbook (D-096): a value replaced on its sheet, in every row that has it (or the rows named),
   * then every sheet is prepared and checked again, as an edit on screen would. groups: [{ c, fixes: [{ field, to, from?, rows? }] }].
   */
  async function bulk(run, groups) {
    const { plan, tables, opts, all, info } = await state(run), done = [], skipped = [];
    let path = null;
    const U = v => String(v ?? '').trim().toUpperCase();
    for (const { c, fixes } of groups) {
      const part = plan.parts.find(p => p.template_id === c.id);
      if (!part) { skipped.push(...fixes.map(f => ({ component: c.name, field: f.field, reason: `${c.name} is not a sheet of this workbook` }))); continue; }
      // A part DataWiz makes from another sheet takes its values from there: the fix goes to that sheet.
      const own = part.from ? plan.parts.find(p => p.component === part.from) : part;
      path ??= (await steps(run.id, c.key)).source?.summary.client?.file;
      for (const f of fixes) {
        const from = f.from != null ? U(f.from) : null;
        // The column on this sheet; else the sheet the value is copied from (a legal employer typed on the Work Relationship
        // sheet and copied to the assignment), found by the field and the value it holds now.
        let target = own, i = own.columns.findIndex(x => x.oracle === f.field), copied = false;
        if (i < 0 && from != null) for (const p of plan.parts) {
          const j = p.columns.findIndex(x => x.oracle === f.field);
          if (j >= 0 && (tables[p.component]?.rows ?? []).some(r => U(r[j]) === from)) { target = p; i = j; copied = true; break; }
        }
        if (i < 0) { skipped.push({ component: c.name, field: f.field, reason: `${f.field} is filled by DataWiz or a rule, not typed on a sheet; change it in Set up (template default or rule)` }); continue; }
        const rows = tables[target.component]?.rows ?? [], want = f.rows && target === part ? new Set(f.rows) : null;
        let k = 0;
        rows.forEach((r, at) => {
          const hit = want ? want.has(at + 2) && (from == null || U(r[i]) === from) : from != null && U(r[i]) === from;
          if (hit && r[i] !== f.to) { r[i] = f.to; k++; }
        });
        done.push({ component: c.name, field: f.field, column: target.columns[i].label, sheet: target.sheet || target.title, rows: k, from: f.from ?? f.was ?? null, to: f.to, ...(copied ? { copied_from: target.sheet || target.title } : {}) });
      }
    }
    const n = done.reduce((x, d) => x + d.rows, 0);
    if (!n) return { changed: done, skipped, rows: 0 };
    const filled = client.fillParts(plan, tables, opts);
    await attach(run.id, path, plan, filled, info, write(path, plan, filled));
    // Field names and counts only: the values are client data and stay out of the audit trail.
    await T(tx => audit(tx, who, 'configured.values_replaced', run.id, { workbook: true, fields: done.map(d => d.field), rows: n }));
    await recheck(run.id, all);
    return { changed: done, skipped, rows: n };
  }

  /** What is wrong between the client's sheets, as issues of one component. cache is shared by the parts of one pass. */
  async function sheetIssues(run, c, records, cache = {}) {
    if (cache.state === undefined) cache.state = await state(run);
    const tree = await M.treeIssues(run, c, records);
    if (!cache.state) return tree;
    cache.cross ??= client.crossCheck(cache.state.plan, cache.state.tables);
    const p = cache.state.plan.parts.find(x => x.template_id === c.id), rows = new Set(records.map(r => r.__row));
    return [...tree, ...((p && cache.cross[p.component]) || []).filter(i => rows.has(i.row)).map(i => ({ row: i.row, record: i.who || `row ${i.row}`, field: p.columns.find(x => x.label === i.column)?.oracle ?? i.column,
      rule: 'Client file', check: i.check, message: i.message, value: i.who ?? '', severity: i.severity ?? 'error' }))];
  }
  /** The template and rule checks with those issues added, and the counts made again. */
  function merge(v, extra, total) {
    if (!extra.length) return v;
    const issues = [...extra, ...v.issues], rows = s => new Set(issues.filter(i => i.severity === s && i.row != null).map(i => i.row));
    const err = rows('error'), skip = [...rows('skip')].filter(x => !err.has(x)), by_rule = { ...v.summary.by_rule };
    for (const i of extra) by_rule[`${i.rule}: ${i.check}`] = (by_rule[`${i.rule}: ${i.check}`] || 0) + 1;
    return { issues, summary: { ...v.summary, with_errors: err.size, with_warnings: [...rows('warning')].filter(x => !err.has(x)).length, valid: total - err.size - skip.length, removed: skip.length, errors: issues.filter(i => i.severity === 'error').length, by_rule } };
  }
  /** A hire needs all its required parts: when a person's every row on one of them has errors, the person waits too. */
  function holdBack(out, cache) {
    if (!cache.state?.plan.curated) return;
    const { plan } = cache.state, main = out.find(p => p.c.object_name === plan.main);
    for (const name of plan.must) {
      const part = plan.parts.find(x => x.component === name), p = out.find(x => x.c.id === part.template_id); if (!main || !p || !('PersonId(SourceSystemId)' in part.fill)) continue;
      const good = new Set(p.records.filter(r => !p.errRows.has(r.__row)).map(r => String(r['PersonId(SourceSystemId)'] ?? '').toUpperCase()));
      for (const r of main.records) if (!main.errRows.has(r.__row) && !good.has(String(r.SourceSystemId ?? '').toUpperCase())) main.parentMissing.set(r.__row, `${r.PersonNumber ?? ''}: the ${part.title} row has errors, and Oracle needs it for a hire`);
    }
    // The assignment hangs under the work terms, not the person; it is checked through its own number.
    const asg = out.find(p => p.c.object_name === 'Assignment'), st = cache.state, sheet = asg && st.plan.parts.find(p => p.component === 'Assignment');
    if (!main || !sheet) return;
    const link = sheet.columns.findIndex(c => c.link), good = new Set((st.tables.Assignment?.rows ?? []).filter((_, k) => !asg.errRows.has(k + 2)).map(r => r[link].toUpperCase()));
    for (const r of main.records) if (!main.errRows.has(r.__row) && !good.has(String(r.PersonNumber ?? '').toUpperCase())) main.parentMissing.set(r.__row, `${r.PersonNumber ?? ''}: the Assignment row has errors, and Oracle needs it for a hire`);
  }

  /** One step for every part that is ready for it, so a record with many parts does not mean the same click many times. */
  async function allParts(runId, b) {
    const fn = { approve: c => M.approveMapping(runId, { component: c.id }), prevalidate: c => M.prevalidate(runId, { component: c.id }), transform: c => M.applyTransformations(runId, { component: c.id }) }[b.step];
    if (!fn) throw bad('step is approve, prevalidate or transform');
    allow(user, b.step === 'approve' ? 'approve' : 'work');
    const out = { step: b.step, parts: [], errors: 0, with_errors: 0, warnings: 0, changes: 0 };
    for (const c of await componentsOf(await runOf(runId))) {
      const st = await steps(runId, c.key);
      if (!st.source || (b.step === 'approve' ? !st.mapping || st.mapping.summary.approved_by : b.step === 'prevalidate' ? !st.mapping?.summary.approved_by : !st.prevalidate)) continue;
      const r = await fn(c), v = r?.validate ?? r; out.parts.push(c.name);
      for (const k of ['errors', 'with_errors', 'warnings']) out[k] += v?.[k] || 0;
      out.changes += r?.transform?.changes || 0;
    }
    if (!out.parts.length) throw bad('no part is ready for this step', 409);
    return out;
  }
  /** Spaces reading took off the client's own sheet (null when the part has no client sheet): listed in the change log. */
  async function spaces(c, st) {
    const note = st.source?.summary.client; if (!note) return null;
    if (note.made_from) return [];
    try {
      const plan = await cfg.planOf(await treeOf((await rootOf(c.id)) ?? c.id), { every: true }), part = plan.parts.find(p => p.template_id === c.id), abs = box().resolve(note.file);
      return part ? client.readSheet(part, grid(/csv$/i.test(note.file) ? await readTable(abs) : await readTable(abs, { sheet: note.sheet }))).spaces : [];
    } catch { return []; }
  }
  /** The top template above a component: a client workbook is planned from there. */
  async function rootOf(templateId) {
    const { templates } = await cfg.listTemplates(); let t = templates.find(x => x.id === templateId);
    while (t?.parent_id && templates.some(x => x.id === t.parent_id)) t = templates.find(x => x.id === t.parent_id);
    return t?.id ?? null;
  }
  return { spaces, recognise, start, replace, edit, bulk, sheetIssues, merge, holdBack, allParts };
}
