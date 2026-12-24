// Reading records back for the field-level reconciliation (D-112). Read only, and only these resources, found by the
// record's own key, as they stand on the date DataWiz sent. The values go to the reconciliation (kept encrypted) and are
// never logged. What the resource does not show is not made up: the reconciliation reports it as "Unable to Verify".
export const READBACK = {
  Grade: { path: 'grades', key: 'GradeCode', expand: ['steps', 'GradeCustomerFlex'] },
  Job: { path: 'jobs', key: 'JobCode', expand: ['validGrades', 'JobCustomerFlex'] },
  Position: { path: 'positions', key: 'PositionCode', expand: ['validGrades', 'PositionCustomerFlex'] },
  Location: { path: 'locationsV2', key: 'LocationCode', expand: ['addresses', 'locationsDFF'] },
  Organization: { path: 'departments', key: 'Name', expand: ['departmentsDFF'] },
  Worker: { path: 'workers', key: 'PersonNumber', expand: ['names', 'emails', 'phones', 'addresses', 'legislativeInfo', 'workersDFF', 'workRelationships.assignments.assignmentsDFF'] }
};
const SAFE = /^[^'\\\u0000-\u001f]{1,240}$/, BASE = '/hcmRestApi/resources/11.13.18.05';
const kids = v => (Array.isArray(v) ? v : Array.isArray(v?.items) ? v.items : null);
/** A child collection is an array in some framework versions and { items } in others: always an array here. */
function flat(o) { const out = {}; for (const [k, v] of Object.entries(o)) { if (k === 'links') continue; const c = v && typeof v === 'object' ? kids(v) : null; out[k] = c ? c.map(flat) : v; } return out; }

/** Records of one business object by key on one date: { items, unreadable: [{ key, message }] }. A page of keys goes in one call. */
export async function readRecords(getJson, object, keys, date) {
  const r = READBACK[object]; if (!r) throw new Error(`${object} is not read back`);
  if (!/^\d{4}-\d\d-\d\d$/.test(date)) throw new Error('the date is YYYY-MM-DD');
  const unreadable = keys.filter(k => !SAFE.test(k)).map(key => ({ key, message: 'this key has characters that cannot be looked up' })), ok = keys.filter(k => SAFE.test(k)), items = [];
  const same = (x, k) => String(x[r.key] ?? '').trim().toUpperCase() === k.trim().toUpperCase();
  const ask = async list => {
    const got = [];
    for (let offset = 0; ; offset += 100) {
      const q = list.length > 1 ? `${r.key} in (${list.map(k => `'${k}'`).join(',')})` : `${r.key}='${list[0]}'`;
      const j = await getJson(`${BASE}/${r.path}?onlyData=true&limit=100&offset=${offset}&effectiveDate=${date}&expand=${encodeURIComponent(r.expand.join(','))}&q=${encodeURIComponent(q)}`);
      got.push(...(j.items ?? []).map(flat)); if (!j.hasMore || offset >= 2000) return got;
    }
  };
  // Seen on a real instance: a query for several keys can silently answer for the first only. So a key without a record in
  // the shared answer is always asked for on its own before anyone is told that Oracle does not have it.
  let left = ok;
  if (ok.length > 1) try { const got = await ask(ok); items.push(...got.filter(x => ok.some(k => same(x, k)))); left = ok.filter(k => !got.some(x => same(x, k))); } catch (e) { if ([401, 403].includes(e.status)) throw e; }
  let i = 0;
  await Promise.all(Array.from({ length: Math.min(4, left.length) }, async () => { while (i < left.length) { const k = left[i++];
    try { items.push(...(await ask([k])).filter(x => same(x, k))); } catch (e) { if ([401, 403].includes(e.status) || (e.status === 404 && ok.length === 1)) throw e; unreadable.push({ key: k, message: e.message }); } } }));
  return { object, key: r.key, items, unreadable, asked_alone: ok.length > 1 ? left.length : 0, reference: `GET ${BASE}/${r.path}?q=${r.key}='…'&effectiveDate=${date}` };
}
