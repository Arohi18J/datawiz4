// D-107: proof from Oracle itself. After a load, every record of the migration is read back from the instance (read
// only, Oracle's REST resources) and set beside what DataWiz sent: is it there, under which Oracle ID, from which date,
// and does each value Oracle holds match the value sent. For a consultant who prefers to check it in BI Publisher, the
// same records come with a ready read-only SQL query (and, when a query runner report is set in Settings, its rows).
import { oracleLists } from './instancecheck.js';

const up = v => String(v ?? '').trim().toUpperCase();
const day = v => (v ? String(v).slice(0, 10).replace(/\//g, '-') : '');
// How each business object is found in Oracle, and which values are compared. [sent field, Oracle field, list kind, list id field, list value field]
const OBJECTS = {
  Position: { kind: 'position', key: 'PositionCode', id: 'PositionId', compare: [['Name', 'Name'], ['EffectiveStartDate', 'EffectiveStartDate'], ['BusinessUnitName', 'BusinessUnitId', 'business_unit', 'BusinessUnitId', 'Name'],
    ['DepartmentName', 'DepartmentId', 'department', 'OrganizationId', 'Name'], ['JobCode', 'JobId', 'job', 'JobId', 'JobCode'], ['LocationCode', 'LocationId', 'location', 'LocationId', 'LocationCode']],
    table: 'HR_ALL_POSITIONS_F', column: 'POSITION_CODE' },
  Job: { kind: 'job', key: 'JobCode', id: 'JobId', compare: [['Name', 'Name'], ['EffectiveStartDate', 'EffectiveStartDate']], table: 'PER_JOBS_F', column: 'JOB_CODE' },
  Location: { kind: 'location', key: 'LocationCode', id: 'LocationId', compare: [['LocationName', 'LocationName'], ['EffectiveStartDate', 'EffectiveStartDate']], table: 'HR_LOCATIONS_ALL', column: 'LOCATION_CODE' },
  Grade: { kind: 'grade', key: 'GradeCode', compare: [['GradeName', 'GradeName'], ['EffectiveStartDate', 'EffectiveStartDate']], table: 'PER_GRADES_F', column: 'GRADE_CODE' },
  Organization: { kind: 'department_org', key: 'Name', id: 'OrganizationId', compare: [['EffectiveStartDate', 'EffectiveStartDate']], table: 'HR_ALL_ORGANIZATION_UNITS_F', column: 'NAME' },
  Worker: { kind: 'person', key: 'PersonNumber', compare: [], table: 'PER_ALL_PEOPLE_F', column: 'PERSON_NUMBER' }
};
export const PROOF_OBJECTS = Object.keys(OBJECTS);
const sqlText = v => `'${String(v).replace(/'/g, "''")}'`;

/** The read-only SQL a consultant can run in BI Publisher for these records (source keys first: HDL's own key map). */
export function proofSql(object, keys, sourceIds = []) {
  const o = OBJECTS[object], out = [];
  if (sourceIds.length) out.push({ what: `${object}: source keys HDL created`, sql: `select object_name, source_system_owner, source_system_id, surrogate_id, creation_date\nfrom hrc_integration_key_map\nwhere source_system_id in (${sourceIds.slice(0, 900).map(sqlText).join(', ')})\norder by source_system_id` });
  if (o && keys.length) out.push({ what: `${object}: the records themselves`, sql: `select *\nfrom ${o.table}\nwhere ${o.column} in (${keys.slice(0, 900).map(sqlText).join(', ')})\norder by ${o.column}` });
  return out;
}

/**
 * records: [{ component, object, row, key, record }] as DataWiz sent them. lookup(kind, value|null, offset) as in instancecheck.
 * Returns { at, rows: [...], summary: { checked, found, not_found, matched, differs, not_checkable } }.
 */
export async function proveInOracle(records, lookup, { max = 500 } = {}) {
  const list = oracleLists(lookup), names = new Map();
  const nameOf = async (kind, idField, valueField, id) => {
    if (id == null || id === '') return '';
    const k = `${kind}|${idField}`;
    if (!names.has(k)) names.set(k, list(kind).then(l => (l.unavailable ? new Map() : new Map(l.items.filter(x => x[idField] != null).map(x => [String(x[idField]), x[valueField]])))));
    return (await names.get(k)).get(String(id)) ?? `id ${id}`;
  };
  const rows = [], todo = records.slice(0, max);
  const one = async r => {
    const o = OBJECTS[r.object], value = o ? String(r.record?.[o.key] ?? '').trim() : '';
    if (!o || !value) return { ...r, state: 'not_checkable', note: o ? `no ${o.key} to look up` : `${r.object} records are not read back by REST; use the SQL sheet` };
    const got = await lookup(o.kind, value, 0).catch(e => ({ unavailable: true, message: e.message }));
    if (got.unavailable) return { ...r, state: 'not_checkable', note: `Oracle did not answer: ${got.message ?? 'not available'}` };
    // A record held over several date ranges: the range that covers the date sent, else the latest.
    const sent = day(r.record?.EffectiveStartDate), hits = (got.items || []).filter(x => up(x[o.key]) === up(value));
    if (!hits.length) return { ...r, state: 'not_found', note: `Oracle has no ${r.object} with ${o.key} ${value}` };
    const x = hits.find(h => day(h.EffectiveStartDate) <= sent && (!h.EffectiveEndDate || sent <= day(h.EffectiveEndDate))) ?? hits.at(-1);
    const checks = [];
    for (const [sentF, oraF, kind, idF, valF] of o.compare) {
      const s = String(r.record?.[sentF] ?? '').trim(); if (!s) continue;
      const v = kind ? await nameOf(kind, idF, valF, x[oraF]) : String(x[oraF] ?? '');
      const same = sentF === 'EffectiveStartDate' ? day(s) === day(v) : up(s) === up(v);
      checks.push({ field: sentF, sent: s, oracle: sentF === 'EffectiveStartDate' ? day(v) : v, same });
    }
    const differs = checks.filter(c => !c.same);
    return { ...r, state: differs.length ? 'differs' : 'matched', oracle_id: o.id ? x[o.id] ?? '' : '', from: day(x.EffectiveStartDate), to: day(x.EffectiveEndDate) >= '4712' ? '' : day(x.EffectiveEndDate),
      status: x.ActiveStatus ?? '', checks, note: differs.length ? differs.map(c => `${c.field}: sent ${c.sent}, Oracle has ${c.oracle || '(blank)'}`).join('; ') : 'Every value checked matches what was sent' };
  };
  for (let i = 0; i < todo.length; i += 5) rows.push(...await Promise.all(todo.slice(i, i + 5).map(one)));
  const n = s => rows.filter(r => r.state === s).length;
  return { at: new Date().toISOString(), rows, more: Math.max(0, records.length - todo.length),
    summary: { checked: rows.length, found: n('matched') + n('differs'), matched: n('matched'), differs: n('differs'), not_found: n('not_found'), not_checkable: n('not_checkable') } };
}
