// Reusable configuration (D-082): a project's configuration as one JSON file that another project (another client)
// imports and then reviews. What travels: templates with their hierarchy, validation and transformation rules,
// cross references, saved header mappings and imported Oracle values. What never travels: Oracle connections or
// credentials, source files, migration results or any client record. Everything imported needs review again:
// transformation rules arrive inactive, header mappings unapproved, Oracle values as drafts.
import { audit } from '@datawiz/core';
import { AccessError, allow, accountInProject } from './access.js';
import { createConfiguration } from './configuration.js';

const FORMAT = 'datawiz-configuration';
const bad = (m, s = 400) => new AccessError(m, s);
const txt = (v, max = 240) => String(v ?? '').trim().slice(0, max);

export async function exportConfig(store, user, dataRoot, b = {}) {
  allow(user, 'work');
  const cfg = createConfiguration({ store, user, dataRoot });
  const all = (await cfg.listTemplates()).templates;
  const pick = Array.isArray(b.template_ids) && b.template_ids.length ? new Set(b.template_ids.map(String)) : null;
  // A chosen template brings its parents and children, so the hierarchy stays whole.
  const keep = new Set();
  if (pick) {
    const byId = new Map(all.map(t => [t.id, t]));
    for (const t of all) if (pick.has(t.id)) { keep.add(t.id); for (let p = t.parent_id; p && byId.has(p); p = byId.get(p).parent_id) keep.add(p); }
    let grew = true; while (grew) { grew = false; for (const t of all) if (t.parent_id && keep.has(t.parent_id) && !keep.has(t.id)) { keep.add(t.id); grew = true; } }
  } else for (const t of all) keep.add(t.id);
  const tpls = [];
  for (const t of all.filter(x => keep.has(x.id))) tpls.push(await cfg.getTemplate(t.id));
  const nameOf = new Map(tpls.map(t => [t.id, t.name]));
  const include = { xrefs: b.include_xrefs !== false, oracle_values: b.include_oracle_values !== false, header_maps: b.include_header_maps !== false };
  const doc = await store.withTenant(user.tenant_id, async tx => {
    const rules = async tbl => (await tx.query(`select * from dw.${tbl} where template_id is null or template_id = any($1::uuid[])`, [[...keep]])).rows;
    return {
      validation_rules: (await rules('cfg_validation_rule')).map(r => ({ template: r.template_id ? nameOf.get(r.template_id) : null, name: r.name, field: r.field, check_type: r.check_type, expression: r.expression,
        column1: r.column1, condition: r.condition, column2: r.column2, value: r.value, error_message: r.error_message, severity: r.severity, country: r.country, country_field: r.country_field, active: r.active, prompt: r.prompt })),
      transform_rules: (await rules('cfg_transform_rule')).map(r => ({ template: r.template_id ? nameOf.get(r.template_id) : null, name: r.name, field: r.field, operation: r.operation,
        column1: r.column1, condition: r.condition, column2: r.column2, value: r.value, value_kind: r.value_kind, sequence: r.sequence, prompt: r.prompt })),
      xref_action: include.xrefs ? (await tx.query('select xlookup, oracle_action, legacy_action, oracle_reason, legacy_reason from dw.cfg_xref_action order by xlookup, legacy_action')).rows : [],
      xref: include.xrefs ? (await tx.query('select xlookup, oracle_code, oracle_name, legacy_code, legacy_name, country from dw.cfg_xref order by xlookup, legacy_code')).rows : [],
      header_maps: include.header_maps ? (await tx.query('select template_id, name, mappings, headers from dw.cfg_header_map where template_id = any($1::uuid[]) and approved_by is not null', [[...keep]])).rows
        .map(h => ({ template: nameOf.get(h.template_id), name: h.name, mappings: h.mappings, headers: h.headers })) : [],
      oracle_values: include.oracle_values ? (await tx.query("select name, oracle_code, oracle_name, country from dw.cfg_oracle_value where status = 'approved' order by name, oracle_code")).rows : []
    };
  });
  const out = { format: FORMAT, version: 1, exported_at: new Date().toISOString(),
    note: 'DataWiz configuration. Contains no Oracle connection, credentials, source files or client records. Review it after import.',
    templates: tpls.map(t => ({ name: t.name, object_name: t.object_name, dat_file: t.dat_file, category: t.category, sequence: t.sequence, parent: t.parent_id ? nameOf.get(t.parent_id) ?? null : null,
      description: t.description, operation: t.operation, fields: t.fields.map(({ order, ...f }) => f) })), ...doc };
  await store.withTenant(user.tenant_id, tx => audit(tx, `user:${user.id}`, 'config.exported', user.tenant_id, { templates: out.templates.length, rules: out.validation_rules.length + out.transform_rules.length }));
  return out;
}

/** Imports a configuration file. Existing templates with the same name are skipped (mode 'skip') or added with a new name (mode 'rename'). */
export async function importConfig(store, user, dataRoot, doc, { mode = 'skip' } = {}) {
  allow(user, 'work');
  if (!doc || doc.format !== FORMAT || doc.version !== 1) throw bad('this is not a DataWiz configuration file (format datawiz-configuration, version 1)');
  const cfg = createConfiguration({ store, user, dataRoot });
  const existing = new Map((await cfg.listTemplates()).templates.map(t => [t.name, t.id]));
  const report = { templates_added: [], templates_skipped: [], validation_rules: 0, transform_rules: 0, header_maps: 0, xrefs: 0, oracle_values: 0, problems: [] };
  const newId = new Map(); // name in the file → id here
  const tpls = Array.isArray(doc.templates) ? doc.templates : [];
  // Parents before children.
  const done = new Set(); let pass = 0;
  while (done.size < tpls.length && pass++ < 20) {
    for (const t of tpls) {
      if (done.has(t.name) || (t.parent && tpls.some(p => p.name === t.parent) && !done.has(t.parent))) continue;
      done.add(t.name);
      let name = txt(t.name, 120);
      if (existing.has(name)) {
        if (mode !== 'rename') { report.templates_skipped.push({ name, reason: 'a template with this name already exists here' }); newId.set(t.name, existing.get(name)); continue; }
        let n = 2; while (existing.has(`${name} (${n})`)) n++; name = `${name} (${n})`;
      }
      try {
        const r = await cfg.saveTemplate({ ...t, name, parent_id: t.parent ? newId.get(t.parent) ?? existing.get(t.parent) ?? null : null });
        newId.set(t.name, r.id); existing.set(name, r.id); report.templates_added.push(name);
      } catch (e) { report.problems.push(`template ${t.name}: ${e.message}`); }
    }
  }
  const added = new Set(report.templates_added.map(n => existing.get(n)));
  const tplOf = r => (r.template ? newId.get(r.template) : null);
  // Rules come only with templates added now (or rules for all templates), so nothing already here is doubled.
  for (const [kind, list] of [['validation', doc.validation_rules], ['transform', doc.transform_rules]]) for (const r of Array.isArray(list) ? list : []) {
    const tid = tplOf(r);
    if (r.template && !(tid && added.has(tid))) continue;
    try { await cfg.saveRule(kind, { ...r, template_id: tid }); report[`${kind}_rules`]++; }
    catch (e) { if (!/already exists/.test(e.message)) report.problems.push(`${kind} rule ${r.name}: ${e.message}`); }
  }
  for (const h of Array.isArray(doc.header_maps) ? doc.header_maps : []) {
    const tid = tplOf(h); if (!tid || !added.has(tid)) continue;
    try { await cfg.saveHeaderMap({ template_id: tid, name: h.name, mappings: h.mappings, headers: h.headers }); report.header_maps++; }
    catch (e) { report.problems.push(`header mapping ${h.name}: ${e.message}`); }
  }
  const who = `user:${user.id}`;
  await store.withTenant(user.tenant_id, async tx => {
    for (const x of Array.isArray(doc.xref_action) ? doc.xref_action : []) {
      const r = await tx.query(`insert into dw.cfg_xref_action (tenant_id, xlookup, oracle_action, legacy_action, oracle_reason, legacy_reason, created_by) values ($1,$2,$3,$4,$5,$6,$7) on conflict do nothing`,
        [tx.tenantId, txt(x.xlookup, 80), txt(x.oracle_action, 80), txt(x.legacy_action), txt(x.oracle_reason, 80), txt(x.legacy_reason), who]).catch(() => ({ rowCount: 0 }));
      report.xrefs += r.rowCount;
    }
    for (const x of Array.isArray(doc.xref) ? doc.xref : []) {
      const r = await tx.query(`insert into dw.cfg_xref (tenant_id, xlookup, oracle_code, oracle_name, legacy_code, legacy_name, country, created_by) values ($1,$2,$3,$4,$5,$6,$7,$8) on conflict do nothing`,
        [tx.tenantId, txt(x.xlookup, 80), txt(x.oracle_code), txt(x.oracle_name), txt(x.legacy_code), txt(x.legacy_name), /^[A-Z]{2}$/.test(x.country || '') ? x.country : '', who]).catch(() => ({ rowCount: 0 }));
      report.xrefs += r.rowCount;
    }
    // Oracle values come in as drafts: they describe the other client's instance until someone here approves them.
    for (const x of Array.isArray(doc.oracle_values) ? doc.oracle_values : []) {
      const r = await tx.query(`insert into dw.cfg_oracle_value (tenant_id, name, oracle_code, oracle_name, country, status, source_file, imported_by) values ($1,$2,$3,$4,$5,'draft','configuration import',$6) on conflict do nothing`,
        [tx.tenantId, txt(x.name, 120), txt(x.oracle_code), txt(x.oracle_name), /^[A-Z]{2}$/.test(x.country || '') ? x.country : '', who]).catch(() => ({ rowCount: 0 }));
      report.oracle_values += r.rowCount;
    }
    await audit(tx, who, 'config.imported', tx.tenantId, { templates: report.templates_added.length, skipped: report.templates_skipped.length, rules: report.validation_rules + report.transform_rules });
  });
  report.review = ['Transformation rules arrived inactive: an approver activates each after review.', 'Header mappings arrived unapproved.', 'Cross references arrived unapproved: they change data only once an approver approved them.', 'Oracle values arrived as drafts: approve the ones that are true for this instance.',
    'Check country-specific rules, cross references and the Oracle lookups for this client.'];
  return report;
}

/** Copies this project's configuration into a linked project where the same person has an account (as that account). */
export async function cloneToProject(store, user, dataRoot, b = {}) {
  allow(user, 'work');
  const target = await accountInProject(store, user, String(b.project_id ?? ''));
  if (!['consultant', 'approver', 'admin'].includes(target.role)) throw bad('your role in that project cannot change its configuration', 403);
  const doc = await exportConfig(store, user, dataRoot, b);
  const report = await importConfig(store, target, dataRoot, doc, { mode: b.mode === 'rename' ? 'rename' : 'skip' });
  await store.withTenant(user.tenant_id, tx => audit(tx, `user:${user.id}`, 'config.cloned_to_project', target.tenant_id, { templates: report.templates_added.length }));
  return { project_id: target.tenant_id, ...report };
}
