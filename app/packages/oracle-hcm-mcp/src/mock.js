// Mock Oracle HCM pod for tests and demos: the HDL REST resources (dataLoadDataSets) and the SOAP path
// (UCM GenericSoapPort + HCMDataLoader). It unzips what it receives, "loads" it step by step on each status
// call, and fails the records you name. It listens on 127.0.0.1 only. Response shapes follow our reading of
// Oracle's documentation and must be checked against a real pod (TDD 07).
import { createServer } from 'node:http';
import { XMLParser } from 'fast-xml-parser';
import { unzip, readDat } from '@datawiz/hdl';

const REST = '/hcmRestApi/resources/11.13.18.05/dataLoadDataSets';

/**
 * opts: { username, password, failKeys: { Worker: { E1005: 'message' } }, restDisabled, stepsPerPhase,
 *   restCreateForbidden (createFileDataSet answers 403, as without the 25A REST privilege), dropCreateOnce (creates the
 *   data set but drops the connection without answering, once) }
 * Returns { url, close(), state } once listening.
 */
export async function startMockOracle(opts = {}) {
  const { username = 'mock_user', password = 'mock_pass', failKeys = {}, restDisabled = false, stepsPerPhase = 1, restCreateForbidden = false } = opts;
  // reference: { locationsV2: [{ LocationCode, SetCode, ... }], ... } answers the read-only lookups; failRule(object, root, lines) → message fails a record by its content.
  const { reference = {}, failRule = null } = opts;
  let dropCreate = !!opts.dropCreateOnce;
  const content = new Map(), sets = new Map(); let seq = 0;
  // Redwood self-paced learning items (D-104): learningSelfPacedItems and learningItemAudiences; opts.learningFail(body) → message refuses an item.
  const learning = new Map(), audiences = []; let lid = 300100000000000;
  const state = { content, sets, calls: [], learning, audiences };
  const xml = new XMLParser({ ignoreAttributes: false, removeNSPrefix: true, processEntities: false });

  function createDataSet(contentId) {
    const zipBuf = content.get(contentId); if (!zipBuf) return null;
    const id = 300000 + ++seq;
    const objects = unzip(zipBuf).filter(e => e.name.endsWith('.dat')).map((e, k) => {
      const d = readDat(e.data.toString('utf8'));
      const raw = e.data.toString('utf8').split(/\r?\n/);
      const byRule = r => failRule?.(d.object, r, d.lines.filter(l => d.rootOf.get(l.ssid) === r || l.ssid === r).map(l => raw[l.line - 1])) || null;
      const fails = Object.fromEntries(d.roots.map(r => [r, failKeys[d.object]?.[r] ?? byRule(r)]).filter(([, m]) => m));
      // opts.failChild: { ssid: message }: one part of a record is wrong (an email). Oracle then refuses the whole record and names the part.
      const partOf = {}; for (const [x, m] of Object.entries(opts.failChild ?? {})) if (d.lines.some(l => l.ssid === x)) { const r = d.rootOf.get(x) ?? x; if (!fails[r]) { fails[r] = m; partOf[r] = x; } }
      const failed = d.roots.filter(r => fails[r]);
      // opts.silentFailures: Oracle counts refused records but gives no message for them (seen on a real pod, D-105).
      return { id: id * 10 + k, name: d.object, file: e.name, total: d.roots.length, failed, messages: opts.silentFailures ? [] : failed.map(r => ({
        // opts.unkeyedMessages: Oracle refuses records without naming them (a whole object refused), as some pods do.
        SourceSystemOwner: null, SourceSystemId: opts.unkeyedMessages ? null : partOf[r] ?? r, MessageTypeCode: 'ORA_ERROR', MessageText: fails[r],
        FileLine: opts.unkeyedMessages ? null : d.lines.find(l => l.ssid === (partOf[r] ?? r))?.line ?? null })) };
    });
    const ds = { id, contentId, objects, polls: 0 };
    sets.set(id, ds);
    return ds;
  }
  // Work structures this mock loaded become part of its reference data once the load is done, as on a real instance
  // (D-105: a prerequisite loaded first is found by the next check against Oracle, with its dates).
  const REF_OF = { Location: ['locationsV2', 'LocationCode', 'LocationName'], Job: ['jobs', 'JobCode', 'Name'], Grade: ['grades', 'GradeCode', 'GradeName'],
    Organization: ['departmentsLov', 'Name', null], Position: ['positions', 'PositionCode', 'Name'] };
  function remember(ds) {
    if (ds.remembered || opts.rememberLoads === false) return; ds.remembered = true;
    for (const e of unzip(content.get(ds.contentId)).filter(x => x.name.endsWith('.dat'))) {
      const d = readDat(e.data.toString('utf8')), o = ds.objects.find(x => x.file === e.name), ref = REF_OF[d.object];
      if (opts.fullRecords) for (const l of d.lines) { const root = d.rootOf.get(l.ssid) ?? l.ssid; if (!o?.failed.includes(root)) loaded.push({ component: l.component, rec: l.rec, ssid: l.ssid, root }); }
      if (!ref) continue;
      const list = (reference[ref[0]] ||= []);
      for (const l of d.lines) {
        if (l.component !== d.object || o?.failed.includes(l.ssid)) continue;
        const r = l.rec, code = r[ref[1]]; if (!code || list.some(x => x[ref[1]] === code)) continue;
        const day = v => (v ? String(v).replace(/\//g, '-') : null);
        list.push({ ...(opts.fullRecords ? r : {}), [ref[1]]: code, ...(ref[2] ? { [ref[2]]: r[ref[2]] ?? code } : {}), SetCode: r.SetCode ?? null, ActiveStatus: r.ActiveStatus || 'A', EffectiveStartDate: day(r.EffectiveStartDate), EffectiveEndDate: day(r.EffectiveEndDate) || '4712-12-31' });
      }
    }
  }
  // The read-back of the field-level reconciliation (D-112), with opts.fullRecords: every attribute this mock loaded, as the
  // REST resources show it (children and flexfields under their own names). opts.drift(object, row) changes what "Oracle" holds.
  const loaded = []; // { object, component, rec, root }
  const iso = v => (/^\d{4}\/\d\d\/\d\d$/.test(String(v)) ? String(v).replace(/\//g, '-') : v);
  const shown = (l, names = {}) => { const o = {}, f = {}; for (const [k, v] of Object.entries(l.rec)) { const seg = /^(\w+)\((\w+)=(.+)\)$/.exec(k); if (/^FLEX:/.test(k)) f.__FLEX_Context = v || null; else if (seg) f[seg[1]] = v || null; else if (!/SourceSystem/.test(k)) o[names[k] ?? k] = v === '' ? null : /Flag$/.test(k) ? v === 'Y' : iso(v); } o.EffectiveEndDate ??= '4712-12-31'; return { o, f }; };
  function readBack(resource, key, date) {
    const spec = { grades: ['Grade', 'GradeCode', 'GradeCustomerFlex'], jobs: ['Job', 'JobCode', 'JobCustomerFlex'], positions: ['Position', 'PositionCode', 'PositionCustomerFlex'], locationsV2: ['Location', 'LocationCode', 'locationsDFF'], departments: ['Organization', 'Name', 'departmentsDFF'], workers: ['Worker', 'PersonNumber', 'workersDFF'] }[resource];
    const main = loaded.filter(l => l.component === spec[0] && l.rec[spec[1]] === key), inForce = list => { const by = new Map(); for (const l of list) { const s = iso(l.rec.EffectiveStartDate ?? ''); if (s && s > date && spec[0] !== 'Worker') continue; const k = l.rec.SourceSystemId ?? l.ssid, was = by.get(k); if (!was || s > iso(was.rec.EffectiveStartDate ?? '') || (s === iso(was.rec.EffectiveStartDate ?? '') && +(l.rec.EffectiveSequence || 1) >= +(was.rec.EffectiveSequence || 1))) by.set(k, l); } return [...by.values()]; };
    const kidsOf = (roots, comp) => inForce(loaded.filter(l => l.component === comp && roots.has(l.root) && (iso(l.rec.EffectiveStartDate ?? '') <= date || !l.rec.EffectiveStartDate)));
    return inForce(main).map(l => {
      const { o, f } = shown(l), roots = new Set([l.root]), kids = (c, n) => kidsOf(roots, c).map(x => shown(x, n).o); o[spec[2]] = [{ __FLEX_Context: null, ...f }];
      if (spec[0] === 'Worker') { delete o.EffectiveStartDate; delete o.ActionCode; delete o.StartDate; o.names = kids('PersonName'); o.emails = kids('PersonEmail', { DateFrom: 'FromDate', DateTo: 'ToDate' }); o.phones = kids('PersonPhone', { DateFrom: 'FromDate' }); o.addresses = kids('PersonAddress'); o.legislativeInfo = kids('PersonLegislativeData', { Sex: 'Gender' });
        o.workRelationships = kids('WorkRelationship', { DateStart: 'StartDate' }).map(w => ({ ...w, assignments: kidsOf(roots, 'Assignment').map(x => { const y = shown(x); return { ...y.o, assignmentsDFF: [{ __FLEX_Context: null, ...y.f }] }; }) })); }
      return opts.drift?.(spec[0], o) ?? o;
    }).filter(Boolean);
  }
  // Each status call moves the data set on: queued → importing → loading → done.
  function view(ds) {
    const step = Math.floor(ds.polls / stepsPerPhase);
    const phase = ['queued', 'importing', 'loading', 'done'][Math.min(step, 3)];
    if (phase === 'done') remember(ds);
    const anyFail = ds.objects.some(o => o.failed.length);
    return {
      RequestId: ds.id, ContentId: ds.contentId, phase,
      DataSetStatusCode: phase === 'done' ? (anyFail ? 'ORA_ERROR' : 'ORA_SUCCESS') : phase === 'queued' ? 'ORA_IN_QUEUE' : 'ORA_IN_PROGRESS',
      ImportPercentageComplete: { queued: 0, importing: 50, loading: 100, done: 100 }[phase],
      LoadPercentageComplete: { queued: 0, importing: 0, loading: 50, done: 100 }[phase],
      objects: ds.objects.map(o => {
        const imp = phase === 'queued' ? 0 : phase === 'importing' ? Math.floor(o.total / 2) : o.total;
        const loaded = phase === 'done' ? o.total - o.failed.length : phase === 'loading' ? Math.floor((o.total - o.failed.length) / 2) : 0;
        return { DataSetBusObjId: o.id, BusinessObjectDiscriminator: o.name, FileName: o.file, ImportTotalCount: o.total, ImportSuccessCount: imp, ImportErrorCount: 0,
          LoadTotalCount: o.total, LoadSuccessCount: loaded, LoadErrorCount: phase === 'done' ? o.failed.length : 0,
          LoadStatusCode: phase === 'done' ? (o.failed.length ? 'ORA_ERROR' : 'ORA_SUCCESS') : 'ORA_IN_PROGRESS' };
      })
    };
  }

  const send = (res, code, body, type = 'application/json') => { res.writeHead(code, { 'content-type': type }); res.end(type === 'application/json' ? JSON.stringify(body) : body); };
  const soapEnv = inner => `<?xml version="1.0" encoding="UTF-8"?><env:Envelope xmlns:env="http://schemas.xmlsoap.org/soap/envelope/"><env:Body>${inner}</env:Body></env:Envelope>`;

  // BI Publisher (D-080): the query runner report. Answers the data dictionary check and DataWiz's reconciliation query
  // (marked with a datawiz:recon comment) from what this mock actually loaded; any other query from opts.bipRows(sql).
  const BIP_PATH = opts.bipReportPath ?? '/Custom/DataWiz/DataWiz Query Runner.xdo';
  const BIP_TABLES = opts.bipTables ?? { PER_GRADES_F: ['GRADE_ID', 'GRADE_CODE', 'SET_ID', 'EFFECTIVE_START_DATE', 'EFFECTIVE_END_DATE', 'ACTIVE_STATUS'],
    PER_GRADES_F_TL: ['GRADE_ID', 'NAME', 'LANGUAGE', 'EFFECTIVE_START_DATE', 'EFFECTIVE_END_DATE'], FND_SETID_SETS_VL: ['SET_ID', 'SET_CODE'],
    HRC_INTEGRATION_KEY_MAP: ['SOURCE_SYSTEM_OWNER', 'SOURCE_SYSTEM_ID', 'SURROGATE_ID', 'OBJECT_NAME'] };
  const csv = (columns, rows) => [columns, ...rows].map(r => r.map(v => { const s = v == null ? '' : String(v); return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; }).join(',')).join('\n') + '\n';
  function bip(res, body) {
    state.calls.push('BIP runReport');
    if (opts.bipForbidden) return send(res, 403, 'Forbidden', 'text/plain');
    const rq = xml.parse(body)?.Envelope?.Body?.runReport?.reportRequest;
    const fault = m => send(res, 500, `<?xml version="1.0"?><soap:Envelope xmlns:soap="http://www.w3.org/2003/05/soap-envelope"><soap:Body><soap:Fault><soap:Reason><soap:Text>${m}</soap:Text></soap:Reason></soap:Fault></soap:Body></soap:Envelope>`, 'application/soap+xml');
    if (rq?.reportAbsolutePath !== BIP_PATH) return fault('oracle.xdo.webservice.exception.AccessDeniedException: PublicReportService::executeReport Failure: report not found');
    const sql = String(rq?.parameterNameValues?.listOfParamNameValues?.item?.values?.item ?? '').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');
    state.bipQueries = [...(state.bipQueries || []), sql];
    let out;
    if (/ALL_TAB_COLUMNS/i.test(sql)) out = { columns: ['TABLE_NAME', 'COLUMN_NAME'], rows: Object.entries(BIP_TABLES).flatMap(([t, cs]) => cs.map(c => [t, c])) };
    else {
      const m = sql.match(/datawiz:recon object=(\w+) cols=([\w:,]+)/);
      if (m) {
        const cols = m[2].split(',').map(x => x.split(':')); // [hdl attribute, column alias]
        const rows = [];
        for (const ds of sets.values()) for (const o of ds.objects) {
          if (o.name !== m[1]) continue;
          const d = readDat(unzip(content.get(ds.contentId)).find(e => e.name === o.file).data.toString('utf8'));
          for (const l of d.lines) if (l.component === m[1] && !o.failed.includes(l.ssid)) {
            const drift = opts.bipDrift?.[m[1]]?.[l.rec.SourceSystemId ?? l.rec[cols[1]?.[0]]] ?? {};
            rows.push(cols.map(([a, alias]) => (alias in drift ? drift[alias] : l.rec[a] ?? '')));
          }
        }
        out = { columns: cols.map(c => c[1]), rows };
      } else out = opts.bipRows?.(sql) ?? { columns: ['RESULT'], rows: [['mock']] };
    }
    const x = v => String(v ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    const data = `<?xml version="1.0" encoding="UTF-8"?>\n<DATA_DS><P_SQL>${x(sql)}</P_SQL>${out.rows.map(r => `<G_1>${out.columns.map((c, i) => (r[i] === '' || r[i] == null ? '' : `<${c}>${x(r[i])}</${c}>`)).join('')}</G_1>`).join('')}</DATA_DS>`;
    const b64 = Buffer.from(data).toString('base64');
    return send(res, 200, `<?xml version="1.0"?><soap:Envelope xmlns:soap="http://www.w3.org/2003/05/soap-envelope"><soap:Body><ns2:runReportResponse xmlns:ns2="http://xmlns.oracle.com/oxp/service/PublicReportService"><ns2:runReportReturn><ns2:reportBytes>${b64}</ns2:reportBytes><ns2:reportContentType>text/xml</ns2:reportContentType></ns2:runReportReturn></ns2:runReportResponse></soap:Body></soap:Envelope>`, 'application/soap+xml');
  }

  const server = createServer(async (req, res) => {
    const chunks = []; for await (const c of req) chunks.push(c);
    const body = Buffer.concat(chunks).toString('utf8');
    const url = new URL(req.url, 'http://x');
    state.calls.push(`${req.method} ${url.pathname}`);
    const auth = req.headers.authorization || '';
    if (auth !== `Basic ${Buffer.from(`${username}:${password}`).toString('base64')}`) return send(res, 401, { title: 'Unauthorized' });
    try {
      if (req.method === 'POST' && url.pathname === '/xmlpserver/services/ExternalReportWSSService') return bip(res, body);
      const lrn = url.pathname.match(/^\/hcmRestApi\/resources\/11\.13\.18\.05\/(learningSelfPacedItems|learningItemAudiences)(?:\/([^/]+))?$/);
      if (lrn) {
        if (opts.learningDisabled) return send(res, 404, { title: 'Not Found' });
        if (req.headers['rest-framework-version'] !== '9') return send(res, 400, { title: 'REST-Framework-Version 9 expected' });
        if (lrn[1] === 'learningSelfPacedItems' && req.method === 'GET' && !lrn[2]) return send(res, 200, { items: [{ learningItemNumber: 'OLC1', learningItemType: 'ORA_ONLINE_COURSE', content: [{ type: 'ORA_WEBLINK', status: 'ORA_ACTIVE', storageProviderNumber: 'OLC101001', deliveryProviderNumber: 'OLC101002', displayMode: 'ORA_WLF_NOT_EMBED' }] }, ...learning.values()], count: 1 + learning.size, hasMore: false });
        if (lrn[1] === 'learningSelfPacedItems' && req.method === 'GET' && lrn[2]) { const it = learning.get(decodeURIComponent(lrn[2])); return it ? send(res, 200, it) : send(res, 404, { title: 'Not Found' }); }
        if (lrn[1] === 'learningSelfPacedItems' && req.method === 'POST' && !lrn[2]) {
          const b = JSON.parse(body || '{}');
          if (!b.learningItemNumber || !b.learningItemVisibility) return send(res, 400, 'learningItemNumber and learningItemVisibility are required', 'text/plain');
          if (learning.has(b.learningItemNumber)) return send(res, 400, `A learning item with the number ${b.learningItemNumber} already exists.`, 'text/plain');
          const why = opts.learningFail?.(b); if (why) return send(res, 400, why, 'text/plain');
          const it = { ...b, learningItemId: ++lid, learningItemStatus: 'ORA_DRAFT' }; learning.set(b.learningItemNumber, it); return send(res, 201, it);
        }
        if (lrn[1] === 'learningItemAudiences' && req.method === 'POST' && !lrn[2]) {
          const b = JSON.parse(body || '{}');
          if (![...learning.values()].some(x => x.learningItemId === b.learningItemId)) return send(res, 400, 'The learning item does not exist.', 'text/plain');
          audiences.push(b); return send(res, 201, { ...b, learnRelationId: ++lid });
        }
        return send(res, 405, { title: 'Method Not Allowed' });
      }
      const refm = url.pathname.match(/^\/(?:hcm|fscm)RestApi\/resources\/11\.13\.18\.05\/([A-Za-z0-9]+)$/);
      // Descriptions (with flexfields) and value sets, when a test gives them: opts.describe['grades'] / ['grades?type'], opts.valueSets.
      const dm = url.pathname.match(/^\/hcmRestApi\/resources\/11\.13\.18\.05\/([A-Za-z0-9]+)\/describe$/);
      if (req.method === 'GET' && dm) { const t = url.searchParams.get('polymorphicType'), d = opts.describe?.[t ? `${dm[1]}?${t}` : dm[1]]; return d ? send(res, 200, d) : send(res, 404, { title: 'Not Found' }); }
      const vs = url.pathname.match(/^\/fscmRestApi\/resources\/11\.13\.18\.05\/valueSets(?:\/([^/]+)\/child\/(values|validationTable))?$/);
      if (req.method === 'GET' && vs && opts.valueSets) {
        if (!vs[1]) { const code = url.searchParams.get('q')?.match(/'([^']*)'/)?.[1], v = opts.valueSets[code]; return send(res, 200, { items: v ? [{ ValueSetId: code, ValueSetCode: code, ValidationType: v.type, IndependentValueSetCode: v.parent ?? null }] : [] }); }
        if (vs[2] === 'validationTable') { const t = opts.valueSets[decodeURIComponent(vs[1])]?.table; return send(res, 200, { items: t ? [t] : [] }); }
        const all = opts.valueSets[decodeURIComponent(vs[1])]?.values ?? [], off = +url.searchParams.get('offset') || 0, lim = +url.searchParams.get('limit') || 25; return send(res, 200, { items: all.slice(off, off + lim), hasMore: off + lim < all.length });
      }
      // Lookup types only the lookup itself shows (opts.lookupCodes), as a real instance does for some.
      const lc = url.pathname.match(/^\/fscmRestApi\/resources\/11\.13\.18\.05\/commonLookups(?:\/([^/]+)\/child\/lookupCodes)?$/);
      if (req.method === 'GET' && lc && opts.lookupCodes) { const k = lc[1] ? decodeURIComponent(lc[1]) : url.searchParams.get('q')?.match(/'([^']*)'/)?.[1], l = opts.lookupCodes[k]; return send(res, 200, { items: !l ? [] : lc[1] ? l : [{ LookupType: k }], hasMore: false }); }
      if (req.method === 'GET' && refm && opts.fullRecords && url.searchParams.get('effectiveDate')) {
        // As a real instance does without the newer REST version: a query for several keys answers for the first only.
        const q = url.searchParams.get('q') ?? '', keys = [...q.matchAll(/'([^']*)'/g)].map(m => m[1]), use = req.headers['rest-framework-version'] === '4' && !opts.firstKeyOnly ? keys : keys.slice(0, 1);
        const items = use.flatMap(k => readBack(refm[1], k, url.searchParams.get('effectiveDate'))); return send(res, 200, { items, count: items.length, hasMore: false });
      }
      if (req.method === 'GET' && refm && refm[1] !== 'dataLoadDataSets') {
        const all = reference[refm[1]]; if (!all) return send(res, 404, { title: 'Not Found' });
        const q = url.searchParams.get('q')?.match(/^(\w+)='([^']*)'$/);
        const items = q ? all.filter(x => String(x[q[1]]) === q[2]) : all;
        const limit = +url.searchParams.get('limit') || 25, from = +url.searchParams.get('offset') || 0, page = items.slice(from, from + limit);
        return send(res, 200, { items: page, count: page.length, hasMore: items.length > from + limit });
      }
      if (url.pathname.startsWith(REST)) {
        if (restDisabled) return send(res, 404, { title: 'Not Found' });
        const rest = url.pathname.slice(REST.length);
        if (req.method === 'GET' && rest === '') {
          const q = url.searchParams.get('q')?.match(/^ContentId='([^']+)'$/)?.[1];
          const items = q ? [...sets.values()].filter(d => d.contentId === q).map(d => ({ RequestId: d.id, ContentId: d.contentId })) : [];
          return send(res, 200, { items, count: items.length, hasMore: false });
        }
        if (req.method === 'POST' && rest === '/action/uploadFile') {
          const j = JSON.parse(body); const id = `UCMFA${String(++seq).padStart(8, '0')}`;
          content.set(id, Buffer.from(j.content, 'base64'));
          return send(res, 200, { result: { ContentId: id, FileName: j.fileName } });
        }
        if (req.method === 'POST' && rest === '/action/createFileDataSet') {
          if (restCreateForbidden) return send(res, 403, { title: 'Forbidden', detail: 'missing privilege HRC_CREATE_FILE_DATA_SET_USING_REST_PRIV' });
          const ds = createDataSet(JSON.parse(body).contentId);
          if (ds && dropCreate) { dropCreate = false; return req.socket.destroy(); }
          return ds ? send(res, 200, { result: { RequestId: ds.id } }) : send(res, 400, { title: 'unknown content id' });
        }
        let m = rest.match(/^\/(\d+)$/);
        if (req.method === 'GET' && m) {
          const ds = sets.get(+m[1]); if (!ds) return send(res, 404, { title: 'Not Found' });
          ds.polls++; const v = view(ds); const { objects, phase, ...top } = v; return send(res, 200, top);
        }
        m = rest.match(/^\/(\d+)\/child\/businessObjects$/);
        if (req.method === 'GET' && m) { const ds = sets.get(+m[1]); if (!ds) return send(res, 404, {}); return send(res, 200, { items: view(ds).objects, count: ds.objects.length, hasMore: false }); }
        m = rest.match(/^\/(\d+)\/child\/businessObjects\/(\d+)\/child\/messages$/);
        if (req.method === 'GET' && m) {
          const o = sets.get(+m[1])?.objects.find(x => x.id === +m[2]); if (!o) return send(res, 404, {});
          const offset = +(url.searchParams.get('offset') || 0), limit = +(url.searchParams.get('limit') || 25);
          return send(res, 200, { items: o.messages.slice(offset, offset + limit), count: Math.min(limit, Math.max(0, o.messages.length - offset)), hasMore: offset + limit < o.messages.length });
        }
        return send(res, 404, { title: 'Not Found' });
      }
      if (url.pathname === '/idcws/GenericSoapPort' && req.method === 'POST') {
        const doc = xml.parse(body).Envelope.Body.GenericRequest;
        const fields = Object.fromEntries([].concat(doc.Service.Document.Field).map(f => [f['@_name'], f['#text']]));
        if (fields.dSecurityGroup !== 'FAFusionImportExport' || fields.dDocAccount !== 'hcm$/dataloader$/import$') return send(res, 400, soapEnv('<env:Fault><faultstring>bad security group or account</faultstring></env:Fault>'), 'text/xml');
        const file = doc.Service.Document.File;
        const id = `UCMFA${String(++seq).padStart(8, '0')}`;
        content.set(id, Buffer.from(String(file.Contents), 'base64'));
        return send(res, 200, soapEnv(`<ns2:GenericResponse xmlns:ns2="http://www.oracle.com/UCM"><ns2:Service IdcService="CHECKIN_UNIVERSAL"><ns2:Document><ns2:Field name="dDocName">${id}</ns2:Field><ns2:Field name="StatusCode">0</ns2:Field></ns2:Document></ns2:Service></ns2:GenericResponse>`), 'text/xml');
      }
      if (url.pathname === '/hcmService/HCMDataLoader' && req.method === 'POST') {
        const b = xml.parse(body).Envelope.Body;
        if (b.importAndLoadData) {
          const ds = createDataSet(String(b.importAndLoadData.ContentId));
          if (!ds) return send(res, 500, soapEnv('<env:Fault><faultcode>env:Server</faultcode><faultstring>unknown content id</faultstring></env:Fault>'), 'text/xml');
          return send(res, 200, soapEnv(`<ns0:importAndLoadDataResponse xmlns:ns0="http://xmlns.oracle.com/apps/hcm/common/dataLoader/core/dataLoaderIntegrationService/types/"><ns2:result xmlns:ns2="http://xmlns.oracle.com/apps/hcm/common/dataLoader/core/dataLoaderIntegrationService/types/">${ds.id}</ns2:result></ns0:importAndLoadDataResponse>`), 'text/xml');
        }
        if (b.getDataSetStatus) {
          const pid = String(b.getDataSetStatus.Parameters).match(/ProcessId=(\d+)/)?.[1];
          const ds = sets.get(+pid); if (!ds) return send(res, 500, soapEnv('<env:Fault><faultstring>unknown process</faultstring></env:Fault>'), 'text/xml');
          ds.polls++; const v = view(ds);
          const status = v.phase === 'done' ? (v.DataSetStatusCode === 'ORA_SUCCESS' ? 'COMPLETED' : 'COMPLETED_WITH_ERRORS') : v.phase === 'queued' ? 'NOT_STARTED' : 'IN_PROGRESS';
          const bos = v.objects.map(o => `<BUSINESS_OBJECT><NAME>${o.BusinessObjectDiscriminator}</NAME><DATA_FILE_NAME>${o.FileName}</DATA_FILE_NAME><IMPORT><TOTAL_COUNT>${o.ImportTotalCount}</TOTAL_COUNT><SUCCESS_COUNT>${o.ImportSuccessCount}</SUCCESS_COUNT><ERROR_COUNT>0</ERROR_COUNT></IMPORT><LOAD><TOTAL_COUNT>${o.LoadTotalCount}</TOTAL_COUNT><SUCCESS_COUNT>${o.LoadSuccessCount}</SUCCESS_COUNT><ERROR_COUNT>${o.LoadErrorCount}</ERROR_COUNT></LOAD></BUSINESS_OBJECT>`).join('');
          const inner = `<DATA_SET_STATUS><DATA_SET><REQUEST_ID>${ds.id}</REQUEST_ID><STATUS>${status}</STATUS>${bos}</DATA_SET></DATA_SET_STATUS>`;
          return send(res, 200, soapEnv(`<ns0:getDataSetStatusResponse xmlns:ns0="http://xmlns.oracle.com/apps/hcm/common/dataLoader/core/dataLoaderIntegrationService/types/"><ns2:result xmlns:ns2="http://xmlns.oracle.com/apps/hcm/common/dataLoader/core/dataLoaderIntegrationService/types/">${inner.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')}</ns2:result></ns0:getDataSetStatusResponse>`), 'text/xml');
        }
      }
      return send(res, 404, { title: 'Not Found' });
    } catch (err) { return send(res, 500, { title: err.message }); }
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  return { url: `http://127.0.0.1:${server.address().port}`, state, close: () => new Promise(r => server.close(r)) };
}

if (import.meta.url === `file:///${process.argv[1]?.replace(/\\/g, '/')}`) {
  const m = await startMockOracle();
  console.log(`mock Oracle at ${m.url} (user mock_user / mock_pass)`);
}
