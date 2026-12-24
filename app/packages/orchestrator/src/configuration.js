// Configuration management (D-081): template definitions and their hierarchy, cross references (action/reason and
// generic, country-aware), Oracle configuration values imported from Oracle reports, header mappings, client CSV
// templates, validation rules and transformation rules. Everything is per project (tenant_id + RLS) and audited.
// Consultants configure; a transformation rule takes effect only when an approver activates it, and a header mapping
// is reused only once an approver approved it. Nothing here touches Oracle or the client's source files.
import { createHash } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { audit, catalogFor, Sandbox } from '@datawiz/core';
import { engine, interpretRule, templateColumns, parseTemplate, unzip, zip, librarySummary, libraryObject, client, operationsOf, deleteRefusal, LEARNING_PACK, SELF_PACED, lists, flex as flexTools } from '@datawiz/hdl';
import { readTable } from '@datawiz/files-mcp/src/readers.js';
import { clientWorkbook } from '@datawiz/files-mcp/src/workbooks.js';
import { AccessError, allow } from './access.js';

const { normalizeFields, checkTemplate, suggestHeaders, suggestByValues, checkMapping, checkValidationRule, checkTransformRule, csvTemplate, clientColumns, transform, validateRecords,
  DATA_TYPES, DATE_FORMATS, CONDITIONS, CHECK_TYPES, OPERATIONS, FUNCTIONS } = engine;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_FILE = 8 << 20, MAX_ROWS_IMPORT = 50000;
const bad = (m, s = 400) => new AccessError(m, s);
const txt = (v, max = 240) => String(v ?? '').trim().slice(0, max);
const yes = v => /^(y|yes|true|1|x)$/i.test(String(v ?? '').trim());
const norm = s => String(s ?? '').toLowerCase().replace(/[^a-z0-9]/g, '');
// N, NA, All and blank mean every country, as in the client's design; Namibia, whose code is also NA, is written NAM.
const country = v => { let c = txt(v, 10).toUpperCase(); if (['N', 'NA', 'N/A', 'ALL', 'ANY', 'GLOBAL', '-'].includes(c)) c = ''; if (c === 'NAM') c = 'NA'; if (c && !/^[A-Z]{2}$/.test(c)) throw bad(`"${c}" is not a two-letter country code (for example IN, US, GB)`); return c; };
const id = (v, what = 'id') => { if (!UUID.test(String(v ?? ''))) throw bad(`${what} must be a UUID`); return String(v); };
const csvCell = v => { const s = v == null ? '' : String(v); return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
/** A table from the file reader with its rows as arrays, in column order (the reader gives one object per row). */
export const grid = t => ({ columns: t.columns.map(c => String(c ?? '').trim()), rows: t.rows.map(r => (Array.isArray(r) ? r : t.columns.map(c => r[c]))) });
export const toCsvText = (columns, rows) => [columns, ...rows].map(r => r.map(csvCell).join(',')).join('\r\n') + '\r\n';

/** The template field columns, as in the import/export CSV (one row per field). */
export const FIELD_COLUMNS = ['Field Name', 'Fixed Value / User Input', 'Default Value', 'Required (Y/N)', 'Column Name in Template', 'Description', 'Length',
  'Data Type', 'Date Format', 'Key', 'Oracle Lookup', 'Xlookup'];
const FIELD_ALIASES = { fieldname: 'field_name', attribute: 'field_name', fixedvalueuserinput: 'input', fixedvalue: 'input', userinput: 'input', defaultvalue: 'default_value', default: 'default_value',
  requiredyn: 'required', required: 'required', mandatory: 'required', columnnameintemplate: 'column_name', columnname: 'column_name', description: 'description', length: 'length', maxlength: 'length',
  datatype: 'data_type', type: 'data_type', dateformat: 'date_format', key: 'key', oraclelookup: 'oracle_lookup', lookup: 'oracle_lookup', xlookup: 'xlookup', crossreference: 'xlookup' };

/** Rows of a template CSV into fields. "Fixed Value / User Input" holds either User Input or the fixed value itself. */
export function fieldsFromTable(table) {
  const idx = {}; table.columns.forEach((c, i) => { const k = FIELD_ALIASES[norm(c)]; if (k && idx[k] === undefined) idx[k] = i; });
  if (idx.field_name === undefined) throw bad(`the template file needs a "Field Name" column (columns: ${FIELD_COLUMNS.join(', ')})`);
  return table.rows.filter(r => txt(r[idx.field_name])).map(r => {
    const g = k => (idx[k] === undefined ? '' : txt(r[idx[k]], 2000));
    const input = g('input'), fixed = input && !/^user\s*input$|^user$|^input$/i.test(input);
    const dt = norm(g('data_type'));
    return { field_name: g('field_name'), input_type: fixed ? 'fixed' : 'user', fixed_value: fixed ? input : '', default_value: g('default_value'), required: yes(g('required')),
      column_name: g('column_name'), description: g('description'), length: g('length') ? +g('length') : null,
      data_type: { varchar: 'text', varchar2: 'text', string: 'text', char: 'text', text: 'text', number: 'number', numeric: 'number', decimal: 'number', integer: 'integer', int: 'integer', date: 'date', boolean: 'boolean', flag: 'boolean' }[dt] || 'text',
      date_format: g('date_format').toUpperCase().replace('MON', 'Mon'), key: yes(g('key')), oracle_lookup: g('oracle_lookup'), xlookup: g('xlookup') };
  });
}
export function fieldsToCsv(fields) {
  return toCsvText(FIELD_COLUMNS, normalizeFields(fields).map(f => [f.field_name, f.input_type === 'fixed' ? f.fixed_value : 'User Input', f.default_value, f.required ? 'Y' : 'N',
    f.column_name, f.description, f.length ?? '', f.data_type, f.date_format, f.key ? 'Y' : 'N', f.oracle_lookup, f.xlookup]));
}

export function createConfiguration({ store, user, dataRoot }) {
  const T = fn => store.withTenant(user.tenant_id, fn);
  const who = `user:${user.id}`;
  const box = () => new Sandbox(user.tenant_id, dataRoot);

  /** An uploaded configuration file is kept as sent under config-imports/ (the record of what was imported), then read. */
  async function readUpload(b, kinds = /\.(csv|txt|xlsx|xlsm|xls|zip)$/i) {
    const name = txt(b.file_name, 120).replace(/[^A-Za-z0-9 ._()-]/g, '_');
    if (!name || !kinds.test(name)) throw bad('choose a CSV or Excel file');
    const buf = Buffer.from(String(b.content_base64 ?? ''), 'base64');
    if (!buf.length) throw bad('the file is empty');
    if (buf.length > MAX_FILE) throw bad('configuration files can be up to 8 MB', 413);
    const rel = `config-imports/${new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-')}-${name}`;
    const abs = box().resolve(rel, { mustExist: false });
    mkdirSync(dirname(abs), { recursive: true }); writeFileSync(abs, buf);
    if (/\.zip$/i.test(name)) return { name, rel, buf };
    const t = await readTable(abs);
    if (t.rows.length > MAX_ROWS_IMPORT) throw bad(`the file has ${t.rows.length} rows; up to ${MAX_ROWS_IMPORT} are imported at once`);
    return { name, rel, table: grid(t) };
  }
  const colsOf = (table, want) => { // want: { key: [aliases] } → index per key
    const out = {}; table.columns.forEach((c, i) => { for (const [k, al] of Object.entries(want)) if (out[k] === undefined && al.includes(norm(c))) out[k] = i; });
    return out;
  };

  // ---------------------------------------------------------------- templates
  const TPL_COLS = 'id, name, object_name, dat_file, category, sequence, parent_id, description, fields, operation, version, created_by, created_at, updated_by, updated_at';
  function templateInput(b) {
    const t = { name: txt(b.name, 120), object_name: txt(b.object_name, 80), dat_file: txt(b.dat_file, 84), category: txt(b.category, 80),
      sequence: Number.isFinite(+b.sequence) ? Math.max(0, Math.min(100000, Math.floor(+b.sequence))) : 10,
      parent_id: b.parent_id ? id(b.parent_id, 'parent template') : null, description: txt(b.description, 2000), operation: b.operation === 'DELETE' ? 'DELETE' : 'MERGE', fields: normalizeFields(b.fields || []).map(({ order, ...f }) => f) };
    if (!t.name) throw bad('give the template a name');
    if (!t.dat_file && t.object_name) t.dat_file = `${t.object_name}.dat`;
    const p = checkTemplate(t);
    if (p.length) throw Object.assign(bad(`the template is not ready: ${p.slice(0, 6).join('; ')}`), { problems: p });
    return t;
  }
  async function listTemplates() {
    const rows = await T(async tx => (await tx.query(`select t.${TPL_COLS.split(', ').join(', t.')},
      (select count(*)::int from dw.cfg_validation_rule v where v.template_id = t.id) validation_rules,
      (select count(*)::int from dw.cfg_transform_rule r where r.template_id = t.id) transform_rules,
      (select count(*)::int from dw.cfg_header_map h where h.template_id = t.id and h.approved_by is not null) approved_maps,
      (select count(*)::int from dw.migration_run m where m.cfg_template_id = t.id) runs
      from dw.cfg_template t order by t.category, t.sequence, t.name`)).rows);
    // Parents first, each followed by its children (by sequence), so the hierarchy reads top-down.
    const kids = new Map(); for (const r of rows) if (r.parent_id) { if (!kids.has(r.parent_id)) kids.set(r.parent_id, []); kids.get(r.parent_id).push(r); }
    const out = [], walk = (r, depth) => { out.push({ ...r, depth, field_count: r.fields.length, children: (kids.get(r.id) || []).length, fields: undefined }); for (const k of kids.get(r.id) || []) walk(k, depth + 1); };
    for (const r of rows.filter(r => !r.parent_id || !rows.some(p => p.id === r.parent_id))) walk(r, 0);
    return { templates: out, data_types: DATA_TYPES, date_formats: DATE_FORMATS };
  }
  async function getTemplate(tid) {
    const t = await T(async tx => (await tx.query(`select ${TPL_COLS} from dw.cfg_template where id = $1`, [id(tid, 'template')])).rows[0]);
    if (!t) throw bad('template not found', 404);
    t.fields = normalizeFields(t.fields);
    return t;
  }
  async function saveTemplate(b) {
    allow(user, 'work');
    const t = templateInput(b);
    return T(async tx => {
      if (t.parent_id) {
        if (b.id && t.parent_id === b.id) throw bad('a template cannot be its own parent');
        const p = (await tx.query('select id, parent_id from dw.cfg_template where id = $1', [t.parent_id])).rows[0];
        if (!p) throw bad('the parent template was not found', 404);
        if (b.id) { let up = p; for (let i = 0; up && i < 20; i++) { if (up.parent_id === b.id) throw bad('that parent is one of this template\'s own children'); up = up.parent_id ? (await tx.query('select id, parent_id from dw.cfg_template where id = $1', [up.parent_id])).rows[0] : null; } }
      }
      try {
        let row;
        if (b.id) {
          // The definition being replaced is kept as a version (Configuration versioning); the template's version goes up by one.
          const cur = (await tx.query(`select ${TPL_COLS} from dw.cfg_template where id = $1 for update`, [id(b.id, 'template')])).rows[0];
          if (!cur) throw bad('template not found', 404);
          await keepVersion(tx, 'template', cur.id, cur.version, cur, b.version_note);
          row = (await tx.query(`update dw.cfg_template set name=$2, object_name=$3, dat_file=$4, category=$5, sequence=$6, parent_id=$7, description=$8, fields=$9, operation=$10, updated_by=$11, updated_at=now(), version = version + 1
            where id = $1 returning id, version`, [cur.id, t.name, t.object_name, t.dat_file, t.category, t.sequence, t.parent_id, t.description, JSON.stringify(t.fields), t.operation, who])).rows[0];
        } else row = (await tx.query(`insert into dw.cfg_template (tenant_id, name, object_name, dat_file, category, sequence, parent_id, description, fields, operation, created_by)
            values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) returning id, version`, [tx.tenantId, t.name, t.object_name, t.dat_file, t.category, t.sequence, t.parent_id, t.description, JSON.stringify(t.fields), t.operation, who])).rows[0];
        await audit(tx, who, b.id ? 'config.template_updated' : 'config.template_created', row.id, { name: t.name, object: t.object_name, fields: t.fields.length });
        return { id: row.id, name: t.name, version: row.version };
      } catch (e) { if (e.code === '23505') throw bad(`a template named "${t.name}" already exists`, 409); throw e; }
    });
  }
  async function copyTemplate(b) {
    allow(user, 'work');
    const src = await getTemplate(b.id);
    const name = txt(b.name, 120) || `${src.name} (copy)`;
    const out = await saveTemplate({ ...src, id: undefined, name });
    if (b.copy_rules !== false) await T(async tx => {
      await tx.query(`insert into dw.cfg_validation_rule (tenant_id, template_id, name, field, check_type, expression, column1, condition, column2, value, error_message, severity, country, country_field, active, prompt, created_by)
        select tenant_id, $2, name, field, check_type, expression, column1, condition, column2, value, error_message, severity, country, country_field, active, prompt, $3 from dw.cfg_validation_rule where template_id = $1`, [src.id, out.id, who]);
      // Copied transformation rules start inactive: an approver activates them for the new template.
      await tx.query(`insert into dw.cfg_transform_rule (tenant_id, template_id, name, field, operation, column1, condition, column2, value, value_kind, sequence, prompt, created_by)
        select tenant_id, $2, name, field, operation, column1, condition, column2, value, value_kind, sequence, prompt, $3 from dw.cfg_transform_rule where template_id = $1`, [src.id, out.id, who]);
      await audit(tx, who, 'config.template_copied', out.id, { from: src.id });
    });
    return out;
  }
  async function deleteTemplate(tid) {
    allow(user, 'approve');
    return T(async tx => {
      const used = (await tx.query('select count(*)::int n from dw.migration_run where cfg_template_id = $1', [id(tid, 'template')])).rows[0].n;
      if (used) throw bad('migrations used this template, so it is kept for their record; copy it to make changes', 409);
      if ((await tx.query('select 1 from dw.cfg_template where parent_id = $1 limit 1', [tid])).rows.length) throw bad('remove or move its child templates first', 409);
      const r = await tx.query('delete from dw.cfg_template where id = $1 returning name', [tid]);
      if (!r.rows.length) throw bad('template not found', 404);
      await audit(tx, who, 'config.template_deleted', tid, { name: r.rows[0].name });
      return { deleted: true };
    });
  }
  async function exportTemplate(tid) { const t = await getTemplate(tid); return { name: `${t.name.replace(/[^A-Za-z0-9 _-]/g, '_')}.csv`, text: fieldsToCsv(t.fields) }; }
  async function exportAll() {
    const { templates } = await listTemplates();
    const files = [{ name: 'templates.csv', data: Buffer.from(toCsvText(['Template Name', 'Business Object', 'DAT File Name', 'Category', 'Sequence', 'Parent Template', 'Description'],
      templates.map(t => [t.name, t.object_name, t.dat_file, t.category, t.sequence, templates.find(p => p.id === t.parent_id)?.name ?? '', t.description])), 'utf8') }];
    for (const t of templates) files.push({ name: `${t.name.replace(/[^A-Za-z0-9_-]/g, '_')}.csv`, data: Buffer.from(fieldsToCsv((await getTemplate(t.id)).fields), 'utf8') });
    return zip(files);
  }

  /** Import: one CSV (fields) with the template's name, or a ZIP repository of CSVs (+ templates.csv) and/or Oracle .dat templates. */
  async function importTemplates(b) {
    allow(user, 'work');
    const up = await readUpload(b);
    const created = [], skipped = [];
    const save = async (def) => {
      try { const r = await saveTemplate(def); created.push(r.name); return r; } catch (e) { skipped.push({ name: def.name, reason: e.message }); return null; }
    };
    if (up.table) {
      const fields = fieldsFromTable(up.table);
      const object = txt(b.object_name, 80) || up.name.replace(/\.[^.]+$/, '').replace(/[^A-Za-z0-9]/g, '');
      await save({ name: txt(b.name, 120) || up.name.replace(/\.[^.]+$/, ''), object_name: object, dat_file: txt(b.dat_file, 84) || `${object}.dat`, category: b.category, sequence: b.sequence, parent_id: b.parent_id || null, fields });
    } else {
      let entries; try { entries = unzip(up.buf).filter(e => !e.name.endsWith('/')); } catch { throw bad('that zip could not be opened'); }
      const tmpRead = async (e) => { const rel = `config-imports/unzipped/${Date.now()}-${e.name.split('/').pop().replace(/[^A-Za-z0-9 ._()-]/g, '_')}`; const abs = box().resolve(rel, { mustExist: false }); mkdirSync(dirname(abs), { recursive: true }); writeFileSync(abs, e.data); return grid(await readTable(abs)); };
      const manifestE = entries.find(e => /(^|\/)templates\.csv$/i.test(e.name));
      const manifest = new Map();
      if (manifestE) {
        const m = await tmpRead(manifestE), c = colsOf(m, { name: ['templatename', 'name', 'template'], object: ['businessobject', 'object', 'component', 'objectname'], dat: ['datfilename', 'datfile', 'dat'],
          category: ['category'], sequence: ['sequence', 'seq', 'order'], parent: ['parenttemplate', 'parent'], description: ['description'] });
        for (const r of m.rows) if (txt(r[c.name])) manifest.set(norm(r[c.name]), { name: txt(r[c.name], 120), object_name: txt(r[c.object], 80), dat_file: txt(r[c.dat], 84), category: txt(r[c.category], 80), sequence: r[c.sequence], parent: txt(r[c.parent], 120), description: txt(r[c.description], 2000) });
      }
      const ids = new Map((await listTemplates()).templates.map(t => [norm(t.name), t.id]));
      const pending = [];
      for (const e of entries) {
        const base = e.name.split('/').pop();
        if (e === manifestE || base.startsWith('.')) continue;
        if (/\.dat$/i.test(base)) {
          // An Oracle-generated template: one template per component, children under the first, all in the same DAT file.
          let def; try { def = parseTemplate(e.data.toString('utf8'), base); } catch (err) { skipped.push({ name: base, reason: err.message }); continue; }
          def.components.forEach((c, i) => pending.push({ name: c.name, object_name: c.name, dat_file: def.file, category: def.name, sequence: (i + 1) * 10, parent: i ? def.components[0].name : '',
            fields: c.attributes.map(a => ({ field_name: a, data_type: /Date$/.test(a.replace(/\(.*\)$/, '')) ? 'date' : 'text', date_format: /Date$/.test(a.replace(/\(.*\)$/, '')) ? 'YYYY/MM/DD' : '' })) }));
        } else if (/\.(csv|xlsx)$/i.test(base)) {
          const t = await tmpRead(e); let fields;
          try { fields = fieldsFromTable(t); } catch (err) { skipped.push({ name: base, reason: err.message }); continue; }
          const key = base.replace(/\.[^.]+$/, ''), m = manifest.get(norm(key)) || {};
          const object = m.object_name || key.replace(/[^A-Za-z0-9]/g, '');
          pending.push({ name: m.name || key, object_name: object, dat_file: m.dat_file || `${object}.dat`, category: m.category, sequence: m.sequence, parent: m.parent, description: m.description, fields });
        } else skipped.push({ name: base, reason: 'not a template (CSV, .xlsx or Oracle .dat)' });
      }
      // Parents before children, so each child can name its parent.
      pending.sort((a, b) => (a.parent ? 1 : 0) - (b.parent ? 1 : 0));
      for (const p of pending) {
        if (ids.has(norm(p.name))) { skipped.push({ name: p.name, reason: 'a template with this name already exists' }); continue; }
        const r = await save({ ...p, parent_id: p.parent ? ids.get(norm(p.parent)) ?? null : null });
        if (r) ids.set(norm(p.name), r.id);
      }
    }
    await T(tx => audit(tx, who, 'config.templates_imported', up.rel, { created, skipped: skipped.length }));
    return { created, skipped };
  }

  /** Templates from DataWiz's catalog of a business object: one per component (children under the first), fields as Oracle documents them. */
  async function fromCatalog(b) {
    allow(user, 'work');
    const object = txt(b.object, 80);
    const cat = await T(tx => catalogFor(tx));
    let cols; try { cols = templateColumns(cat, object, 'create'); } catch { throw bad(`${object} is not a business object DataWiz knows; import its Oracle template instead`, 404); }
    const comps = new Map();
    for (const c of cols) {
      const parts = c.attribute.split('.'), comp = parts.length > 1 ? parts[parts.length - 2] : object, field = parts[parts.length - 1];
      if (!comps.has(comp)) comps.set(comp, []);
      comps.get(comp).push({ field_name: field, required: c.required, column_name: c.label, description: c.help, length: c.max, data_type: c.type === 'date' ? 'date' : c.type === 'number' || c.type === 'percent' ? 'number' : 'text',
        date_format: c.type === 'date' ? 'YYYY/MM/DD' : '', key: c.type === 'key', oracle_lookup: c.lookup || '', default_value: c.default ?? '' });
    }
    const created = [], skipped = [], ids = new Map((await listTemplates()).templates.map(t => [norm(t.name), t.id]));
    let parent = null, i = 0;
    for (const [comp, fields] of comps) {
      const name = comps.size > 1 ? (comp === object ? object : `${object} - ${comp}`) : object;
      i++;
      if (ids.has(norm(name))) { skipped.push({ name, reason: 'already exists' }); if (!parent) parent = ids.get(norm(name)); continue; }
      const r = await saveTemplate({ name, object_name: comp.replace(/[^A-Za-z0-9]/g, ''), dat_file: `${object}.dat`, category: object, sequence: i * 10, parent_id: parent, fields,
        description: `From DataWiz's ${object} catalog. Check it against your Oracle instance's template (View Business Objects) before production use.` });
      created.push(r.name); if (!parent) parent = r.id;
    }
    return { created, skipped };
  }

  /** D-083: templates from Oracle's own definitions (View Business Objects), one per component, children under the main one.
   *  A template fetched before is updated (a new version); a template someone made by hand with the same name is left alone. */
  const ORACLE_MARK = 'Fetched from Oracle (View Business Objects)', LIBRARY_MARK = 'From the template library (public sources)';
  const today = () => new Date().toISOString().slice(0, 10);
  // Oracle's own definitions may replace library ones, never the other way round.
  const fromOracle = (objects, { at = today() } = {}) => saveObjects(objects, { mark: `${ORACLE_MARK} on ${at}.`, over: [ORACLE_MARK, LIBRARY_MARK], event: 'config.templates_from_oracle',
    taken: () => 'a template with this name was made in DataWiz; rename it to fetch Oracle\'s' });

  /** D-085: templates from the built-in library (Oracle's public guides and public examples; no Oracle sign-in). */
  async function fromLibrary(b) {
    allow(user, 'work');
    const all = b.all_fields === true, names = [...new Set((Array.isArray(b.objects) ? b.objects : []).map(x => txt(x, 80)))];
    if (!names.length) throw bad('choose at least one business object');
    const objects = names.map(n => { const o = libraryObject(n, { all }); if (!o) throw bad(`${n} is not in the template library`, 404); return o; });
    return saveObjects(objects, { mark: `${LIBRARY_MARK}. Check it against your Oracle instance before production use; flexfields are not included.`, over: [LIBRARY_MARK], keepExtra: true, event: 'config.templates_from_library',
      taken: old => (String(old.description || '').startsWith(ORACLE_MARK) ? 'already fetched from your Oracle instance, which is more exact' : 'a template with this name already exists; it was left as it is') });
  }
  const library = () => librarySummary();
  /**
   * The ready-made Oracle Learning templates (D-103): "Learning courses" (course, offering, section, self-paced and
   * instructor-led activities, linked by Oracle's numbers, loaded in Oracle's two loads) and "Learning records" (learner
   * assignments and completions). Field names come from Oracle's loader guide via the library. Existing ones are kept.
   */
  async function learningTemplates() {
    allow(user, 'work');
    const created = [], kept = [];
    const existing = new Map((await listTemplates()).templates.map(t => [norm(t.name), t]));
    for (const g of LEARNING_PACK) {
      const ids = {};
      for (const [i, p] of g.parts.entries()) {
        const lib = libraryObject(g.parts[0].object, { all: true }), comp = lib?.components.find(c => c.name === p.object);
        if (!comp) throw bad(`${p.object} is not in the template library`, 500);
        const byName = new Map(comp.fields.map(f => [f.field_name, f]));
        const name = i === 0 ? g.name : `${g.name} - ${p.label}`;
        const old = existing.get(norm(name));
        if (old) { kept.push(name); ids[p.object] = old.id; continue; }
        const r = await saveTemplate({ name, object_name: p.object, dat_file: g.file, category: 'Learning', sequence: (i + 1) * 10, parent_id: p.parent ? ids[p.parent] ?? null : null,
          description: `Oracle Learning (${LIBRARY_MARK}). ${p.object} in ${g.file}.${g.parts.length > 1 ? ' DataWiz sends courses and offerings first; sections and activities follow in load 2, as Oracle asks.' : ''} Check the codes against your instance before production use.`,
          fields: p.fields.map(n => { const f = byName.get(n); return { field_name: n, column_name: f.column_name, description: f.description, length: f.length, required: p.required.includes(n), key: p.keys.includes(n),
            data_type: /Date$/.test(n) ? 'date' : f.data_type, date_format: /Date$/.test(n) ? 'YYYY/MM/DD' : f.date_format, oracle_lookup: f.oracle_lookup }; }) });
        created.push(name); ids[p.object] = r.id; existing.set(norm(name), { id: r.id });
      }
    }
    // Redwood self-paced learning items (D-104): loaded by REST, one call per item; the template's fields are its own.
    if (existing.get(norm(SELF_PACED.name))) kept.push(SELF_PACED.name);
    else {
      await saveTemplate({ name: SELF_PACED.name, object_name: SELF_PACED.object, dat_file: SELF_PACED.file, category: 'Learning', sequence: 10, parent_id: null,
        description: `Oracle Learning, Redwood catalog: self-paced learning items, created one at a time through Oracle's REST API (${SELF_PACED.resource}), not HDL. The file DataWiz writes holds the exact REST requests; after the load, run Process Learning Catalog Items and the OLC-REST bulk ingest job in Oracle. Check the codes against your instance before production use.`,
        fields: SELF_PACED.fields });
      created.push(SELF_PACED.name);
    }
    await T(tx => audit(tx, who, 'config.learning_templates', null, { created: created.length, kept: kept.length }));
    return { created, kept };
  }
  function libraryFields(name) { const o = libraryObject(txt(name, 80), { all: true }); if (!o) throw bad('that business object is not in the template library', 404); return o; }

  async function saveObjects(objects, { mark, over, keepExtra = false, event, taken }) {
    allow(user, 'work');
    const replaceable = t => over.some(m => String(t.description || '').startsWith(m));
    const created = [], updated = [], skipped = [];
    const existing = new Map((await listTemplates()).templates.map(t => [norm(t.name), t]));
    for (const o of objects) {
      const comps = (o.components || []).filter(c => c.fields?.length);
      if (!comps.length) { skipped.push({ name: o.name, reason: 'Oracle shows no attributes for it' }); continue; }
      const dat = /^[A-Za-z0-9_-]{1,80}\.dat$/.test(o.file_name || '') ? o.file_name : `${String(o.name).replace(/[^A-Za-z0-9]/g, '')}.dat`;
      const parents = []; // by level: the template id that children at the next level hang under
      for (const [i, c] of comps.entries()) {
        const name = i === 0 ? o.name : `${o.name} - ${c.label}`;
        const level = i === 0 ? 0 : Math.max(1, c.level - comps[0].level);
        const def = { name, object_name: String(c.name || c.label).replace(/[^A-Za-z0-9]/g, '').replace(/^[^A-Za-z]+/, '') || 'Component', dat_file: dat, category: o.product_area || o.name,
          sequence: (i + 1) * 10, parent_id: i === 0 ? null : (parents[level - 1] ?? parents[0] ?? null),
          description: `${mark} ${o.description || ''}${c.supported_actions ? ` Supported actions: ${c.supported_actions}.` : ''}`.slice(0, 2000),
          fields: c.fields.map(f => ({ field_name: f.field_name, column_name: f.column_name, description: f.description, length: f.length, required: f.required, key: f.key,
            data_type: f.data_type, date_format: f.date_format, oracle_lookup: f.oracle_lookup })) };
        const old = existing.get(norm(name));
        try {
          if (old && !replaceable(old)) { skipped.push({ name, reason: taken(old) }); parents[level] = old.id; continue; }
          if (old) { // keep what consultants set for this client (input type, fixed/default values, column names, xlookups)
            const prev = new Map((await getTemplate(old.id)).fields.map(f => [f.field_name.toLowerCase(), f]));
            def.fields = def.fields.map(f => { const p = prev.get(f.field_name.toLowerCase()); return p ? { ...f, input_type: p.input_type, fixed_value: p.fixed_value, default_value: p.default_value, column_name: p.column_name, xlookup: p.xlookup, required: f.required || p.required } : f; });
            if (keepExtra) { const now = new Set(def.fields.map(f => f.field_name.toLowerCase())); def.fields.push(...[...prev.values()].filter(f => !now.has(f.field_name.toLowerCase()))); }
            const r = await saveTemplate({ ...def, id: old.id }); updated.push(r.name); parents[level] = old.id;
          } else { const r = await saveTemplate(def); created.push(r.name); parents[level] = r.id; existing.set(norm(name), { id: r.id, description: def.description }); }
        } catch (e) { skipped.push({ name, reason: e.message }); }
      }
    }
    await T(tx => audit(tx, who, event, null, { created: created.length, updated: updated.length, skipped: skipped.length }));
    return { created, updated, skipped };
  }

  // ---------------------------------------------------------------- cross references
  const XA = 'id, xlookup, oracle_action, legacy_action, oracle_reason, legacy_reason, created_by, created_at, updated_by, updated_at, approved_by, approved_at';
  const XG = 'id, xlookup, oracle_code, oracle_name, legacy_code, legacy_name, country, created_by, created_at, updated_by, updated_at, approved_by, approved_at';
  function xrefInput(kind, b) {
    if (kind === 'action') {
      const r = { xlookup: txt(b.xlookup, 80) || 'ActionReason', oracle_action: txt(b.oracle_action, 80).toUpperCase(), legacy_action: txt(b.legacy_action), oracle_reason: txt(b.oracle_reason, 80).toUpperCase(), legacy_reason: txt(b.legacy_reason) };
      if (!r.oracle_action || !r.legacy_action) throw bad('give the legacy action and the Oracle action code');
      if (r.legacy_reason && !r.oracle_reason) throw bad('a legacy reason needs the Oracle reason code it maps to');
      return r;
    }
    const r = { xlookup: txt(b.xlookup, 80), oracle_code: txt(b.oracle_code), oracle_name: txt(b.oracle_name), legacy_code: txt(b.legacy_code), legacy_name: txt(b.legacy_name), country: country(b.country) };
    if (!r.xlookup || !r.oracle_code || !r.legacy_code) throw bad('give the Xlookup name, the legacy code and the Oracle code');
    return r;
  }
  async function listXrefs(q = {}) {
    return T(async tx => {
      const actions = (await tx.query(`select ${XA} from dw.cfg_xref_action order by xlookup, legacy_action, legacy_reason`)).rows;
      const generic = (await tx.query(`select ${XG} from dw.cfg_xref ${q.xlookup ? 'where upper(xlookup) = upper($1)' : ''} order by xlookup, country, legacy_code`, q.xlookup ? [q.xlookup] : [])).rows;
      const names = (await tx.query("select xlookup, count(*)::int n from dw.cfg_xref group by xlookup order by xlookup")).rows;
      const wait = (await tx.query('select (select count(*) from dw.cfg_xref where approved_by is null)::int g, (select count(*) from dw.cfg_xref_action where approved_by is null)::int a')).rows[0];
      return { actions, generic, names, waiting: { generic: wait.g, action: wait.a }, note: 'A mapping changes data only once an approver approved it.', categories: ['Gender', 'Status', 'PhoneType', 'SetCode', 'Title', 'MaritalStatus', 'ActionReason'] };
    });
  }
  async function saveXref(kind, b) {
    allow(user, 'work');
    const r = xrefInput(kind, b), tbl = kind === 'action' ? 'cfg_xref_action' : 'cfg_xref';
    const cols = Object.keys(r);
    return T(async tx => {
      try {
        let row;
        // A changed mapping loses its approval: an approver looks at it again before it changes any data (D-110).
        if (b.id) row = (await tx.query(`update dw.${tbl} set ${cols.map((c, i) => `${c} = $${i + 2}`).join(', ')}, updated_by = $${cols.length + 2}, updated_at = now(), approved_by = null, approved_at = null where id = $1 returning id`, [id(b.id), ...Object.values(r), who])).rows[0];
        else row = (await tx.query(`insert into dw.${tbl} (tenant_id, ${cols.join(', ')}, created_by) values ($1, ${cols.map((_, i) => `$${i + 2}`).join(', ')}, $${cols.length + 2}) returning id`, [tx.tenantId, ...Object.values(r), who])).rows[0];
        if (!row) throw bad('mapping not found', 404);
        await audit(tx, who, b.id ? 'config.xref_updated' : 'config.xref_added', row.id, { kind, ...r });
        return { id: row.id, approved: false, note: 'Saved. It changes data only once an approver approved it.' };
      } catch (e) { if (e.code === '23505') throw bad(kind === 'action' ? 'that legacy action and reason are already mapped' : `${r.legacy_code} is already mapped in ${r.xlookup}${r.country ? ` for ${r.country}` : ''}`, 409); throw e; }
    });
  }
  /**
   * An approver approves mappings: some (ids), one cross reference (xlookup) or all that wait. Four-eyes as for rules: the
   * person who wrote or last changed a mapping cannot approve it, when the project asks for that.
   */
  async function approveXrefs(kind, b) {
    allow(user, 'approve');
    const tbl = kind === 'action' ? 'cfg_xref_action' : 'cfg_xref', ids = Array.isArray(b.ids) ? b.ids.map(x => id(x)) : null;
    if (!ids && !b.xlookup && b.all !== true) throw bad('choose the mappings to approve');
    return T(async tx => {
      const fe = (await tx.query('select require_four_eyes from dw.tenant_settings')).rows[0]?.require_four_eyes ?? true;
      const rows = (await tx.query(`select id, coalesce(updated_by, created_by) by_who from dw.${tbl} where approved_by is null ${ids ? 'and id = any($1::uuid[])' : b.xlookup ? 'and upper(xlookup) = upper($1)' : ''}`, ids ? [ids] : b.xlookup ? [txt(b.xlookup, 80)] : [])).rows;
      const own = fe ? rows.filter(r => r.by_who === who) : [], ok = rows.filter(r => !own.includes(r)).map(r => r.id);
      if (!ok.length) throw bad(own.length ? 'four-eyes rule: someone other than the person who wrote the mapping approves it' : 'no mapping is waiting for approval', 409);
      await tx.query(`update dw.${tbl} set approved_by = $2, approved_at = now() where id = any($1::uuid[])`, [ok, who]);
      await audit(tx, who, 'config.xrefs_approved', b.xlookup || (ids ? 'selected' : 'all waiting'), { kind, count: ok.length, ids: ok.slice(0, 200) });
      return { approved: ok.length, own_left: own.length };
    });
  }
  /** Withdraws an approval: the mapping stays, and changes nothing until it is approved again. */
  async function withdrawXrefs(kind, b) {
    allow(user, 'approve');
    const ids = (Array.isArray(b.ids) ? b.ids : []).map(x => id(x)); if (!ids.length) throw bad('choose the mappings');
    return T(async tx => {
      const r = await tx.query(`update dw.${kind === 'action' ? 'cfg_xref_action' : 'cfg_xref'} set approved_by = null, approved_at = null where id = any($1::uuid[]) and approved_by is not null returning id`, [ids]);
      await audit(tx, who, 'config.xref_approval_withdrawn', 'selected', { kind, count: r.rowCount, ids });
      return { withdrawn: r.rowCount };
    });
  }
  async function deleteXref(kind, xid) {
    allow(user, 'work');
    return T(async tx => {
      const r = await tx.query(`delete from dw.${kind === 'action' ? 'cfg_xref_action' : 'cfg_xref'} where id = $1 returning id`, [id(xid)]);
      if (!r.rows.length) throw bad('mapping not found', 404);
      await audit(tx, who, 'config.xref_deleted', xid, { kind });
      return { deleted: true };
    });
  }
  const XREF_FILE = {
    action: { xlookup: ['xlookupname', 'xlookup', 'name'], oracle_action: ['oracleactioncode', 'oracleaction', 'actioncode'], legacy_action: ['legacyactioncode', 'legacyaction'], oracle_reason: ['oraclereasoncode', 'oraclereason', 'reasoncode'], legacy_reason: ['legacyreasoncode', 'legacyreason'] },
    generic: { xlookup: ['xlookupname', 'xlookup', 'name', 'lookupname'], oracle_code: ['oraclecode', 'oraclevalue'], oracle_name: ['oraclename', 'oraclemeaning'], legacy_code: ['legacycode', 'legacyvalue'], legacy_name: ['legacyname', 'legacymeaning'], country: ['countrytag', 'country', 'legislationcode'] } };
  /** Upload a mapping file: every row is checked; valid new rows are added, the rest come back with the reason. */
  async function importXrefs(kind, b) {
    allow(user, 'work');
    const up = await readUpload(b), t = up.table; if (!t) throw bad('choose a CSV or Excel file');
    const c = colsOf(t, XREF_FILE[kind]);
    const need = kind === 'action' ? ['oracle_action', 'legacy_action'] : ['xlookup', 'oracle_code', 'legacy_code'];
    const missing = need.filter(k => c[k] === undefined);
    if (missing.length) throw bad(`the file needs the columns ${missing.join(', ')} (found: ${t.columns.join(', ')})`);
    let added = 0; const rejected = [];
    for (const [i, row] of t.rows.entries()) {
      const rec = Object.fromEntries(Object.entries(c).map(([k, j]) => [k, row[j]]));
      try { await saveXref(kind, rec); added++; } catch (e) { rejected.push({ row: i + 2, reason: e.message }); }
    }
    await T(tx => audit(tx, who, 'config.xref_imported', up.rel, { kind, added, rejected: rejected.length }));
    return { added, rejected: rejected.slice(0, 200), rejected_count: rejected.length, note: added ? 'An approver approves the new mappings before they change any data.' : '' };
  }
  async function exportXrefs(kind) {
    const x = await listXrefs();
    return kind === 'action'
      ? toCsvText(['Xlookup Name', 'Oracle Action Code', 'Legacy Action Code', 'Oracle Reason Code', 'Legacy Reason Code', 'Approval'], x.actions.map(r => [r.xlookup, r.oracle_action, r.legacy_action, r.oracle_reason, r.legacy_reason, r.approved_by ? 'Approved' : 'Waiting for approval']))
      : toCsvText(['Xlookup Name', 'Oracle Code', 'Oracle Name', 'Legacy Code', 'Legacy Name', 'Country Tag', 'Approval'], x.generic.map(r => [r.xlookup, r.oracle_code, r.oracle_name, r.legacy_code, r.legacy_name, r.country, r.approved_by ? 'Approved' : 'Waiting for approval']));
  }

  // ---------------------------------------------------------------- Oracle configuration values (from Oracle reports)
  async function listOracleValues(q = {}) {
    return T(async tx => {
      const where = [], args = [];
      if (q.name) { args.push(q.name); where.push(`upper(name) = upper($${args.length})`); }
      if (q.status) { args.push(q.status); where.push(`status = $${args.length}`); }
      if (q.search) { args.push(`%${q.search}%`); where.push(`(oracle_code ilike $${args.length} or oracle_name ilike $${args.length} or name ilike $${args.length})`); }
      const page = Math.max(1, +q.page || 1), size = Math.min(500, Math.max(10, +q.size || 50));
      const w = where.length ? `where ${where.join(' and ')}` : '';
      const total = (await tx.query(`select count(*)::int n from dw.cfg_oracle_value ${w}`, args)).rows[0].n;
      const rows = (await tx.query(`select id, name, oracle_code, oracle_name, country, status, source_file, imported_by, imported_at, approved_by, approved_at from dw.cfg_oracle_value ${w}
        order by name, country, oracle_code limit ${size} offset ${(page - 1) * size}`, args)).rows;
      const names = (await tx.query("select name, count(*)::int total, count(*) filter (where status = 'approved')::int approved from dw.cfg_oracle_value group by name order by name")).rows;
      return { rows, total, page, size, names };
    });
  }
  /** Read an Oracle report (lookups, value sets, legal entities, business units...): checked, duplicates found, saved as drafts to review. */
  /** The table inside an uploaded CSV or Excel file (kept in the project's files like every upload). */
  async function readUploadedTable(b) { const t = (await readUpload(b)).table; if (!t) throw bad('choose a CSV or Excel file'); return t; }
  async function importOracleValues(b) {
    allow(user, 'work');
    const up = await readUpload(b), t = up.table; if (!t) throw bad('choose a CSV or Excel file exported from the Oracle report');
    const c = colsOf(t, { name: ['lookupvaluesetname', 'lookupname', 'valuesetname', 'lookuptype', 'valueset', 'name', 'lookup'], oracle_code: ['oraclecode', 'code', 'lookupcode', 'value'],
      oracle_name: ['oraclename', 'meaning', 'name2'], description: ['description'], enabled: ['enabled', 'enabledflag', 'enabledyn', 'enabledstatus'], start_date: ['startdate', 'effectivestartdate', 'startdateactive', 'validfrom'], end_date: ['enddate', 'effectiveenddate', 'enddateactive', 'validto'], parent_value: ['parentvalue', 'dependson', 'independentvalue'], country: ['country', 'legislationcode', 'countrytag', 'territorycode'] });
    const fixedName = txt(b.name, 120);
    const missing = [...(c.name === undefined && !fixedName ? ['Lookup/ValueSet Name'] : []), ...(c.oracle_code === undefined ? ['Oracle Code'] : [])];
    if (missing.length) throw bad(`the report needs the columns ${missing.join(', ')} (found: ${t.columns.join(', ')}). Required: Lookup/ValueSet Name, Oracle Code; optional: Oracle Name, Country`);
    const seen = new Set(), problems = [], dups = [], rows = [];
    for (const [i, r] of t.rows.entries()) {
      const rec = { name: fixedName || txt(r[c.name], 120), oracle_code: txt(r[c.oracle_code]), oracle_name: txt(r[c.oracle_name ?? c.description] ?? ''), country: '', description: c.description === undefined ? '' : txt(r[c.description], 500), enabled: c.enabled === undefined || !/^(n|no|false|0)$/i.test(txt(r[c.enabled])),
        start_date: null, end_date: null, parent_value: c.parent_value === undefined ? '' : txt(r[c.parent_value]) };
      const wrongDate = ['start_date', 'end_date'].find(k => { const v = c[k] === undefined ? '' : txt(r[c[k]]); if (!v) return false; const m = /^(\d{4})[-/](\d{1,2})[-/](\d{1,2})(?:[T ].*)?$/.exec(v); if (!m) return true; rec[k] = `${m[1]}-${m[2].padStart(2, '0')}-${m[3].padStart(2, '0')}`; return false; });
      if (wrongDate) { problems.push({ row: i + 2, reason: `${wrongDate.replace('_', ' ')} is not a date written YYYY-MM-DD` }); continue; }
      try { if (c.country !== undefined) rec.country = country(r[c.country]); } catch (e) { problems.push({ row: i + 2, reason: e.message }); continue; }
      if (!rec.name || !rec.oracle_code) { problems.push({ row: i + 2, reason: 'the name or the Oracle code is empty' }); continue; }
      if (rec.country && !/^[A-Z]{2}$/.test(rec.country)) { problems.push({ row: i + 2, reason: `"${rec.country}" is not a two-letter country code` }); continue; }
      const k = `${rec.name.toUpperCase()}|${rec.oracle_code.toUpperCase()}|${rec.country}`;
      if (seen.has(k)) { dups.push({ row: i + 2, value: `${rec.name} ${rec.oracle_code}${rec.country ? ` (${rec.country})` : ''}`, reason: 'duplicate in the file' }); continue; }
      seen.add(k); rows.push(rec);
    }
    let added = 0, existing = 0;
    await T(async tx => {
      for (const r of rows) {
        const ins = await tx.query(`insert into dw.cfg_oracle_value (tenant_id, name, oracle_code, oracle_name, country, source_file, imported_by, description, enabled, start_date, end_date, parent_value) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)
          on conflict (tenant_id, name, oracle_code, country) do nothing returning id`, [tx.tenantId, r.name, r.oracle_code, r.oracle_name, r.country, up.name, who, r.description, r.enabled, r.start_date, r.end_date, r.parent_value]);
        if (ins.rows.length) added++; else existing++;
      }
      await audit(tx, who, 'config.oracle_values_imported', up.rel, { added, existing, duplicates: dups.length, problems: problems.length });
    });
    return { file: up.name, rows: t.rows.length, added, already_there: existing, duplicates: dups.slice(0, 200), duplicate_count: dups.length, problems: problems.slice(0, 200), problem_count: problems.length,
      note: 'Imported values are drafts. Review them and approve them; only approved values are used to check data.' };
  }
  async function approveOracleValues(b) {
    allow(user, 'approve');
    const ids = Array.isArray(b.ids) ? b.ids.map(x => id(x)) : null;
    return T(async tx => {
      const r = ids ? await tx.query("update dw.cfg_oracle_value set status = 'approved', approved_by = $2, approved_at = now() where id = any($1::uuid[]) and status = 'draft' returning id", [ids, who])
        : b.name ? await tx.query("update dw.cfg_oracle_value set status = 'approved', approved_by = $2, approved_at = now() where upper(name) = upper($1) and status = 'draft' returning id", [txt(b.name, 120), who])
        : b.read_from_oracle === true ? await tx.query("update dw.cfg_oracle_value set status = 'approved', approved_by = $1, approved_at = now() where source_file = 'Read from Oracle' and status = 'draft' returning id", [who])
        : (() => { throw bad('choose the values (ids) or a lookup name to approve'); })();
      await audit(tx, who, 'config.oracle_values_approved', b.name || (b.read_from_oracle ? 'everything read from Oracle' : 'selected'), { count: r.rows.length });
      return { approved: r.rows.length };
    });
  }
  async function deleteOracleValues(b) {
    allow(user, 'work');
    return T(async tx => {
      const r = Array.isArray(b.ids) ? await tx.query('delete from dw.cfg_oracle_value where id = any($1::uuid[]) returning id', [b.ids.map(x => id(x))])
        : b.name ? await tx.query("delete from dw.cfg_oracle_value where upper(name) = upper($1) and status = 'draft' returning id", [txt(b.name, 120)]) : { rows: [] };
      await audit(tx, who, 'config.oracle_values_deleted', b.name || 'selected', { count: r.rows.length });
      return { deleted: r.rows.length };
    });
  }

  // ---------------------------------------------------------------- header matching
  async function headerMaps(tid) {
    return T(async tx => (await tx.query('select id, template_id, name, mappings, headers, approved_by, approved_at, created_by, created_at from dw.cfg_header_map where template_id = $1 order by approved_at desc nulls last, created_at desc', [id(tid, 'template')])).rows);
  }
  /** Read a sample file's headers (upload, or a file already in the project's folders) and suggest a column for each template field. */
  async function matchColumns(b, { withRows = false } = {}) {
    allow(user, 'work');
    const t = await getTemplate(b.template_id);
    let headers, rows = Array.isArray(b.rows) ? b.rows : [];
    if (Array.isArray(b.headers)) headers = b.headers.map(h => txt(h, 200)).filter(Boolean);
    else if (b.path) { const abs = box().resolve(String(b.path)); const f = grid(await readTable(abs)); headers = f.columns; rows = f.rows; }
    else { const f = (await readUpload(b)).table; headers = f.columns; rows = f.rows; }
    if (headers.some(h => !h)) { const at = headers.map((h, i) => (h ? i : -1)).filter(i => i >= 0); rows = rows.map(r => at.map(i => r[i])); headers = at.map(i => headers[i]); }
    if (!headers.length) throw bad('the file has no column headers');
    const approved = (await headerMaps(t.id)).filter(m => m.approved_by)[0];
    const filled = await filledByRules(t.id);
    const named = suggestHeaders(t.fields, headers, approved?.mappings ?? []);
    const suggestions = rows.length ? suggestByValues(named, t.fields, headers, rows, { xrefs: (await listXrefs()).generic.filter(x => x.approved_by), oracleValues: await oracleValueSets() }) : named;
    return { template: { id: t.id, name: t.name }, headers, suggestions, reused: approved ? approved.name : null, filled_by_rules: [...filled],
      problems: checkMapping(t.fields, suggestions.map(s => ({ field: s.field, source: s.source })), headers, filled), note: 'Suggestions are not approved. Confirm each one; an approver approves the mapping before it is reused.',
      // Never sent to the screen: the rows read.
      ...(withRows ? { rows: rows.slice(0, 500), template_fields: t.fields } : {}) };
  }
  async function saveHeaderMap(b) {
    allow(user, 'work');
    const t = await getTemplate(b.template_id), name = txt(b.name, 120) || `${t.name} mapping`;
    const headers = (Array.isArray(b.headers) ? b.headers : []).map(h => txt(h, 200));
    const mappings = (Array.isArray(b.mappings) ? b.mappings : []).map(m => ({ field: txt(m.field, 120), source: m.source ? txt(m.source, 200) : null }));
    const problems = checkMapping(t.fields, mappings, headers.length ? headers : mappings.map(m => m.source).filter(Boolean), await filledByRules(t.id));
    if (problems.length) throw Object.assign(bad(`the mapping is not complete: ${problems.slice(0, 5).join('; ')}`), { problems });
    return T(async tx => {
      const r = await tx.query(`insert into dw.cfg_header_map (tenant_id, template_id, name, mappings, headers, created_by) values ($1,$2,$3,$4,$5,$6)
        on conflict (tenant_id, template_id, name) do update set mappings = excluded.mappings, headers = excluded.headers, approved_by = null, approved_at = null, created_by = excluded.created_by, created_at = now() returning id`,
        [tx.tenantId, t.id, name, JSON.stringify(mappings), JSON.stringify(headers), who]);
      await audit(tx, who, 'config.header_map_saved', r.rows[0].id, { template: t.name, name });
      return { id: r.rows[0].id, name, approved: false };
    });
  }
  async function approveHeaderMap(mid) {
    allow(user, 'approve');
    return T(async tx => {
      const m = (await tx.query('select id, created_by from dw.cfg_header_map where id = $1', [id(mid, 'mapping')])).rows[0];
      if (!m) throw bad('mapping not found', 404);
      const st = (await tx.query('select require_four_eyes from dw.tenant_settings')).rows[0];
      if ((st?.require_four_eyes ?? true) && m.created_by === who) throw bad('four-eyes rule: someone other than the person who saved the mapping approves it', 409);
      await tx.query('update dw.cfg_header_map set approved_by = $2, approved_at = now() where id = $1', [mid, who]);
      await audit(tx, who, 'config.header_map_approved', mid, {});
      return { approved: true };
    });
  }
  async function deleteHeaderMap(mid) {
    allow(user, 'work');
    return T(async tx => { const r = await tx.query('delete from dw.cfg_header_map where id = $1 returning id', [id(mid, 'mapping')]); if (!r.rows.length) throw bad('mapping not found', 404); await audit(tx, who, 'config.header_map_deleted', mid, {}); return { deleted: true }; });
  }

  // ---------------------------------------------------------------- CSV template generation
  async function filledByRules(tid) {
    const rules = await T(async tx => (await tx.query("select field, operation, column1 from dw.cfg_transform_rule where (template_id = $1 or template_id is null) and active", [tid])).rows);
    // Fields an active (approved) rule always fills: a default, or a static value, copy or formula with no condition.
    return new Set(rules.filter(r => r.operation === 'default' || (['static', 'formula', 'copy'].includes(r.operation) && !r.column1)).map(r => r.field));
  }
  /** What approved rules mean for the client's file: fields not asked for, and fields that may stay empty. */
  async function askedBy(tid) {
    const rules = await T(async tx => (await tx.query("select field, operation, column1 from dw.cfg_transform_rule where (template_id = $1 or template_id is null) and active", [tid])).rows);
    // An approved static value (no condition) fills the field for every record: the client is not asked for it.
    const skip = new Set(rules.filter(r => r.operation === 'static' && !r.column1).map(r => r.field));
    const optional = new Set(rules.filter(r => ['default', 'copy', 'formula'].includes(r.operation)).map(r => r.field));
    return { skip, optional };
  }
  async function csvFor(b) {
    const t = await getTemplate(b.template_id), { skip, optional } = await askedBy(t.id);
    return { name: `${t.name.replace(/[^A-Za-z0-9 _-]/g, '_')} template.csv`, text: csvTemplate(t, { names: b.names === 'friendly' ? 'friendly' : 'oracle', skip, optional }),
      skipped: [...skip], optional: [...optional] };
  }
  /** What the client is asked for an object: from the library, or from a project template and the components under it. */
  async function planFor(b) {
    const every = b.every === true || b.every === '1';
    if (b.library) {
      const name = txt(b.library, 80), o = libraryObject(name); if (!o) throw bad('that business object is not in the template library', 404);
      const at = librarySummary().objects.find(x => x.name === name);
      return { title: o.name, plan: client.clientPlan(o.name, o.components.map((c, i) => ({ name: c.name, label: c.label, parent: i ? at.components[i].parent ?? o.components[0].name : null, fields: c.fields })), { every }) };
    }
    const { templates } = await listTemplates(), at = templates.findIndex(t => t.id === id(b.template_id, 'template'));
    if (at < 0) throw bad('template not found', 404);
    const tree = [templates[at]];
    for (let i = at + 1; i < templates.length && templates[i].depth > templates[at].depth; i++) tree.push(templates[i]);
    return { title: templates[at].name, plan: await planOf(tree, { every }) };
  }
  /** The client plan for templates in tree order (the object's own template first). */
  async function planOf(tree, { every = false } = {}) {
    const name = new Map(tree.map(t => [t.id, t.object_name])), root = tree[0], comps = [], asked = new Map();
    for (const t of tree) {
      if (comps.some(c => c.name === t.object_name)) continue; // a second template for the same component
      const full = await getTemplate(t.id);
      if (full.operation === 'DELETE') { if (t === root) return null; continue; }
      asked.set(t.object_name, await askedBy(t.id));
      const label = t !== root && t.name.startsWith(`${root.name} - `) ? t.name.slice(root.name.length + 3) : t.name;
      comps.push({ id: t.id, name: t.object_name, label, parent: t === root ? null : name.get(t.parent_id) ?? root.object_name, fields: full.fields });
    }
    const plan = client.clientPlan(root.object_name, comps, { every, rules: c => asked.get(c) });
    for (const p of plan?.parts ?? []) p.template_id = comps.find(c => c.name === p.component).id;
    return plan;
  }
  /**
   * The blank file for the client (D-091): one Excel workbook with a sheet per part, or the same as CSV (a ZIP when there
   * are several parts). Technical fields are never asked; DataWiz fills them when the file comes back.
   */
  async function clientFile(b) {
    const names = b.names === 'oracle' ? 'oracle' : 'friendly', { title, plan } = await planFor(b);
    if (!plan?.sheets.length) throw bad(`${title} has no fields for a client to fill in`);
    const safe = n => n.replace(/[^A-Za-z0-9 _-]/g, '_').trim(), op = ['create', 'update', 'delete'].includes(b.operation) ? b.operation : null;
    const confirmed = await confirmedOperations(), ops = plan.parts.map(p => ({ title: p.title, ...operationsOf(p.component, confirmed.get(p.component)) }));
    if (op) { const main = ops.find(o => o.component === plan.main); if (main[op] === 'no' || (op === 'delete' && main.delete !== 'yes')) throw bad(op === 'delete' ? deleteRefusal(plan.main, confirmed.get(plan.main)) : `${main.title} does not support ${op} by file`, 409); }
    const refs = op === 'delete' ? { lookups: [], sets: [], flex: [] } : await referenceFor(plan);
    if (op === 'delete') {
      // Only what identifies the record: a delete line carries nothing else.
      const p = plan.parts.find(x => x.component === plan.main), t = b.template_id ? await getTemplate(b.template_id) : null, keys = new Set((t?.fields ?? []).filter(f => f.key).map(f => f.field_name));
      const cols = p.columns.filter(c => c.field === 'EffectiveStartDate' || (keys.size ? keys.has(c.field) : c.need === 'must' && /(Code|Number|Name)$/.test(c.field ?? ''))).map(c => ({ ...c, need: 'must', dflt: null, note: c.field === 'EffectiveStartDate' ? 'The start date of the record as it is in Oracle.' : c.note }));
      plan.parts = [p]; plan.sheets = [{ ...p, need: 'must', columns: cols, note: 'One row per record to delete. Every row you send is a record you ask to delete; an approver confirms the list before anything is sent.' }];
    }
    // On an update an empty cell means "no change", but DataWiz writes its default there: those cells are asked for.
    if (op === 'update') for (const s of plan.sheets) for (const c of s.columns) { if (c.dflt) { c.need = 'must'; c.note = `${c.note ?? ''} Give the value that is right for this change: left empty, a default for new records would be written.`.trim(); c.dflt = null; } else if (c.need === 'expected') c.need = 'optional'; }
    if (b.format !== 'csv') return { file_name: `${safe(title)} - client file.xlsx`, type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      buffer: await clientWorkbook({ operation: op, operations: ops, ...refs, name: op ? `${title} (${op})` : title, names, guide: op === 'delete' ? null : plan.guide ?? client.guideOf(plan), sheets: plan.sheets, made: plan.parts.filter(p => p.from), untied: plan.untied, source: 'Field names come from Oracle\'s public loader guide. "Usually needed" means every example Oracle publishes gives a value. Your own Oracle set-up may need more.' }) };
    const files = plan.sheets.map(s => ({ name: `${safe(title)} - ${safe(s.sheet)}.csv`, data: Buffer.from(toCsvText(s.columns.map(c => `${c.need === 'must' ? '*' : ''}${names === 'oracle' && c.oracle ? c.oracle : c.heading || c.label}`), []), 'utf8') }));
    return files.length === 1 ? { buffer: files[0].data, file_name: `${safe(title)} - client file.csv`, type: 'text/csv; charset=utf-8' }
      : { buffer: zip(files.map(f => ({ ...f, name: f.name.replace(/ /g, '_') }))), file_name: `${safe(title)} - client files.zip`, type: 'application/zip' };
  }

  /** The same guide on screen: for a template of the project or a library object; null when the object has none. */
  async function guide(b) { const { title, plan } = await planFor(b); if (plan) await referenceFor(plan); return { title, guide: plan ? plan.guide ?? client.guideOf(plan) : null }; }

  // ---------------------------------------------------------------- operations and reference values (D-113, D-114)
  const OPCOLS = 'id, component, can_create, can_update, can_delete, note, source, entered_by, entered_at, approved_by, approved_at';
  /** Approved confirmations of the project, by component. */
  async function confirmedOperations() { return new Map((await T(async tx => (await tx.query(`select ${OPCOLS} from dw.cfg_operation where approved_by is not null`)).rows)).map(r => [r.component, r])); }
  /** What each component of the project's templates (or one library object) supports, and what waits for approval. */
  async function listOperations(q = {}) {
    const rows = new Map((await T(async tx => (await tx.query(`select ${OPCOLS} from dw.cfg_operation`)).rows)).map(r => [r.component, r]));
    const used = q.library ? library().objects.find(o => o.name === q.library)?.components.map(c => c.name) ?? [] : [...new Set((await listTemplates()).templates.map(t => t.object_name))];
    return { operations: [...new Set([...used, ...(q.library ? [] : rows.keys())])].map(c => { const r = rows.get(c); return { ...operationsOf(c, r?.approved_by ? r : null), entry: r ?? null }; }) };
  }
  async function saveOperation(b) {
    allow(user, 'work');
    const c = txt(b.component, 80), pick = k => (['yes', 'no', 'unknown'].includes(b[k]) ? b[k] : 'unknown'), source = txt(b.source, 300);
    if (!/^[A-Za-z][A-Za-z0-9]*$/.test(c)) throw bad('give the component name as Oracle writes it, such as PersonAddress');
    if (source.length < 3) throw bad('say where you saw it, such as View Business Objects > PersonAddress > Supported Actions');
    if (operationsOf(c).delete === 'no' && b.can_delete === 'yes') throw bad(deleteRefusal(c), 409);
    return T(async tx => {
      const r = (await tx.query(`insert into dw.cfg_operation (tenant_id, component, can_create, can_update, can_delete, note, source, entered_by) values ($1,$2,$3,$4,$5,$6,$7,$8)
        on conflict (tenant_id, component) do update set can_create = excluded.can_create, can_update = excluded.can_update, can_delete = excluded.can_delete, note = excluded.note, source = excluded.source, entered_by = excluded.entered_by, entered_at = now(), approved_by = null, approved_at = null returning id`,
        [tx.tenantId, c, pick('can_create'), pick('can_update'), pick('can_delete'), txt(b.note, 500), source, who])).rows[0];
      await audit(tx, who, 'config.operation_saved', r.id, { component: c, create: pick('can_create'), update: pick('can_update'), delete: pick('can_delete') });
      return { id: r.id, component: c, approved: false, next: 'An approver confirms it before it counts.' };
    });
  }
  async function approveOperation(b) {
    allow(user, 'approve');
    return T(async tx => { const r = (await tx.query('update dw.cfg_operation set approved_by = $2, approved_at = now() where id = $1 returning component', [id(b.id, 'operation'), who])).rows[0]; if (!r) throw bad('not found', 404); await audit(tx, who, 'config.operation_approved', b.id, r); return { approved: true, component: r.component }; });
  }
  /** A DELETE template made from a template: only the keys, refused when Oracle does not let a file delete the component. */
  async function deleteTemplateOf(b) {
    allow(user, 'work');
    const t = await getTemplate(b.template_id), why = deleteRefusal(t.object_name, (await confirmedOperations()).get(t.object_name)); if (why) throw bad(why, 409);
    const fields = t.fields.filter(f => f.key || /^(SourceSystemOwner|SourceSystemId|EffectiveStartDate)$/.test(f.field_name)).map(f => ({ ...f, ...(f.field_name === 'EffectiveStartDate' ? { input_type: 'user', fixed_value: '', required: true } : f.key ? { required: true } : {}) }));
    if (!fields.some(f => f.key)) throw bad('mark the fields that identify a record as key first', 409);
    return saveTemplate({ name: `${t.name} - delete`, object_name: t.object_name, dat_file: t.dat_file, category: t.category, sequence: (t.sequence ?? 10) + 5, operation: 'DELETE', description: 'Deletes records from Oracle. Every row of the file is a record to delete.', fields });
  }
  /** The approved values behind a plan's columns, and which lists have none yet: read from the instance, never made up. */
  async function referenceFor(plan) {
    const d = (await oracleValueSets()).details, lookups = [], sets = [], flex = [];
    for (const p of plan.sheets) for (const c of p.columns) {
      // The list behind the field: the one its template names when that has values, else the one Oracle ties to it (D-116).
      const attribute = c.oracle ?? c.field, own = c.value_set ? null : lists.listOf(p.component, c.field), has = n => !!d.get(String(n ?? '').toUpperCase())?.length;
      const name = (has(c.lookup) ? c.lookup : own?.name) || c.lookup || c.value_set, rows = name ? d.get(name.toUpperCase()) ?? [] : [], out = c.value_set && !c.lookup ? sets : lookups, ref = !!own?.ref && name === own.name;
      // A flexfield's context column takes the contexts of the segments next to it.
      const fx = /^FLEX:(.+)$/.exec(c.field ?? '')?.[1];
      if (fx && !c.codes?.length) { const x = [...new Set(p.columns.map(k => new RegExp(`\\(${fx.replace(/[^A-Za-z0-9_]/g, '\\$&')}=(.+)\\)$`).exec(k.field ?? '')?.[1]).filter(v => v && v !== 'Global Data Elements'))]; if (x.length) { c.codes = x; c.meanings = x.map(v => flexTools.flexCountry(fx, v)?.name ?? ''); } }
      if (c.flex) flex.push({ sheet: p.sheet, column: c.heading || c.label, technical: attribute, type: c.type, length: c.length, need: c.need, when: c.when, value_set: c.value_set });
      if (!name) { if (own?.unnamed && !c.codes?.length) c.unread = true; continue; }
      if (!rows.length) { if (c.value_set_type !== 'format' && !c.codes?.length) c.unread = true; if (!ref && c.value_set_type !== 'format') out.push({ sheet: p.sheet, attribute, column: c.heading || c.label, name, note: 'Not read from Oracle yet' }); continue; }
      const today = new Date().toISOString().slice(0, 10), on = [...new Map(rows.filter(r => r.enabled !== false && !(r.end_date && r.end_date < today)).map(r => [r.oracle_code, r])).values()];
      if (on.length && !c.depends_on) { c.codes = on.map(r => r.oracle_code); c.meanings = on.map(r => [r.oracle_name !== r.oracle_code ? r.oracle_name : '', /Only for: [A-Z, ]+$/.exec(r.description ?? '')?.[0]].filter(Boolean).join(' · ')); }
      // The action list in the order and words a client needs; actions for pay, offers and leavers do not belong here (D-123).
      if (own?.ref === 'action' && c.codes?.length) { const x = client.actionOptions(plan.object, c.codes, c.codes.map(k => rows.find(r => r.oracle_code === k)?.oracle_name ?? '')); if (x) { c.codes = x.codes; c.meanings = x.meanings; } plan.guide = client.guideOf(plan, rows.filter(r => r.enabled !== false).map(r => r.oracle_code)); if (plan.guide && x) plan.guide.elsewhere = x.elsewhere.length; }
      if (ref) continue; // jobs, countries, departments…: listed once, in Code lists
      for (const r of rows.slice(0, 2000)) out.push({ sheet: p.sheet, attribute, column: c.heading || c.label, name, code: r.oracle_code, meaning: r.oracle_name ?? '', description: r.description ?? '', enabled: r.enabled !== false, from: r.start_date ?? '', to: r.end_date ?? '', parent: r.parent_value ?? '', country: r.country ?? '', depends_on: c.depends_on });
      if (rows.length > 2000) out.push({ sheet: p.sheet, attribute, column: c.heading || c.label, name, note: `${rows.length - 2000} more values are not listed here` });
    }
    return { lookups, sets, flex };
  }

  // ---------------------------------------------------------------- validation and transformation rules
  const VCOLS = 'prompt, id, template_id, name, field, check_type, expression, column1, condition, column2, value, error_message, severity, country, country_field, active, created_by, created_at, updated_by, updated_at';
  const RCOLS = 'prompt, id, template_id, name, field, operation, column1, condition, column2, value, value_kind, sequence, active, approved_by, approved_at, created_by, created_at, updated_by, updated_at';
  // ---------------------------------------------------------------- versions
  async function keepVersion(tx, kind, entityId, version, data, note) {
    const { tenant_id, ...rest } = data;
    await tx.query('insert into dw.cfg_version (tenant_id, kind, entity_id, version, data, note, saved_by) values ($1,$2,$3,$4,$5,$6,$7) on conflict do nothing',
      [tx.tenantId, kind, entityId, version, JSON.stringify(rest), txt(note, 300) || null, who]);
  }
  async function listVersions(kind, eid) {
    if (!['template', 'validation', 'transform'].includes(kind)) throw bad('kind is template, validation or transform');
    return T(async tx => ({ versions: (await tx.query('select version, data, note, saved_by, saved_at from dw.cfg_version where kind = $1 and entity_id = $2 order by version desc limit 100', [kind, id(eid, 'item')])).rows }));
  }
  /** Restores an earlier version by saving it again (the current one is kept as a version too; a transformation rule needs approval again). */
  async function restoreVersion(b) {
    const kind = b.kind, eid = id(b.id, 'item'), v = +b.version;
    if (!['template', 'validation', 'transform'].includes(kind)) throw bad('kind is template, validation or transform');
    const r = await T(async tx => (await tx.query('select data from dw.cfg_version where kind = $1 and entity_id = $2 and version = $3', [kind, eid, v])).rows[0]);
    if (!r) throw bad('that version was not found', 404);
    const out = kind === 'template' ? await saveTemplate({ ...r.data, id: eid, version_note: `restored version ${v}` }) : await saveRule(kind, { ...r.data, id: eid, version_note: `restored version ${v}` });
    await T(tx => audit(tx, who, 'config.version_restored', eid, { kind, version: v }));
    return { restored: true, ...out };
  }

  async function listRules(kind, q = {}) {
    const tbl = kind === 'validation' ? 'cfg_validation_rule' : 'cfg_transform_rule';
    const rows = await T(async tx => (await tx.query(`select ${kind === 'validation' ? VCOLS : RCOLS}, (select name from dw.cfg_template t where t.id = r.template_id) template_name
      from dw.${tbl} r ${q.template_id ? 'where template_id = $1 or template_id is null' : ''} order by template_name nulls first, ${kind === 'validation' ? 'name' : 'sequence, name'}`, q.template_id ? [id(q.template_id, 'template')] : [])).rows);
    return { rules: rows, ...(kind === 'validation' ? { check_types: CHECK_TYPES } : { operations: OPERATIONS, functions: FUNCTIONS }), conditions: CONDITIONS };
  }
  async function fieldNamesOf(tid) { return tid ? (await getTemplate(tid)).fields.map(f => f.field_name) : []; }
  function ruleInput(kind, b) {
    const base = { template_id: b.template_id ? id(b.template_id, 'template') : null, name: txt(b.name, 120), field: txt(b.field, 120), column1: txt(b.column1, 400), condition: txt(b.condition, 20),
      column2: txt(b.column2, 400), value: txt(b.value, 1000), prompt: txt(b.prompt, 1000) };
    if (/^null$/i.test(base.column2) && ['=', '!='].includes(base.condition)) { base.condition = base.condition === '=' ? 'is_null' : 'is_not_null'; base.column2 = ''; }
    if (!base.name) throw bad('give the rule a name');
    if (kind === 'validation') return { ...base, check_type: txt(b.check_type, 40), expression: txt(b.expression, 1000), error_message: txt(b.error_message, 500), severity: b.severity === 'warning' ? 'warning' : 'error',
      country: country(b.country), country_field: txt(b.country_field, 120), active: b.active !== false };
    return { ...base, operation: txt(b.operation, 40), value_kind: ['text', 'field', 'formula'].includes(b.value_kind) ? b.value_kind : 'text', sequence: Number.isFinite(+b.sequence) ? Math.floor(+b.sequence) : 10 };
  }
  async function saveRule(kind, b) {
    allow(user, 'work');
    const r = ruleInput(kind, b);
    const fields = await fieldNamesOf(r.template_id);
    const p = kind === 'validation' ? checkValidationRule(r, fields) : checkTransformRule(r, fields);
    if (p.length) throw Object.assign(bad(`the rule is not ready: ${p.join('; ')}`), { problems: p });
    const tbl = kind === 'validation' ? 'cfg_validation_rule' : 'cfg_transform_rule';
    const cols = Object.keys(r);
    return T(async tx => {
      try {
        let row;
        // Changing a transformation rule withdraws its approval: an approver activates the new version.
        const extra = kind === 'transform' ? ', active = false, approved_by = null, approved_at = null' : '';
        if (b.id) {
          const cur = (await tx.query(`select * from dw.${tbl} where id = $1 for update`, [id(b.id, 'rule')])).rows[0];
          if (!cur) throw bad('rule not found', 404);
          const n = (await tx.query('select coalesce(max(version), 0)::int n from dw.cfg_version where kind = $1 and entity_id = $2', [kind, cur.id])).rows[0].n;
          await keepVersion(tx, kind, cur.id, n + 1, cur, b.version_note);
        }
        if (b.id) row = (await tx.query(`update dw.${tbl} set ${cols.map((c, i) => `${c} = $${i + 2}`).join(', ')}, updated_by = $${cols.length + 2}, updated_at = now()${extra} where id = $1 returning id`, [id(b.id, 'rule'), ...Object.values(r), who])).rows[0];
        else row = (await tx.query(`insert into dw.${tbl} (tenant_id, ${cols.join(', ')}, created_by) values ($1, ${cols.map((_, i) => `$${i + 2}`).join(', ')}, $${cols.length + 2}) returning id`, [tx.tenantId, ...Object.values(r), who])).rows[0];
        if (!row) throw bad('rule not found', 404);
        await audit(tx, who, `config.${kind}_rule_${b.id ? 'updated' : 'added'}`, row.id, r);
        return { id: row.id, ...(kind === 'transform' ? { active: false, note: 'Saved inactive. An approver activates it before it changes any data.' } : {}) };
      } catch (e) { if (e.code === '23505') throw bad(`a rule named "${r.name}" already exists for this template`, 409); throw e; }
    });
  }
  async function setRuleActive(kind, rid, active) {
    const tbl = kind === 'validation' ? 'cfg_validation_rule' : 'cfg_transform_rule';
    allow(user, kind === 'transform' && active ? 'approve' : 'work');
    return T(async tx => {
      const r = (await tx.query(`select id, ${kind === 'transform' ? 'created_by, updated_by' : 'created_by'} from dw.${tbl} where id = $1`, [id(rid, 'rule')])).rows[0];
      if (!r) throw bad('rule not found', 404);
      if (kind === 'transform' && active) {
        const st = (await tx.query('select require_four_eyes from dw.tenant_settings')).rows[0];
        if ((st?.require_four_eyes ?? true) && (r.updated_by || r.created_by) === who) throw bad('four-eyes rule: someone other than the person who wrote the rule activates it', 409);
        await tx.query(`update dw.${tbl} set active = true, approved_by = $2, approved_at = now() where id = $1`, [rid, who]);
      } else await tx.query(`update dw.${tbl} set active = $2 where id = $1`, [rid, active]);
      await audit(tx, who, `config.${kind}_rule_${active ? 'activated' : 'deactivated'}`, rid, {});
      return { active };
    });
  }
  async function deleteRule(kind, rid) {
    allow(user, kind === 'transform' ? 'approve' : 'work');
    return T(async tx => { const r = await tx.query(`delete from dw.${kind === 'validation' ? 'cfg_validation_rule' : 'cfg_transform_rule'} where id = $1 returning name`, [id(rid, 'rule')]); if (!r.rows.length) throw bad('rule not found', 404); await audit(tx, who, `config.${kind}_rule_deleted`, rid, { name: r.rows[0].name }); return { deleted: true }; });
  }
  /** A sentence turned into one of the programmed rules, to look at and test. Nothing is stored and nothing leaves DataWiz. */
  async function interpret(kind, b) {
    const t = b.template_id ? await getTemplate(b.template_id) : { fields: [] };
    return interpretRule(kind, txt(b.text, 1000), t);
  }
  /** Try a rule (saved or not) on sample rows typed in: what it would change, or what it would flag. Nothing is stored. */
  async function testRule(kind, b) {
    const r = { ...ruleInput(kind, b.rule || {}), active: true };
    const fields = await fieldNamesOf(r.template_id);
    const p = kind === 'validation' ? checkValidationRule(r, fields) : checkTransformRule(r, fields);
    if (p.length) return { ok: false, problems: p };
    const rows = (Array.isArray(b.rows) ? b.rows : []).slice(0, 200).map((x, i) => ({ __row: i + 1, ...Object.fromEntries(Object.entries(x || {}).map(([k, v]) => [txt(k, 120), txt(v, 1000)])) }));
    if (!rows.length) throw bad('give one or more sample rows to test the rule on');
    const xr = await T(async tx => (await tx.query('select id, xlookup, oracle_code, legacy_code, legacy_name, country, approved_by, approved_at from dw.cfg_xref where approved_by is not null')).rows);
    if (kind === 'transform') {
      const t = r.template_id ? await getTemplate(r.template_id) : { fields: [] };
      const out = transform(rows, [r], { xrefs: xr, fields: t.fields.map(f => ({ ...f, default_value: '', xlookup: '' })) });
      return { ok: true, rows: out.records.map(({ __row, ...x }) => x), changes: out.changes, missing: out.missing };
    }
    const t = r.template_id ? await getTemplate(r.template_id) : { fields: [] };
    // Only the rule under test is applied: the template's own checks are left out of a rule test.
    const v = validateRecords(rows, { fields: [] }, [r], { xrefs: xr, oracleValues: await oracleValueSets() });
    return { ok: true, issues: v.issues, summary: v.summary };
  }

  /** Approved Oracle values by lookup name (and name@country, which includes the values for every country). */
  async function oracleValueSets() {
    const rows = await T(async tx => (await tx.query("select name, oracle_code, oracle_name, description, country, enabled, start_date::text, end_date::text, parent_value, kind from dw.cfg_oracle_value where status = 'approved' order by name, oracle_code")).rows);
    const m = new Map(), add = (k, v) => { if (!m.has(k)) m.set(k, new Set()); m.get(k).add(v); };
    const countries = new Set(rows.map(r => r.country).filter(Boolean));
    for (const r of rows) {
      const n = r.name.toUpperCase(), c = r.oracle_code.toUpperCase();
      add(n, c);
      if (r.country) add(`${n}@${r.country}`, c); else for (const cc of countries) add(`${n}@${cc}`, c);
    }
    // The rows behind the codes: names for suggestions, dates, switched-off codes and parents for the checks.
    m.details = new Map(); for (const r of rows) { const n = r.name.toUpperCase(); if (!m.details.has(n)) m.details.set(n, []); m.details.get(n).push(r); }
    return m;
  }

  /** The configuration a template's migration uses: template, active rules, cross references, approved Oracle values. */
  async function snapshot(tid) {
    const t = await getTemplate(tid);
    return T(async tx => {
      const vrules = (await tx.query(`select ${VCOLS} from dw.cfg_validation_rule where (template_id = $1 or template_id is null) and active order by name`, [t.id])).rows;
      const trules = (await tx.query(`select ${RCOLS} from dw.cfg_transform_rule where (template_id = $1 or template_id is null) and active and approved_by is not null order by sequence, name`, [t.id])).rows;
      // Only approved mappings change data (D-110). The others are named, so a value they would map is reported as waiting.
      const allX = (await tx.query('select id, xlookup, oracle_code, legacy_code, legacy_name, country, approved_by, approved_at from dw.cfg_xref order by id')).rows;
      const allA = (await tx.query('select id, xlookup, oracle_action, legacy_action, oracle_reason, legacy_reason, approved_by, approved_at from dw.cfg_xref_action order by id')).rows;
      const xr = allX.filter(r => r.approved_by), ac = allA.filter(r => r.approved_by), pending = { xrefs: allX.filter(r => !r.approved_by), actions: allA.filter(r => !r.approved_by) };
      const xrefs = xr.map(({ xlookup, oracle_code, legacy_code, legacy_name, country }) => ({ xlookup, oracle_code, legacy_code, legacy_name, country }));
      const actions = ac.map(({ xlookup, oracle_action, legacy_action, oracle_reason, legacy_reason }) => ({ xlookup, oracle_action, legacy_action, oracle_reason, legacy_reason }));
      const digest = createHash('sha256').update(JSON.stringify({ f: t.fields, o: t.operation, v: vrules.map(r => [r.id, r.updated_at]), t: trules.map(r => [r.id, r.approved_at]), x: [xrefs, actions] })).digest('hex');
      return { template: t, vrules, trules, xrefs: xr, actions: ac, pending, digest };
    });
  }

  async function overview() {
    return T(async tx => {
      const n = async (sql) => (await tx.query(sql)).rows[0].n;
      return {
        templates: await n('select count(*)::int n from dw.cfg_template'),
        xrefs: await n('select count(*)::int n from dw.cfg_xref') + await n('select count(*)::int n from dw.cfg_xref_action'),
        oracle_values: await n("select count(*)::int n from dw.cfg_oracle_value where status = 'approved'"),
        oracle_values_draft: await n("select count(*)::int n from dw.cfg_oracle_value where status = 'draft'"),
        xrefs_pending: await n('select count(*)::int n from dw.cfg_xref where approved_by is null') + await n('select count(*)::int n from dw.cfg_xref_action where approved_by is null'),
        header_maps: await n('select count(*)::int n from dw.cfg_header_map where approved_by is not null'),
        validation_rules: await n('select count(*)::int n from dw.cfg_validation_rule where active'),
        transform_rules: await n('select count(*)::int n from dw.cfg_transform_rule where active'),
        transform_rules_pending: await n('select count(*)::int n from dw.cfg_transform_rule where not active and approved_by is null'),
        configured_runs: await n("select count(*)::int n from dw.migration_run where mode = 'configured'")
      };
    });
  }

  return { listOperations, saveOperation, approveOperation, confirmedOperations, deleteTemplateOf, listTemplates, getTemplate, saveTemplate, copyTemplate, deleteTemplate, exportTemplate, exportAll, importTemplates, fromCatalog, fromOracle, fromLibrary, library, libraryFields, learningTemplates,
    listXrefs, saveXref, approveXrefs, withdrawXrefs, deleteXref, importXrefs, exportXrefs, listOracleValues, importOracleValues, approveOracleValues, deleteOracleValues,
    headerMaps, matchColumns, saveHeaderMap, approveHeaderMap, deleteHeaderMap, csvFor, clientFile, guide, planOf, filledByRules,
    readUploadedTable, listRules, saveRule, setRuleActive, deleteRule, testRule, interpret, oracleValueSets, snapshot, overview, listVersions, restoreVersion };
}
