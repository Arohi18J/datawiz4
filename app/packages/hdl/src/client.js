// What a client fills in, and how it becomes HDL records (D-091). The client gets one workbook per business object, one
// sheet per part, in business terms. Technical columns (source keys, links between records, sequence numbers, values
// Oracle needs to match) are never asked: DataWiz writes them from what the client gave, by the rules in
// client_parts.json, or for other objects from DataWiz's proven layouts. Deterministic and pure: no files, no database.
import { readFileSync } from 'node:fs';
import { readDate, normalizeFields } from './engine.js';
import { formatDate } from './values.js';
import { parentIdField, libraryEvidence } from './library.js';
import { flexOf, flexNeed, flexCountry } from './flexfields.js';

const read = f => JSON.parse(readFileSync(new URL(`../catalog/${f}`, import.meta.url), 'utf8'));
const PARTS = read('client_parts.json'), LAYOUTS = read('components.json'), CODES = read('lookups.json');
const S = v => (v == null ? '' : String(v).trim());
const norm = s => S(s).replace(/^\*/, '').toLowerCase().replace(/[^a-z0-9()]/g, '');
const words = n => n.replace(/\(SourceSystemId\)/, '').replace(/_/g, ' ').replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/([A-Z])([A-Z][a-z])/g, '$1 $2').replace(/^[a-z]/, x => x.toUpperCase());
export const MADE = ' (filled by DataWiz)';
const FLEX = /(Information|Attribute|Segment)(Number|Date)?\d+$|^GUID$/;
const LINK = /\((SourceSystemId|SourceSystemOwner)\)$/;

/** Sheet names Excel takes: 31 characters, no \ / ? * [ ] :, and no two alike. */
function sheetNames(titles) {
  const used = new Set();
  return titles.map(t => { const base = t.replace(/[\\/?*[\]:]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 31) || 'Data'; let n = base; for (let i = 2; used.has(n.toLowerCase()); i++) n = `${base.slice(0, 28)} ${i}`; used.add(n.toLowerCase()); return n; });
}
const codesOf = f => { const c = f.oracle_lookup && CODES[f.oracle_lookup]?.codes; return c && c.length <= 12 ? c.map(x => x?.code ?? x) : null; };

/** A proven layout's source key written with this component's own fields, or null when it needs something else. */
function keyFrom(name, has) {
  for (const o of Object.values(LAYOUTS)) {
    const c = o?.components?.find(x => x.name === name); if (!c?.ssid) continue;
    let ok = true;
    const t = c.ssid.replace(/\{([^}|]+)(?:\|[^}]*)?\}/g, (_, path) => { const f = Object.entries(c.fields).find(([, e]) => String(e).replace('!', '') === `attr:${path}`)?.[0] ?? path.split('.').pop(); if (!has(f)) ok = false; return `{${f}}`; });
    if (ok) return name === 'ElementEntryValue' ? `${t}_{InputValueName}` : t; // one entry has several input values
  }
  return null;
}
const constOf = (name, field) => { for (const o of Object.values(LAYOUTS)) { const e = o?.components?.find(x => x.name === name)?.fields[field]; if (e?.startsWith?.('const:')) return e.slice(6).replace(/!$/, ''); } return null; };
const inLayout = (name, f) => Object.values(LAYOUTS).some(o => o?.components?.some(x => x.name === name && f in x.fields));
const hasLayout = name => Object.values(LAYOUTS).some(o => o?.components?.some(x => x.name === name));
/** The main record's own code, number or name (RequisitionNumber on a JobRequisition): what its other sheets refer to. */
function naturalKey(name, F, ev) {
  const w = name.split(/(?=[A-Z])/), stems = w.map((_, i) => w.slice(i).join('')).concat('');
  for (const end of ['Code', 'Number', 'Name']) for (const s of stems) { const t = F.get(s + end); if (t && (t.required || ev.fields[s + end]?.always)) return s + end; }
  return null;
}
const refs = t => [...String(t).matchAll(/\{([^}]+)\}/g)].map(m => m[1]);

/**
 * The plan for one object. comps = its components, main one first: { name, label, parent, fields }, where fields are the
 * template's. every = also ask the parts and fields most projects don't use. skip(name) = fields a rule already fills.
 */
export function clientPlan(object, comps, { every = false, rules = () => ({ skip: new Set(), optional: new Set() }) } = {}) {
  const spec = PARTS[object], main = comps[0], byName = new Map(comps.map(c => [c.name, c])), keys = new Map(), out = [], untied = [];
  if (!main) return null;
  const fieldsOf = c => new Map(normalizeFields(c.fields).map(f => [f.field_name, f]));
  for (const c of comps) {
    const F = fieldsOf(c), P = spec?.parts[c.name], r = rules(c.name), ev = libraryEvidence(object, c.name);
    if (!F.size || (!every && spec?.skip?.includes(c.name))) continue;
    const part = { component: c.name, title: P?.title || (c === main ? words(c.label || c.name) : words(c.label || c.name)), need: P?.need ?? (c === main ? 'must' : 'optional'), note: P?.note ?? '', one: !!P?.one, from: P?.from ?? null,
      to: null, link: null, columns: [], fill: {}, examples: ev.examples };
    const put = (f, x) => { const t = F.get(f); part.columns.push({ field: f, heading: x.heading ?? null, label: x.label || (t.column_name && t.column_name !== f ? t.column_name : words(f)), need: x.need, note: x.note ?? '', ex: x.ex ?? '', dflt: x.dflt ?? (t.default_value || null), codes: x.codes ?? codesOf(t),
      type: t.data_type, date_format: t.date_format || 'YYYY/MM/DD', length: t.length, oracle: f, lookup: t.oracle_lookup || '', value_set: t.value_set || '', value_set_type: t.value_set_type || '', depends_on: t.depends_on || '', flex: !!flexOf(f), when: x.when ?? '', required: !!t.required }); };
    // Flexfield columns of the template (D-111): asked with the words of when each is needed.
    const flexAsk = () => { for (const [f, t] of F) if (flexOf(f) && usable(f)) { const x = flexOf(f), land = x.type !== 'context' && !x.global ? flexCountry(x.code, x.context) : null, ctx = F.get(`FLEX:${x.code}`)?.column_name;
      const w = land ? `Only for ${land.name}: pick ${x.context} in "${ctx || 'its context column'}" on the same row${t.context_required ? '; needed there' : ''}.` : flexNeed(t);
      // The heading says when a field applies; the field's own name stays its label, which stored files are read by.
      const own = t.column_name && t.column_name !== f ? t.column_name : words(f), heading = land ? `${land.name}: ${own}` : x.type !== 'context' && !x.global ? `${own} (only with ${x.context})` : null;
      put(f, { heading, need: t.required ? 'must' : t.context_required || flexOf(f).type === 'context' ? 'if' : 'optional', note: [t.description, w].filter(Boolean).join(' '), when: w }); } };
    const usable = f => F.get(f)?.input_type === 'user' && !r.skip.has(f);
    if (P && (P.ask || P.from)) {
      if (c !== main) { part.link = P.link ?? spec.link; part.to = P.to ?? main.name; }
      for (const [f, x] of Object.entries(P.ask ?? {})) if (usable(f)) put(f, { ...x, need: r.optional.has(f) && x.need === 'must' ? 'optional' : x.need });
      for (const [f, e] of Object.entries(P.fill)) if (usable(f)) part.fill[f] = e;
      if (every && !P.from) for (const [f] of F) if (usable(f) && !P.ask?.[f] && !P.fill[f] && !LINK.test(f) && !/Id$/.test(f) && !FLEX.test(f) && !flexOf(f) && f !== part.link?.field) put(f, { need: 'optional' });
      if (!P.from) flexAsk();
      keys.set(c.name, { text: P.fill.SourceSystemId, ask: [...(part.link ? [part.link.field] : []), ...Object.keys(P.ask ?? {})] });
      out.push(part); continue;
    }
    // Every other record: built from the template's fields, Oracle's examples and DataWiz's proven layouts.
    const parent = c === main ? null : byName.get(c.parent) ?? main, has = f => F.has(f);
    const idField = parent && parentIdField(parent.name, [...F.keys()], c.name), pk = parent && keys.get(parent.name), extra = [];
    if (parent && spec && !idField && F.has(spec.link.field) && !P?.link) { part.link = spec.link; part.to = main.name; }
    else if (parent && idField && pk?.text) {
      // The parent's key, written from what the client gives here: the same field, the field with the parent's name in
      // front (SalaryDateFrom), or else a column that repeats it.
      const up = out.find(p => p.component === parent.name), title = up?.title ?? parent.name, need = refs(pk.text.replace(/^\{Record ID\|.*\}$/, '{Record ID}'));
      const labelOf = f => up?.columns.find(x => x.field === f)?.label ?? words(f), note = `The same value as on the ${title} sheet.`;
      if (need.length === 1) {
        part.link = { field: need[0], label: need[0] === 'Record ID' ? `${title} Record ID` : labelOf(need[0]), note }; part.to = parent.name;
        part.fill[idField] = need[0] === 'Record ID' ? '{@link}' : pk.text;
      } else part.fill[idField] = pk.text.replace(/\{([^}]+)\}/g, (_, f) => { if (has(f)) return `{${f}}`; if (has(parent.name + f)) return `{${parent.name + f}}`; extra.push({ field: `^${f}`, label: `${title} ${labelOf(f)}`, need: 'must', note, ex: '', dflt: null, codes: null, type: 'text', length: null, oracle: null }); return `{^${f}}`; });
    }
    const inKey = new Set(Object.values(part.fill).flatMap(refs)); // needed to find the parent
    // Tied to its parent only by Oracle's internal number: no client can give that, so it is named as left out, not asked.
    if (parent && !part.link && !idField && has(`${parent.name}Id`) && !fieldsOf(parent).has(`${parent.name}Id`)) { untied.push(part.title); continue; }
    const own = part.link?.field, ask = [];
    for (const [f, t] of F) {
      if (!usable(f) || f in part.fill || flexOf(f)) continue;
      const e = ev.fields[f] ?? {}, base = f.replace(LINK, '').replace(/Id$/, ''), hint = LINK.test(f);
      if (f === 'SourceSystemOwner' || f === 'SourceSystemId' || /\(SourceSystemOwner\)$/.test(f)) continue;
      if (f === own) { part.columns.unshift({ field: f, label: part.link.label, need: 'must', note: part.link.note, ex: '', dflt: null, codes: null, type: t.data_type, date_format: t.date_format, length: t.length, oracle: f, link: true }); continue; }
      if (f === 'EffectiveSequence' || f === 'EffectiveLatestChange') { part.fill[f] = f === 'EffectiveSequence' ? '{@seq}' : '{@latest}'; continue; }
      const k = constOf(c.name, f);
      if (k != null) { if (/^(NameType|CreatorType)$/.test(f)) part.fill[f] = k; else ask.push([f, { need: 'if', dflt: k, note: `Left empty, DataWiz writes ${k}.` }]); continue; }
      if (hint && idField && hasLayout(c.name) && !inLayout(c.name, f)) continue;
      if (FLEX.test(f) && !t.required) continue;
      // A numeric or source-key reference is not asked when the same thing can be given by its code, name or number.
      if ((hint || /Id$/.test(f)) && ['Code', 'Name', 'Number', 'PersonNumber', 'ShortCode'].some(x => F.has(base + x))) continue;
      if (/Id$/.test(f) && !hint && !t.required && (F.has(`${f}(SourceSystemId)`) || base === c.name || f === idField?.replace(LINK, '') || t.data_type === 'number')) continue;
      ask.push([f, { need: (t.required || inKey.has(f)) && !t.default_value && !r.optional.has(f) ? 'must' : e.always ? 'expected' : 'optional', note: hint ? `The Record ID of the ${words(base).toLowerCase()} in this file.` : e.stated ? 'Needed by Oracle\'s loader guide.' : '', label: hint ? `${words(base)} Record ID` : undefined }]);
    }
    for (const [f, x] of ask) put(f, x);
    flexAsk();
    part.columns.unshift(...extra);
    if (part.link && !part.columns.some(x => x.link)) part.columns.unshift({ field: null, label: part.link.label, need: 'must', note: part.link.note, ex: '', dflt: null, codes: null, type: 'text', length: null, oracle: null, link: true });
    if (F.has('SourceSystemId') && usable('SourceSystemId')) {
      const asked = new Set(part.columns.map(x => x.field)), nk = c === main ? naturalKey(c.name, F, ev) : null, auto = keyFrom(c.name, f => asked.has(f)) ?? (nk && asked.has(nk) ? `{${nk}}` : null);
      if (auto) { part.fill.SourceSystemId = auto; for (const x of part.columns) if (refs(auto).includes(x.field) && !x.dflt) x.need = 'must'; }
      else {
        const linked = comps.some(k => k !== c && (byName.get(k.parent) ?? main) === c && parentIdField(c.name, normalizeFields(k.fields).map(f => f.field_name), k.name));
        part.columns.splice(part.columns[0]?.link ? 1 : 0, 0, { field: 'Record ID', label: 'Record ID', need: part.link && !linked ? 'optional' : 'must', note: part.link && !linked ? 'Leave empty if every row is a separate record. Give the same ID on rows that are dated changes of one record.' : 'Your own unique reference for this record, for example its number in your old system. Other sheets refer to it.',
          ex: '', dflt: null, codes: null, type: 'text', length: null, oracle: null });
        part.fill.SourceSystemId = part.link ? `{Record ID|{${part.link.field === 'Record ID' ? '@link' : part.link.field}}_${c.name}_{#}}` : '{Record ID}';
      }
      if (usable('SourceSystemOwner')) part.fill.SourceSystemOwner = '{@owner}';
    }
    keys.set(c.name, { text: part.fill.SourceSystemId ?? null });
    out.push(part);
  }
  // Two columns of one sheet never share a heading.
  for (const p of out) { const seen = new Set(); for (const c of p.columns) { if (seen.has(norm(c.label))) c.label = c.oracle || `${c.label} 2`; seen.add(norm(c.label)); } if (p.link && p.columns[0]?.link !== true) p.columns.unshift({ field: null, label: p.link.label, need: 'must', note: p.link.note, ex: '', dflt: null, codes: null, type: 'text', length: null, oracle: null, link: true }); }
  if (spec) out.sort((a, b) => (spec.order.indexOf(a.component) + 1 || 99) - (spec.order.indexOf(b.component) + 1 || 99));
  const shown = out.filter(p => !p.from && p.columns.length), names = sheetNames(shown.map(p => p.title));
  shown.forEach((p, i) => { p.sheet = names[i]; });
  return { object, main: main.name, parts: out, sheets: shown, untied, curated: !!spec, must: out.filter(p => p.need === 'must' && p.component !== main.name).map(p => p.component) };
}

// ---------------------------------------------------------------- what to fill, action by action (D-123)
const ACTIONS = object => PARTS[object]?.actions ?? {};
const useOf = (object, code) => ACTIONS(object)[String(code ?? '').trim().toUpperCase()]?.use ?? null;
/**
 * The plain guide to an object's sheet that changes over time: what the client wants to say, and what to type for it.
 * have = the action codes the client's own Oracle has (approved), so a case whose code is missing there is said.
 */
export function guideOf(plan, have = null) {
  const g = PARTS[plan?.object]?.guide; if (!g || !plan.sheets.some(p => p.component === g.component)) return null;
  const own = have?.length ? new Set(have.map(x => String(x).toUpperCase())) : null;
  return { ...g, on: plan.sheets.find(p => p.component === g.component).sheet, cases: g.cases.map(c => ({ ...c, missing: !!own && /^[A-Z_]+$/.test(c.action) && !own.has(c.action) })), checked: !!own };
}
/** The Action Code list as a client needs it: the ones for this sheet first and in words, the client's own next; the rest is counted. */
export function actionOptions(object, codes, names = []) {
  const known = ACTIONS(object), at = new Map(codes.map((c, i) => [c.toUpperCase(), i])), rest = known._elsewhere ? new RegExp(known._elsewhere, 'i') : null; if (!Object.keys(known).length) return null;
  const out = Object.entries(known).filter(([c]) => at.has(c)).map(([c, x]) => ({ code: codes[at.get(c)], text: `${names[at.get(c)] || c}: ${x.say}` })), left = [];
  if (!out.length) return null; // not Oracle's own codes: the list stays as it is
  codes.forEach((c, i) => { if (known[c.toUpperCase()]) return; if (rest?.test(c)) left.push(c); else out.push({ code: c, text: `${names[i] || c}: your own action, ask your Oracle team when to use it` }); });
  return { codes: out.map(x => x.code), meanings: out.map(x => x.text), elsewhere: left };
}

export const headerOf = c => `${c.need === 'must' ? '*' : ''}${c.heading || c.label}`;
/** The client column a heading names: its label, the Oracle name, or the Oracle name in words. */
function columnAt(part, header) {
  const h = norm(header); if (!h) return null;
  return part.columns.find(c => c.heading && norm(c.heading) === h) ?? part.columns.find(c => norm(c.label) === h) ?? part.columns.find(c => c.oracle && (norm(c.oracle) === h || norm(words(c.oracle)) === h)) ?? null;
}
/** The plan's part a sheet belongs to, by the sheet's name. */
export const partOfSheet = (plan, name) => plan.sheets.find(p => norm(p.sheet) === norm(name)) ?? plan.sheets.find(p => norm(p.component) === norm(name)) ?? null;
/** Whether a table is this part's client sheet: every heading is one of its columns, and its needed ones are there. */
export function isClientTable(part, columns) {
  const got = columns.filter(c => S(c)).map(c => columnAt(part, c));
  return got.length > 0 && got.every(Boolean) && part.columns.every(c => c.need !== 'must' || got.includes(c));
}
/** Whether a sheet with this part's name really holds it: at least half of its headings are the part's columns. */
export function knowsColumns(part, columns) { const h = columns.filter(c => S(c)); return h.length > 0 && h.filter(c => columnAt(part, c)).length * 2 >= h.length; }
/** One sheet as the client filled it in: { columns: [plan column], rows: [[value]] }, dates written as the template wants. */
/** Where each HDL attribute of a part stands in the client's own sheet: { attribute: column index }. */
export function sheetIndex(part, table) { const out = {}; table.columns.forEach((h, i) => { const c = columnAt(part, h); if (c?.oracle && !(c.oracle in out)) out[c.oracle] = i; }); return out; }
export function readSheet(part, table) {
  const at = table.columns.map(h => columnAt(part, h)), unknown = table.columns.filter((h, i) => S(h) && !at[i]);
  const missing = part.columns.filter(c => c.need === 'must' && !at.includes(c)).map(c => c.label);
  const spaces = []; // spaces around a value that reading takes off: listed in the change log
  const rows = table.rows.map((r, k) => part.columns.map(c => {
    const i = at.indexOf(c), v = i < 0 ? '' : S(r[i]); if (v && String(r[i]) !== v) spaces.push({ row: k + 2, field: c.oracle ?? c.label, before: String(r[i]), after: v });
    if (!v || c.type !== 'date') return v;
    const iso = /^\d{4}-\d\d-\d\d(T.*)?$/.test(v) ? readDate(v.slice(0, 10), 'YYYY-MM-DD') : null; // a real Excel date; text is left for the checks
    return iso ? formatDate(iso, c.date_format || 'YYYY/MM/DD') : v;
  }));
  return { rows, unknown, missing, spaces };
}

// ---------------------------------------------------------------- filling
function evaluator(plan, tables, owner) {
  const col = new Map(plan.parts.map(p => [p.component, new Map(p.columns.map((c, i) => [c.link ? '@link' : c.field, i]))]));
  for (const p of plan.parts) { const i = p.columns.findIndex(c => c.link); if (i >= 0 && p.link) col.get(p.component).set(p.link.field, i); }
  const cell = (comp, row, f) => { const i = col.get(comp)?.get(f); return i == null ? undefined : S(row[i]); };
  const index = new Map(); // component → link field → value → first row
  const find = (comp, f, v) => {
    const k = `${comp}\u0001${f}`;
    if (!index.has(k)) { const m = new Map(); for (const r of tables[comp]?.rows ?? []) { const x = S(cell(comp, r, f)).toUpperCase(); if (x && !m.has(x)) m.set(x, r); } index.set(k, m); }
    return v ? index.get(k).get(v.toUpperCase()) : undefined;
  };
  const part = new Map(plan.parts.map(p => [p.component, p]));
  const link = plan.parts.find(p => p.link)?.link.field; // what joins the sheets of a curated object (Person Number)
  // Several changes of one record on one day (D-113): numbered in the order of the rows, only the last is the latest change.
  const orders = new Map();
  function dayOrder(comp) {
    if (orders.has(comp)) return orders.get(comp);
    const m = new Map(), by = new Map(), key = part.get(comp)?.fill.SourceSystemId; orders.set(comp, m);
    (tables[comp]?.rows ?? []).forEach((r, i) => { const d = key && own(comp, r, 'EffectiveStartDate', i + 1, 1), id = d && run(key, comp, r, i + 1, 1); if (!id) return; const p = readDate(d), k = `${id.toUpperCase()}\u0001${p ? `${p.y}/${p.m}/${p.d}` : d}`; if (!by.has(k)) by.set(k, []); by.get(k).push({ r, d }); });
    // A later change ends the row before it (D-120): Oracle reads an empty end date as "for ever", so the next row overlaps.
    const starts = new Map(); for (const k of by.keys()) { const [id, d] = k.split('\u0001'); if (!starts.has(id)) starts.set(id, []); starts.get(id).push(d); }
    const num = d => { const p = readDate(d); return p ? Date.UTC(p.y, p.m - 1, p.d) : null; };
    const before = (id, d) => { const t = num(d), next = Math.min(...starts.get(id).map(num).filter(x => t != null && x != null && x > t)); return Number.isFinite(next) ? new Date(next - 86400000).toISOString().slice(0, 10).replace(/-/g, '/') : ''; };
    for (const [k, g] of by) { const [id, d] = k.split('\u0001'); g.forEach((x, i) => m.set(x.r, { seq: i + 1, last: i === g.length - 1, day: x.d, until: before(id, d) })); }
    return m;
  }
  function value(comp, row, name, n, depth = 0) {
    if (name === '@owner') return owner;
    if (name === '#') return String(n);
    if (name === '@seq' || name === '@latest' || name === '@dayend') { const d = dayOrder(comp).get(row); return name === '@seq' ? String(d?.seq ?? 1) : name === '@latest' ? (d?.last === false ? 'N' : 'Y') : d?.last === false ? d.day : d?.until ?? ''; }
    if (name.includes('.')) {
      const [other, f] = name.split('.');
      // The row's own link value finds the other sheet's row: directly, or through the sheet this one hangs under.
      const direct = cell(comp, row, link);
      let r = direct ? find(other, link, direct) : undefined;
      if (!r && part.get(comp)?.to) { const p = part.get(comp), up = find(p.to, p.link.field, cell(comp, row, p.link.field)); r = p.to === other ? up : up && find(other, link, S(cell(p.to, up, link))); }
      return r ? own(other, r, f, n, depth + 1) : '';
    }
    return own(comp, row, name, n, depth);
  }
  /** A field as it will be written: the client's value, or the default when it was left empty. */
  function own(comp, row, f, n, depth) {
    const v = cell(comp, row, f);
    if (v) return v;
    const c = part.get(comp)?.columns.find(x => x.field === f);
    return c?.dflt && depth < 4 ? run(c.dflt, comp, row, n, depth + 1) : '';
  }
  function run(e, comp, row, n = 1, depth = 0) {
    if (e && typeof e === 'object') { const k = run(e.map, comp, row, n, depth).toUpperCase(); return e[k] ?? e['*'] ?? ''; }
    const s = String(e), alt = /^\{([^{}|]+)\|(.+)\}$/.exec(s); // {A|otherwise}
    if (alt) return value(comp, row, alt[1], n, depth) || run(alt[2], comp, row, n, depth);
    let blank = false;
    const out = s.replace(/\{([^{}]+)\}/g, (_, name) => { const v = value(comp, row, name, n, depth); if (!v) blank = true; return v; });
    return blank ? '' : out; // half a key is worse than none: the required check then says what is missing
  }
  return { run, cell, find, own: (comp, row, f) => own(comp, row, f, 1, 0), as: (copy, row, comp) => { const m = dayOrder(comp); if (m.has(row)) m.set(copy, m.get(row)); return copy; } };
}

/**
 * The client's sheets as one table per component, ready for the template: the client's own columns first (defaults
 * written where they were left empty), then the columns DataWiz fills. mapping names the column for each template field.
 */
export function fillParts(plan, tables, { owner = 'DATAWIZ' } = {}) {
  const ev = evaluator(plan, tables, owner), out = {};
  for (const p of plan.parts) {
    const src = p.from ?? p.component, t = tables[src]; if (!t?.rows.length) continue;
    const own = p.from ? plan.parts.find(x => x.component === p.from).columns : p.columns, count = new Map();
    const keep = p.from ? own.filter(c => c.link || c.field === 'AssignmentNumber') : own; // a part DataWiz makes shows only what identifies it
    const made = Object.entries(p.fill);
    const rows = t.rows.map(r => {
      const l = S(ev.cell(src, r, '@link')).toUpperCase(), n = (count.get(l) ?? 0) + 1; count.set(l, n);
      const cells = keep.map(c => S(r[own.indexOf(c)]) || (c.dflt && !p.from ? ev.run(c.dflt, src, r, n) : ''));
      return [...cells, ...made.map(([, e]) => ev.run(e, src, r, n))];
    });
    out[p.component] = { columns: [...keep.map(c => c.label), ...made.map(([f]) => f + MADE)], rows,
      mapping: [...(p.from ? [] : keep.filter(c => c.oracle && !(c.oracle in p.fill)).map(c => ({ field: c.oracle, source: c.label }))), ...made.map(([f]) => ({ field: f, source: f + MADE }))] };
  }
  return out;
}
/** The client's own sheets again from filled tables (defaults DataWiz had written are taken out, so they follow a correction). */
export function clientTables(plan, filled, { owner = 'DATAWIZ' } = {}) {
  const raw = {};
  for (const p of plan.sheets) { const f = filled[p.component]; if (f) { const at = p.columns.map(c => f.columns.indexOf(c.label)); raw[p.component] = { rows: f.rows.map(r => at.map(i => (i < 0 ? '' : S(r[i])))) }; } }
  const ev = evaluator(plan, raw, owner), out = {};
  for (const p of plan.sheets) if (raw[p.component]) out[p.component] = { rows: raw[p.component].rows.map(r => r.map((v, i) => { const c = p.columns[i]; if (!v || !c.dflt) return v; const b = ev.as([...r], r, p.component); b[i] = ''; return ev.run(c.dflt, p.component, b) === v ? '' : v; })) };
  return out;
}

/** What is wrong between sheets, by component: people with no row where Oracle needs one, rows for nobody, doubles. */
export function crossCheck(plan, tables) {
  const ev = evaluator(plan, tables, ''), issues = {}, add = (c, row, column, message, check, who, severity = 'error') => (issues[c] ??= []).push({ row, column, message, check, who, severity });
  const sheet = c => plan.parts.find(p => p.component === c)?.title ?? c;
  for (const p of plan.sheets) {
    const t = tables[p.component]; if (!t) continue;
    const seen = new Map();
    t.rows.forEach((r, k) => {
      const l = p.link ? S(ev.cell(p.component, r, '@link')) : S(ev.cell(p.component, r, plan.parts.find(x => x.link)?.link.field));
      if (p.link && p.to && l && tables[p.to] && !ev.find(p.to, p.link.field, l)) add(p.component, k + 2, p.columns.find(c => c.link).label, `${p.link.label} ${l} is not on the ${sheet(p.to)} sheet`, 'sheet_link', l);
      if (p.one && l) { const first = seen.get(l.toUpperCase()); if (first) add(p.component, k + 2, p.columns[0].label, `${l} is on the ${p.title} sheet twice (row ${first} too); one row per person`, 'sheet_twice', l); else seen.set(l.toUpperCase(), k + 2); }
    });
  }
  // Assignments (D-113): one primary per person, a second assignment and every later change say what happened, no change before the hire.
  const A = plan.curated && plan.parts.find(p => p.component === 'Assignment');
  if (A && tables.Assignment) {
    const lab = f => A.columns.find(c => c.field === f)?.label ?? f, people = new Map();
    tables.Assignment.rows.forEach((r, k) => {
      const who = S(ev.cell('Assignment', r, '@link')), num = S(ev.cell('Assignment', r, 'AssignmentNumber')); if (!who || !num) return;
      const d = readDate(ev.own('Assignment', r, 'EffectiveStartDate')), p = people.get(who.toUpperCase()) ?? new Map(); people.set(who.toUpperCase(), p);
      const a = p.get(num.toUpperCase()) ?? { num, rows: [] }; p.set(num.toUpperCase(), a);
      a.rows.push({ row: k + 2, who, n: k, status: ev.own('Assignment', r, 'AssignmentStatusTypeCode').toUpperCase(), given: S(ev.cell('Assignment', r, 'AssignmentStatusTypeCode')), end: S(ev.cell('Assignment', r, 'EffectiveEndDate')), hire: null, day: d ? d.y * 10000 + d.m * 100 + d.d : 0, action: S(ev.cell('Assignment', r, 'ActionCode')), primary: ev.own('Assignment', r, 'PrimaryAssignmentFlag').toUpperCase() });
      const hire = tables.Worker && ev.find('Worker', 'PersonNumber', who), h = hire && readDate(S(ev.cell('Worker', hire, 'StartDate')));
      if (h) a.rows.at(-1).hire = h.y * 10000 + h.m * 100 + h.d;
      if (h && d && d.y * 10000 + d.m * 100 + d.d < h.y * 10000 + h.m * 100 + h.d) add('Assignment', k + 2, lab('EffectiveStartDate'), `the change starts before the person's hire date (${S(ev.cell('Worker', hire, 'StartDate'))})`, 'assignment_dates', who);
    });
    for (const p of people.values()) {
      const list = [...p.values()], starts = list.map(a => a.rows.reduce((m, x) => (x.day < m.day ? x : m)));
      const prim = starts.filter(x => x.primary === 'Y');
      if (list.length > 1 && prim.length !== 1) for (const x of prim.length ? prim : starts) add('Assignment', x.row, lab('PrimaryAssignmentFlag'), `${x.who} has ${list.length} assignments and ${prim.length || 'none'} of them ${prim.length > 1 ? 'are' : 'is'} primary; exactly one is (an empty cell means Y)`, 'primary_assignment', x.who);
      const first = Math.min(...starts.map(x => x.day)), main = starts.find(x => x.day === first && x.primary === 'Y') ?? starts.find(x => x.day === first);
      for (const [i, a] of list.entries()) for (const x of a.rows) {
        if (x.action) continue;
        if (x !== starts[i]) add('Assignment', x.row, lab('ActionCode'), `this is a later change of assignment ${a.num}; give the Action Code that says what happened`, 'assignment_action', x.who);
        else if (list.length > 1 && x !== main) add('Assignment', x.row, lab('ActionCode'), `${a.num} is another assignment of ${x.who}; give the Action Code your Oracle uses for an additional assignment (left empty it would say new hire)`, 'assignment_action', x.who);
      }
      // The action, the number and the dates have to tell the same story (D-123).
      const act = lab('ActionCode'), num = lab('AssignmentNumber');
      for (const [i, a] of list.entries()) {
        const rows = [...a.rows].sort((x, y) => x.day - y.day || x.n - y.n), start = rows[0], last = rows.at(-1);
        for (const x of rows) {
          const code = x.action.toUpperCase(), use = useOf(plan.object, code);
          if (x !== start && (use === 'add' || use === 'first')) add('Assignment', x.row, act, `${code} starts a job, but ${a.num} already starts on row ${start.row}. For a second job at the same time, give this row its own ${num}. For a change of the same job, use the action that says what changed, such as JOB_CHANGE or PROMOTION`, 'assignment_action', x.who);
          if (x === start && use === 'first' && list.length > 1 && x !== main && starts[i].row === x.row) add('Assignment', x.row, act, `${code} is for a person's first job, and ${a.num} is a further one. Oracle's action for a second job at the same time is ADD_ASSIGN`, 'assignment_action', x.who, 'warning');
          if (x === start && ['change', 'end', 'suspend'].includes(use)) {
            if (x.hire && x.day === x.hire) add('Assignment', x.row, act, `${code} is a later event, but this is how ${a.num} starts, on the hire date. Leave the ${act} empty here and put ${code} on a row of its own, from the day it happened`, 'assignment_action', x.who);
            else add('Assignment', x.row, act, `${code} changes ${a.num}, but no row says how that job started. That is right only when ${a.num} is already in Oracle; otherwise add its first row`, 'assignment_action', x.who, 'warning');
          }
          if (use === 'end' && /^(ACTIVE|SUSPEND)/.test(x.status)) add('Assignment', x.row, lab('AssignmentStatusTypeCode'), `${code} ends the job, but the status says ${x.status}. Leave the status empty: DataWiz writes the inactive one`, 'assignment_status', x.who);
          if (use === 'suspend' && !/^SUSPEND/.test(x.status)) add('Assignment', x.row, lab('AssignmentStatusTypeCode'), `${code} suspends the job: pick one of the suspended statuses`, 'assignment_status', x.who);
        }
        const until = last.end && readDate(last.end);
        if (until && until.y < 4712) add('Assignment', last.row, lab('EffectiveEndDate'), `${a.num} ends on ${last.end} and nothing follows. Oracle keeps the latest row of a job open: leave the end date empty. If the job really ended, add a row with END_ASG that starts the next day`, 'assignment_end', last.who, 'warning');
      }
    }
  }
  // A contract runs beside its assignment: Oracle wants one contract row for every dated row, with the same start (D-123).
  if (plan.curated && tables.Contract?.rows.length && tables.Assignment) {
    const from = (c, r) => { const d = readDate(ev.own(c, r, 'EffectiveStartDate')); return d ? d.y * 10000 + d.m * 100 + d.d : 0; }, have = new Map(), nr = r => S(ev.cell('Contract', r, '@link')).toUpperCase();
    for (const r of tables.Contract.rows) { if (!have.has(nr(r))) have.set(nr(r), new Set()); have.get(nr(r)).add(from('Contract', r)); }
    tables.Assignment.rows.forEach((r, k) => { const n = S(ev.cell('Assignment', r, 'AssignmentNumber')), s = have.get(n.toUpperCase()), d = from('Assignment', r); if (s && d && !s.has(d)) add('Assignment', k + 2, plan.parts.find(p => p.component === 'Assignment').columns.find(c => c.field === 'EffectiveStartDate').label, `${n} has a contract, but no row on the ${sheet('Contract')} sheet starts on this date. Add one with the same From Date: Oracle wants a contract row for every dated row of the assignment`, 'contract_dates', S(ev.cell('Assignment', r, '@link'))); });
  }
  const f = plan.parts.find(p => p.link)?.link.field;
  if (plan.curated) (tables[plan.main]?.rows ?? []).forEach((r, k) => {
    const l = S(ev.cell(plan.main, r, f)); if (!l) return;
    for (const c of plan.sheets.filter(p => p.need === 'must' && p.component !== plan.main)) if (!ev.find(c.component, c.link.field, l)) add(plan.main, k + 2, plan.sheets[0].columns[0].label, `${l} has no row on the ${c.title} sheet; Oracle needs one for a new hire`, 'sheet_missing', l);
  });
  return issues;
}
