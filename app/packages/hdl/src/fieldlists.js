// Which list of values stands behind an ordinary field (D-116). The names come from Oracle's own description of its HCM
// REST resources (…/workers/describe, read 2026-12-24); the values are always read from the client's own instance.
// lookup:TYPE = the codes of that lookup; anything else = one of the lists below.
export const REF_LISTS = {
  country: { name: 'Countries', code: 'TerritoryCode', label: 'CountryName' }, legal_employer: { name: 'Legal Employers', code: 'Name' }, business_unit: { name: 'Business Units', code: 'Name' },
  department: { name: 'Departments', code: 'Name' }, job: { name: 'Jobs', code: 'JobCode', label: 'Name' }, grade: { name: 'Grades', code: 'GradeCode', label: 'GradeName' },
  location: { name: 'Locations', code: 'LocationCode', label: 'LocationName' }, position: { name: 'Positions', code: 'PositionCode', label: 'Name' }, person_type: { name: 'Person Types', code: 'UserPersonType', label: 'SystemPersonType' },
  assignment_status: { name: 'Assignment Statuses', code: 'AssignmentStatusCode', label: 'UserStatus' }, action: { name: 'Actions', code: 'ActionCode', label: 'ActionName' }, action_reason: { name: 'Action Reasons', code: 'ActionReasonCode', label: 'ActionReason' }
};
// Oracle says these three disability fields take lookup codes without naming the type; the types are matched by name and
// content on the instance, so the approver's review matters most here. '?' = Oracle has a list but does not say which.
const L = t => `lookup:${t}`, YN = L('YES_NO');
const FIELDS = {
  Worker: { CorrespondenceLanguage: L('PER_CORRESP_LANG'), BloodType: L('BLOOD_TYPE'), CountryOfBirth: 'country' },
  PersonName: { LegislationCode: 'country', Title: L('TITLE') },
  PersonLegislativeData: { LegislationCode: 'country', Sex: L('SEX'), MaritalStatus: L('MAR_STATUS'), HighestEducationLevel: L('PER_HIGHEST_EDUCATION_LEVEL') },
  PersonNationalIdentifier: { LegislationCode: 'country', NationalIdentifierType: L('PER_NATIONAL_IDENTIFIER_TYPE'), PrimaryFlag: YN },
  PersonEmail: { EmailType: L('EMAIL_TYPE'), PrimaryFlag: YN }, PersonPhone: { LegislationCode: 'country', PhoneType: L('PHONE_TYPE'), PrimaryFlag: YN },
  PersonAddress: { Country: 'country', AddressType: L('ADDRESS_TYPE'), PrimaryFlag: YN }, PersonCitizenship: { LegislationCode: 'country', CitizenshipStatus: L('PER_CITIZENSHIP_STATUS') },
  PersonEthnicity: { LegislationCode: 'country', Ethnicity: L('PER_ETHNICITY'), PrimaryFlag: YN }, PersonPassport: { LegislationCode: 'country', IssuingCountry: 'country', PassportType: L('PER_PASSPORT_TYPE') },
  PersonVisa: { LegislationCode: 'country', IssuingCountry: 'country', VisaPermitType: L('PER_VISA_PERMIT_TYPE'), VisaPermitStatus: L('PER_VISA_PERMIT_STATUS'), CurrentVisaPermit: YN, VisaPermitCategory: '?' },
  PersonDriversLicence: { LegislationCode: 'country', IssuingCountry: 'country', LicenseType: L('PER_DRIVERS_LICENSE_TYPE') }, PersonDisability: { LegislationCode: 'country', Category: L('DISABILITY_CATEGORY'), Status: L('DISABILITY_STATUS'), Reason: L('DISABILITY_REASON') },
  WorkRelationship: { LegalEmployerName: 'legal_employer', WorkerType: L('PER_PERIOD_TYPE'), PrimaryFlag: YN },
  Assignment: { ActionCode: 'action', ReasonCode: 'action_reason', BusinessUnitShortCode: 'business_unit', AssignmentStatusTypeCode: 'assignment_status', PersonTypeCode: 'person_type', PositionCode: 'position', JobCode: 'job', GradeCode: 'grade',
    DepartmentName: 'department', LocationCode: 'location', AssignmentCategory: L('EMP_CAT'), WorkerCategory: L('EMPLOYEE_CATG'), PermanentTemporary: L('REGULAR_TEMPORARY'), FullPartTime: L('PART_FULL_TIME'), HourlySalariedCode: L('HOURLY_SALARIED_CODE'), Frequency: L('FREQUENCY'), PrimaryAssignmentFlag: YN, ProbationPeriodUnit: L('QUALIFYING_UNITS') },
  Contract: { ContractType: L('CONTRACT_TYPE'), DurationUnits: L('QUALIFYING_UNITS'), ExtensionPeriodUnits: L('QUALIFYING_UNITS') },
  AssignmentSupervisor: { ManagerType: L('PER_SUPERVISOR_TYPE'), PrimaryFlag: YN }, AssignmentWorkMeasure: { Unit: L('BUDGET_MEASUREMENT_TYPE') }
};
/** The list behind one field: { source, name, ref } or null. ref is set for a list that is not a lookup. */
export function listOf(component, field) {
  const s = FIELDS[component]?.[field]; if (!s) return null;
  if (s === '?') return { name: null, ref: null, unnamed: true };
  return s.startsWith('lookup:') ? { name: s.slice(7), ref: null } : { name: REF_LISTS[s].name, ref: s };
}
export const refByName = name => Object.entries(REF_LISTS).find(([, r]) => r.name.toUpperCase() === String(name).toUpperCase())?.[0] ?? null;

/**
 * The lookup a query-based value set reads, from the definition Oracle gives for it. Only a plain query on one lookup type
 * is accepted (optionally: switched-on codes, one country's tag); anything else returns null and stays unread.
 */
export function lookupBehind(t) {
  if (!t || !/^\s*(FND|HCM|HR|FND_COMMON)_?LOOKUP(S|_VALUES(_VL)?)(\s+[A-Z]\w*)?\s*$/i.test(t.from ?? '')) return null;
  const one = c => String(c ?? '').trim().replace(/^[A-Za-z]\w*\./, '').toUpperCase(), id = one(t.id), value = one(t.value);
  if (id ? id !== 'LOOKUP_CODE' : value !== 'LOOKUP_CODE') return null;
  let type = null, tag = null;
  for (const c of String(t.where ?? '').trim().split(/\s+and\s+/i).map(x => x.trim().replace(/^[A-Za-z]\w*\./, ''))) {
    let m;
    if ((m = /^lookup_type\s*(?:=|like)\s*'([^'%]+)'$/i.exec(c)) && !type) type = m[1];
    else if ((m = /^tag\s+like\s+'%\+([A-Z]{2})%'$/i.exec(c)) && !tag) tag = m[1].toUpperCase();
    else if (!/^enabled_flag\s*=\s*'Y'$/i.test(c)) return null;
  }
  return type ? { type: type.trim(), tag } : null;
}
/** The countries of a lookup code's tag: "+DE, +FR" → [DE, FR]; an exclusion ("-US") is left as text. */
export const tagCountries = tag => { const l = String(tag ?? '').split(',').map(x => x.trim()).filter(Boolean); return l.length && l.every(x => /^\+[A-Z]{2}$/.test(x)) ? l.map(x => x.slice(1)) : []; };
