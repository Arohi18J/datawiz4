// Oracle HCM transports. REST (dataLoadDataSets) is primary; SOAP (UCM upload + HCMDataLoader) is the fallback
// when the REST resource is missing or not permitted on the pod. Credentials stay inside this object and are
// never put in errors, logs or results.
import { XMLParser } from 'fast-xml-parser';

const REST = '/hcmRestApi/resources/11.13.18.05/dataLoadDataSets';
const LRN = '/hcmRestApi/resources/11.13.18.05';
const HDL_NS = 'http://xmlns.oracle.com/apps/hcm/common/dataLoader/core/dataLoaderIntegrationService/types/';
const xmlEsc = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const unent = s => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&#(\d+);/g, (_, n) => String.fromCharCode(+n)).replace(/&amp;/g, '&');
/**
 * BI Publisher's data XML, as rows: <DATA_DS><G_1><COL>..</COL>..</G_1>..</DATA_DS> (a SQL data set), or a ROWSET/ROW
 * document inside it (a runner that returns DBMS_XMLGEN output). Columns in order of first appearance; a column
 * missing from a row (Oracle leaves out nulls) is empty.
 */
export function parseBipXml(text) {
  let doc = text;
  if (!/<ROWSET[\s>]/.test(doc) && /&lt;ROWSET/.test(doc)) doc = unent(doc.slice(doc.indexOf('&lt;ROWSET'), doc.lastIndexOf('ROWSET&gt;') + 10));
  let groups;
  if (/<ROWSET[\s>]/.test(doc)) groups = [...doc.matchAll(/<ROW(?:\s[^>]*)?>([\s\S]*?)<\/ROW>/g)].map(m => m[1]);
  else {
    const body = doc.replace(/^[\s\S]*?<DATA_DS[^>]*>/, '').replace(/<\/DATA_DS>[\s\S]*$/, '');
    const name = body.match(/<(G_[A-Za-z0-9_]+)[\s>]/)?.[1];
    groups = name ? [...body.matchAll(new RegExp(`<${name}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/${name}>`, 'g'))].map(m => m[1]) : [];
  }
  const columns = [], rows = [];
  for (const g of groups) {
    const rec = {};
    for (const m of g.matchAll(/<([A-Za-z_][\w.-]*)(?:\s[^>]*)?(?:\/>|>([^<]*)<\/\1>)/g)) {
      if (!columns.includes(m[1])) columns.push(m[1]);
      rec[m[1]] = unent(m[2] ?? '');
    }
    rows.push(rec);
  }
  return { columns, rows: rows.map(r => columns.map(c => r[c] ?? '')) };
}

/** CSV as BI Publisher writes it: a header row, comma separated, double-quoted where needed. */
export function parseCsv(text) {
  const rows = []; let row = [], cell = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (q) { if (ch === '"') { if (text[i + 1] === '"') { cell += '"'; i++; } else q = false; } else cell += ch; continue; }
    if (ch === '"') q = true; else if (ch === ',') { row.push(cell); cell = ''; }
    else if (ch === '\n' || ch === '\r') { if (ch === '\r' && text[i + 1] === '\n') i++; row.push(cell); cell = ''; if (row.some(c => c !== '') || row.length > 1) rows.push(row); row = []; }
    else cell += ch;
  }
  if (cell !== '' || row.length) { row.push(cell); rows.push(row); }
  const [columns = [], ...data] = rows;
  return { columns: columns.map(c => c.trim()), rows: data };
}
const xml = new XMLParser({ ignoreAttributes: false, removeNSPrefix: true, processEntities: true, parseTagValue: false });

/** Oracle messages can quote personal values: hide quoted text, e-mail addresses and long digit runs. Bare names are not detected. */
// A single quote between letters is an apostrophe (couldn't, isn't), not a quotation: only real quotations are hidden.
export const maskMessage = t => String(t ?? '').replace(/"[^"]*"|(?<![A-Za-z])'[^']*'(?![A-Za-z])/g, '"…"').replace(/[^\s@"]+@[^\s@"]+\.[^\s@"]+/g, '…@…').replace(/\b\d{6,}\b/g, '#…');

// Hosts the integration user's credentials may be sent to. Oracle Cloud pods live under oraclecloud.com;
// add others (e.g. a customer's vanity domain) with DATAWIZ_ORACLE_HOSTS=host1,host2.
const allowedHost = (host, env) => /(^|\.)oraclecloud\.com$/i.test(host) || (env.DATAWIZ_ORACLE_HOSTS || '').split(',').map(x => x.trim().toLowerCase()).filter(Boolean).includes(host.toLowerCase());

export class OracleError extends Error {
  constructor(message, { status = null, retryable = false, fallback = false, ambiguous = false } = {}) { super(message); this.status = status; this.retryable = retryable; this.fallback = fallback; this.ambiguous = ambiguous; }
}

/**
 * Where requests go. A real pod must be https. A pod URL on the reserved .invalid domain (never a real host)
 * means the mock: it is then sent to DATAWIZ_ORACLE_MOCK_URL, which must be http on this machine.
 */
export function resolveBase(podUrl, env = process.env, environment = 'test') {
  const u = new URL(podUrl);
  if (u.hostname.endsWith('.invalid')) {
    if (environment === 'production') throw new OracleError('a mock pod cannot be a production connection');
    const mock = env.DATAWIZ_ORACLE_MOCK_URL || '';
    if (!/^http:\/\/(127\.0\.0\.1|localhost):\d+$/.test(mock)) throw new OracleError('mock pod configured but DATAWIZ_ORACLE_MOCK_URL is not a local http address');
    return mock;
  }
  if (u.protocol !== 'https:') throw new OracleError('pod URL must use https');
  if (!allowedHost(u.hostname, env)) throw new OracleError(`pod host ${u.hostname} is not an Oracle Cloud host; add it to DATAWIZ_ORACLE_HOSTS if it is the customer's pod`);
  return u.origin;
}

export class OracleClient {
  #auth;
  constructor({ podUrl, environment, username, secret, fetchImpl = fetch, timeoutMs = 120000, retries = 3, backoffMs = 500, maxWaitMs = 30000, env }) {
    if (!username || !secret) throw new OracleError('Oracle credentials are not set for this tenant; a person must enter them in setup');
    this.base = resolveBase(podUrl, env, environment);
    this.maxWaitMs = maxWaitMs;
    this.#auth = `Basic ${Buffer.from(`${username}:${secret}`).toString('base64')}`;
    this.fetch = fetchImpl; this.timeoutMs = timeoutMs; this.retries = retries; this.backoffMs = backoffMs;
  }

  #wait(attempt, res) { // Retry-After when Oracle gives one (capped), otherwise exponential backoff with jitter
    const ra = res && Number(res.headers.get('retry-after'));
    const ms = ra > 0 ? ra * 1000 : this.backoffMs * 2 ** attempt * (0.5 + Math.random());
    return sleep(Math.min(ms, this.maxWaitMs));
  }

  async #req(method, path, { body, type = 'application/json', idempotent = method === 'GET', soapAction, headers: more = {} } = {}) {
    for (let attempt = 0; ; attempt++) {
      let res, text;
      try {
        res = await this.fetch(this.base + path, { method, body, signal: AbortSignal.timeout(this.timeoutMs),
          headers: { authorization: this.#auth, accept: /xml/.test(type) ? 'text/xml, application/soap+xml' : 'application/json', ...(body ? { 'content-type': type } : {}), ...(soapAction ? { SOAPAction: soapAction } : {}), ...more } });
        text = await res.text();
      } catch (err) {
        if (idempotent && attempt < this.retries) { await this.#wait(attempt); continue; }
        // No answer: for a non-idempotent call Oracle may or may not have acted on it.
        throw new OracleError(`cannot reach the Oracle pod (${err.name === 'TimeoutError' ? 'timeout' : 'network error'})`, { retryable: true, ambiguous: !idempotent });
      }
      if (res.ok) return text;
      const retryable = [429, 502, 503, 504].includes(res.status);
      if (retryable && idempotent && attempt < this.retries) { await this.#wait(attempt, res); continue; }
      const why = { 401: 'the pod refused the credentials (check the integration user)', 403: 'the integration user lacks a required role or privilege', 404: 'resource not found on this pod', 413: 'the file is too large for this service',
        ...Object.fromEntries([502, 503, 504].map(n => [n, `HTTP ${n}: the Oracle instance is not available right now (restarting or under maintenance?); your settings are not the cause, try again later`])) }[res.status] || `HTTP ${res.status}`;
      const detail = oracleDetail(text);
      throw new OracleError(`${method} ${path.split('?')[0]}: ${why}${detail ? ` (Oracle: ${detail})` : ''}`, { status: res.status, retryable, fallback: [403, 404, 405, 413, 501].includes(res.status) });
    }
  }
  #json = async (method, path, body) => {
    const text = await this.#req(method, path, body === undefined ? {} : { body: JSON.stringify(body), type: method === 'POST' && path.includes('/action/') ? 'application/vnd.oracle.adf.action+json' : 'application/json' });
    try { return JSON.parse(text || '{}'); } catch { throw new OracleError(`${method} ${path.split('?')[0]}: the pod returned something that is not JSON`); }
  };

  // ---------------------------------------------------------------- Redwood Learning catalog (D-104)
  // Self-paced learning items are created one at a time through REST (Oracle's Learning Catalog Management API); HDL
  // does not carry them. Oracle documents REST-Framework-Version 9 for these resources.
  #lrn = async (method, path, body) => {
    const text = await this.#req(method, path, { ...(body === undefined ? {} : { body: JSON.stringify(body) }), headers: { 'REST-Framework-Version': '9' } });
    try { return JSON.parse(text || '{}'); } catch { throw new OracleError(`${method} ${path.split('?')[0]}: the pod returned something that is not JSON`); }
  };
  learning = {
    /** Read-only: the item with this number, or null when Oracle has none. */
    find: async number => {
      try { return await this.#lrn('GET', `${LRN}/learningSelfPacedItems/${encodeURIComponent(number)}?onlyData=true`); }
      catch (err) { if (err.status === 404) return null; throw err; }
    },
    /** Read-only: a page of existing items (with their content), to see the codes this pod uses. */
    sample: (limit = 5) => this.#lrn('GET', `${LRN}/learningSelfPacedItems?limit=${limit}&onlyData=true&expand=content`),
    /** Read-only: one list of values (codes and meanings) of an existing item, or of its first content. */
    lov: async (itemId, ref, contentId = null) => this.#lrn('GET', `${LRN}/learningSelfPacedItems/${encodeURIComponent(itemId)}${contentId ? `/child/content/${encodeURIComponent(contentId)}` : ''}/lov/${encodeURIComponent(ref)}?limit=100&onlyData=true`),
    /** Read-only: the resource's metadata (attributes and their lists of values). */
    describe: () => this.#lrn('GET', `${LRN}/learningSelfPacedItems/describe`),
    /** Creates one item. Not idempotent: callers look the number up first. */
    create: body => this.#lrn('POST', `${LRN}/learningSelfPacedItems`, body),
    addAudience: body => this.#lrn('POST', `${LRN}/learningItemAudiences`, body),
    /** Read-only: Oracle's internal id of a person, for a person audience. */
    personId: async number => {
      const j = await this.#lrn('GET', `${LRN}/publicWorkers?q=${encodeURIComponent(`PersonNumber='${String(number).replace(/'/g, "''")}'`)}&fields=PersonId,PersonNumber&onlyData=true&limit=1`);
      return j.items?.[0]?.PersonId ?? null;
    }
  };

  // ---------------------------------------------------------------- REST
  /** Read-only: the names of the REST resources this pod offers (its resource catalog). */
  async restCatalog() {
    const j = await this.#json('GET', '/hcmRestApi/resources/11.13.18.05/describe'); // every resource, keyed by name
    if (j.Resources && typeof j.Resources === 'object') return Object.keys(j.Resources);
    const list = j.items || j.resources || j.links || [];
    return list.map(x => (typeof x === 'string' ? x : x.name || x.title || x.rel || '')).filter(Boolean);
  }
  async ping() { await this.#json('GET', `${REST}?limit=1`); return true; }
  /** Read-only GET of an allow-listed reference resource (see reference.js); the path is built there, never from user input. */
  async getReference(path) { if (!/^\/(hcm|fscm)RestApi\/resources\/11\.13\.18\.05\/[A-Za-z0-9]+\?/.test(path)) throw new OracleError('not a reference resource'); return this.#json('GET', path); }

  /** Read-only: records of a reference resource with REST-Framework-Version 4, whose query language takes several keys at once. */
  async readRecords(path) {
    if (!/^\/hcmRestApi\/resources\/11\.13\.18\.05\/[A-Za-z0-9]+\?/.test(path)) throw new OracleError('not a record resource');
    const text = await this.#req('GET', path, { headers: { 'REST-Framework-Version': '4' } });
    try { return JSON.parse(text || '{}'); } catch { throw new OracleError('the pod returned something that is not JSON'); }
  }
  /** Read-only: one resource's own description (attributes, flexfields and lists of values). Names are allow-listed by callers. */
  async describeResource(name, polymorphic = null) {
    if (!/^[A-Za-z0-9]{1,80}$/.test(name) || (polymorphic && !/^[A-Za-z0-9.]{1,200}(:[^\u0000-\u001f?&#]{1,120}){0,2}$/.test(polymorphic))) throw new OracleError('not a resource name');
    return this.#json('GET', `/hcmRestApi/resources/11.13.18.05/${name}/describe${polymorphic ? `?polymorphicType=${encodeURIComponent(polymorphic)}` : ''}`);
  }
  /** Read-only: the codes of one lookup type from the lookup itself, for types Oracle's list of values leaves out. */
  async lookupCodes(type, { limit = 200, offset = 0 } = {}) {
    if (!/^[^'\\\u0000-\u001f]{1,60}$/.test(type)) throw new OracleError('that lookup type cannot be looked up');
    const base = '/fscmRestApi/resources/11.13.18.05/commonLookups', t = (await this.#json('GET', `${base}?q=${encodeURIComponent(`LookupType='${type}'`)}&limit=1`)).items?.[0];
    if (!t) return { items: [], has_more: false };
    const key = (t.links ?? []).find(l => l.rel === 'self')?.href?.split('/').pop() ?? encodeURIComponent(t.LookupType);
    const v = await this.#json('GET', `${base}/${key}/child/lookupCodes?onlyData=true&limit=${limit}&offset=${offset}`);
    return { items: v.items ?? [], has_more: !!v.hasMore };
  }
  /** Read-only: a value set by its code, and a page of its values (Oracle's valueSets resource). */
  async valueSet(code, { limit = 200, offset = 0 } = {}) {
    if (!/^[^'\\\u0000-\u001f]{1,60}$/.test(code)) throw new OracleError('that value set code cannot be looked up');
    const base = '/fscmRestApi/resources/11.13.18.05/valueSets';
    const vs = (await this.#json('GET', `${base}?q=${encodeURIComponent(`ValueSetCode='${code}'`)}&limit=1`)).items?.[0];
    if (!vs) return null;
    const self = (vs.links ?? []).find(l => l.rel === 'self')?.href, key = self ? self.split('/').pop() : encodeURIComponent(vs.ValueSetId);
    const v = await this.#json('GET', `${base}/${key}/child/values?onlyData=true&limit=${limit}&offset=${offset}`);
    // A table value set has no values of its own: Oracle gives the table and condition it reads instead (validationTable).
    let table = null;
    if (/^TABLE/i.test(vs.ValidationType ?? '')) table = (await this.#json('GET', `${base}/${key}/child/validationTable?onlyData=true&limit=1`).catch(e => { if ([400, 403, 404].includes(e.status)) return null; throw e; }))?.items?.[0] ?? null;
    return { set: vs, values: v.items ?? [], has_more: !!v.hasMore, table };
  }

  rest = {
    upload: async (zipBuf, fileName) => {
      const r = await this.#json('POST', `${REST}/action/uploadFile`, { content: zipBuf.toString('base64'), fileName });
      const id = typeof r.result === 'string' ? r.result : r.result?.ContentId ?? r.result?.contentId;
      if (!id) throw new OracleError('uploadFile returned no content id');
      return String(id);
    },
    createDataSet: async contentId => {
      const r = await this.#json('POST', `${REST}/action/createFileDataSet`, { contentId, fileAction: 'IMPORT_AND_LOAD' });
      const id = r.result?.RequestId ?? r.result?.requestId ?? (typeof r.result !== 'object' ? r.result : null);
      if (id == null) throw new OracleError('createFileDataSet returned no request id');
      return String(id);
    },
    findByContent: async contentId => { // after an unanswered createFileDataSet: did Oracle create the data set?
      const r = await this.#json('GET', `${REST}?q=ContentId='${encodeURIComponent(contentId)}'&limit=5`);
      const hit = (r.items || []).find(x => String(x.ContentId) === String(contentId));
      return hit ? String(hit.RequestId) : null;
    },
    status: async requestId => {
      const ds = await this.#json('GET', `${REST}/${encodeURIComponent(requestId)}`);
      const items = [];
      for (let offset = 0; ; offset += 500) {
        const page = await this.#json('GET', `${REST}/${encodeURIComponent(requestId)}/child/businessObjects?limit=500&offset=${offset}`);
        items.push(...(page.items || []));
        if (!page.hasMore) break;
      }
      // Field names differ by release: 25A+ pods report Object*/FileLine* counts (seen on the TEST pod 2026-12-13); older ones Load*/Import*.
      // Import errors count file lines, not records (a rejected child line, such as a job's valid grade, leaves its record loaded),
      // so failed records never exceed the records that did not load.
      const objects = items.map(o => {
        const total = num(o.ObjectTotalCount ?? o.LoadTotalCount ?? o.FileLineTotalCount ?? o.ImportTotalCount), loaded = num(o.ObjectSuccessCount ?? o.LoadSuccessCount);
        const failed = num(o.ObjectLoadErrorCount ?? o.LoadErrorCount) + num(o.ObjectRollbackErrorCount) + num(o.FileLineImportErrorCount ?? o.ImportErrorCount);
        return { id: String(o.DataSetBusObjId), name: o.BusinessObjectDiscriminator, file: o.DatFileName ?? o.FileName ?? null, total,
          imported: num(o.FileLineImportSuccessCount ?? o.ImportSuccessCount), loaded,
          failed: total ? Math.min(failed, Math.max(0, total - loaded)) : failed,
          rejected_lines: num(o.FileLineImportErrorCount ?? o.ImportErrorCount), unprocessed: num(o.ObjectUnprocessedCount) };
      });
      return { state: restState(ds.DataSetStatusCode, ds.ImportPercentageComplete, objects), oracle_status: ds.DataSetStatusCode ?? null, import_pct: num(ds.ImportPercentageComplete), load_pct: num(ds.LoadPercentageComplete), objects };
    },
    // Read-only: the shape of a data set on this pod (field names, codes, counts and child links), to adapt to its release.
    describe: async requestId => {
      const ds = await this.#json('GET', `${REST}/${encodeURIComponent(requestId)}`);
      const bos = await this.#json('GET', `${REST}/${encodeURIComponent(requestId)}/child/businessObjects?limit=5`);
      const safe = o => Object.fromEntries(Object.entries(o || {}).filter(([k, v]) => k !== 'links' && (v == null || typeof v !== 'object')).map(([k, v]) => [k, /Name|Text|Message/i.test(k) && !/Discriminator|FileName|Status/i.test(k) ? '(text)' : v]));
      const links = o => (o?.links || []).map(l => ({ rel: l.rel, name: l.name, kind: l.kind, href: String(l.href || '').replace(/^https?:\/\/[^/]+/, '') }));
      const msgs = await this.#json('GET', `${REST}/${encodeURIComponent(requestId)}/child/messages?limit=10`).catch(e => ({ error: e.message }));
      const sample = (msgs.items || []).map(m => Object.fromEntries(Object.entries(m).filter(([k, v]) => k !== 'links' && (v == null || typeof v !== 'object')).map(([k, v]) => [k, typeof v === 'string' ? maskMessage(v).slice(0, 400) : v])));
      return { data_set: safe(ds), data_set_links: links(ds), business_objects: (bos.items || []).map(o => ({ fields: safe(o), links: links(o) })), messages: msgs.error ? { error: msgs.error } : sample };
    },
    messages: async (requestId, boId, max = 100000) => {
      const out = [];
      // Newer pods keep messages on the data set (filtered by business object); older ones under each business object.
      const paths = [`${REST}/${encodeURIComponent(requestId)}/child/messages?q=DataSetBusObjId=${encodeURIComponent(boId)}&`,
        `${REST}/${encodeURIComponent(requestId)}/child/businessObjects/${encodeURIComponent(boId)}/child/messages?`];
      for (const base of paths) {
        try {
          for (let offset = 0; out.length < max; offset += 500) {
            const r = await this.#json('GET', `${base}limit=500&offset=${offset}`);
            for (const m of r.items || []) {
              if (m.DataSetBusObjId != null && String(m.DataSetBusObjId) !== String(boId)) continue;
              out.push({ source_system_id: m.SourceSystemId ?? null, type: m.MessageTypeCode ?? null, line: m.FileLine ?? null,
                text: [m.MessageText, m.MessageUserDetails].filter(Boolean).join(' ') });
            }
            if (!r.hasMore) break;
          }
          return out;
        } catch (err) { if (err.status !== 404 || base === paths[paths.length - 1]) throw err; }
      }
      return out;
    }
  };

  // ---------------------------------------------------------------- BI Publisher (read only)
  /**
   * Runs one BI Publisher report with the query as its P_SQL parameter (the DataWiz query runner report, D-080) and
   * returns the rows. BI Publisher's ExternalReportWSSService, SOAP 1.2; the output is asked for as data XML, which needs
   * no layout, so any query's columns come back.
   */
  async runBipQuery(reportPath, sql) {
    const env = `<?xml version="1.0" encoding="UTF-8"?><soap:Envelope xmlns:soap="http://www.w3.org/2003/05/soap-envelope" xmlns:pub="http://xmlns.oracle.com/oxp/service/PublicReportService"><soap:Body>`
      + `<pub:runReport><pub:reportRequest><pub:attributeFormat>xml</pub:attributeFormat><pub:flattenXML>false</pub:flattenXML>`
      + `<pub:parameterNameValues><pub:listOfParamNameValues><pub:item><pub:name>P_SQL</pub:name><pub:values><pub:item>${xmlEsc(sql)}</pub:item></pub:values></pub:item></pub:listOfParamNameValues></pub:parameterNameValues>`
      + `<pub:reportAbsolutePath>${xmlEsc(reportPath)}</pub:reportAbsolutePath><pub:sizeOfDataChunkDownload>-1</pub:sizeOfDataChunkDownload></pub:reportRequest>`
      + `<pub:appParams></pub:appParams></pub:runReport></soap:Body></soap:Envelope>`;
    let text;
    try { text = await this.#req('POST', '/xmlpserver/services/ExternalReportWSSService', { body: env, type: 'application/soap+xml; charset=UTF-8', idempotent: true }); }
    catch (err) {
      if (err.status === 500) throw new OracleError(`BI Publisher refused the query${err.message.includes('(Oracle:') ? err.message.slice(err.message.indexOf(' (Oracle:')) : ''}`, { status: 500 });
      if (err.status === 403) throw new OracleError('the integration user may not run BI Publisher reports (it needs a BI role and access to the report)', { status: 403 });
      throw err;
    }
    let body; try { body = xml.parse(text)?.Envelope?.Body; } catch { body = null; }
    const b64 = body?.runReportResponse?.runReportReturn?.reportBytes;
    if (typeof b64 !== 'string') throw new OracleError('BI Publisher returned no report output');
    return parseBipXml(Buffer.from(b64, 'base64').toString('utf8').replace(/^\uFEFF/, ''));
  }

  // ---------------------------------------------------------------- SOAP
  #soap = async (path, action, inner) => {
    const env = `<?xml version="1.0" encoding="UTF-8"?><soapenv:Envelope xmlns:soapenv="http://schemas.xmlsoap.org/soap/envelope/"><soapenv:Body>${inner}</soapenv:Body></soapenv:Envelope>`;
    let text;
    try { text = await this.#req('POST', path, { body: env, type: 'text/xml', soapAction: action, idempotent: action === 'getDataSetStatus' }); }
    catch (err) { if (err.status === 500) throw new OracleError(`${action}: SOAP fault${err.message.includes('(Oracle:') ? err.message.slice(err.message.indexOf(' (Oracle:')) : ''}`, { status: 500 }); throw err; }
    let doc; try { doc = xml.parse(text)?.Envelope?.Body; } catch { doc = null; }
    if (!doc) throw new OracleError(`${action}: unreadable SOAP response`);
    if (doc.Fault) throw new OracleError(`${action}: ${doc.Fault.faultstring ?? 'SOAP fault'}`);
    return doc;
  };

  soap = {
    upload: async (zipBuf, fileName) => {
      const f = (n, v) => `<ucm:Field name="${n}">${xmlEsc(v)}</ucm:Field>`;
      const doc = await this.#soap('/idcws/GenericSoapPort', 'urn:GenericSoap/GenericSoapOperation',
        `<ucm:GenericRequest xmlns:ucm="http://www.oracle.com/UCM" webKey="cs"><ucm:Service IdcService="CHECKIN_UNIVERSAL"><ucm:Document>` +
        f('dDocTitle', fileName) + f('dDocType', 'Document') + f('dSecurityGroup', 'FAFusionImportExport') + f('dDocAccount', 'hcm$/dataloader$/import$') +
        `<ucm:File name="primaryFile" href="${xmlEsc(fileName)}"><ucm:Contents>${zipBuf.toString('base64')}</ucm:Contents></ucm:File></ucm:Document></ucm:Service></ucm:GenericRequest>`);
      const fields = [].concat(doc.GenericResponse?.Service?.Document?.Field || []);
      const id = fields.find(x => x['@_name'] === 'dDocName')?.['#text'];
      if (!id) throw new OracleError('UCM upload returned no content id');
      return String(id);
    },
    createDataSet: async contentId => {
      const doc = await this.#soap('/hcmService/HCMDataLoader', 'importAndLoadData',
        `<typ:importAndLoadData xmlns:typ="${HDL_NS}"><typ:ContentId>${xmlEsc(contentId)}</typ:ContentId><typ:Parameters></typ:Parameters></typ:importAndLoadData>`);
      const id = doc.importAndLoadDataResponse?.result;
      if (id == null || id === '') throw new OracleError('importAndLoadData returned no process id');
      return String(id);
    },
    status: async processId => {
      const doc = await this.#soap('/hcmService/HCMDataLoader', 'getDataSetStatus',
        `<typ:getDataSetStatus xmlns:typ="${HDL_NS}"><typ:Parameters>ProcessId=${xmlEsc(processId)}</typ:Parameters></typ:getDataSetStatus>`);
      const ds = xml.parse(String(doc.getDataSetStatusResponse?.result ?? ''))?.DATA_SET_STATUS?.DATA_SET;
      if (!ds) throw new OracleError('getDataSetStatus returned no data set');
      const objects = [].concat(ds.BUSINESS_OBJECT || []).map(o => ({ id: null, name: o.NAME, file: o.DATA_FILE_NAME ?? null,
        total: num(o.LOAD?.TOTAL_COUNT ?? o.IMPORT?.TOTAL_COUNT), imported: num(o.IMPORT?.SUCCESS_COUNT), loaded: num(o.LOAD?.SUCCESS_COUNT),
        failed: num(o.LOAD?.ERROR_COUNT) + num(o.IMPORT?.ERROR_COUNT) }));
      return { state: soapState(ds.STATUS, objects), oracle_status: ds.STATUS ?? null, import_pct: null, load_pct: null, objects };
    },
    findByContent: async () => null,
    messages: async () => [] // SOAP status has counts only; line messages come from the pod's error report (not wired yet)
  };
}

const num = v => (v == null || v === '' ? 0 : Number(v) || 0);
// Oracle's explanation from an error body (JSON title/detail or a SOAP faultstring), masked and shortened.
function oracleDetail(text) {
  if (!text) return '';
  let d = '';
  try { const j = JSON.parse(text); d = [j.title, j.detail, j['o:errorDetails']?.[0]?.detail].filter(Boolean).join(': '); }
  catch { try { d = String(xml.parse(text)?.Envelope?.Body?.Fault?.faultstring ?? ''); } catch { d = ''; } }
  return maskMessage(d).slice(0, 300);
}
const sleep = ms => new Promise(r => setTimeout(r, ms));
function restState(code, importPct, objects) {
  switch (code) {
    case 'ORA_IN_QUEUE': return 'submitted';
    case 'ORA_IN_PROGRESS': return importPct == null ? (objects.length && objects.every(o => o.total && o.imported >= o.total) ? 'loading' : 'importing') : num(importPct) < 100 ? 'importing' : 'loading';
    case 'ORA_SUCCESS': return 'completed';
    // ORA_IN_ERROR is what a live pod reports when the data set stopped with errors (seen 2026-12-13 on the TEST pod).
    case 'ORA_WARNING': case 'ORA_ERROR': case 'ORA_IN_ERROR': return objects.some(o => o.loaded > 0) ? 'completed_with_errors' : 'failed';
    case 'ORA_STOPPED': return 'stopped';
    default: return null; // unknown code: the caller keeps the previous state and reports the raw code
  }
}
function soapState(s, objects) {
  switch (String(s).toUpperCase()) {
    case 'NOT_STARTED': return 'submitted';
    case 'IN_PROGRESS': return objects.some(o => o.imported >= o.total && o.total) ? 'loading' : 'importing';
    case 'COMPLETED': return 'completed';
    case 'COMPLETED_WITH_ERRORS': case 'ORA_WARNING': return objects.some(o => o.loaded > 0) ? 'completed_with_errors' : 'failed';
    case 'CANCELLED': case 'STOPPED': return 'stopped';
    case 'ERROR': case 'FAILED': return 'failed';
    default: return null;
  }
}
