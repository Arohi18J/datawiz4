// Flexfields and value sets as the tenant's own Oracle instance defines them (walkthrough 2026-12-23, D-110). Read only:
// the REST resources' own descriptions (…/describe, …?polymorphicType=…) and Oracle's valueSets resource. Codes, labels,
// types and lengths only; never a record. What Oracle does not state is returned empty with a note: nothing is guessed.

// The REST resource that shows each HDL component, and where under it the component sits.
export const FLEX_RESOURCES = {
  Grade: ['grades'], Job: ['jobs'], Position: ['positions'], Location: ['locationsV2'], Organization: ['departments'],
  Worker: ['workers'], PersonName: ['workers', 'names'], PersonLegislativeData: ['workers', 'legislativeInfo'], PersonEmail: ['workers', 'emails'],
  PersonPhone: ['workers', 'phones'], PersonAddress: ['workers', 'addresses'], WorkRelationship: ['workers', 'workRelationships'],
  Assignment: ['workers', 'workRelationships', 'assignments']
};
// The HDL component an extensible flexfield's rows go in. Only ones Oracle's loader guide names; the rest need Oracle's file.
const EFF_COMPONENT = { Job: 'JobExtraInfo', Location: 'LocationExtraInfo', Organization: 'OrgInformation', Assignment: 'AssignmentExtraInfo' };
const EFF_LEGISLATIVE = { Job: 'JobLegislative', Location: 'LocationLegislative' };
const FLEX = /(DFF|DDF|EFF|KFF|CustomerFlex|ExtraInformation)$/i, MAX_CONTEXTS = 60;
export const GLOBAL_CONTEXT = 'Global Data Elements';

const P = (a, k) => a?.properties?.[k] ?? null;
const root = (doc, name) => (doc?.Resources ? doc.Resources[name] ?? Object.values(doc.Resources)[0] : doc);
/** The flexfield code Oracle's model id or context list names: DFF_PER_PER_5FASG_5FDF_… is PER_ASG_DF. */
export function flexCode(node) {
  const ctx = (node?.attributes ?? []).find(a => a.name === '__FLEX_Context');
  for (const r of ctx?.lov?.lovResourcePath ?? []) { const m = /Bind_DescriptiveFlexfieldCode=([^,;&]+)/.exec(decodeURIComponent(r.filter ?? '')); if (m) return m[1]; }
  const id = P(node, 'FND_ACFF_ModelID'); if (!id) return null;
  const part = String(id).replace(/_5F/g, '\u0001').split('_')[2];
  return part ? part.replace(/\u0001/g, '_') : null;
}
/** The segments among a node's attributes: only those Oracle ties to a flexfield column. */
export function segments(node) {
  return (node?.attributes ?? []).filter(a => P(a, 'FND_ACFF_ColumnName') && P(a, 'FND_ACFF_SegmentName')).map((a, i) => {
    const [value_set = '', vtype = ''] = String(P(a, 'FND_ACFF_ValueSetInfo') ?? '').split('#');
    const len = +(P(a, 'FND_ACFF_MaximumLength') ?? a.maxLength ?? 0);
    return { attribute: P(a, 'FND_ACFF_OpenIdentifier') ?? a.name, rest_name: a.name, label: a.title ?? P(a, 'DESCRIPTION') ?? a.name, segment_name: P(a, 'FND_ACFF_SegmentName'), column: P(a, 'FND_ACFF_ColumnName'),
      data_type: /date/i.test(a.type) ? 'date' : /int/i.test(a.type) ? 'integer' : /number|decimal/i.test(a.type) ? 'number' : 'text', length: len > 0 ? len : null, required: P(a, 'FND_ACFF_IsRequired') === 'true',
      value_set, value_set_type: { INDEPENDENT: 'independent', DEPENDENT: 'dependent', TABLE: 'table', FORMAT_ONLY: 'format', SUBSET: 'subset' }[vtype] ?? vtype.toLowerCase(), depends_on: P(a, 'FND_ACFF_DependsOnAttributes') ?? '',
      is_global: P(a, 'FND_ACFF_IsGlobal') === 'true', help: P(a, 'FND_ACFF_HelpText') ?? '', sequence: i + 1 };
  });
}
/** The attribute names a component's resource shows, and those of its children: which values can be read back and compared. */
export async function recordShape(describe, component) {
  const path = FLEX_RESOURCES[component], doc = await describe(path[0]);
  let node = root(doc, path[0]); for (const p of path.slice(1)) node = node?.children?.[p] ?? node?.item?.children?.[p];
  if (!node) return null;
  const kids = { ...(node.item?.children ?? {}), ...(node.children ?? {}) };
  return { resource: path.join('.'), attributes: (node.attributes ?? []).map(a => a.name), queryable: (node.attributes ?? []).filter(a => a.queryable).map(a => a.name),
    finders: (node.collection?.finders ?? []).map(f => ({ name: f.name, params: (f.attributes ?? []).map(a => a.name) })), children: Object.fromEntries(Object.entries(kids).map(([k, c]) => [k, (c.attributes ?? []).map(a => a.name)])) };
}
async function pool(list, n, fn) { const out = []; let i = 0; await Promise.all(Array.from({ length: Math.min(n, list.length) }, async () => { while (i < list.length) { const k = i++; out[k] = await fn(list[k]); } })); return out; }

/**
 * Every flexfield of one component: { resource, flexfields: [{ kind, code, title, resource, hdl_component, notes, segments }] },
 * segments with their context (Global Data Elements for global ones). describe(name, polymorphicType) reads one description.
 */
export async function readFlexfields(describe, component) {
  const path = FLEX_RESOURCES[component], doc = await describe(path[0]);
  let node = root(doc, path[0]);
  for (const p of path.slice(1)) node = node?.children?.[p] ?? node?.item?.children?.[p];
  if (!node) return null;
  const at = path.join('.'), out = [];
  for (const [name, f] of Object.entries({ ...(node.item?.children ?? {}), ...(node.children ?? {}) }).filter(([k]) => FLEX.test(k))) {
    const eff = /(EFF|ExtraInformation)$/i.test(name), legislative = /legislative/i.test(name), notes = [];
    // Its contexts (DFF) or categories (EFF): Oracle lists them as the polymorphic types of the flexfield.
    let types = {};
    if (f.subtypes || eff) types = await describe(path[0], `${at}.${name}`).catch(e => { notes.push(`Oracle did not list its contexts (${e.message})`); return {}; });
    const names = Object.keys(types ?? {}).filter(k => types[k]?.$ref);
    if (names.length > MAX_CONTEXTS) notes.push(`only the first ${MAX_CONTEXTS} of ${names.length} contexts were read`);
    const docs = await pool(names.slice(0, MAX_CONTEXTS), 4, async c => ({ c, d: await describe(path[0], `${at}.${name}:${c}`).catch(e => { notes.push(`context ${c} could not be read (${e.message})`); return null; }) }));
    const rows = [], add = (list, context, extra = {}) => { for (const s of list) rows.push({ ...s, context_code: s.is_global ? GLOBAL_CONTEXT : context, ...extra }); };
    if (!eff) {
      add(segments(f).filter(s => s.is_global), GLOBAL_CONTEXT);
      const have = new Set(rows.map(r => r.attribute));
      for (const { c, d } of docs) add(segments(d).filter(s => !s.is_global || !have.has(s.attribute)), c);
      if (!f.subtypes && P(f, 'FlexMetaShownContextSeg') === 'true') notes.push('this resource does not list context-sensitive segments; import them from the file Oracle generates if the flexfield has any');
      out.push({ kind: 'DFF', resource: name, code: flexCode(f) ?? docs.map(x => flexCode(x.d)).find(Boolean) ?? null, title: P(f, 'FND_ACFF_Title') ?? name, hdl_component: component, notes, segments: rows });
    } else {
      for (const { c, d } of docs) for (const [kid, k] of Object.entries(d?.children ?? {})) {
        const cat = (k.attributes ?? []).find(a => /InformationCategory$|^InformationType$|^ContextCode$/.test(a.name) && a.defaultValue != null);
        const link = (d.item?.links ?? []).find(l => l.name === kid), code = cat ? String(cat.defaultValue) : null;
        if (!code) { notes.push(`${kid}: Oracle does not state its context code`); continue; }
        add(segments(k).map(s => ({ ...s, is_global: false })), code, { category_code: c, multi_row: /to \*/.test(link?.cardinality?.value ?? '') });
      }
      out.push({ kind: 'EFF', resource: name, code: null, title: P(f, 'FND_ACFF_Title') ?? f.title ?? name, hdl_component: (legislative ? EFF_LEGISLATIVE : EFF_COMPONENT)[component] ?? null, notes, segments: rows });
    }
  }
  return { resource: at, flexfields: out };
}
