// How one value the client supplied is compared with the value Oracle holds (D-112). Nothing is normalised silently: a
// value is an Exact Match only when it is the same text. Anything looser is "Configured Equivalent" and names the rule or
// the approved mapping that makes it so. What Oracle does not show is "Unable to Verify", never a match.
export const RESULT = { exact: 'Exact Match', same: 'Configured Equivalent', diff: 'Mismatch', missing: 'Missing in Oracle', unknown: 'Unable to Verify' };
const S = v => (v == null ? '' : String(v)), U = v => S(v).trim().toUpperCase();
/** The equivalences DataWiz has. on: used unless the project switches it off. The others work only once a person adds them. */
export const EQUIVALENCES = {
  same_date: { label: 'Same date, written differently', on: true, example: '2026/01/05 and 2026-01-05' },
  same_number: { label: 'Same number, written differently', on: true, example: '1.0 and 1' },
  yes_no: { label: 'Yes/No flag, written differently', on: true, example: 'Y and true' },
  letter_case: { label: 'Only capital letters differ', on: false, example: 'Pune and PUNE' },
  spaces: { label: 'Only spaces differ', on: false, example: 'New  Delhi and New Delhi' },
  value: { label: 'Two values a person said mean the same', on: false, example: 'IN and India' }
};
const isoDate = (v, fmt) => {
  const s = S(v).trim(); let m = /^(\d{4})[-/](\d{1,2})[-/](\d{1,2})(?:T.*)?$/.exec(s), y, a, d;
  if (m) [, y, a, d] = m; else if (/^DD.MM.YYYY$/.test(fmt ?? '') && (m = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/.exec(s))) [, d, a, y] = m; else if (/^MM.DD.YYYY$/.test(fmt ?? '') && (m = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/.exec(s))) [, a, d, y] = m; else return null;
  return +a >= 1 && +a <= 12 && +d >= 1 && +d <= 31 ? `${y}-${S(a).padStart(2, '0')}-${S(d).padStart(2, '0')}` : null;
};
const number = v => { const s = S(v).trim(); return /^[+-]?\d+(\.\d+)?$/.test(s) ? s.replace(/^\+/, '').replace(/^(-?)0+(?=\d)/, '$1').replace(/(\.\d*?)0+$/, '$1').replace(/\.$/, '').replace(/^-0$/, '0') : null; };
const flag = v => ({ Y: 'Y', TRUE: 'Y', N: 'N', FALSE: 'N' })[U(v)] ?? null;

/** rows: the project's cfg_equivalence rows. Returns same(a, b, field) → the rule's name, or null. */
export function equivalences(rows = []) {
  const off = new Set(rows.filter(r => !r.active && r.kind !== 'value' && !r.component && !r.field).map(r => r.kind)), live = rows.filter(r => r.active && r.approved_by);
  const applies = (kind, f) => (EQUIVALENCES[kind].on && !off.has(kind)) || live.some(r => r.kind === kind && (!r.component || r.component === f.component) && (!r.field || r.field === f.name));
  return (a, b, f) => {
    if (f.type === 'date' && applies('same_date', f)) { const x = isoDate(a, f.date_format), y = isoDate(b); if (x && x === y) return EQUIVALENCES.same_date.label; }
    if (['number', 'integer'].includes(f.type) && applies('same_number', f)) { const x = number(a), y = number(b); if (x != null && x === y) return EQUIVALENCES.same_number.label; }
    // Only where Oracle itself answers with true or false: a text "Y" that differs from a text "N" stays a difference.
    if (typeof b === 'boolean' && applies('yes_no', f) && flag(a) && flag(a) === flag(b)) return EQUIVALENCES.yes_no.label;
    if (applies('letter_case', f) && S(a) !== S(b) && S(a).toUpperCase() === S(b).toUpperCase()) return EQUIVALENCES.letter_case.label;
    if (applies('spaces', f) && S(a).replace(/\s+/g, ' ').trim() === S(b).replace(/\s+/g, ' ').trim()) return EQUIVALENCES.spaces.label;
    const v = live.find(r => r.kind === 'value' && (!r.component || r.component === f.component) && (!r.field || r.field === f.name) && r.source_value === S(a) && r.oracle_value === S(b));
    return v ? `"${v.source_value}" means "${v.oracle_value}" (approved equivalence)` : null;
  };
}
/**
 * source: as the client supplied it; sent: as DataWiz wrote it after the approved changes; how: those changes, in words.
 * got: { known, value } from Oracle; known false means Oracle's service does not show this attribute.
 */
export function compareValue(source, sent, got, f, same, how = '') {
  if (!got.known) return { result: RESULT.unknown, rule: got.why ?? 'Oracle\'s REST service does not show this attribute' };
  if (got.value == null || got.value === '') return { result: RESULT.missing, rule: '' };
  const o = S(got.value);
  if (S(source) === o) return { result: RESULT.exact, rule: '' };
  const direct = same(source, got.value, f); if (direct) return { result: RESULT.same, rule: direct };
  if (S(sent) !== S(source)) { const via = S(sent) === o ? '' : same(sent, got.value, f); if (via != null) return { result: RESULT.same, rule: [how || 'Changed by an approved rule', via].filter(Boolean).join('; ') }; }
  return { result: RESULT.diff, rule: '' };
}

// ------------------------------------------------------------------ where Oracle shows each HDL component and attribute
const id = (field, kind, idField, valueField) => ({ id: field, kind, idField, valueField });
const SET = id('SetId', 'set', 'SetId', 'SetCode'), JOB = id('JobId', 'job', 'JobId', 'JobCode'), GRADE = id('GradeId', 'grade', 'GradeId', 'GradeCode'), LOC = id('LocationId', 'location', 'LocationId', 'LocationCode');
const DEPT = id('DepartmentId', 'department', 'OrganizationId', 'Name'), BU = id('BusinessUnitId', 'business_unit', 'BusinessUnitId', 'Name');
const setOf = x => ({ ...x, valueField: 'SetCode' });
/**
 * component → object (what is read back), child (the path to its rows), match (what identifies the row: HDL field → Oracle
 * attribute), alias (HDL attributes Oracle's REST names differently). up(n): from the n-th row above (a person's work
 * relationship for an assignment).
 */
export const COMPONENTS = {
  Grade: { object: 'Grade', alias: { SetCode: SET } },
  GradeStep: { object: 'Grade', child: ['steps'], match: { GradeStepName: 'GradeStepName' }, alias: {} },
  Job: { object: 'Job', alias: { SetCode: SET } },
  JobGrade: { object: 'Job', child: ['validGrades'], match: { GradeCode: GRADE }, alias: { GradeCode: GRADE, GradeSetCode: setOf(GRADE) } },
  Position: { object: 'Position', also: { BusinessUnitName: BU }, alias: { BusinessUnitName: BU, DepartmentName: DEPT, JobCode: JOB, JobSetCode: setOf(JOB), LocationCode: LOC, LocationSetCode: setOf(LOC), EntryGradeCode: { ...GRADE, id: 'EntryGradeId' }, EntryGradeSetCode: { ...setOf(GRADE), id: 'EntryGradeId' } } },
  PositionGrade: { object: 'Position', child: ['validGrades'], match: { GradeCode: GRADE }, alias: { GradeCode: GRADE, GradeSetCode: setOf(GRADE), BusinessUnitName: { ...BU, up: 1 }, PositionCode: { up: 1, name: 'PositionCode' } } },
  Location: { object: 'Location', also: { SetCode: 'SetCode' }, extra: x => (x.addresses ?? []).find(a => /MAIN/i.test(a.AddressUsageType ?? '')) ?? (x.addresses?.length === 1 ? x.addresses[0] : null), alias: {} },
  Organization: { object: 'Organization', alias: {} },
  Worker: { object: 'Worker', alias: {}, undated: true },
  PersonName: { object: 'Worker', child: ['names'], match: { LegislationCode: 'LegislationCode', NameType: 'NameType' }, alias: {} },
  PersonLegislativeData: { object: 'Worker', child: ['legislativeInfo'], match: { LegislationCode: 'LegislationCode' }, alias: { Sex: { name: 'Gender' } } },
  PersonEmail: { object: 'Worker', child: ['emails'], match: { EmailType: 'EmailType', EmailAddress: 'EmailAddress' }, soft: ['EmailAddress'], alias: { DateFrom: { name: 'FromDate' }, DateTo: { name: 'ToDate' } } },
  PersonPhone: { object: 'Worker', child: ['phones'], match: { PhoneType: 'PhoneType', PhoneNumber: 'PhoneNumber' }, soft: ['PhoneNumber'], alias: { DateFrom: { name: 'FromDate' }, DateTo: { name: 'ToDate' } } },
  PersonAddress: { object: 'Worker', child: ['addresses'], match: { AddressType: 'AddressType', AddressLine1: 'AddressLine1' }, soft: ['AddressLine1'], alias: {} },
  WorkRelationship: { object: 'Worker', child: ['workRelationships'], match: { LegalEmployerName: 'LegalEmployerName', DateStart: 'StartDate' }, alias: { DateStart: { name: 'StartDate' }, ActualTerminationDate: { name: 'TerminationDate' } } },
  Assignment: { object: 'Worker', child: ['workRelationships', 'assignments'], match: { AssignmentNumber: 'AssignmentNumber' }, alias: { LegalEmployerName: { up: 1, name: 'LegalEmployerName' }, WorkerType: { up: 1, name: 'WorkerType' }, DateStart: { up: 1, name: 'StartDate' }, ProbationUnit: { name: 'ProbationPeriodUnit' }, DateProbationEnd: { name: 'ProbationEndDate' },
    BusinessUnitShortCode: { name: 'BusinessUnitName', onlyIfSame: 'Oracle shows the business unit\'s name, not its short code' } } }
};
const FLEX_CHILD = /(DFF|CustomerFlex)$/, plain = s => S(s).replace(/^_+/, '').toUpperCase();
const day = v => S(v).slice(0, 10).replace(/\//g, '-');

/**
 * nameOf(kind, idField, valueField, id): the code behind an Oracle id, from Oracle's own lists; undefined when none of them
 * says it. Some instances list sets without their ids: other records that carry both the id and the code of a set prove it.
 */
export function idNames(list) {
  const maps = new Map(), by = (kind, idField) => { const k = `${kind}|${idField}`; if (!maps.has(k)) maps.set(k, Promise.resolve(list(kind)).then(l => new Map((l?.items ?? []).filter(x => x[idField] != null).map(x => [String(x[idField]), x])), () => new Map())); return maps.get(k); };
  const setCode = async sid => {
    for (const kind of ['set', 'location', 'department', 'job']) { const k = `${kind}|=set`; if (!maps.has(k)) maps.set(k, Promise.resolve(list(kind)).then(l => new Map((l?.items ?? []).filter(x => x.SetId != null && x.SetCode).map(x => [String(x.SetId), x.SetCode])), () => new Map())); const c = (await maps.get(k)).get(String(sid)); if (c) return c; }
    return undefined;
  };
  return async (kind, idField, valueField, id) => {
    if (id == null) return null;
    if (kind === 'set' && valueField === 'SetCode') return setCode(id);
    const x = (await by(kind, idField)).get(String(id)); if (!x) return undefined;
    return x[valueField] ?? (valueField === 'SetCode' && x.SetId != null ? setCode(x.SetId) : undefined);
  };
}
/** Finds a record's own row in what Oracle returned. nameOf(kind, idField, valueField, id) turns an Oracle id into its code. */
export async function locate(component, rec, items, nameOf) {
  const M = COMPONENTS[component], valueAt = async (row, how) => (typeof how === 'string' ? row[how] : nameOf(how.kind, how.idField, how.valueField, row[how.id]));
  const fits = async (row, match, keys = Object.keys(match)) => { for (const f of keys) { const want = S(rec[f]).trim(); if (!want) continue; const v = await valueAt(row, match[f]); if (v === undefined && typeof match[f] !== 'string') continue; /* an id Oracle does not explain says nothing */ if (U(v) !== U(want) && !(isoDate(want) && isoDate(want) === isoDate(v))) return false; } return true; };
  let tops = items;
  if (M.also && !M.child) { const kept = []; for (const x of items) if (await fits(x, M.also)) kept.push(x); tops = kept; }
  if (!M.child) return tops.length === 1 ? { row: tops[0], above: [] } : tops.length ? { several: tops.length } : null;
  let rows = tops.map(x => ({ row: x, above: [] }));
  for (const c of M.child) rows = rows.flatMap(r => (r.row[c] ?? []).map(x => ({ row: x, above: [r.row, ...r.above] })));
  const hard = Object.keys(M.match).filter(f => !(M.soft ?? []).includes(f)), hits = []; for (const r of rows) if (await fits(r.row, M.match, hard)) hits.push(r);
  // Several of one type (two home emails): the one with the same value, when there is one.
  if (hits.length > 1 && M.soft) { const best = []; for (const r of hits) if (await fits(r.row, M.match, M.soft)) best.push(r); if (best.length === 1) return best[0]; }
  return hits.length === 1 ? hits[0] : hits.length ? { several: hits.length } : null;
}
/** What Oracle holds for one HDL attribute of a located row: { known, value } or { known: false, why }. */
export async function oracleValue(component, field, at, nameOf, flexOf) {
  const M = COMPONENTS[component], x = flexOf(field);
  if (x) {
    const f = Object.entries(at.row).filter(([k, v]) => FLEX_CHILD.test(k) && Array.isArray(v)).flatMap(([, v]) => v)[0];
    if (!f) return { known: false, why: 'Oracle returned no descriptive flexfield for this record' };
    if (x.type === 'context') return { known: '__FLEX_Context' in f, value: f.__FLEX_Context };
    const k = Object.keys(f).find(n => plain(n) === plain(x.attribute)); return k ? { known: true, value: f[k] } : { known: false, why: 'Oracle\'s REST service does not show this flexfield segment' };
  }
  if (/SourceSystem(Owner|Id)\)?$/.test(field)) return { known: false, why: 'A source key: Oracle keeps it in its key map, which the REST service does not show (see the SQL sheet)' };
  const a = M.alias[field], row = a?.up ? at.above[a.up - 1] : at.row;
  if (a?.kind) { const k = row && a.id in row; if (!k) return { known: false }; const v = row[a.id] == null ? null : await nameOf(a.kind, a.idField, a.valueField, row[a.id]);
    return v === undefined ? { known: false, why: `Oracle gives only its internal number here (${row[a.id]}), and its lists do not say which code that is` } : { known: true, value: v }; }
  const name = a?.name ?? field, own = o => { const k = o && Object.keys(o).find(n => n.toUpperCase() === name.toUpperCase() && !Array.isArray(o[n])); return k ? { known: true, value: o[k], ...(a?.onlyIfSame ? { onlyIfSame: a.onlyIfSame } : {}) } : null; };
  return own(row) ?? own(M.extra?.(at.row)) ?? { known: false };
}
/** The Oracle row as it was read, without its children: one level of names and values. */
export const flatRow = (component, at) => {
  const out = {}, take = o => { for (const [k, v] of Object.entries(o ?? {})) if (!Array.isArray(v) && (v === null || typeof v !== 'object') && !(k in out)) out[k] = v; };
  take(at.row); take(COMPONENTS[component].extra?.(at.row)); for (const [k, v] of Object.entries(at.row)) if (FLEX_CHILD.test(k) && Array.isArray(v)) for (const [n, w] of Object.entries(v[0] ?? {})) if (w === null || typeof w !== 'object') out[`${k}.${n}`] ??= w;
  return out;
};
export const dayOf = day;
