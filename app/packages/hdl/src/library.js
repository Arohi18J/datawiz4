// The built-in HDL template library (D-085): business objects, components and field names from Oracle's public loader
// guides, with public worked examples filling gaps and each field saying which. No Oracle sign-in is involved. It is a
// starting point, not the full attribute list of an instance: flexfields are left out because they differ per instance.
import { readFileSync } from 'node:fs';

const LIB = JSON.parse(readFileSync(new URL('../catalog/library.json', import.meta.url), 'utf8'));
const BY = new Map(LIB.objects.map(o => [o.name, o]));
const SOURCE = { o: "Field name from Oracle's public loader guide.", e: 'Field name from a public worked example, not from Oracle: confirm it.', d: "From DataWiz's catalog." };
const split = s => s.replace(/_/g, ' ').replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/([A-Z])([A-Z][a-z])/g, '$1 $2');
const labelOf = n => { const [base, hint] = n.replace(/\)$/, '').split('('); return hint ? `${split(base)} (${split(hint)})` : split(base); };
/** Two fields never share a column name: the second keeps its exact attribute name. */
const labels = fields => { const seen = new Set(); return fields.map(f => { let l = labelOf(f.n); if (seen.has(l.toLowerCase())) l = f.n; seen.add(l.toLowerCase()); return l; }); };

/** What the library holds, without the fields. */
export function librarySummary() {
  return { built: LIB.built, objects: LIB.objects.map(o => ({ name: o.name, label: o.label, file_name: o.file, area: o.area, file_sure: o.file_sure,
    components: o.components.map(c => ({ name: c.name, label: c.label, parent: c.parent ?? null, source: c.source, fields: c.fields.length, main: c.fields.filter(f => f.c).length })) })) };
}

/** One object in the shape templates are saved from; main fields only, unless all are asked for. Null when unknown. */
export function libraryObject(name, { all = false } = {}) {
  const o = BY.get(name); if (!o) return null;
  const level = new Map();
  return { name: o.label, product_area: o.area, file_name: o.file,
    description: o.file_sure ? '' : `The public guide does not state the file name; ${o.file} follows Oracle's naming and must be confirmed.`,
    components: o.components.map((c, i) => {
      level.set(c.name, i === 0 ? 0 : (level.get(c.parent) ?? 0) + 1);
      const names = labels(c.fields);
      return { name: c.name, label: c.label, level: level.get(c.name), source: c.source, fields: c.fields.map((f, i) => [f, names[i]]).filter(([f]) => all || f.c).map(([f, label]) => ({
        field_name: f.n, column_name: label, description: SOURCE[f.s], source: f.s, length: f.l ?? null, required: !!f.r, key: !!f.k,
        data_type: f.t ?? 'text', date_format: f.t === 'date' ? 'YYYY/MM/DD' : '', oracle_lookup: f.lk ?? '' })) };
    }) };
}

/** What Oracle's public examples say about a component's fields: how many show it, which fields every one gives, which Oracle states as needed. */
export function libraryEvidence(object, component) {
  const c = (BY.get(object)?.components.find(x => x.name === component)) ?? LIB.objects.flatMap(o => o.components).find(x => x.name === component);
  return { examples: c?.ex ?? 0, fields: Object.fromEntries((c?.fields ?? []).map(f => [f.n, { always: !!f.a, stated: !!f.g, source: f.s }])) };
}

const LAYOUTS = JSON.parse(readFileSync(new URL('../catalog/components.json', import.meta.url), 'utf8'));
const STANDARD = JSON.parse(readFileSync(new URL('../catalog/lookups.json', import.meta.url), 'utf8'));
/** DataWiz's standard codes by lookup name (upper case); never treated as the client's own Oracle values. */
export const standardValues = new Map(Object.entries(STANDARD).filter(([, v]) => Array.isArray(v?.codes)).map(([k, v]) => [k.toUpperCase(), new Set(v.codes.map(c => String(c?.code ?? c).toUpperCase()))]));

/**
 * The child's field that holds its parent's SourceSystemId, such as PersonId(SourceSystemId) under Worker. Only a link
 * DataWiz knows for that parent (its proven layouts) or one named after it (GradeId under Grade); otherwise null.
 */
export function parentIdField(parent, fieldNames, component = null) {
  // The component's own proven layout first: ContactRelationship names its contact in ContactPersonId, not PersonId.
  if (component) for (const o of Object.values(LAYOUTS)) for (const c of o?.components ?? []) if (c.name === component)
    for (const [f, e] of Object.entries(c.fields)) if (String(e).replace('!', '') === `ssid:${parent}` && fieldNames.includes(f)) return f;
  for (const o of Object.values(LAYOUTS)) for (const c of o?.components ?? [])
    for (const [f, e] of Object.entries(c.fields)) if (String(e).replace('!', '') === `ssid:${parent}` && fieldNames.includes(f)) return f;
  if (fieldNames.includes(`${parent}Id(SourceSystemId)`)) return `${parent}Id(SourceSystemId)`;
  const bare = n => n.replace(/^(Person|Per)/, ''); // PerAbsenceEntryId under PersonAbsenceEntry
  return fieldNames.find(f => /Id\(SourceSystemId\)$/.test(f) && bare(f.replace(/Id\(SourceSystemId\)$/, '')) === bare(parent))
    ?? parent.split(/(?=[A-Z])/).map((_, i, w) => `${w.slice(i).join('')}Id(SourceSystemId)`).slice(1).find(f => fieldNames.includes(f)) ?? null; // ProfileId under TalentProfile
}
