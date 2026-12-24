// Oracle Learning loads (D-103): the ready-made Learning templates, the two-load order Oracle asks for, and the file rules
// from Oracle's "Guidelines for Loading a Course to Oracle Learning Using CourseV3".
// Load 1 carries CourseV3 and OfferingV3. Only after it loads does load 2 carry the sections and activities, which must
// repeat their parent OfferingV3 records. Learner history (LearningRecord) goes in its own migration once the courses exist.

/** Components that Oracle wants in the second CourseV3 load, after courses and offerings are in. */
export const LEARNING_LOAD2 = new Set(['OfferingActivitySectionV3', 'SelfPacedActivityV3', 'InstructorLedActivityV3', 'EvaluationActivityV3',
  'AdhocResourceV3', 'ClassroomReservationV3', 'InstructorReservationV3']);
/** True when a migration of this root object is loaded in two steps. */
export const isTwoLoad = rootObject => rootObject === 'CourseV3';

// The ready-made templates. Field names are Oracle's (from the library); keys tie each part to its parent by Oracle's
// user keys, so no SourceSystemId is needed: Course → Offering by CourseNumber, Offering → Section by OfferingNumber,
// Section → Activity by OfferingSectionNumber.
export const LEARNING_PACK = [
  { name: 'Learning courses', file: 'CourseV3.dat', parts: [
    { object: 'CourseV3', label: 'Course', parent: null, keys: ['CourseNumber'], required: ['CourseNumber', 'Title', 'EffectiveStartDate', 'OwnedByPersonNumber'],
      fields: ['CourseNumber', 'EffectiveStartDate', 'Title', 'ShortDescription', 'Syllabus', 'PublishStartDate', 'PublishEndDate', 'MinimumExpectedEffort', 'MaximumExpectedEffort',
        'CurrencyCode', 'MinimumPrice', 'MaximumPrice', 'OwnedByPersonNumber'] },
    { object: 'OfferingV3', label: 'Offering', parent: 'CourseV3', keys: ['OfferingNumber'], required: ['OfferingNumber', 'CourseNumber', 'Title', 'EffectiveStartDate', 'OfferingType'],
      fields: ['OfferingNumber', 'CourseNumber', 'EffectiveStartDate', 'Title', 'Description', 'OfferingType', 'LanguageCode', 'OwnedByPersonNumber', 'CoordinatorNumber', 'FacilitatorType',
        'PrimaryInstructorNumber', 'TrainingSupplierNumber', 'PrimaryLocationNumber', 'PublishStartDate', 'PublishEndDate', 'OfferingStartDate', 'OfferingEndDate',
        'EnableCapacity', 'MinimumCapacity', 'MaximumCapacity', 'EnableWaitlist'] },
    { object: 'OfferingActivitySectionV3', label: 'Section', parent: 'OfferingV3', keys: ['OfferingSectionNumber'], required: ['OfferingSectionNumber', 'OfferingNumber', 'Title', 'EffectiveStartDate'],
      fields: ['OfferingSectionNumber', 'OfferingNumber', 'EffectiveStartDate', 'Title', 'Description', 'SectionPosition', 'CompletionRuleType', 'NumberOfActivitiesToComplete'] },
    { object: 'SelfPacedActivityV3', label: 'Self-paced activity', parent: 'OfferingActivitySectionV3', keys: ['ActivityNumber'], required: ['ActivityNumber', 'OfferingSectionNumber', 'Title', 'EffectiveStartDate'],
      fields: ['ActivityNumber', 'OfferingSectionNumber', 'EffectiveStartDate', 'Title', 'Description', 'ActivityPosition', 'ExpectedEffort', 'ContentNumber', 'CompletionRuleType', 'SelfCompleteFlag'] },
    { object: 'InstructorLedActivityV3', label: 'Instructor-led activity', parent: 'OfferingActivitySectionV3', keys: ['ActivityNumber'], required: ['ActivityNumber', 'OfferingSectionNumber', 'Title', 'EffectiveStartDate'],
      fields: ['ActivityNumber', 'OfferingSectionNumber', 'EffectiveStartDate', 'Title', 'Description', 'ActivityPosition', 'ExpectedEffort', 'ActivityDate', 'ActivityStartTime', 'ActivityEndTime',
        'TimeZone', 'VirtualClassroomUrl', 'ClassroomResourceNumber', 'CompletionRuleType', 'SelfCompleteFlag'] }
  ] },
  { name: 'Learning records', file: 'LearningRecord.dat', parts: [
    { object: 'LearningRecord', label: 'Learning record', parent: null, keys: [], required: ['LearnerNumber', 'LearningItemType', 'LearningItemNumber', 'LearningRecordStatus', 'LearningRecordEffectiveStartDate'],
      fields: ['LearnerNumber', 'LearningItemType', 'LearningItemNumber', 'LearningRecordNumber', 'AssignmentNumber', 'LearningRecordEffectiveStartDate', 'LearningRecordStatus', 'AssignmentType',
        'AssignmentSubType', 'AssignedByPersonNumber', 'LearningRecordStartDate', 'LearningRecordDueDate', 'LearningRecordCompletionDate', 'LearningRecordValidFromDate', 'LearningRecordExpiryDate',
        'LearningRecordReasonCode', 'LearningRecordComments', 'LearningRecordTotalActualEffort', 'LearningRecordTotalActualEffortUOM'] }
  ] }
];

const s = v => String(v ?? '').trim();
const ymd = v => { const m = /^(\d{4})[/-](\d{1,2})[/-](\d{1,2})/.exec(s(v)); return m ? Date.UTC(+m[1], +m[2] - 1, +m[3]) : null; };
const num = v => (s(v) === '' || !Number.isFinite(+s(v)) ? null : +s(v));
const before = (rec, a, b, add, msg) => { const x = ymd(rec[a]), y = ymd(rec[b]); if (x != null && y != null && x > y) add(rec, b, 'order', msg, `${s(rec[a])} then ${s(rec[b])}`); };
const less = (rec, a, b, add, msg) => { const x = num(rec[a]), y = num(rec[b]); if (x != null && y != null && x > y) add(rec, b, 'order', msg, `${s(rec[a])} and ${s(rec[b])}`); };
const yn = (rec, f, add) => { if (s(rec[f]) && !/^[YN]$/i.test(s(rec[f]))) add(rec, f, 'value', `${f} is Y or N`); };

/**
 * Oracle's own rules for Learning objects, checked before anything is sent.
 * add(rec, field, check, message, value?) records an error on that row.
 */
export function learningChecks(objectName, records, add) {
  for (const rec of records) {
    if (objectName === 'CourseV3') {
      before(rec, 'PublishStartDate', 'PublishEndDate', add, 'PublishEndDate is before PublishStartDate; Oracle needs the publish start first');
      if (num(rec.MinimumExpectedEffort) != null && num(rec.MinimumExpectedEffort) < 0) add(rec, 'MinimumExpectedEffort', 'value', 'MinimumExpectedEffort cannot be below 0');
      less(rec, 'MinimumExpectedEffort', 'MaximumExpectedEffort', add, 'MinimumExpectedEffort is more than MaximumExpectedEffort');
      less(rec, 'MinimumPrice', 'MaximumPrice', add, 'MinimumPrice is more than MaximumPrice');
    } else if (objectName === 'OfferingV3') {
      // Oracle adds "_SEC" to make the default section number, which may be at most 30 characters.
      if (s(rec.OfferingNumber).length > 26) add(rec, 'OfferingNumber', 'length', `OfferingNumber is ${s(rec.OfferingNumber).length} characters; keep it to 26 or fewer (Oracle adds "_SEC" for the default section, and section numbers stop at 30)`);
      yn(rec, 'EnableCapacity', add); yn(rec, 'EnableWaitlist', add);
      if (/^Y$/i.test(s(rec.EnableCapacity)) && num(rec.MaximumCapacity) == null) add(rec, 'MaximumCapacity', 'mandatory', 'MaximumCapacity is needed when EnableCapacity is Y');
      less(rec, 'MinimumCapacity', 'MaximumCapacity', add, 'MinimumCapacity is more than MaximumCapacity');
      before(rec, 'PublishStartDate', 'PublishEndDate', add, 'PublishEndDate is before PublishStartDate');
      before(rec, 'OfferingStartDate', 'OfferingEndDate', add, 'OfferingEndDate is before OfferingStartDate');
      const ft = s(rec.FacilitatorType).toUpperCase();
      if (ft === 'ORA_INSTRUCTOR' && !s(rec.PrimaryInstructorNumber) && !s(rec.PrimaryInstructorId)) add(rec, 'PrimaryInstructorNumber', 'mandatory', 'FacilitatorType ORA_INSTRUCTOR needs the primary instructor (PrimaryInstructorNumber)');
      if (ft === 'ORA_TRNG_VENDOR' && !s(rec.TrainingSupplierNumber) && !s(rec.TrainingSupplierId)) add(rec, 'TrainingSupplierNumber', 'mandatory', 'FacilitatorType ORA_TRNG_VENDOR needs the training supplier (TrainingSupplierNumber)');
    } else if (objectName === 'InstructorLedActivityV3') {
      const t = v => { const m = /^(\d{1,2}):(\d{2})/.exec(s(v)); return m ? +m[1] * 60 + +m[2] : null; }, a = t(rec.ActivityStartTime), b = t(rec.ActivityEndTime);
      if (a != null && b != null && a > b) add(rec, 'ActivityEndTime', 'order', 'ActivityEndTime is before ActivityStartTime');
    } else if (objectName === SELF_PACED.object) {
      selfPacedChecks(rec, add);
    } else if (objectName === 'LearningRecord') {
      before(rec, 'LearningRecordStartDate', 'LearningRecordCompletionDate', add, 'LearningRecordCompletionDate is before LearningRecordStartDate');
      before(rec, 'LearningRecordValidFromDate', 'LearningRecordExpiryDate', add, 'LearningRecordExpiryDate is before LearningRecordValidFromDate');
    }
  }
}

// ---------------------------------------------------------------- Redwood self-paced learning (D-104)
// Oracle's new catalog items are created through REST (learningSelfPacedItems), one call per item, not through HDL.
// DataWiz keeps the same steps: the client's rows are checked, then written as the exact REST requests into the zip a
// person approves, and the Oracle component sends them. Attribute names are from Oracle's REST API for Fusion Cloud HCM
// ("Create a self-paced learning item", "Create a learning item audience"); codes are from Oracle's Learning Catalog
// Management API reference.
const f = (field_name, column_name, description, o = {}) => ({ field_name, column_name, description, length: o.length ?? null, required: !!o.required, key: !!o.key,
  data_type: o.type ?? 'text', ...(o.type === 'date' ? { date_format: 'YYYY/MM/DD' } : {}) });
export const SELF_PACED = {
  name: 'Self-paced learning items', object: 'LearningSelfPacedItem', file: 'LearningSelfPacedItem.dat', json: 'learningSelfPacedItems.json', resource: 'learningSelfPacedItems',
  fields: [
    f('LearningItemNumber', 'Learning Item Number', 'Your number for the item; Oracle shows it and DataWiz uses it to find the item again (learningItemNumber).', { required: true, key: true, length: 30 }),
    f('Title', 'Title', 'Title learners see (learningItemTitle).', { required: true, length: 255 }),
    f('LearningItemType', 'Learning Item Type', 'Oracle code of the kind of item; Oracle\'s own self-paced items use ORA_ONLINE_COURSE (learningItemType).', { required: true, length: 30 }),
    f('Visibility', 'Visibility', 'Who can find it in the catalog: PUBLIC, or PRIVATE to show it only to its audience (learningItemVisibility).', { required: true, length: 32 }),
    f('Description', 'Description', 'Plain-text description (learningItemDescription).', { length: 4000 }),
    f('ShortDescription', 'Short Description', 'One-line summary (learningItemShortDescription).'),
    f('Objective', 'Learning Objective', 'What the learner gains (learningItemObjective).', { length: 500 }),
    f('PublishStartDate', 'Publish Start Date', 'When it appears in the catalog (learningItemPublishStartDate).', { type: 'date' }),
    f('PublishEndDate', 'Publish End Date', 'When it leaves the catalog (learningItemPublishEndDate).', { type: 'date' }),
    f('ExpectedEffortHours', 'Expected Effort Hours', 'Hours a learner needs; sent to Oracle in seconds (learningItemExpectedEffortInSeconds).', { type: 'number' }),
    f('AuthorPersonNumber', 'Author Person Number', 'Author who is a person in Oracle (learningItemAuthorPersonNumber).', { length: 30 }),
    f('AuthorName', 'Author Name', 'Author given as text, when not a person in Oracle (learningItemAuthorDisplayName).', { length: 2000 }),
    f('InstructorPersonNumber', 'Instructor Person Number', 'Instructor who is a person in Oracle (learningItemInstructorPersonNumber).', { length: 30 }),
    f('InstructorName', 'Instructor Name', 'Instructor given as text (learningItemInstructorDisplayName).', { length: 2000 }),
    f('CoordinatorPersonNumber', 'Coordinator Person Number', 'Coordinator; must be a person in Oracle (learningItemCoordPersonNumber).', { length: 30 }),
    f('Publisher', 'Publisher', 'ORA_LEARNING_DEPT or ORA_SELF_SERVICE (learningItemPublisher).', { length: 32 }),
    f('BusinessDriver', 'Business Driver', 'ORA_COMPLIANCE or ORA_SELF_DEVELOPEMENT (Oracle spells it so) (learningItemBusinessDriver).', { length: 32 }),
    f('LearningLevel', 'Learning Level', 'ORA_BEGINNER, ORA_MODERATE or ORA_ADVANCED (learningItemLearningLevel).', { length: 32 }),
    f('ContentType', 'Content Type', 'Oracle code of the content; leave empty for a web link (DataWiz sends ORA_WEBLINK) (content type).', { length: 30 }),
    f('ContentURL', 'Content URL', 'Web address the item opens (content sourceLaunchURL).', { length: 2000 }),
    f('CompletionRule', 'Completion Rule', 'ORA_CONTENT_CONFIRMATION, ORA_CONTENT_LRNR_CONFIRMATION, ORA_LRNR_CONFIRMATION or ORA_ADMIN_CONFIRMATION (content completionRule).', { length: 32 }),
    f('QuestionnaireCode', 'Questionnaire Code', 'For an assessment: the questionnaire it uses (content questionnaireCode).', { length: 255 }),
    f('PassingScore', 'Passing Score', 'For an assessment: 0 to 100 (content passingScore).', { type: 'number' }),
    f('TimeLimitMinutes', 'Time Limit Minutes', 'For an assessment; sent in seconds (content timeLimitInSeconds).', { type: 'number' }),
    f('AudienceUserGroupId', 'Audience User Group ID', 'Oracle id of a user group who may see the item (the userGroupId in the user group\'s address in Oracle).', { length: 20 }),
    f('AudiencePersonNumber', 'Audience Person Number', 'One person who may see the item.', { length: 30 })
  ]
};
export const isRestObject = o => o === SELF_PACED.object;
const CODES = {
  Publisher: ['ORA_LEARNING_DEPT', 'ORA_SELF_SERVICE'], BusinessDriver: ['ORA_COMPLIANCE', 'ORA_SELF_DEVELOPEMENT'], LearningLevel: ['ORA_BEGINNER', 'ORA_MODERATE', 'ORA_ADVANCED'],
  CompletionRule: ['ORA_CONTENT_CONFIRMATION', 'ORA_CONTENT_LRNR_CONFIRMATION', 'ORA_LRNR_CONFIRMATION', 'ORA_ADMIN_CONFIRMATION']
};
function selfPacedChecks(rec, add) {
  for (const [field, codes] of Object.entries(CODES)) if (s(rec[field]) && !codes.includes(s(rec[field]).toUpperCase())) add(rec, field, 'value', `${field} is one of ${codes.join(', ')}`);
  if (s(rec.Visibility) && !/^(PUBLIC|PRIVATE)$/i.test(s(rec.Visibility))) add(rec, 'Visibility', 'value', 'Visibility is PUBLIC or PRIVATE');
  if (s(rec.LearningItemType) && !/^ORA_[A-Z0-9_]+$/i.test(s(rec.LearningItemType))) add(rec, 'LearningItemType', 'value', 'LearningItemType is an Oracle code such as ORA_VIDEO, ORA_DOCUMENT or ORA_ASSESSMENT');
  before(rec, 'PublishStartDate', 'PublishEndDate', add, 'PublishEndDate is before PublishStartDate');
  for (const n of ['ExpectedEffortHours', 'TimeLimitMinutes']) if (num(rec[n]) != null && num(rec[n]) < 0) add(rec, n, 'value', `${n} cannot be negative`);
  if (num(rec.PassingScore) != null && (num(rec.PassingScore) < 0 || num(rec.PassingScore) > 100)) add(rec, 'PassingScore', 'value', 'PassingScore is between 0 and 100');
  if (s(rec.AuthorPersonNumber) && s(rec.AuthorName)) add(rec, 'AuthorName', 'value', 'give the author as a person number or as a name, not both');
  if (s(rec.InstructorPersonNumber) && s(rec.InstructorName)) add(rec, 'InstructorName', 'value', 'give the instructor as a person number or as a name, not both');
  if (s(rec.AudienceUserGroupId) && !/^\d{1,20}$/.test(s(rec.AudienceUserGroupId))) add(rec, 'AudienceUserGroupId', 'value', 'AudienceUserGroupId is the number in the user group\'s address in Oracle (userGroupId=...)');
  if (s(rec.AudienceUserGroupId) && s(rec.AudiencePersonNumber)) add(rec, 'AudiencePersonNumber', 'value', 'give one audience per row: a user group or a person');
  if (/^ORA_ASSESSMENT$/i.test(s(rec.LearningItemType)) && !s(rec.QuestionnaireCode)) add(rec, 'QuestionnaireCode', 'mandatory', 'an assessment needs its QuestionnaireCode');
  if (/^PRIVATE$/i.test(s(rec.Visibility)) && !s(rec.AudienceUserGroupId) && !s(rec.AudiencePersonNumber)) add(rec, 'AudienceUserGroupId', 'mandatory', 'a PRIVATE item needs an audience (a user group or a person), or nobody can see it');
}
// Oracle returns and takes these as date-times (2026-12-19T00:00:00+00:00 on a TEST pod).
const iso = v => { const m = /^(\d{4})[/-](\d{1,2})[/-](\d{1,2})/.exec(s(v)); return m ? `${m[1]}-${m[2].padStart(2, '0')}-${m[3].padStart(2, '0')}T00:00:00+00:00` : undefined; };
const put = (o, k, v) => { if (v !== undefined && v !== null && v !== '') o[k] = v; };
/** The REST requests for checked records: one item per record, its content and its audience, exactly as they will be sent. */
/**
 * providers: { [content type]: { storageProviderNumber, deliveryProviderNumber, status, displayMode } } as the pod's own items carry them
 * (looked up read-only when the file is generated); a web link with no content type is sent as ORA_WEBLINK.
 */
export function selfPacedRequests(records, providers = {}) {
  const items = records.map(r => {
    const body = {}, up = v => (s(v) ? s(v).toUpperCase() : undefined);
    put(body, 'learningItemNumber', s(r.LearningItemNumber)); put(body, 'learningItemTitle', s(r.Title)); put(body, 'learningItemType', up(r.LearningItemType));
    put(body, 'learningItemVisibility', up(r.Visibility)); put(body, 'learningItemDescription', s(r.Description)); put(body, 'learningItemShortDescription', s(r.ShortDescription));
    put(body, 'learningItemObjective', s(r.Objective)); put(body, 'learningItemPublishStartDate', iso(r.PublishStartDate)); put(body, 'learningItemPublishEndDate', iso(r.PublishEndDate));
    if (num(r.ExpectedEffortHours) != null) body.learningItemExpectedEffortInSeconds = Math.round(num(r.ExpectedEffortHours) * 3600);
    if (s(r.AuthorPersonNumber)) Object.assign(body, { learningItemAuthorType: 'ORA_PERSON', learningItemAuthorPersonNumber: s(r.AuthorPersonNumber) });
    else if (s(r.AuthorName)) Object.assign(body, { learningItemAuthorType: 'ORA_ADHOC', learningItemAuthorDisplayName: s(r.AuthorName) });
    if (s(r.InstructorPersonNumber)) Object.assign(body, { learningItemInstructorType: 'ORA_PERSON', learningItemInstructorPersonNumber: s(r.InstructorPersonNumber) });
    else if (s(r.InstructorName)) Object.assign(body, { learningItemInstructorType: 'ORA_ADHOC', learningItemInstructorDisplayName: s(r.InstructorName) });
    put(body, 'learningItemCoordPersonNumber', s(r.CoordinatorPersonNumber)); put(body, 'learningItemPublisher', up(r.Publisher));
    put(body, 'learningItemBusinessDriver', up(r.BusinessDriver)); put(body, 'learningItemLearningLevel', up(r.LearningLevel));
    const c = {};
    const ctype = up(r.ContentType) ?? (s(r.ContentURL) ? 'ORA_WEBLINK' : undefined), pv = (ctype && providers[ctype]) || {};
    put(c, 'type', ctype); put(c, 'status', pv.status ?? (ctype ? 'ORA_ACTIVE' : undefined)); put(c, 'storageProviderNumber', pv.storageProviderNumber); put(c, 'deliveryProviderNumber', pv.deliveryProviderNumber);
    put(c, 'displayMode', pv.displayMode); put(c, 'sourceLaunchURL', s(r.ContentURL)); put(c, 'completionRule', up(r.CompletionRule)); put(c, 'questionnaireCode', s(r.QuestionnaireCode));
    if (num(r.PassingScore) != null) c.passingScore = num(r.PassingScore);
    if (num(r.TimeLimitMinutes) != null) c.timeLimitInSeconds = Math.round(num(r.TimeLimitMinutes) * 60);
    if (Object.keys(c).length) body.content = [c];
    const audience = s(r.AudienceUserGroupId) ? { sourceType: 'ORA_LEARNING_ORGANIZATION', sourceTypeId: s(r.AudienceUserGroupId) }
      : s(r.AudiencePersonNumber) ? { sourceType: 'ORA_PERSON', person_number: s(r.AudiencePersonNumber) } : null;
    return { key: s(r.LearningItemNumber), row: r.__row ?? null, body, ...(audience ? { audience } : {}) };
  });
  return { resource: SELF_PACED.resource, api: 'Oracle Learning Catalog Management REST (REST-Framework-Version 9)', items,
    after_load: ['Process Learning Catalog Items (makes uploaded content playable)', 'ESS job to run Bulk ingest to OSCS, program OLC-REST (shows the new items in the catalog)'] };
}
