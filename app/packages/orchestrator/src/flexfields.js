// Flexfields and value sets of the client's own Oracle instance (D-111). They are read from the instance (read only), or
// imported by an authorised person from the file Oracle generates (View Business Objects > Generate File Template) or a
// filled-in sheet. Either way they arrive as drafts: only what an approver confirmed goes into templates, checks and HDL.
// Nothing is ever made up: what Oracle does not state is left out and said.
import { audit } from '@datawiz/core';
import { flex, lists, parseTemplate } from '@datawiz/hdl';
import { AccessError, allow } from './access.js';
import { createConfiguration, grid, toCsvText } from './configuration.js';
import { FLEX_RESOURCES } from '@datawiz/oracle-hcm-mcp/src/flex.js';

const { GLOBAL_CONTEXT, segmentName, flexOf } = flex;
const bad = (m, s = 400) => new AccessError(m, s);
const txt = (v, n = 240) => String(v ?? '').trim().slice(0, n);
const yes = v => /^(y|yes|true|1|x)$/i.test(String(v ?? '').trim());
const TYPES = { text: 'text', character: 'text', varchar2: 'text', string: 'text', number: 'number', numeric: 'number', integer: 'integer', date: 'date', boolean: 'boolean' };
export const FLEX_COLUMNS = ['Component', 'Kind (DFF or EFF)', 'Flexfield Code', 'Context Code', 'Attribute Technical Name', 'User-friendly Label', 'Data Type', 'Maximum Length', 'Required (Y/N)', 'Value Set', 'Value Set Type', 'Depends On', 'Category Code (EFF)', 'Several Rows (Y/N)', 'Help'];
const COLS = 'id, component, kind, flexfield_code, title, context_code, attribute, label, data_type, max_length, required, value_set, value_set_type, depends_on, category_code, multi_row, sequence, help, source, status, imported_by, imported_at, approved_by, approved_at';
const day = v => { const m = /^(\d{4})-(\d\d)-(\d\d)/.exec(String(v ?? '')); return m && +m[1] < 4712 ? m[0] : null; };

export function createFlexfields({ store, user, dataRoot }) {
  const T = fn => store.withTenant(user.tenant_id, fn), who = `user:${user.id}`;
  const cfg = createConfiguration({ store, user, dataRoot });

  /** Every known segment, by component and flexfield, with what the project's templates already use. */
  async function list(q = {}) {
    const rows = await T(async tx => (await tx.query(`select ${COLS} from dw.cfg_flexfield ${q.component ? 'where component = $1' : ''} order by component, kind, flexfield_code, (context_code <> '${GLOBAL_CONTEXT}'), context_code, sequence, attribute`, q.component ? [q.component] : [])).rows);
    const groups = new Map();
    for (const r of rows) { const k = `${r.component}|${r.flexfield_code}`; if (!groups.has(k)) groups.set(k, { component: r.component, kind: r.kind, flexfield_code: r.flexfield_code, title: r.title, source: r.source, segments: [], contexts: new Set(), draft: 0, approved: 0 }); const g = groups.get(k); g.segments.push(r); g.contexts.add(r.context_code); g[r.status]++; }
    const { templates } = await cfg.listTemplates(), used = new Set();
    for (const t of templates) for (const f of (await cfg.getTemplate(t.id)).fields) { const x = flexOf(f.field_name); if (x?.type === 'segment') used.add(`${t.object_name}|${x.code}`); }
    return { flexfields: [...groups.values()].map(g => ({ ...g, contexts: [...g.contexts], in_template: used.has(`${g.component}|${g.flexfield_code}`) })), readable: Object.keys(FLEX_RESOURCES),
      components: [...new Set(templates.map(t => t.object_name))].sort(), drafts: rows.filter(r => r.status === 'draft').length };
  }
  /** Saves segments as drafts. An approved segment whose definition is the same stays approved; one that changed becomes a draft again. */
  async function keep(rows, source) {
    return T(async tx => {
      let added = 0, changed = 0, same = 0;
      for (const r of rows) {
        const old = (await tx.query('select * from dw.cfg_flexfield where component = $1 and flexfield_code = $2 and context_code = $3 and attribute = $4', [r.component, r.flexfield_code, r.context_code, r.attribute])).rows[0];
        // A file with names only (Oracle's own template) never wipes the label, type or length already known.
        const v = { ...r }; if (old && r.names_only) for (const k of ['title', 'label', 'data_type', 'max_length', 'required', 'value_set', 'value_set_type', 'depends_on', 'category_code', 'multi_row', 'help']) v[k] = old[k];
        const vals = [v.component, v.kind, v.flexfield_code, v.title || '', v.context_code, v.attribute, v.label || v.attribute, v.data_type || 'text', v.max_length || null, !!v.required, v.value_set || '', v.value_set_type || '', v.depends_on || '', v.category_code || '', !!v.multi_row, v.sequence || 10, v.help || ''];
        const names = ['component', 'kind', 'flexfield_code', 'title', 'context_code', 'attribute', 'label', 'data_type', 'max_length', 'required', 'value_set', 'value_set_type', 'depends_on', 'category_code', 'multi_row', 'sequence', 'help'];
        if (!old) { await tx.query(`insert into dw.cfg_flexfield (tenant_id, ${names.join(', ')}, source, imported_by) values ($1, ${names.map((_, i) => `$${i + 2}`).join(', ')}, $${names.length + 2}, $${names.length + 3})`, [tx.tenantId, ...vals, source, who]); added++; continue; }
        if (names.every((n, i) => n === 'sequence' || String(old[n] ?? '') === String(vals[i] ?? ''))) { same++; continue; }
        await tx.query(`update dw.cfg_flexfield set ${names.map((n, i) => `${n} = $${i + 2}`).join(', ')}, source = $${names.length + 2}, imported_by = $${names.length + 3}, imported_at = now(), status = 'draft', approved_by = null, approved_at = null where id = $1`, [old.id, ...vals, source, who]); changed++;
      }
      return { added, changed, same };
    });
  }
  /** Reads one component's flexfields from the connected instance. What Oracle does not state is reported, never filled in. */
  async function fetch(b, ctx) {
    allow(user, 'work');
    const component = txt(b.component, 80); if (!/^[A-Za-z][A-Za-z0-9]*$/.test(component)) throw bad('choose a component');
    if (!ctx?.oracle) throw bad('no Oracle instance is connected; import the flexfields from the file Oracle generates', 409);
    const r = await ctx.oracle.call('describe_flexfields', { component });
    if (r.unavailable) return { component, unavailable: true, message: `${r.message}. Import them from the file Oracle generates (Data Exchange > View Business Objects > Generate File Template).` };
    const rows = [], notes = [];
    for (const f of r.flexfields) {
      notes.push(...f.notes.map(n => `${f.title}: ${n}`));
      const code = f.code || txt(b.eff_codes?.[f.resource], 80);
      if (!f.hdl_component) { if (f.segments.length) notes.push(`${f.title}: Oracle's loader guide names no component for it, so its ${f.segments.length} fields are not used; import Oracle's own file for them`); continue; }
      // An EFF's FLEX code is not in the REST description: the person takes it from View Business Objects, or Oracle's file gives it.
      if (!code) { if (f.segments.length) notes.push(`${f.title}: Oracle's description does not name the flexfield code its HDL column needs (FLEX:…). Import the ${f.hdl_component} file Oracle generates, or give the code shown in View Business Objects`); continue; }
      for (const s of f.segments) rows.push({ component: f.hdl_component, kind: f.kind, flexfield_code: code, title: f.title, context_code: s.context_code, attribute: s.attribute, label: s.label, data_type: s.data_type, max_length: s.length, required: s.required, value_set: s.value_set, value_set_type: s.value_set_type, depends_on: s.depends_on, category_code: s.category_code ?? '', multi_row: s.multi_row, sequence: s.sequence, help: s.help });
    }
    const k = await keep(rows, `Read from Oracle (${r.resource}) on ${new Date().toISOString().slice(0, 10)}`);
    await T(tx => audit(tx, who, 'config.flexfields_read', component, { segments: rows.length, ...k }));
    return { component, flexfields: r.flexfields.map(f => ({ kind: f.kind, code: f.code, title: f.title, segments: f.segments.length, contexts: [...new Set(f.segments.map(s => s.context_code))], needs_code: f.kind === 'EFF' && !f.code && f.segments.length > 0 && !!f.hdl_component, resource: f.resource, hdl_component: f.hdl_component })), segments: rows.length, ...k, notes,
      next: rows.length ? 'These are drafts. An approver confirms the attribute names (View Business Objects > Flexfield Attributes shows them), then they can go into a template.' : 'Oracle described no usable segments for this component.' };
  }
  /** Metadata from the file Oracle generates (.dat, or its .zip), or from a sheet with the columns above. */
  async function importFile(b) {
    allow(user, 'work');
    const name = txt(b.file_name, 120), rows = [], problems = [];
    if (/\.(dat|zip)$/i.test(name)) {
      const buf = Buffer.from(String(b.content_base64 ?? ''), 'base64'); if (!buf.length || buf.length > 8 << 20) throw bad('choose a .dat file or its .zip, up to 8 MB');
      const { unzip } = await import('@datawiz/hdl'); let files;
      try { files = /\.zip$/i.test(name) ? unzip(buf).filter(e => /\.dat$/i.test(e.name)) : [{ name, data: buf }]; } catch { throw bad('that zip could not be opened'); }
      for (const f of files) {
        let def; try { def = parseTemplate(f.data.toString('utf8'), f.name.split('/').pop()); } catch (e) { problems.push({ row: f.name, reason: e.message }); continue; }
        for (const c of def.components) c.attributes.forEach((a, i) => { const x = flexOf(a); if (x?.type === 'segment') rows.push({ component: c.name, kind: /EFF$/i.test(x.code) || c.attributes.includes('EFF_CATEGORY_CODE') ? 'EFF' : 'DFF', flexfield_code: x.code, context_code: x.global ? GLOBAL_CONTEXT : x.context, attribute: x.attribute, label: x.attribute, sequence: i + 1, names_only: true }); });
      }
      if (!rows.length && !problems.length) throw bad('this file names no flexfield attributes. In Oracle, open the business object in View Business Objects, tick its flexfield attributes, then generate the file template');
    } else {
      const up = await cfg.readUploadedTable(b), n = s => String(s ?? '').toLowerCase().replace(/[^a-z0-9]/g, ''), at = {};
      const names = { component: ['component', 'businessobjectcomponent', 'object'], kind: ['kinddfforeff', 'kind', 'type'], flexfield_code: ['flexfieldcode', 'flexfield'], context_code: ['contextcode', 'context'], attribute: ['attributetechnicalname', 'attribute', 'technicalname', 'apiname'], label: ['userfriendlylabel', 'label', 'name'], data_type: ['datatype'],
        max_length: ['maximumlength', 'maxlength', 'length'], required: ['requiredyn', 'required', 'mandatory'], value_set: ['valueset', 'valuesetcode'], value_set_type: ['valuesettype'], depends_on: ['dependson'], category_code: ['categorycodeeff', 'categorycode'], multi_row: ['severalrowsyn', 'severalrows', 'multirow'], help: ['help', 'description'] };
      up.columns.forEach((c, i) => { for (const [k, al] of Object.entries(names)) if (at[k] === undefined && al.includes(n(c))) at[k] = i; });
      const need = ['component', 'flexfield_code', 'attribute'].filter(k => at[k] === undefined); if (need.length) throw bad(`the sheet needs the columns ${FLEX_COLUMNS.join(', ')}; ${need.join(', ')} missing`);
      up.rows.forEach((r, i) => {
        const g = (k, m) => (at[k] === undefined ? '' : txt(r[at[k]], m)); if (!g('component') && !g('attribute')) return;
        const x = { component: g('component', 80), kind: /eff/i.test(g('kind')) ? 'EFF' : 'DFF', flexfield_code: g('flexfield_code', 80).replace(/^FLEX:/i, ''), context_code: g('context_code', 120) || GLOBAL_CONTEXT, attribute: g('attribute', 120), label: g('label'), data_type: TYPES[g('data_type').toLowerCase()] || 'text', max_length: +g('max_length') || null, required: yes(g('required')),
          value_set: g('value_set', 120), value_set_type: g('value_set_type', 40).toLowerCase(), depends_on: g('depends_on', 120), category_code: g('category_code', 80), multi_row: yes(g('multi_row')), help: g('help', 500), sequence: i + 1 };
        if (!/^[A-Za-z][A-Za-z0-9]{0,79}$/.test(x.component) || !flexOf(segmentName(x.attribute, x.flexfield_code, x.context_code))) problems.push({ row: i + 2, reason: 'the component, flexfield code, context or attribute is not a name Oracle uses' }); else rows.push(x);
      });
    }
    const k = await keep(rows, `Imported by ${user.display_name} from ${name} on ${new Date().toISOString().slice(0, 10)}`);
    await T(tx => audit(tx, who, 'config.flexfields_imported', name, { segments: rows.length, ...k, problems: problems.length }));
    return { segments: rows.length, ...k, problems: problems.slice(0, 100), components: [...new Set(rows.map(r => r.component))], next: 'These are drafts: an approver confirms them before they go into a template.' };
  }
  async function approve(b) {
    allow(user, 'approve');
    return T(async tx => {
      const fe = (await tx.query('select require_four_eyes from dw.tenant_settings')).rows[0]?.require_four_eyes ?? true;
      const ids = Array.isArray(b.ids) ? b.ids.map(String) : null; if (!ids && !(b.component && b.flexfield_code)) throw bad('choose the flexfield to approve');
      const rows = (await tx.query(`select id, imported_by from dw.cfg_flexfield where status = 'draft' and ${ids ? 'id = any($1::uuid[])' : 'component = $1 and flexfield_code = $2'}`, ids ? [ids] : [b.component, b.flexfield_code])).rows;
      if (!rows.length) throw bad('nothing is waiting for approval there', 409);
      const ok = rows.filter(r => !fe || r.imported_by !== who); if (!ok.length) throw bad('four-eyes rule: someone other than the person who brought the flexfield in approves it', 409);
      await tx.query("update dw.cfg_flexfield set status = 'approved', approved_by = $2, approved_at = now() where id = any($1::uuid[])", [ok.map(r => r.id), who]);
      await audit(tx, who, 'config.flexfields_approved', b.flexfield_code || 'selected', { component: b.component ?? null, segments: ok.length });
      return { approved: ok.length };
    });
  }
  async function remove(b) {
    allow(user, 'work');
    return T(async tx => { const r = await tx.query("delete from dw.cfg_flexfield where component = $1 and flexfield_code = $2 and status = 'draft'", [txt(b.component, 80), txt(b.flexfield_code, 80)]); await audit(tx, who, 'config.flexfields_deleted', b.flexfield_code, { segments: r.rowCount }); return { deleted: r.rowCount }; });
  }
  /**
   * Puts an approved flexfield into a template as its FLEX column and one column per segment. The template gets a new
   * version (the earlier one is kept). contexts: the ones wanted; all when left out. Columns already there are updated.
   */
  async function apply(b) {
    allow(user, 'work');
    const t = await cfg.getTemplate(b.template_id), code = txt(b.flexfield_code, 80), only = Array.isArray(b.contexts) && b.contexts.length ? new Set([...b.contexts.map(String), GLOBAL_CONTEXT]) : null;
    if (t.operation === 'DELETE') throw bad('a DELETE template carries only the keys of the record, not its flexfields', 409);
    const segs = await T(async tx => (await tx.query(`select ${COLS} from dw.cfg_flexfield where component = $1 and flexfield_code = $2 and status = 'approved' order by (context_code <> '${GLOBAL_CONTEXT}'), context_code, sequence, attribute`, [t.object_name, code])).rows);
    if (!segs.length) throw bad(`${code} has no approved fields for ${t.object_name}`, 409);
    const use = segs.filter(s => !only || only.has(s.context_code)), contexts = [...new Set(segs.map(s => s.context_code))].filter(c => c !== GLOBAL_CONTEXT), title = segs[0].title || code;
    const old = new Map(t.fields.map(f => [f.field_name, f])), now = [];
    const put = f => { const o = old.get(f.field_name); now.push(o ? { ...f, input_type: o.input_type, fixed_value: o.fixed_value, default_value: o.default_value, xlookup: o.xlookup, column_name: o.column_name || f.column_name } : f); };
    put({ field_name: `FLEX:${code}`, column_name: `${title} context`, description: contexts.length ? `Context code of ${title}. One of: ${contexts.slice(0, 20).join(', ')}` : `Context code of ${title}. Only fields for every context are set up, so it may stay empty.`, data_type: 'text', length: 120, contexts });
    if (segs[0].kind === 'EFF' && segs[0].category_code && !t.fields.some(f => f.field_name === 'EFF_CATEGORY_CODE')) now.push({ field_name: 'EFF_CATEGORY_CODE', input_type: 'fixed', fixed_value: segs[0].category_code, column_name: 'EFF category' });
    const labels = new Map(); for (const s of use) labels.set(s.label, (labels.get(s.label) ?? 0) + 1);
    for (const s of use) put({ field_name: segmentName(s.attribute, code, s.context_code), column_name: labels.get(s.label) > 1 && s.context_code !== GLOBAL_CONTEXT ? `${s.label} (${s.context_code})` : s.label, description: [s.help, s.context_code === GLOBAL_CONTEXT ? 'For every context.' : `Only in the context "${s.context_code}".`].filter(Boolean).join(' ').slice(0, 500),
      data_type: s.data_type, date_format: s.data_type === 'date' ? 'YYYY/MM/DD' : '', length: s.data_type === 'date' ? null : s.max_length, required: false, context_required: s.required, value_set: s.value_set, value_set_type: s.value_set_type, depends_on: s.depends_on });
    const names = new Set(now.map(f => f.field_name)), clash = new Set(t.fields.filter(f => !names.has(f.field_name)).map(f => f.column_name.toLowerCase()));
    for (const f of now) if (clash.has(f.column_name.toLowerCase())) f.column_name = `${f.column_name} (${title})`;
    const r = await cfg.saveTemplate({ ...t, fields: [...t.fields.filter(f => !names.has(f.field_name)), ...now], version_note: `flexfield ${code} added` });
    await T(tx => audit(tx, who, 'config.flexfield_applied', t.id, { flexfield: code, segments: use.length, version: r.version }));
    return { ...r, segments: use.length, contexts };
  }
  async function exportCsv() {
    const { flexfields } = await list();
    return toCsvText(FLEX_COLUMNS, flexfields.flatMap(g => g.segments).map(s => [s.component, s.kind, s.flexfield_code, s.context_code, s.attribute, s.label, s.data_type, s.max_length ?? '', s.required ? 'Y' : 'N', s.value_set, s.value_set_type, s.depends_on, s.category_code, s.multi_row ? 'Y' : 'N', s.help]));
  }

  /** The value sets and lookups the project's templates use, and what DataWiz has of each. */
  async function sets() {
    const got = new Set((await T(async tx => (await tx.query('select distinct upper(name) k from dw.cfg_oracle_value')).rows)).map(r => r.k));
    // The list Oracle itself ties to the field; the name written in the template too, when it has values or is the only one.
    const lookupNames = (component, f) => { const own = lists.listOf(component, f.field_name)?.name; return [...new Set([own, !own || got.has(String(f.oracle_lookup ?? '').toUpperCase()) ? f.oracle_lookup : null])].filter(Boolean).map(n => [n, 'lookup']); };
    const use = new Map(), { templates } = await cfg.listTemplates();
    for (const t of templates) for (const f of (await cfg.getTemplate(t.id)).fields) for (const [name, kind] of [...lookupNames(t.object_name, f), [f.value_set, 'value_set']]) if (name) { const k = name.toUpperCase(); if (!use.has(k)) use.set(k, { name, kind, type: f.value_set_type ?? '', fields: [] }); use.get(k).fields.push(`${t.object_name}: ${f.column_name || f.field_name}`); }
    const have = await T(async tx => new Map((await tx.query("select upper(name) k, count(*)::int n, count(*) filter (where status = 'approved')::int a, count(*) filter (where status = 'draft' and source_file = 'Read from Oracle')::int d, max(imported_at) at from dw.cfg_oracle_value group by upper(name)")).rows.map(r => [r.k, r])));
    return { sets: [...use].map(([k, x]) => ({ ...x, values: have.get(k)?.n ?? 0, approved: have.get(k)?.a ?? 0, to_approve: have.get(k)?.d ?? 0, read_at: have.get(k)?.at ?? null, readable: x.type !== 'format' })).sort((a, b) => a.name.localeCompare(b.name)) };
  }
  /** Reads the values of lookups and value sets from Oracle (read only) into the drafts an approver reviews. */
  async function fetchSets(b, ctx, lookup) {
    allow(user, 'work');
    if (!ctx?.oracle) throw bad('no Oracle instance is connected; import the values from an Oracle report', 409);
    const names = (Array.isArray(b.names) ? b.names : []).map(x => ({ name: txt(x?.name ?? x, 120), kind: x?.kind === 'value_set' ? 'value_set' : 'lookup' })).filter(x => /^[A-Za-z0-9_ .-]+$/.test(x.name)).slice(0, 40);
    if (!names.length) throw bad('choose at least one lookup or value set');
    const out = [];
    for (const n of names) {
      const vals = []; let note = '';
      try {
        const readLookup = async (type, tag = null) => {
          for (let offset = 0; offset <= 5000; offset += 200) {
            const r = await lookup('lookup', type, offset);
            if (r.unavailable) { note = r.message; break; }
            for (const i of r.items) {
              if (tag && !String(i.Tag ?? '').includes(`+${tag}`)) continue;
              const only = lists.tagCountries(i.Tag), d = i.Description && i.Description !== i.Meaning ? i.Description : '';
              vals.push({ code: i.LookupCode, name: i.Meaning, description: [d, only.length && !tag ? `Only for: ${only.join(', ')}` : ''].filter(Boolean).join('. '), enabled: i.EnabledFlag !== 'N', start: day(i.StartDateActive), end: day(i.EndDateActive) });
            }
            if (!r.has_more) break;
          }
          if (!vals.length && !note) note = `Oracle shows no codes for ${type}`;
        };
        const ref = n.kind === 'lookup' ? lists.refByName(n.name) : null;
        if (ref) {
          const def = lists.REF_LISTS[ref], seen = new Set();
          for (let offset = 0; offset <= 5000; offset += 200) {
            const r = await lookup(ref, null, offset);
            if (r.unavailable) { note = r.message; break; }
            for (const i of r.items) { const code = i[def.code]; if (code == null || seen.has(String(code).toUpperCase())) continue; seen.add(String(code).toUpperCase()); vals.push({ code, name: i[def.label] ?? '', description: '', enabled: i.ActiveStatus !== 'I', start: null, end: null }); }
            if (!r.has_more) break;
            if (offset === 5000) note = 'only the first 5,200 were read';
          }
        } else if (n.kind === 'lookup') await readLookup(n.name.toUpperCase()); else for (let offset = 0; offset <= 20000; offset += 200) { // the connector reads 200 a page
          const r = await ctx.oracle.call('value_set', { code: n.name, offset });
          if (r.unavailable) { note = r.message; break; }
          if (/^TABLE/i.test(r.validation_type)) {
            // Oracle fills it with a query. When that query only reads one lookup, the lookup's codes are its values.
            const l = lists.lookupBehind(r.table);
            if (l) await readLookup(l.type, l.tag); else note = 'filled by a query in Oracle that depends on other data: its values can not be listed. Ask your Oracle administrator, or import them';
            break;
          }
          for (const i of r.values) vals.push({ code: i.code, name: i.name || i.code, description: i.description, enabled: i.enabled, start: day(i.start), end: day(i.end), parent: i.parent });
          if (!r.has_more) break;
        }
      } catch (e) { note = e.message; }
      let added = 0, changed = 0;
      await T(async tx => {
        for (const v of vals) {
          const code = txt(v.code), a = [n.name, code, txt(v.name), txt(v.description, 500), v.enabled, v.start, v.end, txt(v.parent), n.kind]; if (!code) continue;
          const old = (await tx.query("select id, oracle_name, description, enabled, start_date::text s, end_date::text e, parent_value from dw.cfg_oracle_value where name = $1 and oracle_code = $2 and country = ''", [n.name, code])).rows[0];
          if (!old) { await tx.query("insert into dw.cfg_oracle_value (tenant_id, name, oracle_code, oracle_name, description, enabled, start_date, end_date, parent_value, kind, source_file, imported_by) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,'Read from Oracle',$11)", [tx.tenantId, ...a, who]); added++; }
          else if ([old.oracle_name, old.description, old.enabled, old.s, old.e, old.parent_value].map(x => String(x ?? '')).join('|') !== [a[2], a[3], a[4], a[5], a[6], a[7]].map(x => String(x ?? '')).join('|')) {
            await tx.query("update dw.cfg_oracle_value set oracle_name = $2, description = $3, enabled = $4, start_date = $5, end_date = $6, parent_value = $7, kind = $8, source_file = 'Read from Oracle', imported_by = $9, imported_at = now(), status = 'draft', approved_by = null, approved_at = null where id = $1", [old.id, a[2], a[3], a[4], a[5], a[6], a[7], n.kind, who]); changed++; }
        }
        await audit(tx, who, 'config.oracle_values_read', n.name, { kind: n.kind, values: vals.length, added, changed });
      });
      out.push({ name: n.name, kind: n.kind, values: vals.length, added, changed, note });
    }
    return { sets: out, next: 'New and changed values are drafts. An approver reviews and approves them; only approved values check data.' };
  }
  return { list, fetch, importFile, approve, remove, apply, exportCsv, sets, fetchSets };
}
