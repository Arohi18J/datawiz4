// Check against Oracle (D-096): before the HDL file is written, every value that names something Oracle must already hold
// (business unit, legal employer, location, job, grade, department, position, reference data set) is looked up read-only
// on the project's instance. A value Oracle does not have is grouped with the rows that use it and offered the values
// Oracle does have, closest first; a person picks one and DataWiz applies it to all those rows. Nothing is chosen for
// them and nothing is written to Oracle. The same helpers explain the records Oracle refused after a load (load fixes).
import { classify, similarity, wordOverlap } from '@datawiz/hdl';

// Oracle's REST resources answer with these key and name fields (oracle-hcm-mcp reference.js).
const KINDS = {
  business_unit: { key: 'Name', name: null, label: 'business unit', hdl: false },
  legal_employer: { key: 'Name', name: null, label: 'legal employer', hdl: false },
  location: { key: 'LocationCode', name: 'LocationName', label: 'location', hdl: 'Location' },
  job: { key: 'JobCode', name: 'Name', label: 'job', hdl: 'Job' },
  grade: { key: 'GradeCode', name: 'GradeName', label: 'grade', hdl: 'Grade' },
  department: { key: 'Name', name: null, label: 'department', hdl: 'Organization' },
  position: { key: 'PositionCode', name: 'Name', label: 'position', hdl: 'Position' },
  set: { key: 'SetCode', name: 'SetName', label: 'reference data set', hdl: false },
  person: { key: 'PersonNumber', name: 'DisplayName', label: 'person', hdl: false },
  lookup: { key: 'LookupCode', name: 'Meaning', label: 'Oracle code', hdl: false }
};
export const KIND_LABEL = Object.fromEntries(Object.entries(KINDS).map(([k, v]) => [k, v.label]));
// What a person does when the value is really new. Business units, legal entities and sets are not loaded with HDL.
const HOW_TO_ADD = {
  business_unit: 'Business units are not loaded with HDL. Create it in Oracle (Setup and Maintenance > Manage Business Unit), then check again here.',
  legal_employer: 'Legal employers are not loaded with HDL. Create the legal entity in Oracle (Setup and Maintenance > Manage Legal Entity, marked as legal employer), then check again here.',
  person: 'This person number is not in Oracle. Load the person first (a Worker migration), or correct the number, then check again here.',
  set: 'Reference data sets are not loaded with HDL. Create it in Oracle (Setup and Maintenance > Manage Reference Data Sets), then check again here.'
};
// The field a value sits in tells what it names. Last segment of the field name; a template's own key is never checked.
const FIELD_KIND = [[/^(Entry)?GradeCode$/, 'grade'], [/^LocationCode$/, 'location'], [/^JobCode$/, 'job'], [/^(DepartmentName|OrganizationName)$/, 'department'],
  [/^(Parent)?PositionCode$/, 'position'], [/^(Parent)?BusinessUnit(Name|ShortCode)$/, 'business_unit'], [/^(LegalEmployerName|LegalEntityName)$/, 'legal_employer'], [/SetCode$/, 'set'],
  [/^(LearnerNumber|OwnedByPersonNumber|AssignedByPersonNumber|CoordinatorNumber|AuthorPersonNumber|InstructorPersonNumber|CoordinatorPersonNumber|AudiencePersonNumber)$/, 'person']];
// Lists of values of common Worker fields (when the template does not name one). An unknown type only means "not checked".
const LOOKUP_OF = { AssignmentCategory: 'EMP_CAT', HourlySalariedCode: 'HOURLY_SALARIED_CODE', FullPartTime: 'FULL_PART_TIME', PermanentTemporary: 'REGULAR_TEMPORARY', Sex: 'SEX', MaritalStatus: 'MAR_STATUS' };
const OBJECT_KIND = { Grade: 'grade', Location: 'location', Job: 'job', Position: 'position', Organization: 'department', Department: 'department' };
const last = f => String(f).split('.').pop();
export function kindOfField(fieldName, objectName, isKey) {
  const k = FIELD_KIND.find(([rx]) => rx.test(last(fieldName)))?.[1] ?? null;
  if (!k) return null;
  // The object being loaded is not in Oracle yet: its own code (GradeCode in a Grade file) is what this load creates.
  if (OBJECT_KIND[objectName] === k && (isKey || k !== 'set')) return null;
  // The Common set and blank sets need no check; other set codes do.
  return k;
}
const norm = v => String(v ?? '').trim();
// ---------------------------------------------------------------- legal employers without payroll set-up (D-120)
// Oracle refuses every worker of a legal employer whose payroll statutory unit has no legislative data group. Its REST
// lists do not show that link, but such an employer's unit is missing from the list of payroll statutory units.
export async function payrollReady(list) {
  const u = await list('payroll_unit'); if (u.unavailable || !u.complete || !u.items.length) return null;
  const units = new Set(u.items.map(x => String(x.OrganizationId)));
  return x => (x.PayrollStatutoryUnitId == null ? null : units.has(String(x.PayrollStatutoryUnitId)));
}
/** The employers to offer instead: with payroll set-up, and of the same country as the refused one when that is known. */
const employersLike = (items, value, ready) => { const law = items.find(x => up(x.Name) === up(value))?.LegislationCode; return items.filter(x => up(x.Name) !== up(value) && ready(x) !== false && (!law || x.LegislationCode === law)); };
// ---------------------------------------------------------------- how an employer employs people (D-123)
// Whether an employer works with contracts, and whether a person may have several assignments there, is set in Oracle's
// screens and not shown by its REST lists. The people already there show it: DataWiz asks for counts only, never for names.
const U = v => String(v ?? '').trim().toUpperCase();
/** Work relationship rows at this employer with an assignment that has no contract in the file. */
export function withoutContract(parts, employer) {
  const of = o => parts.filter(p => p.object === o).flatMap(p => p.records), have = new Set(of('Contract').map(r => U(r['AssignmentId(SourceSystemId)'])).filter(Boolean)), out = new Set();
  const jobs = new Set(of('WorkTerms').filter(r => !have.has(U(r.SourceSystemId))).map(r => U(r['PeriodOfServiceId(SourceSystemId)'])));
  for (const r of of('WorkRelationship')) if (U(r.LegalEmployerName) === U(employer) && jobs.has(U(r.SourceSystemId))) out.add(r.__row);
  return out;
}
/** The same employer's rows of people with more than one assignment in the file. */
function withSeveral(parts, employer) {
  const n = new Map(), out = new Set();
  for (const p of parts) if (p.object === 'WorkTerms') for (const r of p.records) { const k = U(r['PeriodOfServiceId(SourceSystemId)']); if (!k) continue; if (!n.has(k)) n.set(k, new Set()); n.get(k).add(U(r.SourceSystemId)); }
  for (const p of parts) if (p.object === 'WorkRelationship') for (const r of p.records) if (U(r.LegalEmployerName) === U(employer) && (n.get(U(r.SourceSystemId))?.size ?? 0) > 1) out.add(r.__row);
  return out;
}
/** What the people already at each employer of the file say about it: { groups, notes }. Read only; silent when Oracle does not answer. */
async function employerUse(parts, lookup, list, flagged) {
  const groups = [], notes = [], p = parts.find(x => x.object === 'WorkRelationship'), field = 'LegalEmployerName'; if (!p || !parts.some(x => x.object === 'WorkTerms')) return { groups, notes };
  const names = [...new Map(p.records.map(r => [U(r[field]), norm(r[field])]).filter(([k]) => k && !flagged.has(k))).values()].slice(0, 10);
  for (const value of names) {
    const bare = withoutContract(parts, value), many = withSeveral(parts, value); if (!bare.size && !many.size) continue;
    const r = await lookup('employer_use', value, 0).catch(() => null), x = r?.items?.[0]; if (!x || r.unavailable || !x.People) continue;
    const base = { component: p.component.id, component_key: p.component.key, component_name: p.component.name, field, column: p.column(field), kind: 'legal_employer', kind_label: KIND_LABEL.legal_employer, value }, seen = `${x.More ? 'the first ' : ''}${x.People} ${x.People === 1 ? 'person' : 'people'}`;
    if (x.WithContract && bare.size) {
      const l = await list('legal_employer'), ready = (await payrollReady(list)) ?? (() => null), rows = [...bare].sort((a, b) => a - b), o = l.unavailable ? { options: [], total: 0 } : rank('legal_employer', value, employersLike(l.items, value, ready), []);
      groups.push({ ...base, id: `${p.component.key || 'main'}:${field}:${U(value)}:contract`, rows: rows.slice(0, 500), count: rows.length, set: null, set_field: null, set_column: null, status: 'needs_contract', options: o.options, option_count: o.total, suggestion: null, can_load_first: false, load_object: null, how_to_add: null, dates: null, date_filtered: 0,
        message: `"${value}" works with contracts: ${x.WithContract} of ${seen} there in Oracle ${x.WithContract === 1 ? 'has' : 'have'} one. Oracle refuses a person there without a contract, and ${rows.length === 1 ? 'this person has' : `these ${rows.length} people have`} none in the file. Fill the Contract sheet for ${rows.length === 1 ? 'them' : 'each of them'} and upload the workbook again, or pick another employer.` });
    }
    if (many.size && !x.WithSeveral) notes.push({ ...base, rows: [...many].sort((a, b) => a - b), kind: 'one_assignment', message: `${many.size === 1 ? 'One person has' : `${many.size} people have`} more than one assignment at "${value}", but none of ${seen} there in Oracle does. The employer may allow only one job per person: Oracle would then refuse the second one. Load one of these people first, or ask your Oracle team whether this employer allows multiple assignments.` });
    else if (many.size) notes.push({ ...base, rows: [...many].sort((a, b) => a - b), kind: 'several_ok', ok: true, message: `"${value}" already has ${x.WithSeveral === 1 ? 'someone' : `${x.WithSeveral} people`} with more than one assignment in Oracle, so second assignments are allowed there.` });
  }
  return { groups, notes };
}
// ---------------------------------------------------------------- what the instance already uses, per business unit (D-107)
// A position names its department, job and location without a set when the file has no ...SetCode for it: Oracle then
// takes the set its business unit uses. The positions already in the instance show which sets those are, and which values
// Oracle has accepted there. A set is taken from them only when every such position agrees.
export function buEvidence(list) {
  let p = null;
  return (bu, kind) => {
    if (!bu || !['department', 'job', 'location'].includes(kind)) return Promise.resolve(null);
    p ??= (async () => {
      const [pos, bus, dep, job, loc] = await Promise.all(['position', 'business_unit', 'department', 'job', 'location'].map(k => list(k)));
      if (pos.unavailable || bus.unavailable) return null;
      const buName = new Map(bus.items.map(b => [String(b.BusinessUnitId), up(b.Name)]));
      const ids = { department: [dep, 'OrganizationId', 'Name'], job: [job, 'JobId', 'JobCode'], location: [loc, 'LocationId', 'LocationCode'] };
      const byId = Object.fromEntries(Object.entries(ids).map(([k, [l, id]]) => [k, l.unavailable ? new Map() : new Map(l.items.filter(x => x[id] != null).map(x => [String(x[id]), x]))]));
      const out = new Map();
      for (const x of pos.items) {
        const b = buName.get(String(x.BusinessUnitId)) ?? (x.BusinessUnitName ? up(x.BusinessUnitName) : null); if (!b) continue;
        for (const [k, idField] of [['department', 'DepartmentId'], ['job', 'JobId'], ['location', 'LocationId']]) {
          const it = x[idField] != null ? byId[k].get(String(x[idField])) : null; if (!it) continue;
          const e = out.get(`${b}|${k}`) ?? { sets: new Map(), used: new Map(), positions: 0 }; out.set(`${b}|${k}`, e);
          e.positions++; const sc = it.SetCode ? up(it.SetCode) : it.SetId != null && String(it.SetId) === '0' ? 'COMMON' : null;
          if (sc) e.sets.set(sc, (e.sets.get(sc) ?? 0) + 1);
          const v = up(it[ids[k][2]]); e.used.set(v, (e.used.get(v) ?? 0) + 1);
        }
      }
      return out;
    })().catch(() => null);
    return p.then(m => { const e = m?.get(`${up(bu)}|${kind}`); if (!e) return null; return { ...e, set: e.sets.size === 1 && e.positions >= 2 ? [...e.sets.keys()][0] : null, bu }; });
  };
}
// Values the business unit already uses first, each with how many positions use it; the rest after, in their order.
function provenFirst(options, ev, key = o => up(o.value)) {
  if (!ev) return options;
  for (const o of options) { const n = ev.used.get(key(o)); if (n) { o.used = n; o.label = `${o.label} · used by ${n} position${n === 1 ? '' : 's'} in ${ev.bu}`; } }
  return [...options.filter(o => o.used).sort((a, b) => b.used - a.used), ...options.filter(o => !o.used)];
}

// ---------------------------------------------------------------- reference data sets (D-106)
// Locations, jobs, grades and departments sit in reference data sets: Oracle finds one by its set and its code together
// ("The current values are 0,VBL_LOC" is set 0, COMMON, and code VBL_LOC). So a value is right for a record only when it is
// in the set the record names in its ...SetCode field, and only values in that set are offered. A blank set is not checked.
// Oracle's jobs list gives the set's number, not its code: COMMON is 0, other numbers are read from lists that give both.
const SETTED = new Set(['location', 'job', 'grade', 'department']);
export function setFieldOf(fieldName, fields) {
  const cand = `${last(fieldName).replace(/(Code|Name)$/, '')}SetCode`;
  return fields.map(f => f.field_name ?? f).find(x => last(x) === cand) ?? null;
}
export function setBook() {
  const idToCode = new Map([['0', 'COMMON']]), codeToId = new Map([['COMMON', '0']]);
  const learn = items => { for (const x of items || []) if (x.SetCode && x.SetId != null) { idToCode.set(String(x.SetId), up(x.SetCode)); codeToId.set(up(x.SetCode), String(x.SetId)); } };
  const of = x => (x.SetCode ? up(x.SetCode) : x.SetId != null ? idToCode.get(String(x.SetId)) ?? `#${x.SetId}` : null);
  // In the set? A value whose set Oracle did not say cannot be held against it.
  const fits = (x, set) => { if (!set) return true; const s = of(x); if (s == null) return true; if (s[0] !== '#') return s === set; const id = codeToId.get(set); return id == null ? true : id === s.slice(1); };
  const name = s => (s == null ? 'another set' : s[0] === '#' ? `set number ${s.slice(1)}` : s);
  return { learn, of, fits, name };
}
// ---------------------------------------------------------------- dates (D-105)
// A value is only right for a row if Oracle holds it on the row's date: its effective (or active) range must cover the
// date the row starts. Suggestions are held to the same rule, for every row that uses the value: a value Oracle holds
// only before or after those dates is never offered. A value Oracle lists without dates cannot be date-checked: it is
// offered, marked as such. Oracle's open end (4712-12-31) and an empty end mean "no end".
const dayOf = v => { const m = /^(\d{4})[/-](\d{1,2})[/-](\d{1,2})/.exec(norm(v)); return m ? Date.UTC(+m[1], +m[2] - 1, +m[3]) : null; };
const ROW_DATE = ['EffectiveStartDate', 'DateStart', 'StartDate', 'DateFrom', 'EffectiveDate', 'ActionDate', 'StartDateActive'];
export function rowDate(rec) { for (const f of ROW_DATE) { const d = dayOf(rec?.[f] ?? Object.entries(rec || {}).find(([k]) => k.split('.').pop() === f)?.[1]); if (d != null) return d; } return null; }
const rangeOf = x => ({ from: dayOf(x.EffectiveStartDate ?? x.StartDateActive ?? x.DateFrom), to: dayOf(x.EffectiveEndDate ?? x.EndDateActive ?? x.DateTo) });
const dated = x => { const g = rangeOf(x); return g.from != null || g.to != null; };
/** True when Oracle holds this row of its list on every one of the days (days without a date are not held against it). */
export function covers(x, days) { const g = rangeOf(x); return days.every(d => d == null || ((g.from == null || g.from <= d) && (g.to == null || d <= g.to))); }
const isoDay = t => (t == null ? null : new Date(t).toISOString().slice(0, 10));
// The same code can sit in Oracle's list more than once (one row per date range): it fits if any of its rows covers the days.
function byCode(items, key) { const m = new Map(); for (const x of items) { const k = up(x[key]); if (!k) continue; if (!m.has(k)) m.set(k, []); m.get(k).push(x); } return m; }
const fitsDays = (rows, days) => rows.some(x => covers(x, days));
const rangeText = rows => rows.filter(dated).map(x => { const g = rangeOf(x); return `${isoDay(g.from) ?? 'the start'} to ${g.to == null || isoDay(g.to) >= '4712' ? 'no end date' : isoDay(g.to)}`; }).join(', ');
const up = v => norm(v).toUpperCase();

/** Oracle's whole list for a kind, page by page (read only). null when the instance cannot be asked (no connection, no access). */
export function oracleLists(lookup) {
  const cache = new Map();
  return async function list(kind) {
    if (cache.has(kind)) return cache.get(kind);
    const p = (async () => {
      const items = []; let complete = true;
      for (let offset = 0; offset < 2000; offset += 200) {
        const r = await lookup(kind, null, offset).catch(err => ({ unavailable: true, message: err.message }));
        if (r?.unavailable) { if (offset === 0) return { unavailable: true, message: r.message || `Oracle did not answer for ${KIND_LABEL[kind]} values` }; complete = false; break; }
        // Departments say inactive in Status, not ActiveStatus (D-107): read both the same way.
        items.push(...(r.items || []).map(x => ((x.ActiveStatus == null && x.Status != null) || x.Status === 'I' ? { ...x, ActiveStatus: x.Status } : x)));
        if (!r.has_more) break;
        if (offset + 200 >= 2000) complete = false;
      }
      return { items, complete };
    })();
    cache.set(kind, p);
    return p;
  };
}
const optionOf = (kind, x) => { const d = KINDS[kind], v = x[d.key]; const n = d.name && x[d.name] && x[d.name] !== v ? x[d.name] : null; return { value: v, label: n ? `${v} · ${n}` : v, set: x.SetCode ?? null, active: x.ActiveStatus !== 'I' }; };
/** Values Oracle has for this kind, closest to `value` first (by code, and by name for locations, jobs and grades). */
export function rank(kind, value, items, days = []) {
  const d = KINDS[kind], codes = byCode(items, d.key);
  // Only values Oracle holds on every day the rows need; one row of a code's list that fits is enough.
  const strict = days.some(x => x != null), fit = strict ? items.filter(x => covers(x, days)) : items;
  const scored = fit.filter(x => x[d.key] && x.ActiveStatus !== 'I' && x.EnabledFlag !== 'N').map(x => [x, Math.max(similarity(x[d.key], value), d.name ? wordOverlap(x[d.name], value) * 0.95 : 0)]);
  scored.sort((a, b) => b[1] - a[1] || String(a[0][d.key]).localeCompare(String(b[0][d.key])));
  const seen = new Set(), options = [];
  for (const [x] of scored) if (!seen.has(x[d.key])) { seen.add(x[d.key]); const g = rangeOf(x); options.push({ ...optionOf(kind, x), from: isoDay(g.from), to: g.to == null || isoDay(g.to) >= '4712' ? null : isoDay(g.to), date_checked: days.some(y => y != null) && dated(x) }); }
  const best = scored[0];
  return { options: options.slice(0, 200), suggestion: best && best[1] >= (kind === 'lookup' ? 0.45 : 0.55) ? best[0][d.key] : null, total: options.length, left_out_for_dates: strict ? [...codes.values()].filter(rows => !fitsDays(rows, days)).length : 0 };
}

/**
 * parts: [{ component: { id, key, name }, object, fields, records, column(field) → client column or null }].
 * lookup(kind, value|null, offset) → { items, has_more, unavailable?, message? }.
 * Returns { connected, checked, groups, unavailable, summary }: one group per component, field and missing value.
 */
const spanText = days => { const d = days.filter(x => x != null).sort((a, b) => a - b); return !d.length ? 'no date given' : d[0] === d[d.length - 1] ? isoDay(d[0]) : `${isoDay(d[0])} to ${isoDay(d[d.length - 1])}`; };
// What a group says about dates: the rows' dates, and how many of Oracle's values were held back because they do not cover them.
const datesOf = (days, r) => { const d = days.filter(x => x != null).sort((a, b) => a - b); return d.length ? { dates: { from: isoDay(d[0]), to: isoDay(d[d.length - 1]) }, date_filtered: r.left_out_for_dates ?? 0 } : { dates: null, date_filtered: 0 }; };
export async function checkParts(parts, lookup) {
  const list = oracleLists(lookup), groups = [], unavailable = new Map(), types = new Map(), book = setBook(), evidence = buEvidence(list);
  let checked = 0;
  // A list of values (EMP_CAT…): its codes on the instance. None listed means it cannot be checked, never "all missing".
  const codesOf = type => { if (!types.has(type)) types.set(type, lookup('lookup', type).then(r => (r?.unavailable || !r?.items?.length ? { unavailable: true, message: r?.message || `Oracle listed no ${type} codes` } : { items: r.items, complete: !r.has_more }), e => ({ unavailable: true, message: e.message }))); return types.get(type); };
  for (const p of parts) {
    const keys = new Set(p.fields.filter(f => f.key).map(f => f.field_name));
    for (const f of p.fields) {
      const kind = kindOfField(f.field_name, p.object, keys.has(f.field_name));
      const type = !kind && !keys.has(f.field_name) ? (f.oracle_lookup || LOOKUP_OF[last(f.field_name)] || null) : null;
      if (type) {
        const byValue = new Map();
        for (const r of p.records) { const v = norm(r[f.field_name]); if (!v) continue; if (!byValue.has(up(v))) byValue.set(up(v), { value: v, rows: [], days: [] }); byValue.get(up(v)).rows.push(r.__row); byValue.get(up(v)).days.push(rowDate(r)); }
        if (!byValue.size) continue;
        const l = await codesOf(type);
        if (l.unavailable) { unavailable.set(`lookup:${type}`, l.message); continue; }
        const have = new Map(l.items.map(x => [up(x.LookupCode), x]));
        for (const { value, rows, days } of byValue.values()) {
          checked++;
          const hit = have.get(up(value)), offDates = hit && hit.EnabledFlag !== 'N' && !covers(hit, days);
          if ((hit && hit.EnabledFlag !== 'N' && !offDates) || (!hit && !l.complete)) continue;
          const r = rank('lookup', value, l.items.filter(x => up(x.LookupCode) !== up(value)), days);
          groups.push({ id: `${p.component.key || 'main'}:${f.field_name}:${up(value)}`, component: p.component.id, component_key: p.component.key, component_name: p.component.name,
            field: f.field_name, column: p.column(f.field_name), kind: 'lookup', kind_label: `${f.field_name} (${type})`, lookup_type: type, value, rows: rows.slice(0, 500), count: rows.length,
            status: offDates ? 'date_mismatch' : hit ? 'inactive' : 'missing', options: r.options, option_count: r.total, suggestion: r.suggestion, can_load_first: false, load_object: null, how_to_add: null, ...datesOf(days, r),
            message: offDates ? `"${value}" is a ${type} code in this instance, but only from ${rangeText([hit])}, not on the date${rows.length === 1 ? '' : 's'} ${rows.length === 1 ? 'this row starts' : 'these rows start'} (${spanText(days)}). Pick a code Oracle holds on ${rows.length === 1 ? 'that date' : 'those dates'}.`
              : `"${value}" is not one of the ${type} codes this instance has for ${f.field_name}, so Oracle would refuse ${rows.length === 1 ? 'this row' : `these ${rows.length} rows`}. Pick the code Oracle uses.` });
        }
        continue;
      }
      if (!kind) continue;
      const setField = SETTED.has(kind) ? setFieldOf(f.field_name, p.fields) : null;
      const buField = p.fields.map(x => x.field_name ?? x).find(x => x === 'BusinessUnitName');
      const byValue = new Map();
      for (const r of p.records) {
        const v = norm(r[f.field_name]); if (!v || (kind === 'set' && /^COMMON$/i.test(v))) continue;
        // No set in the file: the set the business unit's positions use in Oracle (D-107).
        let set = setField ? up(r[setField]) || null : null, ev = null;
        if (!set && SETTED.has(kind) && buField && norm(r[buField])) { ev = await evidence(norm(r[buField]), kind); if (ev?.set) set = ev.set; }
        const k = `${up(v)}\u0001${set ?? ''}\u0001${ev?.bu ?? ''}`;
        if (!byValue.has(k)) byValue.set(k, { value: v, set, ev, rows: [], days: [] });
        byValue.get(k).rows.push(r.__row); byValue.get(k).days.push(rowDate(r));
      }
      if (!byValue.size) continue;
      const l = await list(kind);
      if (l.unavailable) { unavailable.set(kind, l.message); continue; }
      book.learn(l.items);
      // A set other than COMMON named by number only (jobs): the locations list says which number it is.
      if (setField && [...byValue.values()].some(x => x.set && x.set !== 'COMMON')) { const loc = await list('location'); if (!loc.unavailable) book.learn(loc.items); }
      const all = byCode(l.items, KINDS[kind].key);
      for (const { value, set, ev, rows, days } of byValue.values()) {
        checked++;
        const fromBu = !(setField && set) && ev?.set === set && set ? ev : null;
        let hits = all.get(up(value)) ?? [];
        // The list may be longer than what was read: ask for this one value before calling it missing.
        if (!hits.length && !l.complete) hits = (await lookup(kind, value, 0).catch(() => ({ items: [] }))).items || [];
        const elsewhere = hits, inSet = hits.filter(x => book.fits(x, set));
        const live = inSet.filter(x => x.ActiveStatus !== 'I'), hit = live[0] ?? inSet[0] ?? null;
        // In Oracle, in the record's set and active, on every date the rows need: nothing to fix.
        if (live.length && fitsDays(live, days)) {
          const ready = kind === 'legal_employer' && p.object === 'WorkRelationship' ? await payrollReady(list) : null;
          if (!ready || live.some(x => ready(x) !== false)) continue;
          const r = rank(kind, value, employersLike(l.items, value, ready), days), n = rows.length;
          groups.push({ id: `${p.component.key || 'main'}:${f.field_name}:${up(value)}`, component: p.component.id, component_key: p.component.key, component_name: p.component.name, field: f.field_name, column: p.column(f.field_name), kind, kind_label: KIND_LABEL[kind], value, rows: rows.slice(0, 500), count: n, set: null, set_field: null, set_column: null,
            status: 'not_ready', options: r.options, option_count: r.total, suggestion: r.suggestion, can_load_first: false, load_object: null, how_to_add: null, ...datesOf(days, r),
            message: `Legal employer "${value}" is in Oracle, but it is not in Oracle's list of payroll statutory units, so its payroll set-up looks unfinished. Oracle refused workers of such an employer ("No legislative data group is associated with this legal employer"). Pick an employer that is in the list, or ask the Oracle administrator to finish the set-up.` });
          continue;
        }
        const wrongSet = !inSet.length && elsewhere.length > 0, offDates = live.length > 0;
        const r = rank(kind, value, l.items.filter(x => up(x[KINDS[kind].key]) !== up(value) && book.fits(x, set)), days);
        for (const o of r.options) if (!o.set) { const it = l.items.find(x => up(x[KINDS[kind].key]) === up(o.value)); const sc = it && book.of(it); if (sc) o.set = book.name(sc); }
        r.options = provenFirst(r.options, ev);
        const exactCase = hit && hit[KINDS[kind].key] !== value ? hit[KINDS[kind].key] : null;
        const L = `${KIND_LABEL[kind][0].toUpperCase()}${KIND_LABEL[kind].slice(1)}`, them = rows.length === 1 ? 'this row' : `these ${rows.length} rows`;
        const sets = [...new Set(elsewhere.map(x => book.name(book.of(x))))].join(', ');
        groups.push({ id: `${p.component.key || 'main'}:${f.field_name}:${up(value)}${set ? `:${set}` : ''}`, component: p.component.id, component_key: p.component.key, component_name: p.component.name,
          field: f.field_name, column: p.column(f.field_name), kind, kind_label: KIND_LABEL[kind], value, rows: rows.slice(0, 500), count: rows.length, set, set_field: setField, set_column: setField ? p.column(setField) : null,
          status: wrongSet ? 'set_mismatch' : offDates ? 'date_mismatch' : hit ? 'inactive' : 'missing', options: r.options, option_count: r.total, suggestion: exactCase ?? r.suggestion,
          ...(wrongSet ? { in_sets: sets } : {}), ...(fromBu ? { set_from_bu: fromBu.bu, bu_positions: fromBu.positions } : {}),
          can_load_first: !!KINDS[kind].hdl && !hit, load_object: KINDS[kind].hdl || null, how_to_add: hit ? null : HOW_TO_ADD[kind] ?? null, ...datesOf(days, r),
          message: wrongSet && fromBu ? `${L} "${value}" is in Oracle, but in the ${sets} set. Positions in ${fromBu.bu} use ${KIND_LABEL[kind]}s from the ${set} set (all ${fromBu.positions} positions there in Oracle do), so Oracle would refuse ${rows.length === 1 ? 'it' : 'them'}. Pick a ${KIND_LABEL[kind]} in ${set}: the ones ${fromBu.bu} already uses are listed first.`
            : wrongSet ? `${L} "${value}" is in Oracle, but in the ${sets} set, not in ${set}, the set ${them} name${rows.length === 1 ? 's' : ''} in ${p.column(setField) || setField}. Oracle looks it up by set and code together, so it would refuse ${rows.length === 1 ? 'it' : 'them'}. Pick a ${KIND_LABEL[kind]} that is in ${set}, load "${value}" into ${set} first, or, if ${sets} is the right set, change ${p.column(setField) || setField} in the client's file.`
            : offDates ? `${KIND_LABEL[kind][0].toUpperCase()}${KIND_LABEL[kind].slice(1)} "${value}" is in Oracle only from ${rangeText(live)}, not on the date${rows.length === 1 ? '' : 's'} ${rows.length === 1 ? 'this row starts' : 'these rows start'} (${spanText(days)}), so Oracle would refuse ${rows.length === 1 ? 'it' : 'them'}. Pick a value Oracle holds on ${rows.length === 1 ? 'that date' : 'those dates'}, or change the row's date.`
            : hit ? `${KIND_LABEL[kind][0].toUpperCase()}${KIND_LABEL[kind].slice(1)} "${value}" is inactive in Oracle, so Oracle would refuse ${rows.length === 1 ? 'this row' : `these ${rows.length} rows`}.`
            : `${KIND_LABEL[kind][0].toUpperCase()}${KIND_LABEL[kind].slice(1)} "${value}" is not in Oracle, so Oracle would refuse ${rows.length === 1 ? 'this row' : `these ${rows.length} rows`}.` });
      }
    }
  }
  const use = await employerUse(parts, lookup, list, new Set(groups.filter(g => g.field === 'LegalEmployerName').map(g => up(g.value))));
  groups.push(...use.groups);
  return { checked, groups, notes: use.notes, unavailable: [...unavailable].map(([kind, message]) => ({ kind, label: KIND_LABEL[kind] ?? `${kind.replace(/^lookup:/, '')} codes`, message })),
    summary: { values_checked: checked, missing: groups.length, rows: new Set(groups.flatMap(g => g.rows.map(r => `${g.component_key}:${r}`))).size } };
}

// Oracle names some attributes by their ID; the file carries the code or name.
const SAME = { OrganizationId: 'DepartmentName', DepartmentId: 'DepartmentName', BusinessUnitId: 'BusinessUnitName', LegalEmployerId: 'LegalEmployerName', BusinessUnit: 'BusinessUnitName',
  LegalEmployer: 'LegalEmployerName', Department: 'DepartmentName', Organization: 'DepartmentName', LocationId: 'LocationCode', JobId: 'JobCode', GradeId: 'GradeCode', PositionId: 'PositionCode' };
export function fieldFor(fields, attr) {
  if (!attr) return null;
  const names = fields.map(f => f.field_name);
  for (const c of [SAME[attr], /^BusinessUnit(Id)?$/.test(attr) ? 'BusinessUnitShortCode' : null, attr, attr.replace(/Id$/, 'Code'), attr.replace(/Id$/, 'Name'), `${attr}Code`, `${attr}Name`].filter(Boolean)) { const n = names.find(x => last(x) === c); if (n) return n; }
  return null;
}

/**
 * Records Oracle refused, explained and grouped (load fixes). failures: [{ component, record, message }] where record is
 * the derived record the refused line came from. Returns groups a person can fix on screen (with Oracle's values where
 * the field names something Oracle holds) and guidance for what DataWiz cannot fix itself.
 */
export async function explainFailures(failures, lookup, known = null) {
  const list = oracleLists(lookup), groups = new Map(), guidance = new Map(), unmatched = [], types = new Map(), book = setBook(), evidence = buEvidence(list);
  // The codes of one list of values: from the instance (read only), else the Oracle values imported in Set up.
  const codesOf = type => {
    if (!types.has(type)) types.set(type, (async () => {
      const r = await lookup('lookup', type).catch(e => ({ unavailable: true, message: e.message }));
      if (!r.unavailable && r.items?.length) return { items: r.items, from: 'instance' };
      const k = known?.get(String(type).toUpperCase());
      if (k?.size) return { items: [...k].map(c => ({ LookupCode: c })), from: 'setup' };
      return { unavailable: true, no_route: true, message: r.unavailable ? `Your instance did not list the ${type} codes (${r.message || 'not available'}).` : `Oracle has no ${type} codes listed` };
    })());
    return types.get(type);
  };
  for (const f of failures) {
    const p = f.part, c = classify(f.message);
    const field = fieldFor(p.fields, c?.attribute);
    const row = f.record.__row;
    // A child line naming its parent by source key without that key's owner (D-106): nothing in the client's file is wrong.
    const so = /source system ID for the (\w+) attribute but not a source system owner/i.exec(f.message);
    if (so) {
      const gk = `${p.component.key}|owner|${so[1]}`;
      if (!guidance.has(gk)) guidance.set(gk, { component_name: p.component.name, title: 'Missing source system owner in the HDL file', field: null, example: f.message, rows: [],
        explain: `The file named the parent by its source system ID (${so[1]}(SourceSystemId)) without saying whose ID it is, so Oracle could not find the parent and refused every such line, whatever the values. This is not a problem in the client's data. DataWiz now writes ${so[1]}(SourceSystemOwner) beside it.`,
        steps: ['Generate the HDL file again (DataWiz adds the owner column), then approve and load it.'] });
      guidance.get(gk).rows.push(row);
      continue;
    }
    if (!c) { unmatched.push({ component_name: p.component.name, row, message: f.message }); continue; }
    // Overlapping dated rows (D-120): the end date each earlier row needs, for a person to approve.
    if (c.fix === 'dates' && field && f.siblings) {
      const start = r => dayOf(r.EffectiveStartDate), later = f.siblings.map(start).filter(d => d != null && start(f.record) != null && d > start(f.record)), next = later.length ? Math.min(...later) : null, end = dayOf(f.record.EffectiveEndDate);
      if (next == null || (end != null && end < next)) { // the last row, or one that already ends in time
        const k = `${p.component.key}|${c.rule}`; if (!guidance.has(k)) guidance.set(k, { component_name: p.component.name, title: c.title, explain: c.explain, steps: c.steps, field, example: f.message, rows: [], dates_ok: true });
        guidance.get(k).rows.push(row); continue;
      }
      const to = isoDay(next - 86400000).replace(/-/g, '/'), gk = `${p.component.key}|${field}|${row}`;
      if (!groups.has(gk)) groups.set(gk, { id: `load:${gk}`, component: p.component.id, component_key: p.component.key, component_name: p.component.name, field, column: p.column(field), kind: null, kind_label: 'end date', value: norm(f.record[field]), rows: [row], count: 1, title: c.title,
        explain: `This row starts ${norm(f.record.EffectiveStartDate)} and ${end == null ? 'has no end date, which Oracle reads as "for ever"' : `ends ${norm(f.record[field])}`}, but the next row of the same record starts ${isoDay(next).replace(/-/g, '/')}. End it the day before: ${to}.`,
        message: f.message, options: [{ value: to, label: `${to} · the day before the next row`, set: null, active: true }], suggestion: to, option_count: 1, can_load_first: false, load_object: null, how_to_add: null });
      continue;
    }
    if (!field || ['guide', 'drop_field', 'dates'].includes(c.fix)) {
      const gk = `${p.component.key}|${c.rule}|${field ?? ''}`;
      if (!guidance.has(gk)) guidance.set(gk, { component_name: p.component.name, title: c.title, explain: c.explain, steps: c.steps, field, example: f.message, rows: [] });
      guidance.get(gk).rows.push(row);
      continue;
    }
    const value = norm(f.record[field]);
    const keys0 = new Set(p.fields.filter(x => x.key).map(x => x.field_name)), kind0 = kindOfField(field, p.object, keys0.has(field));
    const setField = kind0 && SETTED.has(kind0) ? setFieldOf(field, p.fields) : null;
    let set = setField ? up(f.record[setField]) || null : null;
    // No set in the file: the set the business unit's positions use in Oracle (D-107).
    const bu = norm(f.record.BusinessUnitName), ev = kind0 && SETTED.has(kind0) && bu ? await evidence(bu, kind0) : null, fromBu = !set && ev?.set ? ev : null;
    if (fromBu) set = fromBu.set;
    const gk = `${p.component.key}|${field}|${up(value)}|${c.rule}${set ? `|${set}` : ''}`;
    if (!groups.has(gk)) {
      const kind = kind0;
      const g = { id: `load:${gk}`, component: p.component.id, component_key: p.component.key, component_name: p.component.name, field, column: p.column(field), kind,
        kind_label: kind ? KIND_LABEL[kind] : null, value, rows: [], count: 0, title: c.title, explain: c.explain, message: f.message, options: [], suggestion: null,
        can_load_first: kind ? !!KINDS[kind].hdl : false, load_object: kind ? KINDS[kind].hdl || null : null, how_to_add: kind ? HOW_TO_ADD[kind] ?? null : null };
      if (kind) {
        const l = await list(kind);
        if (l.unavailable) g.lookup_note = l.message;
        else {
          book.learn(l.items);
          if (set && set !== 'COMMON') { const loc = await list('location'); if (!loc.unavailable) book.learn(loc.items); }
          // Only values in the record's set and held on its date are offered (D-106).
          const ready = c.rule === 'employer_payroll' || c.rule === 'employer_contract' ? (await payrollReady(list)) ?? (() => null) : null;
          const others = ready ? employersLike(l.items, value, ready) : l.items.filter(x => up(x[KINDS[kind].key]) !== up(value) && book.fits(x, set)), r = rank(kind, value, others, [rowDate(f.record)]);
          for (const o of r.options) if (!o.set) { const it = l.items.find(x => up(x[KINDS[kind].key]) === up(o.value)); const sc = it && book.of(it); if (sc) o.set = book.name(sc); }
          r.options = provenFirst(r.options, ev);
          Object.assign(g, { options: r.options, suggestion: r.suggestion, option_count: r.total, set, set_field: setField, ...(fromBu ? { set_from_bu: fromBu.bu, bu_positions: fromBu.positions } : {}) });
          const same = l.items.filter(x => up(x[KINDS[kind].key]) === up(value)), inSet = same.filter(x => book.fits(x, set));
          const L = `${KIND_LABEL[kind][0].toUpperCase()}${KIND_LABEL[kind].slice(1)}`, day = rowDate(f.record), dayText = day != null ? isoDay(day) : null;
          if (c.rule === 'employer_contract') Object.assign(g, { exists_in_oracle: true, status: 'needs_contract', suggestion: null, can_load_first: false, how_to_add: null, explain: `${c.explain} ${(c.steps ?? []).join(' ')} DataWiz checks the employer you pick again before the next load.` });
          else if (ready) Object.assign(g, { exists_in_oracle: true, status: 'not_ready', can_load_first: false, how_to_add: null, explain: `${c.explain} The employers offered here are the ones in Oracle's list of payroll statutory units.` });
          else if (same.length && !inSet.length && fromBu) {
            const sets = [...new Set(same.map(x => book.name(book.of(x))))].join(', ');
            Object.assign(g, { exists_in_oracle: true, status: 'set_mismatch', in_sets: sets, can_load_first: !!KINDS[kind].hdl, how_to_add: null,
              explain: `${L} "${value}" is in Oracle, but in the ${sets} set. Positions in ${fromBu.bu} use ${KIND_LABEL[kind]}s from the ${set} set (all ${fromBu.positions} positions there in Oracle do), so Oracle refused it. Pick a ${KIND_LABEL[kind]} in ${set}: the ones ${fromBu.bu} already uses are listed first.` });
          }
          else if (same.length && !inSet.length) {
            // In Oracle, but in another set: that is why it was refused. Another value in the set, or this one loaded into it.
            const sets = [...new Set(same.map(x => book.name(book.of(x))))].join(', ');
            Object.assign(g, { exists_in_oracle: true, status: 'set_mismatch', in_sets: sets, can_load_first: !!KINDS[kind].hdl, how_to_add: null,
              explain: `${KIND_LABEL[kind][0].toUpperCase()}${KIND_LABEL[kind].slice(1)} "${value}" is in Oracle, but in the ${sets} set, and this record names ${set} in ${p.column(setField) || setField}. Oracle looks it up by set and code together, so it refused it. Pick a ${KIND_LABEL[kind]} in ${set} (only those are offered), load "${value}" into ${set} first, or, if ${sets} is right, change ${p.column(setField) || setField}.` });
          }
          // Oracle has the value in the record's set, yet refused it: it is not new, so nothing is loaded first.
          else if (same.length) {
            // Say exactly which of Oracle's rules it breaks, read from the instance, instead of a list of maybes (D-107).
            const live = inSet.filter(x => x.ActiveStatus !== 'I'), onDay = day == null ? live : live.filter(x => covers(x, [day]));
            const why = !live.length ? { status: 'inactive', text: `${L} "${value}" is inactive in Oracle, so Oracle refused it. Only active ${KIND_LABEL[kind]}s are offered.` }
              : !onDay.length ? { status: 'date_mismatch', text: `${L} "${value}" is in Oracle only from ${rangeText(live)}, not on ${dayText}, the record's start date, so Oracle refused it. Only ${KIND_LABEL[kind]}s held on that date are offered.` }
              : { status: 'refused_valid', text: `${L} "${value}" is active in Oracle${set ? `, in the ${set} set` : ''}, and held on ${dayText ?? 'the record\'s date'}, yet Oracle refused it. That is a rule DataWiz cannot read from Oracle's lists (for example the ${KIND_LABEL[kind]}'s own setup). It is not offered again in this migration${ev?.used.size ? `; the ${KIND_LABEL[kind]}s ${ev.bu} already uses, which Oracle has accepted, are listed first` : ''}.` };
            Object.assign(g, { exists_in_oracle: true, status: why.status, can_load_first: false, how_to_add: null, explain: why.text });
          }
        }
      }
      else if (c.rule === 'too_long' && c.max && value) g.suggestion = value.slice(0, c.max);
      else {
        // A code from a list of values (EMP_CAT…): the codes this instance has for that list.
        const type = c.lookup || /in the ([A-Z0-9_]+) list of values/i.exec(f.message)?.[1] || /lookup type ([A-Z0-9_]+)/i.exec(f.message)?.[1];
        if (type) {
          const l = await codesOf(type);
          g.lookup_type = type; g.kind_label = `${type} code`;
          if (l.unavailable) { g.lookup_note = l.message; g.lookup_help = !!l.no_route; }
          else { const r = rank('lookup', value, l.items.filter(x => up(x.LookupCode) !== up(value)), [rowDate(f.record)]); Object.assign(g, { options: r.options, suggestion: r.suggestion, option_count: r.total, options_from: l.from }); }
        }
      }
      groups.set(gk, g);
    }
    const g = groups.get(gk); if (!g.rows.includes(row)) { g.rows.push(row); g.count++; }
  }
  // The overlap note is only for a part with no end date to propose.
  for (const [k, g] of guidance) if (g.dates_ok && [...groups.values()].some(x => x.component_name === g.component_name && x.field === g.field)) guidance.delete(k);
  return { groups: [...groups.values()], guidance: [...guidance.values()], unmatched };
}
