// Read-only reference lookups on the tenant's pod (D-051): the values Oracle accepts for codes such as locations, jobs,
// grades, departments, positions, business units, legal employers and reference data sets. Used to resolve load errors.
// Only these resources and fields are read; reference data holds no personal values. Resource names follow Oracle's
// HCM REST catalogue; a pod that lacks one answers 404, which is reported as "not available on this pod".

export const REFERENCE = {
  location: { path: '/hcmRestApi/resources/11.13.18.05/locationsV2', key: 'LocationCode', fields: ['LocationCode', 'LocationName', 'LocationId', 'SetId', 'SetCode', 'SetName', 'ActiveStatus', 'EffectiveStartDate', 'EffectiveEndDate'] },
  job: { path: '/hcmRestApi/resources/11.13.18.05/jobs', key: 'JobCode', fields: ['JobCode', 'Name', 'JobId', 'SetId', 'SetCode', 'SetName', 'ActiveStatus', 'EffectiveStartDate', 'EffectiveEndDate'] },
  grade: { path: '/hcmRestApi/resources/11.13.18.05/grades', key: 'GradeCode', fields: ['GradeId', 'GradeCode', 'GradeName', 'SetId', 'SetCode', 'SetName', 'ActiveStatus', 'EffectiveStartDate', 'EffectiveEndDate'] },
  department: { path: '/hcmRestApi/resources/11.13.18.05/departmentsLov', key: 'Name', fields: ['Name', 'OrganizationId', 'Status', 'SetId', 'SetCode', 'SetName', 'ActiveStatus', 'EffectiveStartDate', 'EffectiveEndDate'] },
  position: { path: '/hcmRestApi/resources/11.13.18.05/positions', key: 'PositionCode', fields: ['PositionCode', 'PositionId', 'Name', 'BusinessUnitName', 'BusinessUnitId', 'DepartmentName', 'DepartmentId', 'JobCode', 'JobId', 'LocationCode', 'LocationId', 'ActiveStatus', 'EffectiveStartDate', 'EffectiveEndDate'] },
  // The department itself (not the list of values): its own dates, status and set, read only (D-107).
  department_org: { path: '/hcmRestApi/resources/11.13.18.05/departments', key: 'Name', fields: ['Name', 'OrganizationId', 'Title', 'ActiveStatus', 'SetId', 'SetCode', 'SetName', 'LocationId', 'EffectiveStartDate', 'EffectiveEndDate'] },
  business_unit: { path: '/hcmRestApi/resources/11.13.18.05/hcmBusinessUnitsLOV', key: 'Name', fields: ['Name', 'BusinessUnitId', 'EffectiveStartDate', 'EffectiveEndDate', 'ActiveStatus'] },
  legal_employer: { path: '/hcmRestApi/resources/11.13.18.05/legalEmployersLov', key: 'Name', fields: ['Name', 'OrganizationId', 'PayrollStatutoryUnitId', 'LegislationCode', 'EffectiveStartDate', 'EffectiveEndDate'] },
  // Legal employers whose payroll set-up is there (payroll statutory units): the others cannot take workers (D-120).
  payroll_unit: { path: '/hcmRestApi/resources/11.13.18.05/payrollStatutoryUnitsLOV', key: 'PayrollStatutoryUnitName', fields: ['OrganizationId', 'PayrollStatutoryUnitName', 'LegislationCode'] },
  // People, for Learning loads (learners, owners, coordinators): Oracle's Public Workers resource, read only.
  person: { path: '/hcmRestApi/resources/11.13.18.05/publicWorkers', key: 'PersonNumber', fields: ['PersonNumber', 'DisplayName'] },
  set: { path: '/fscmRestApi/resources/11.13.18.05/setIdSetsLOV', key: 'SetCode', fields: ['SetId', 'SetCode', 'SetName'] },
  // Codes of one list of values (EMP_CAT, PER_NATIONALITY…), looked up by its lookup type: the value given is the type.
  // Pods offer lookup lists under different resources: each is tried in turn (read only) until one answers.
  lookup: { path: '/fscmRestApi/resources/11.13.18.05/commonLookupsLOV', alt: ['/hcmRestApi/resources/11.13.18.05/commonLookupsLOV', '/fscmRestApi/resources/11.13.18.05/standardLookupsLOV', '/fscmRestApi/resources/11.13.18.05/setEnabledLookupsLOV'], key: 'LookupType', fields: ['LookupType', 'LookupCode', 'Meaning', 'Description', 'Tag', 'EnabledFlag', 'StartDateActive', 'EndDateActive'] },
  // The lists behind ordinary fields of a worker, for the client's workbook (names and codes of set-up data only).
  country: { path: '/hcmRestApi/resources/11.13.18.05/hcmCountriesLov', key: 'TerritoryCode', fields: ['TerritoryCode', 'CountryName'] },
  person_type: { path: '/hcmRestApi/resources/11.13.18.05/personTypesLOV', key: 'UserPersonType', fields: ['UserPersonType', 'SystemPersonType'] },
  assignment_status: { path: '/hcmRestApi/resources/11.13.18.05/assignmentStatusTypesLov', key: 'AssignmentStatusTypeCode', fields: ['AssignmentStatusTypeCode', 'AssignmentStatusCode', 'UserStatus'] },
  action: { path: '/hcmRestApi/resources/11.13.18.05/actionsLOV', key: 'ActionCode', fields: ['ActionCode', 'ActionName'] },
  action_reason: { path: '/hcmRestApi/resources/11.13.18.05/actionReasonsLOV', key: 'ActionReasonCode', fields: ['ActionReasonCode', 'ActionReason'] }
};
export const REFERENCE_KINDS = [...Object.keys(REFERENCE), 'employer_use'];
const SAFE = /^[^'\\\u0000-\u001f]{1,240}$/;

/** GET the resource, filtered on its key when value is given. Returns { kind, items: [{ ...allow-listed fields }], has_more }. */
export async function lookupReference(getJson, kind, value, limit = 25, set = null, offset = 0) {
  const r = REFERENCE[kind]; if (!r) throw new Error(`unknown reference ${kind}`);
  if (value != null && !SAFE.test(String(value))) throw new Error('that value cannot be looked up');
  if (set != null && (!r.fields.includes('SetCode') || !SAFE.test(String(set)))) throw new Error(`${kind} values cannot be listed by set`);
  const q = value != null ? `&q=${encodeURIComponent(`${r.key}='${value}'`)}` : set != null ? `&q=${encodeURIComponent(`SetCode='${set}'`)}` : '';
  const tail = `?onlyData=true&limit=${Math.min(Math.max(1, limit), 200)}${offset > 0 ? `&offset=${Math.floor(offset)}` : ''}${q}`;
  let j, last;
  for (const path of [r.path, ...(r.alt ?? [])]) {
    // A lookup type lives in one of Oracle's lookup lists: an empty answer means the next one is asked too.
    try { const got = await getJson(`${path}${tail}`); if (!j || got.items?.length) j = got; if (j.items?.length || value == null || kind !== 'lookup') break; } catch (e) { last = e; if (e.status !== 404 && !j) throw e; }
  }
  if (!j) throw last;
  const items = (j.items || []).map(it => Object.fromEntries(r.fields.filter(f => it[f] !== undefined).map(f => [f, it[f]])));
  // Field names only (never values) of what the pod returned, so a pod that names a field differently can be spotted.
  const fields_seen = [...new Set((j.items || []).flatMap(it => Object.keys(it)))].filter(f => !/^links$/i.test(f)).slice(0, 60);
  return { kind, key: r.key, items, has_more: !!j.hasMore, fields_seen };
}

/**
 * How a legal employer employs its people (D-123): counts over the first 200 people there, so a file can be checked against
 * the employer's contract and assignment set-up, which no list shows. Only counts leave this function, never a person.
 */
export async function employerUse(readRecords, name) {
  if (!SAFE.test(String(name ?? ''))) throw new Error('that value cannot be looked up');
  const list = x => (Array.isArray(x) ? x : x?.items ?? []), limit = 200;
  const j = await readRecords(`/hcmRestApi/resources/11.13.18.05/workers?onlyData=true&limit=${limit}&q=${encodeURIComponent(`workRelationships.LegalEmployerName = '${name}'`)}&fields=workRelationships:LegalEmployerName;workRelationships.assignments:ContractNumber,AssignmentStatusType`);
  const out = { Name: String(name), People: 0, WithContract: 0, WithSeveral: 0, More: !!j.hasMore };
  for (const p of list(j)) for (const w of list(p.workRelationships)) {
    if (String(w.LegalEmployerName).toUpperCase() !== String(name).toUpperCase()) continue;
    const live = list(w.assignments).filter(a => /^ACTIVE/i.test(a.AssignmentStatusType ?? '')); if (!live.length) continue;
    out.People++; if (live.some(a => a.ContractNumber)) out.WithContract++; if (live.length > 1) out.WithSeveral++;
  }
  return { kind: 'employer_use', key: 'Name', items: [out], has_more: false, fields_seen: [] };
}
