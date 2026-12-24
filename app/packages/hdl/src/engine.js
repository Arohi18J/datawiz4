// The configuration-driven engine (D-081). A file is processed only by its selected template and the project's approved
// configuration: header mapping, cross references, Oracle configuration values, validation rules and transformation
// rules. Nothing outside the template is looked at, so a PersonName file is never checked for address fields.
// The source records are never changed: transformations build derived records and record every change they make.
// Deterministic, no model, no arbitrary code: formulas use a small whitelist of functions.
import { objectChecks } from './objectrules.js';
import { parseDate, formatDate, hdlEscape } from './values.js';
import { learningChecks } from './learning.js';
import { flexOf, checkFlexTemplate, checkFlexRecord } from './flexfields.js';

export const DATA_TYPES = ['text', 'number', 'integer', 'date', 'boolean'];
export const DATE_FORMATS = ['YYYY/MM/DD', 'YYYY-MM-DD', 'YYYYMMDD', 'DD/MM/YYYY', 'MM/DD/YYYY', 'DD-Mon-YYYY'];
export const CONDITIONS = ['=', '!=', '<', '<=', '>', '>=', 'is_null', 'is_not_null', 'in', 'not_in', 'contains', 'starts_with'];
export const CHECK_TYPES = ['mandatory', 'data_type', 'max_length', 'pattern', 'allowed_values', 'duplicate', 'date_compare', 'date_continuity',
  'cross_record', 'conditional', 'lookup', 'xref'];
export const OPERATIONS = ['static', 'default', 'copy', 'xref', 'conditional', 'date_format', 'trim', 'upper', 'lower', 'remove_leading_zeros',
  'replace', 'substring', 'pad_left', 'formula'];
export const FUNCTIONS = ['CONCAT', 'UPPER', 'LOWER', 'TRIM', 'REMOVE_LEADING_ZEROS', 'SUBSTR', 'LEFT', 'RIGHT', 'REPLACE', 'COALESCE', 'LPAD', 'IF_EMPTY'];

const empty = v => v == null || String(v).trim() === '';
const str = v => (v == null ? '' : v instanceof Date ? v.toISOString().slice(0, 10) : String(v));
const fieldRef = s => { const m = /^\{([A-Za-z_][^{}|]*)\}$/.exec(String(s ?? '').trim()); return m ? m[1] : null; };
const list = s => String(s ?? '').split(',').map(x => x.trim()).filter(Boolean);

// ------------------------------------------------------------------ templates
/** A template's fields with every attribute set (the shape the Template Definition page edits). */
export function normalizeFields(fields) {
  return (fields || []).map((f, i) => ({
    field_name: String(f.field_name ?? '').trim(),
    input_type: f.input_type === 'fixed' ? 'fixed' : 'user',
    fixed_value: f.input_type === 'fixed' ? str(f.fixed_value) : '',
    default_value: f.input_type === 'fixed' ? '' : str(f.default_value ?? '').trim(),
    required: f.required === true || f.required === 'Y' || f.required === 'Yes',
    column_name: String(f.column_name ?? '').trim() || String(f.field_name ?? '').trim(),
    description: String(f.description ?? ''),
    length: Number.isFinite(+f.length) && +f.length > 0 ? Math.floor(+f.length) : null,
    data_type: DATA_TYPES.includes(f.data_type) ? f.data_type : 'text',
    date_format: DATE_FORMATS.includes(f.date_format) ? f.date_format : (f.data_type === 'date' ? 'YYYY/MM/DD' : ''),
    key: f.key === true || f.key === 'Y' || f.key === 'Yes',
    oracle_lookup: String(f.oracle_lookup ?? '').trim(),
    xlookup: String(f.xlookup ?? '').trim(),
    // Kept only where a field has them, so a template without them reads exactly as before.
    ...(f.value_set ? { value_set: String(f.value_set).trim(), value_set_type: String(f.value_set_type ?? '').trim() } : {}),
    ...(f.depends_on ? { depends_on: String(f.depends_on).trim() } : {}),
    ...(f.context_required === true ? { context_required: true } : {}),
    ...(Array.isArray(f.contexts) && f.contexts.length ? { contexts: f.contexts.map(c => String(c).slice(0, 120)).slice(0, 500) } : {}),
    order: i
  }));
}

/** What is wrong with a template definition (empty list when it can be saved). */
export function checkTemplate(t) {
  const out = [], fields = normalizeFields(t.fields), seen = new Set();
  if (!/^[A-Za-z][A-Za-z0-9]{0,79}$/.test(t.object_name ?? '')) out.push('the business object (component) name is letters and digits, as in the HDL METADATA line');
  if (!/^[A-Za-z0-9_-]{1,80}\.dat$/.test(t.dat_file ?? '')) out.push('the DAT file name ends in .dat, for example Grade.dat');
  if (!fields.length) out.push('add at least one field');
  if (t.operation === 'DELETE' && !fields.some(f => f.key)) out.push('a DELETE template needs the key fields that identify the record in Oracle');
  for (const f of fields) {
    if (!/^[A-Za-z][A-Za-z0-9_.()]{0,119}$/.test(f.field_name) && !flexOf(f.field_name)) out.push(`"${f.field_name}" is not an HDL attribute name`);
    if (seen.has(f.field_name.toLowerCase())) out.push(`${f.field_name} appears twice`); seen.add(f.field_name.toLowerCase());
    if (f.input_type === 'fixed' && empty(f.fixed_value)) out.push(`${f.field_name} is a fixed value but has no value`);
    if (f.input_type === 'fixed' && f.length && f.fixed_value.length > f.length) out.push(`${f.field_name}: the fixed value is longer than ${f.length}`);
  }
  out.push(...checkFlexTemplate(fields));
  return out;
}

// ------------------------------------------------------------------ header matching
const SYN = [['code', 'cd', 'id', 'number', 'no', 'num', 'nbr'], ['name', 'nm', 'desc', 'description', 'title', 'label'], ['date', 'dt'],
  ['start', 'begin', 'from', 'eff', 'effective'], ['end', 'to', 'until'], ['status', 'active', 'flag'], ['set', 'setid'],
  ['grade', 'designation', 'band', 'job', 'position'], ['person', 'employee', 'emp', 'worker', 'staff'], ['country', 'legislation', 'ctry']];
const canon = w => { for (const g of SYN) if (g.includes(w)) return g[0]; return w; };
const words = s => String(s ?? '').replace(/\*/g, '').replace(/([a-z0-9])([A-Z])/g, '$1 $2').toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
const tight = s => words(s).join('');
function similarity(a, b) {
  if (tight(a) && tight(a) === tight(b)) return 1;
  const A = new Set(words(a).map(canon)), B = new Set(words(b).map(canon));
  if (!A.size || !B.size) return 0;
  let n = 0; for (const w of A) if (B.has(w)) n++;
  return Math.min(0.95, (2 * n) / (A.size + B.size)); // only the same name is exact; synonyms always need a person
}

/**
 * Suggested source column for each template field. Exact names (field name or template column name, or a saved
 * approved mapping) are Suggested; partial matches are Needs Review, and so is any column that fits more than one
 * field (Designation Code could be a grade, job or position code). Nothing here is approved: a person confirms it.
 */
export function suggestHeaders(fields, headers, saved = []) {
  const F = normalizeFields(fields);
  const savedBy = new Map(saved.filter(m => m.source).map(m => [m.field, m.source]));
  const scores = F.map(f => headers.map(h => Math.max(similarity(f.field_name, h), similarity(f.column_name, h))));
  // A column is ambiguous for a field when another input field fits it almost as well (within 0.15), not merely partly.
  const rivals = (i, j) => F.filter((f, k) => k !== i && f.input_type === 'user' && scores[k][j] >= 0.5 && scores[k][j] >= scores[i][j] - 0.15).length;
  const used = new Set();
  return F.map((f, i) => {
    const base = { field: f.field_name, column_name: f.column_name, required: f.required, key: f.key, input_type: f.input_type };
    if (f.input_type === 'fixed') return { ...base, source: null, status: 'Fixed value', confidence: null, note: `Always ${f.fixed_value}` };
    const keep = savedBy.get(f.field_name);
    if (keep && headers.includes(keep)) { used.add(keep); return { ...base, source: keep, status: 'Suggested', confidence: 100, note: 'Saved mapping' }; }
    const ranked = headers.map((h, j) => ({ h, s: scores[i][j], rivals: rivals(i, j) })).filter(x => x.s >= 0.5 && !used.has(x.h)).sort((a, b) => b.s - a.s);
    const best = ranked[0];
    if (!best) return { ...base, source: null, status: f.required ? 'Needs Review' : 'Unmapped', confidence: 0, note: f.required ? 'Required: choose its column' : '' };
    used.add(best.h);
    const exact = best.s === 1 && !best.rivals;
    return { ...base, source: best.h, status: exact ? 'Suggested' : 'Needs Review', confidence: Math.round(best.s * 100),
      note: best.rivals ? `"${best.h}" could also be another field; confirm it` : exact ? '' : 'Partial match; confirm it',
      alternatives: ranked.slice(1, 4).map(x => x.h) };
  });
}

/**
 * A second look for fields the names did not settle: what the values look like. A column of dates fits a date field, and a
 * column whose values are known codes (the cross reference or Oracle's approved values) fits that field. Only where one
 * unused column fits, and always Needs Review: a person decides.
 */
export function suggestByValues(suggestions, fields, headers, rows, { xrefs = [], oracleValues = new Map() } = {}) {
  const F = new Map(normalizeFields(fields).map(f => [f.field_name, f])), used = new Set(suggestions.map(s => s.source).filter(Boolean)), ix = xrefIndex(xrefs), sample = rows.slice(0, 500);
  const share = (j, ok) => { const v = sample.map(r => r[j]).filter(x => !empty(x)); return v.length ? v.filter(ok).length / v.length : 0; };
  const cand = suggestions.filter(s => !s.source && s.input_type !== 'fixed').map(s => {
    const f = F.get(s.field), codes = f.oracle_lookup ? oracleValues.get(f.oracle_lookup.toUpperCase()) : undefined, xl = f.xlookup && ix.has(f.xlookup.toUpperCase());
    const test = xl || codes ? v => (codes?.has(str(v).trim().toUpperCase())) || (xl && (xlook(ix, f.xlookup, v, '') !== undefined || oracleCodesOf(ix, f.xlookup).has(str(v).trim().toUpperCase()))) : f.data_type === 'date' ? v => !!asDate(v, f.date_format) : null;
    const fit = test ? headers.filter((h, j) => !used.has(h) && share(j, test) >= 0.8) : [];
    return { s, fit, why: xl || codes ? `its values are known ${f.xlookup || f.oracle_lookup} codes` : 'it holds dates' };
  });
  const asked = new Map(); for (const c of cand) for (const h of c.fit) asked.set(h, (asked.get(h) || 0) + 1);
  return suggestions.map(s => { const c = cand.find(x => x.s === s); return c?.fit.length === 1 && asked.get(c.fit[0]) === 1 ? { ...s, source: c.fit[0], status: 'Needs Review', confidence: 60, note: `The name differs, but ${c.why}; confirm it` } : s; });
}

/** Problems that stop a mapping from being approved: required fields with no column, one column feeding two fields. */
export function checkMapping(fields, mappings, headers, coveredByRules = new Set()) {
  const F = normalizeFields(fields), by = new Map(mappings.map(m => [m.field, m.source || null])), out = [];
  for (const f of F) {
    if (f.input_type === 'fixed') continue;
    const src = by.get(f.field_name);
    if (src && !headers.includes(src)) out.push(`${f.field_name}: the column "${src}" is not in the file`);
    if (f.required && !src && !f.default_value && !coveredByRules.has(f.field_name)) out.push(`${f.field_name} is required and has no column (or default, or approved rule that fills it)`);
  }
  const count = new Map(); for (const [, s] of by) if (s) count.set(s, (count.get(s) || 0) + 1);
  for (const [s, n] of count) if (n > 1) out.push(`the column "${s}" is mapped to ${n} fields`);
  for (const m of mappings) if (!F.some(f => f.field_name === m.field)) out.push(`${m.field} is not a field of this template`);
  return out;
}

/**
 * What reading the file takes off a value: spaces before and after it. It is part of the column mapping an approver
 * approves (shown there with its count), and each one is listed in the change log: nothing is taken off unseen (D-110).
 */
export function spacesRemoved(table, mappings) {
  const idx = new Map(table.columns.map((c, i) => [c, i])), out = [];
  const pairs = mappings.filter(m => m.source && idx.has(m.source)).map(m => [m.field, idx.get(m.source)]);
  table.rows.forEach((r, k) => { for (const [f, i] of pairs) { const v = str(r[i]); if (v !== v.trim()) out.push({ row: k + 2, field: f, rule: SPACES, before: v, after: v.trim() }); } });
  return out;
}
export const SPACES = 'Spaces around the value removed', DATE_WRITTEN = 'Date written in the template\'s format';
/** Dates that go into the HDL file in another way than they stand in the record (2026/1/5 is written 2026/01/05). */
export function datesWritten(template, records) {
  const F = normalizeFields(template.fields).filter(f => f.data_type === 'date' && f.input_type === 'user'), out = [];
  for (const rec of records) for (const f of F) { const v = str(rec[f.field_name]).trim(), p = v && asDate(v, f.date_format); if (p) { const w = formatDate(p, f.date_format); if (w !== v) out.push({ row: rec.__row, field: f.field_name, rule: DATE_WRITTEN, before: v, after: w }); } }
  return out;
}
/** Records with only the template's mapped fields (row = the source row number, header is row 1). */
export function mapRecords(table, mappings) {
  const idx = new Map(table.columns.map((c, i) => [c, i]));
  const pairs = mappings.filter(m => m.source && idx.has(m.source)).map(m => [m.field, idx.get(m.source)]);
  return table.rows.map((r, k) => { const o = { __row: k + 2 }; for (const [f, i] of pairs) o[f] = str(r[i]).trim(); return o; });
}

// ------------------------------------------------------------------ values
// Oracle takes dates up to 4712/12/31 (end of time), so the engine's own parser allows years 1000-4712; the
// legacy-file reader (values.js) keeps its 1900-2100 range for catching typos in source files.
const MONS = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 };
function pdate(value, fmt) {
  const v = str(value).trim(); let x, y, m, d;
  switch (fmt) {
    case 'YYYY/MM/DD': x = /^(\d{4})\/(\d{1,2})\/(\d{1,2})$/.exec(v); if (x) [y, m, d] = [+x[1], +x[2], +x[3]]; break;
    case 'YYYY-MM-DD': x = /^(\d{4})-(\d{1,2})-(\d{1,2})(?:[T ].*)?$/.exec(v); if (x) [y, m, d] = [+x[1], +x[2], +x[3]]; break;
    case 'YYYYMMDD': x = /^(\d{4})(\d{2})(\d{2})$/.exec(v); if (x) [y, m, d] = [+x[1], +x[2], +x[3]]; break;
    case 'DD/MM/YYYY': x = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/.exec(v); if (x) [d, m, y] = [+x[1], +x[2], +x[3]]; break;
    case 'MM/DD/YYYY': x = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/.exec(v); if (x) [m, d, y] = [+x[1], +x[2], +x[3]]; break;
    case 'DD-Mon-YYYY': x = /^(\d{1,2})[- ]([a-z]{3})[a-z]*[- ](\d{4})$/i.exec(v); if (x) [d, m, y] = [+x[1], MONS[x[2].toLowerCase()], +x[3]]; break;
    default: return parseDate(v, fmt);
  }
  if (!(y >= 1000 && y <= 4712 && m >= 1 && m <= 12 && d >= 1)) return null;
  const dim = [31, (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0 ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][m - 1];
  return d <= dim ? { y, m, d } : null;
}
function asDate(v, fmt) {
  if (v instanceof Date) return { y: v.getUTCFullYear(), m: v.getUTCMonth() + 1, d: v.getUTCDate() };
  const s = str(v).trim(); if (!s) return null;
  for (const f of [fmt, 'YYYY/MM/DD', 'YYYY-MM-DD'].filter(Boolean)) { const p = pdate(s, f); if (p) return p; }
  return null;
}
const today = () => { const d = new Date(); return { y: d.getFullYear(), m: d.getMonth() + 1, d: d.getDate() }; };
const dnum = p => p.y * 10000 + p.m * 100 + p.d;
function compare(a, op, b) {
  const x = str(a).trim(), y = str(b).trim();
  switch (op) {
    case 'is_null': return !x;
    case 'is_not_null': return !!x;
    case 'in': return list(y).map(s => s.toUpperCase()).includes(x.toUpperCase());
    case 'not_in': return !list(y).map(s => s.toUpperCase()).includes(x.toUpperCase());
    case 'contains': return x.toUpperCase().includes(y.toUpperCase());
    case 'starts_with': return x.toUpperCase().startsWith(y.toUpperCase());
  }
  const da = asDate(x), db = asDate(y);
  let c;
  if (da && db) c = dnum(da) - dnum(db);
  else if (x !== '' && y !== '' && !isNaN(+x) && !isNaN(+y)) c = +x - +y;
  else c = x.toUpperCase() < y.toUpperCase() ? -1 : x.toUpperCase() > y.toUpperCase() ? 1 : 0;
  return { '=': c === 0, '!=': c !== 0, '<': c < 0, '<=': c <= 0, '>': c > 0, '>=': c >= 0 }[op] ?? false;
}
/** column1 <condition> column2, where column2 is a literal or {Field}; no column1 means the rule always applies. */
function holds(rec, column1, condition, column2) {
  if (!column1) return true;
  const ref = fieldRef(column2);
  const left = column1.includes('(') ? evalFormula(parseFormula(column1), rec) : rec[column1]; // SUBSTR(GradeCode,1,1) = 0
  return compare(left, condition || '=', ref ? rec[ref] : column2);
}

// ------------------------------------------------------------------ formulas (whitelisted functions only)
export function parseFormula(src) {
  let i = 0; const s = String(src);
  const ws = () => { while (/\s/.test(s[i] ?? '')) i++; };
  function expr() {
    ws();
    if (s[i] === "'") { let v = ''; i++; while (i < s.length) { if (s[i] === "'" && s[i + 1] === "'") { v += "'"; i += 2; } else if (s[i] === "'") break; else v += s[i++]; } if (s[i] !== "'") throw new Error('a text value is not closed with \''); i++; return { t: 'lit', v }; }
    if (s[i] === '{') { const j = s.indexOf('}', i); if (j < 0) throw new Error('a {Field} is not closed'); const f = s.slice(i + 1, j).trim(); i = j + 1; if (!/^[A-Za-z_][^{}|]*$/.test(f)) throw new Error(`{${f}} is not a field name`); return { t: 'field', f }; }
    const num = /^-?\d+(\.\d+)?/.exec(s.slice(i)); if (num) { i += num[0].length; return { t: 'lit', v: num[0] }; }
    const name = /^[A-Z_]+/i.exec(s.slice(i)); if (!name) throw new Error(`unexpected "${s.slice(i, i + 10)}"`);
    const bare = /^[A-Za-z_][\w.]*/.exec(s.slice(i))[0];
    if (!/^\s*\(/.test(s.slice(i + bare.length))) { i += bare.length; return { t: 'field', f: bare }; }
    const fn = name[0].toUpperCase(); i += name[0].length; ws();
    if (!FUNCTIONS.includes(fn)) throw new Error(`${fn} is not an allowed function (allowed: ${FUNCTIONS.join(', ')})`);
    if (s[i] !== '(') throw new Error(`${fn} needs (…)`); i++;
    const args = []; ws();
    if (s[i] !== ')') for (;;) { args.push(expr()); ws(); if (s[i] === ',') { i++; continue; } if (s[i] === ')') break; throw new Error(`expected , or ) in ${fn}`); }
    i++; return { t: 'call', fn, args };
  }
  const tree = expr(); ws(); if (i < s.length) throw new Error(`unexpected "${s.slice(i, i + 10)}" after the formula`);
  return tree;
}
const formulaFields = n => (n.t === 'field' ? [n.f] : n.t === 'call' ? n.args.flatMap(formulaFields) : []);
function evalFormula(node, rec) {
  if (node.t === 'lit') return node.v;
  if (node.t === 'field') return str(rec[node.f]);
  const a = node.args.map(n => evalFormula(n, rec));
  switch (node.fn) {
    case 'CONCAT': return a.join('');
    case 'UPPER': return (a[0] ?? '').toUpperCase();
    case 'LOWER': return (a[0] ?? '').toLowerCase();
    case 'TRIM': return (a[0] ?? '').trim();
    case 'REMOVE_LEADING_ZEROS': return (a[0] ?? '').replace(/^0+(?=.)/, '');
    case 'SUBSTR': return (a[0] ?? '').substr(Math.max(0, (+a[1] || 1) - 1), a[2] == null ? undefined : +a[2]);
    case 'LEFT': return (a[0] ?? '').slice(0, +a[1] || 0);
    case 'RIGHT': return (+a[1] || 0) ? (a[0] ?? '').slice(-(+a[1])) : '';
    case 'REPLACE': return (a[0] ?? '').split(a[1] ?? '').join(a[2] ?? '');
    case 'COALESCE': return a.find(x => !empty(x)) ?? '';
    case 'LPAD': return (a[0] ?? '').padStart(+a[1] || 0, a[2] || ' ');
    case 'IF_EMPTY': return empty(a[0]) ? (a[1] ?? '') : a[0];
  }
  return '';
}

// ------------------------------------------------------------------ cross references
/** Cross-reference index: xlookup → country ('' = any) → legacy value (upper case) → Oracle code. */
export function xrefIndex(rows) {
  const ix = new Map(); ix.refs = new Map(); // refs: the mapping row behind a value, for the audit trail
  for (const r of rows || []) {
    const x = r.xlookup.toUpperCase();
    if (!ix.has(x)) ix.set(x, new Map());
    const c = ix.get(x); const cc = r.country || '';
    if (!c.has(cc)) c.set(cc, new Map());
    for (const k of [r.legacy_code, r.legacy_name].filter(Boolean)) { const v = String(k).trim().toUpperCase(); c.get(cc).set(v, r.oracle_code); ix.refs.set(`${x}\u0001${cc}\u0001${v}`, r); }
  }
  return ix;
}
/** A mapping for one country applies to that country only; one without a country applies to any. */
function xlook(ix, xlookup, value, country) {
  const c = ix.get(String(xlookup).toUpperCase()); if (!c) return undefined;
  const v = str(value).trim().toUpperCase() || '(BLANK)';
  if (country && c.get(country)?.has(v)) return c.get(country).get(v);
  return c.get('')?.get(v);
}
/** The mapping row xlook used: its id and approval go into the audit trail. */
function xref(ix, xlookup, value, country) {
  const x = String(xlookup).toUpperCase(), v = str(value).trim().toUpperCase() || '(BLANK)';
  return (country && ix.refs.get(`${x}\u0001${country}\u0001${v}`)) || ix.refs.get(`${x}\u0001\u0001${v}`) || null;
}
const oracleCodesOf = (ix, xlookup) => { const c = ix.get(String(xlookup).toUpperCase()); const s = new Set(); if (c) for (const m of c.values()) for (const v of m.values()) s.add(String(v).toUpperCase()); return s; };

// ------------------------------------------------------------------ transformations
/** The action and reason table for a template that has an action field: a legacy pair gives the Oracle pair. */
function actionIndex(F, actions, ruled) {
  const names = new Set(actions.map(a => a.xlookup.toUpperCase())), has = f => f.xlookup && names.has(f.xlookup.toUpperCase());
  const action = F.find(f => f.input_type === 'user' && /action/i.test(f.field_name) && !/reason/i.test(f.field_name) && (has(f) || f.field_name === 'ActionCode'));
  if (!actions.length || !action || ruled.has(action.field_name)) return null;
  const reason = F.find(f => f.input_type === 'user' && /reason/i.test(f.field_name) && (has(f) || f.field_name === 'ReasonCode')), list = has(action) ? actions.filter(a => a.xlookup.toUpperCase() === action.xlookup.toUpperCase()) : actions;
  return { action: action.field_name, reason: reason && !ruled.has(reason.field_name) ? reason.field_name : null, named: has(action) ? action.xlookup : '', map: new Map(list.map(a => [`${a.legacy_action.trim()}\u0001${(a.legacy_reason || '').trim()}`.toUpperCase(), a])),
    codes: new Set(list.map(a => a.oracle_action.toUpperCase())), reasons: new Set(list.map(a => (a.oracle_reason || '').toUpperCase())) };
}
/** A rule's problems before it can be saved (formulas parse, operations have what they need). */
export function checkTransformRule(r, fieldNames = []) {
  const out = [];
  if (!OPERATIONS.includes(r.operation)) out.push(`unknown operation ${r.operation}`);
  if (!r.field) out.push('choose the field it sets');
  else if (fieldNames.length && !fieldNames.includes(r.field)) out.push(`${r.field} is not a field of the template`);
  if (r.column1 && r.condition && !CONDITIONS.includes(r.condition)) out.push(`unknown condition ${r.condition}`);
  if (['static', 'default', 'conditional'].includes(r.operation) && r.value_kind !== 'field' && r.value_kind !== 'formula' && r.value === '' && r.operation !== 'conditional') out.push('give the value');
  if (r.operation === 'copy' && !r.value) out.push('name the field it copies from');
  if (r.operation === 'xref' && !r.value) out.push('name the cross reference (Xlookup)');
  if (r.operation === 'date_format' && !DATE_FORMATS.concat('EXCEL_SERIAL').includes(r.value)) out.push(`the source date format is one of ${DATE_FORMATS.join(', ')}`);
  const formula = (s, what) => { try { const no = formulaFields(parseFormula(s)).filter(f => fieldNames.length && !fieldNames.includes(f)); if (no.length) out.push(`${what}: ${no.join(', ')} is not a field of the template (put text in 'single quotes')`); } catch (e) { out.push(`${what}: ${e.message}`); } };
  if (r.operation === 'formula' || r.value_kind === 'formula') formula(r.value, 'formula');
  if (String(r.column1 ?? '').includes('(')) formula(r.column1, 'Column1');
  if (r.operation === 'substring' && !/^\d+\s*,\s*\d+$/.test(r.value)) out.push('substring value is start,length (for example 1,3)');
  if (r.operation === 'pad_left' && !/^\d+\s*,\s*.$/.test(r.value)) out.push('pad value is length,character (for example 6,0)');
  if (r.operation === 'replace' && !String(r.value).includes('|')) out.push('replace value is old|new');
  return out;
}

/**
 * Applies the active rules in sequence to copies of the records. Returns the derived records, every change made
 * (row, field, rule, before, after), and the values a cross-reference rule could not map (kept as they were).
 */
export function transform(records, rules, { xrefs = [], actions = [], fields = [], pending = null } = {}) {
  const ix = xrefIndex(xrefs), px = xrefIndex(pending?.xrefs ?? []);
  const active = rules.filter(r => r.active).sort((a, b) => (a.sequence ?? 10) - (b.sequence ?? 10) || String(a.name).localeCompare(String(b.name)));
  const compiled = active.map(r => ({ r, f: r.operation === 'formula' || r.value_kind === 'formula' ? parseFormula(r.value) : null }));
  const F = normalizeFields(fields), dateFmt = Object.fromEntries(F.map(f => [f.field_name, f.date_format || 'YYYY/MM/DD']));
  const changes = [], missing = [], applied = Object.fromEntries(active.map(r => [r.name, 0]));
  const defaults = F.filter(f => f.default_value);
  // A field with an Xlookup in the template is converted by that cross reference, unless an approved rule already does it.
  const AUTO = 'Template cross reference', ruled = new Set(active.filter(r => r.operation === 'xref').map(r => r.field));
  const auto = F.filter(f => f.input_type === 'user' && f.xlookup && (ix.has(f.xlookup.toUpperCase()) || px.has(f.xlookup.toUpperCase())) && !ruled.has(f.field_name));
  const A = actionIndex(F, actions, ruled), P = pending?.actions?.length ? actionIndex(F, pending.actions, ruled) : null;
  // A mapping that exists but no approver approved: the value stays as the client sent it, and is reported as waiting (D-110).
  const waits = (xl, v, cc) => { const h = xlook(px, xl, v, cc); return h !== undefined && h !== v ? { pending: true, suggestion: h } : {}; };
  if (auto.length || A) applied[AUTO] = 0;
  if (defaults.length) applied['Template default'] = 0;
  // What each change rests on: the rule or mapping used and who approved it when (the audit trail of D-110).
  const by = ref => (ref?.id ? { rule_id: ref.id, approved_by: ref.approved_by ?? null, approved_at: ref.approved_at ?? null } : {});
  const out = records.map(src => {
    const rec = { ...src }, put = (field, after, ref) => { const before = str(rec[field]); if (after !== before) { rec[field] = after; changes.push({ row: rec.__row, field, rule: AUTO, before, after, ...by(ref) }); applied[AUTO]++; } };
    for (const f of auto) {
      const before = str(rec[f.field_name]), cc = str(rec.LegislationCode || rec.Country || rec.CountryCode).toUpperCase(), hit = xlook(ix, f.xlookup, before, cc);
      if (hit !== undefined) put(f.field_name, hit, xref(ix, f.xlookup, before, cc));
      else if (!empty(before) && !oracleCodesOf(ix, f.xlookup).has(before.toUpperCase())) missing.push({ row: rec.__row, field: f.field_name, xlookup: f.xlookup, value: before, country: cc, rule: AUTO, ...waits(f.xlookup, before, cc) });
    }
    if (P) {
      const a = str(rec[P.action]).trim(), r = P.reason ? str(rec[P.reason]).trim() : '', key = `${a}\u0001${r}`.toUpperCase(), any = `${a}\u0001`.toUpperCase(), h = P.map.get(key) || P.map.get(any);
      if (h && !(A && (A.map.has(key) || A.map.has(any))) && h.oracle_action !== a) missing.push({ row: rec.__row, field: P.action, xlookup: h.xlookup, value: r ? `${a} / ${r}` : a, country: '', rule: AUTO, pending: true, suggestion: h.oracle_action });
    }
    if (A) {
      const a = str(rec[A.action]).trim(), r = A.reason ? str(rec[A.reason]).trim() : '', both = A.map.get(`${a}\u0001${r}`.toUpperCase()), any = A.map.get(`${a}\u0001`.toUpperCase());
      const hit = both || any;
      if (hit) {
        put(A.action, hit.oracle_action, hit); if (both && A.reason && both.oracle_reason) put(A.reason, both.oracle_reason, both);
        if (!both && r && !A.reasons.has(r.toUpperCase())) missing.push({ row: rec.__row, field: A.reason, xlookup: hit.xlookup, value: r, country: '', rule: AUTO });
      } else if (a && A.named && !A.codes.has(a.toUpperCase()) && !missing.some(m => m.pending && m.row === rec.__row && m.field === A.action)) missing.push({ row: rec.__row, field: A.action, xlookup: A.named, value: r ? `${a} / ${r}` : a, country: '', rule: AUTO });
    }
    // The template's own defaults (shown and approved with the mapping) fill blank values first, and are recorded too.
    for (const f of defaults) if (empty(rec[f.field_name])) { changes.push({ row: rec.__row, field: f.field_name, rule: 'Template default', before: str(rec[f.field_name]), after: f.default_value }); rec[f.field_name] = f.default_value; applied['Template default']++; }
    for (const { r, f } of compiled) {
      if (!holds(rec, r.column1, r.condition, r.column2)) continue;
      const before = str(rec[r.field]);
      const valueOf = () => (f ? evalFormula(f, rec) : r.value_kind === 'field' ? str(rec[r.value]) : str(r.value));
      let after = before, ref = r;
      switch (r.operation) {
        case 'static': case 'conditional': after = valueOf(); break;
        case 'default': if (empty(before)) after = valueOf(); break;
        case 'copy': after = str(rec[r.value]); break;
        case 'formula': after = valueOf(); break;
        case 'trim': after = before.trim(); break;
        case 'upper': after = before.toUpperCase(); break;
        case 'lower': after = before.toLowerCase(); break;
        case 'remove_leading_zeros': after = before.replace(/^0+(?=.)/, ''); break;
        case 'replace': { const [o, n = ''] = String(r.value).split('|'); after = before.split(o).join(n); break; }
        case 'substring': { const [st, ln] = String(r.value).split(',').map(x => +x.trim()); after = before.substr(Math.max(0, st - 1), ln); break; }
        case 'pad_left': { const [ln, ch] = String(r.value).split(','); after = before ? before.padStart(+ln, ch.trim() || ' ') : before; break; }
        case 'date_format': { const p = pdate(before, r.value); if (p) after = formatDate(p, dateFmt[r.field]); break; }
        case 'xref': {
          const [xl, cf] = String(r.value).split('@');
          const hit = xlook(ix, xl, before, cf ? str(rec[cf]).toUpperCase() : '');
          if (hit !== undefined) { after = hit; ref = xref(ix, xl, before, cf ? str(rec[cf]).toUpperCase() : '') ?? r; }
          else if (!empty(before) && !oracleCodesOf(ix, xl).has(before.toUpperCase())) missing.push({ row: rec.__row, field: r.field, xlookup: xl, value: before, country: cf ? str(rec[cf]) : '', rule: r.name, ...waits(xl, before, cf ? str(rec[cf]).toUpperCase() : '') });
          break;
        }
      }
      if (after !== before) { rec[r.field] = after; changes.push({ row: rec.__row, field: r.field, rule: r.name, before, after, ...by(ref) }); applied[r.name]++; }
    }
    return rec;
  });
  return { records: out, changes, missing, applied };
}

// ------------------------------------------------------------------ validation
/** Problems with a validation rule before it can be saved. */
export function checkValidationRule(r, fieldNames = []) {
  const out = [], known = f => !fieldNames.length || fieldNames.includes(f);
  if (!CHECK_TYPES.includes(r.check_type)) out.push(`unknown check type ${r.check_type}`);
  if (!r.error_message) out.push('give the error message people will see');
  const needField = ['mandatory', 'data_type', 'max_length', 'pattern', 'allowed_values', 'conditional', 'lookup', 'xref', 'date_continuity'];
  if (needField.includes(r.check_type) && !r.field) out.push('choose the field');
  for (const f of [r.field, ...(['duplicate', 'cross_record', 'date_continuity'].includes(r.check_type) ? list(r.column1) : r.column1 ? [r.column1] : [])].filter(Boolean))
    if (!known(f) && !(f === '*' && r.check_type === 'duplicate')) out.push(`${f} is not a field of the template`);
  if (r.check_type === 'pattern') { try { new RegExp(r.expression); } catch { out.push('the pattern is not a valid regular expression'); } }
  if (r.check_type === 'date_compare' && (!r.column1 || !r.column2 || !CONDITIONS.slice(0, 6).includes(r.condition))) out.push('a column comparison needs Column1, a condition (= != < <= > >=) and Column2');
  if (r.check_type === 'duplicate' && !list(r.column1).length) out.push('list the fields that make a record a duplicate in Column1');
  if (r.check_type === 'cross_record' && (!list(r.column1).length || !/^\d+$/.test(r.value))) out.push('cross-record needs the grouping fields (Column1) and the most allowed (Value)');
  if (r.check_type === 'conditional' && (!r.column1 || !r.condition)) out.push('conditional needs Column1 and a condition');
  if (r.check_type === 'date_continuity' && !list(r.column1).length) out.push('date continuity needs the grouping fields in Column1');
  if (['lookup', 'xref'].includes(r.check_type) && !r.expression) out.push(`${r.check_type === 'lookup' ? 'the Oracle lookup or value set' : 'the cross reference'} name goes in Expression`);
  if (r.condition && !CONDITIONS.includes(r.condition)) out.push(`unknown condition ${r.condition}`);
  return out;
}

/** The one code a wrong value most likely stands for: its name in Oracle, or the same text written another way. Shown, never applied. */
export function suggestCode(rows, v) {
  if (!rows?.length) return undefined;
  const t = s => str(s).toUpperCase().replace(/[^A-Z0-9]/g, ''), x = t(v), on = rows.filter(r => r.enabled !== false); if (!x) return undefined;
  const hit = on.filter(r => t(r.oracle_name) === x || t(r.oracle_code) === x || t(r.description) === x), codes = [...new Set((hit.length ? hit : x.length >= 3 ? on.filter(r => t(r.oracle_name).startsWith(x)) : []).map(r => r.oracle_code))];
  return codes.length === 1 ? codes[0] : undefined;
}
const isoOf = p => `${String(p.y).padStart(4, '0')}-${String(p.m).padStart(2, '0')}-${String(p.d).padStart(2, '0')}`;
function rowDate(rec, byName) { const f = byName.get('EffectiveStartDate'), v = f ? (f.input_type === 'fixed' ? f.fixed_value : rec.EffectiveStartDate) : '', p = v ? asDate(v, f.date_format) : null; return p ? isoOf(p) : null; }
/**
 * Dated records of one thing: an end before its start, two lines for the same record on the same day without a sequence, a
 * sequence that repeats or skips, and a "latest change" flag that is not on the last one. Only where the template has these fields.
 */
function dateSequences(F, records, valueOf, add, ownRule = false) {
  const by = new Map(F.map(f => [f.field_name, f])), S = by.get('EffectiveStartDate'), E = by.get('EffectiveEndDate'), Q = by.get('EffectiveSequence'), L = by.get('EffectiveLatestChange'), I = by.get('SourceSystemId');
  if (!S) return;
  const val = (rec, f) => (f ? str(valueOf(rec, f)).trim() : ''), at = (rec, f) => { const v = val(rec, f); return v ? asDate(v, f.date_format) : null; };
  const groups = new Map();
  for (const rec of records) {
    const s = at(rec, S), e = at(rec, E); if (!ownRule && s && e && dnum(e) < dnum(s)) add(rec, 'EffectiveEndDate', 'Template', 'date_sequence', `EffectiveEndDate ${val(rec, E)} is before EffectiveStartDate ${val(rec, S)}`);
    const id = val(rec, I).toUpperCase(); if (!id || !s || S.input_type === 'fixed') continue;
    const k = `${id}\u0001${dnum(s)}`; if (!groups.has(k)) groups.set(k, []); groups.get(k).push(rec);
  }
  // Oracle reads an empty end date as "for ever" (D-120): with a later row of the same record in the file, the two overlap.
  if (E) {
    const days = new Map(); for (const k of groups.keys()) { const [id, d] = k.split('\u0001'); if (!days.has(id)) days.set(id, []); days.get(id).push(+d); }
    for (const [k, g] of groups) {
      const [id, d] = k.split('\u0001'), next = Math.min(...days.get(id).filter(x => x > +d)); if (!Number.isFinite(next)) continue;
      const nextRec = groups.get(`${id}\u0001${next}`)[0];
      for (const rec of g) { const e = at(rec, E); if (val(rec, L).toUpperCase() !== 'N' && (!e || dnum(e) >= next)) add(rec, 'EffectiveEndDate', 'Template', 'date_sequence', `${e ? `ends ${val(rec, E)}` : 'has no end date'}, but row ${nextRec.__row} changes the same record from ${val(nextRec, S)}: Oracle refuses overlapping dates. End this row the day before`, Q ? 'error' : 'warning'); }
    }
  }
  for (const g of groups.values()) {
    const first = g[0], same = g.length > 1, seq = g.map(r => +val(r, Q) || 0);
    if (same && (!Q || new Set(seq).size < g.length)) { for (const rec of g) add(rec, Q ? 'EffectiveSequence' : 'EffectiveStartDate', 'Template', 'date_sequence', `rows ${g.map(r => r.__row).join(', ')} are the same record (${val(first, I)}) on the same day${Q ? ' with the same sequence; number the changes of one day 1, 2, 3 in EffectiveSequence' : ''}`); continue; }
    // Oracle: a change that is not the last of its day ends on the day it starts.
    if (L && E) for (const rec of g) { const e = at(rec, E); if (val(rec, L).toUpperCase() === 'N' && (!e || dnum(e) !== dnum(at(rec, S)))) add(rec, 'EffectiveEndDate', 'Template', 'date_sequence', `a change that is not the last of its day (EffectiveLatestChange N) ends on the day it starts, ${val(rec, S)}`); }
    if (!Q || !seq.some(Boolean)) continue;
    const order = g.map((rec, i) => ({ rec, n: seq[i] })).sort((a, b) => a.n - b.n);
    order.forEach((x, i) => { if (same && x.n !== i + 1) add(x.rec, 'EffectiveSequence', 'Template', 'date_sequence', `the changes of one day are numbered 1, 2, 3 without gaps; this one is ${x.n} and should be ${i + 1}`); });
    if (L) order.forEach((x, i) => { const last = i === order.length - 1, v = val(x.rec, L).toUpperCase(); if (same && v && (v === 'Y') !== last) add(x.rec, 'EffectiveLatestChange', 'Template', 'date_sequence', last ? 'the last change of the day has EffectiveLatestChange Y' : 'only the last change of the day has EffectiveLatestChange Y; this earlier one has N'); });
  }
}

/**
 * Checks records against the template (required, data type, length, date format, Oracle lookups, cross references)
 * and the configured rules. Only the template's fields are checked. Returns issues and a summary; nothing is changed.
 * oracleValues: Map lookup name (upper case) → Set of approved Oracle codes (upper case). standardValues: the same from
 * DataWiz's own list, used only for warnings when a lookup has no approved Oracle values.
 */
export function validateRecords(records, template, rules = [], { xrefs = [], oracleValues = new Map(), standardValues = new Map(), stage = 'final', filled = new Set(), touched = new Set() } = {}) {
  const F = normalizeFields(template.fields), byName = new Map(F.map(f => [f.field_name, f]));
  const keys = F.filter(f => f.key).map(f => f.field_name);
  const ix = xrefIndex(xrefs);
  const issues = [];
  const keyOf = rec => keys.map(k => str(rec[k])).filter(Boolean).join(' / ') || `row ${rec.__row}`;
  // Before transformations (pre-validation), a template check on a field an active rule changes is only a warning:
  // the rule may fix it, and the final validation after the transformations decides.
  const add = (rec, field, rule, check, message, severity = 'error', value, suggestion) => {
    const soft = stage !== 'final' && rule === 'Template' && severity === 'error' && touched.has(field);
    issues.push({ row: rec.__row, record: keyOf(rec), field, rule, check, message: soft ? `${message} (an active transformation rule changes ${field}; checked again after it runs)` : message,
      value: value === undefined ? str(rec[field] ?? '') : str(value), severity: soft ? 'warning' : severity, ...(suggestion ? { suggestion } : {}) });
  };
  const valueOf = (rec, f) => (f.input_type === 'fixed' ? f.fixed_value : rec[f.field_name]);

  // 1. What the template itself says.
  for (const rec of records) for (const f of F) {
    const v = str(valueOf(rec, f)).trim();
    if (!v) { if (f.required && !(stage !== 'final' && (f.default_value || filled.has(f.field_name)))) add(rec, f.field_name, 'Template', 'mandatory', `${f.field_name} is required`); continue; }
    if (f.length && v.length > f.length) add(rec, f.field_name, 'Template', 'max_length', `${f.field_name} is ${v.length} characters; Oracle takes up to ${f.length}`);
    if (f.data_type === 'number' && isNaN(+v)) add(rec, f.field_name, 'Template', 'data_type', `${f.field_name} must be a number`);
    if (f.data_type === 'integer' && !/^-?\d+$/.test(v)) add(rec, f.field_name, 'Template', 'data_type', `${f.field_name} must be a whole number`);
    if (f.data_type === 'boolean' && !/^(Y|N|YES|NO|TRUE|FALSE|0|1)$/i.test(v)) add(rec, f.field_name, 'Template', 'data_type', `${f.field_name} must be Y or N`);
    if (f.data_type === 'date' && !(stage === 'final' ? pdate(v, f.date_format) : asDate(v, f.date_format)))
      add(rec, f.field_name, 'Template', 'data_type', `${f.field_name} is not a date in ${f.date_format}${stage === 'final' ? '' : ' (an approved date-format rule can convert it)'}`);
    const setName = f.oracle_lookup || f.value_set;
    if (setName) {
      const codes = oracleValues.get(setName.toUpperCase()), rows = oracleValues.details?.get(setName.toUpperCase()), what = f.oracle_lookup ? f.oracle_lookup : `value set ${setName}`, check = f.oracle_lookup ? 'lookup' : 'value_set';
      const viaXref = f.xlookup && xlook(ix, f.xlookup, v, '') !== undefined;
      if (codes && !codes.has(v.toUpperCase()))
        add(rec, f.field_name, 'Template', check, viaXref ? `${v} is a legacy value; the ${f.xlookup} cross reference maps it to an ${f.oracle_lookup || setName} code` : `${v} is not a code in Oracle's ${what}`, viaXref && stage !== 'final' ? 'warning' : 'error', undefined, viaXref ? undefined : suggestCode(rows, v));
      else if (rows && !(viaXref && stage !== 'final')) {
        // The code exists: is it switched on, valid on this row's date, and allowed under the value it depends on?
        const all = rows.filter(r => r.oracle_code.toUpperCase() === v.toUpperCase()), on = all.filter(r => r.enabled !== false), day = rowDate(rec, byName);
        const live = on.filter(r => !day || ((!r.start_date || r.start_date <= day) && (!r.end_date || day <= r.end_date)));
        if (all.length && !on.length) add(rec, f.field_name, 'Template', check, `${v} is switched off in Oracle's ${what}`);
        else if (on.length && !live.length) add(rec, f.field_name, 'Template', check, `${v} is in Oracle's ${what} only ${on[0].start_date ? `from ${on[0].start_date}` : ''}${on[0].end_date ? ` to ${on[0].end_date}` : ''}, and this row starts on ${day}`);
        else if (live.some(r => r.parent_value)) {
          const p = F.find(x => f.depends_on && (x.field_name === f.depends_on || flexOf(x.field_name)?.attribute === f.depends_on) && flexOf(x.field_name)?.code === flexOf(f.field_name)?.code), pv = p ? str(valueOf(rec, p)).trim() : '';
          if (p && !live.some(r => r.parent_value.toUpperCase() === pv.toUpperCase())) add(rec, f.field_name, 'Template', check, pv ? `${v} is not allowed with ${p.column_name || p.field_name} "${pv}"; Oracle allows it with ${[...new Set(live.map(r => r.parent_value))].slice(0, 5).join(', ')}` : `${v} depends on ${p.column_name || p.field_name}, which is empty`);
        }
      }
    }
  }
  if (F.some(f => flexOf(f.field_name))) for (const rec of records) checkFlexRecord(F, f => valueOf(rec, f), (field, check, message, severity = 'error', suggestion) => add(rec, field, 'Template', check, message, severity, undefined, suggestion));
  // A rule of the project that already compares the two dates says it in the project's own words; it is not said twice.
  const ownRule = rules.some(r => r.active !== false && r.check_type === 'date_compare' && [r.column1, r.column2].every(c => ['EffectiveStartDate', 'EffectiveEndDate'].includes(String(c ?? '').replace(/[{}]/g, ''))));
  dateSequences(F, records, valueOf, add, ownRule);

  // A lookup with no approved Oracle values cannot be checked: say so, and point out values outside DataWiz's standard
  // list. Warnings only, because the standard list is not this client's Oracle.
  for (const f of F) {
    const name = f.oracle_lookup?.toUpperCase();
    if (!name || oracleValues.has(name) || rules.some(r => r.active !== false && r.field === f.field_name && r.check_type === 'lookup')) continue;
    const used = records.filter(rec => str(valueOf(rec, f)).trim());
    if (!used.length) continue;
    issues.push({ row: null, record: '', field: f.field_name, rule: 'Template', check: 'lookup', message: `No approved Oracle values for ${f.oracle_lookup} have been imported, so ${f.field_name} was not checked against Oracle`, value: '', severity: 'warning' });
    const std = standardValues.get(name);
    if (std) for (const rec of used) { const v = str(valueOf(rec, f)).trim(); if (stage !== 'final' && f.xlookup && xlook(ix, f.xlookup, v, '') !== undefined) continue; if (!std.has(v.toUpperCase())) add(rec, f.field_name, 'Template', 'lookup', `${v} is not in DataWiz's standard list for ${f.oracle_lookup}; check that Oracle has this code`, 'warning', v); }
  }

  // A value set DataWiz has no values of: a table or a query decides them in Oracle, or nobody read them yet. Said once.
  for (const f of F) {
    if (!f.value_set || f.oracle_lookup || oracleValues.has(f.value_set.toUpperCase()) || f.value_set_type === 'format' || !records.some(rec => str(valueOf(rec, f)).trim())) continue;
    issues.push({ row: null, record: '', field: f.field_name, rule: 'Template', check: 'value_set', value: '', severity: 'warning', message: f.value_set_type === 'table' ? `Unable to verify: the value set ${f.value_set} is filled by a query in Oracle, so ${f.column_name || f.field_name} is checked by Oracle when it loads` : `Unable to verify: the values of ${f.value_set} have not been read from Oracle and approved, so ${f.column_name || f.field_name} was not checked` });
  }

  // 2. Configured rules (active, for this template or for all, and for the record's country where one is set).
  const applies = (r, rec) => !r.country || str(rec[r.country_field || 'LegislationCode']).toUpperCase() === r.country;
  for (const r of rules.filter(x => x.active !== false)) {
    const msg = r.error_message, sev = r.severity || 'error';
    const recs = r.country ? records.filter(rec => applies(r, rec)) : records;
    const f = r.field;
    switch (r.check_type) {
      case 'mandatory': for (const rec of recs) if (empty(rec[f])) add(rec, f, r.name, r.check_type, msg, sev); break;
      case 'max_length': for (const rec of recs) if (str(rec[f]).length > (+r.value || +r.expression || Infinity)) add(rec, f, r.name, r.check_type, msg, sev); break;
      case 'data_type': for (const rec of recs) {
        const v = str(rec[f]).trim(); if (!v) continue;
        const t = r.expression || r.value || 'text';
        const bad = t === 'number' ? isNaN(+v) : t === 'integer' ? !/^-?\d+$/.test(v) : t === 'date' ? !asDate(v, byName.get(f)?.date_format) : false;
        if (bad) add(rec, f, r.name, r.check_type, msg, sev);
      } break;
      case 'pattern': { const re = new RegExp(r.expression); for (const rec of recs) { const v = str(rec[f]); if (v && !re.test(v)) add(rec, f, r.name, r.check_type, msg, sev); } break; }
      case 'allowed_values': { const ok = new Set(list(r.value || r.expression).map(x => x.toUpperCase())); for (const rec of recs) { const v = str(rec[f]).trim(); if (v && !ok.has(v.toUpperCase())) add(rec, f, r.name, r.check_type, msg, sev); } break; }
      case 'conditional': for (const rec of recs) if (holds(rec, r.column1, r.condition, r.column2) && empty(rec[f])) add(rec, f, r.name, r.check_type, msg, sev); break;
      case 'date_compare': for (const rec of recs) {
        // Column2 is a field, TODAY, or a value typed in. The condition says what must be true or, as "error_when", the error itself.
        const n2 = fieldRef(r.column2) || r.column2, now = fieldRef(r.column2) === 'TODAY', isField = byName.has(n2) || n2 in rec, v2 = isField ? rec[n2] : r.column2, t1 = byName.get(r.column1)?.data_type;
        const a = asDate(rec[r.column1], byName.get(r.column1)?.date_format), b = now ? today() : asDate(v2, byName.get(isField ? n2 : r.column1)?.date_format) || (isField ? null : asDate(v2));
        if (empty(rec[r.column1]) || (!now && empty(v2))) continue;
        if ((!a || !b) && (now || t1 === 'date' || byName.get(n2)?.data_type === 'date')) continue;
        const c = a && b ? dnum(a) - dnum(b) : 0, holdsTrue = a && b ? { '=': c === 0, '!=': c !== 0, '<': c < 0, '<=': c <= 0, '>': c > 0, '>=': c >= 0 }[r.condition] : compare(rec[r.column1], r.condition, v2);
        if (r.value === 'error_when' ? holdsTrue : !holdsTrue) add(rec, r.column1, r.name, r.check_type, msg, sev, `${str(rec[r.column1])} / ${fieldRef(r.column2) === 'TODAY' ? 'today' : str(rec[fieldRef(r.column2) || r.column2] ?? r.column2)}`);
      } break;
      case 'lookup': { const E = String(r.expression).toUpperCase(), codes = (r.country && oracleValues.get(`${E}@${r.country}`)) || oracleValues.get(E);
        if (!codes) { if (recs.length) issues.push({ row: null, record: '', field: f, rule: r.name, check: 'lookup', message: `No approved Oracle values for ${r.expression} have been imported, so ${f} was not checked against it`, value: '', severity: 'warning' }); break; }
        for (const rec of recs) { const v = str(rec[f]).trim(); if (v && !codes.has(v.toUpperCase())) add(rec, f, r.name, r.check_type, msg, sev); } break; }
      case 'xref': { const known = oracleCodesOf(ix, r.expression);
        for (const rec of recs) { const v = str(rec[f]).trim(); if (v && xlook(ix, r.expression, v, r.country || '') === undefined && !known.has(v.toUpperCase())) add(rec, f, r.name, r.check_type, msg, sev); } break; }
      case 'duplicate': {
        const all = F.length ? F.filter(x => x.input_type === 'user').map(x => x.field_name) : Object.keys(recs[0] || {}).filter(k => k !== '__row');
        const by = r.column1 === '*' ? all : list(r.column1), label = rec => by.slice(0, 4).map(x => str(rec[x])).join(' / '), seen = new Map();
        for (const rec of recs) { const k = by.map(x => str(rec[x]).trim().toUpperCase()).join('\u0001'); if (!seen.has(k)) seen.set(k, []); seen.get(k).push(rec); }
        for (const g of seen.values()) {
          if (g.length < 2) continue;
          // keep_one: only rows identical in every template field are reduced to the first; rows that differ stay errors.
          const whole = rec => JSON.stringify(F.map(x => str(rec[x.field_name]).trim()));
          if (r.value === 'keep_one' && g.every(rec => whole(rec) === whole(g[0])))
            for (const rec of g.slice(1)) add(rec, by[0], r.name, r.check_type, `${msg} (same as row ${g[0].__row}, which is kept)`, 'skip', label(rec));
          else for (const rec of g) add(rec, by[0], r.name, r.check_type, msg, sev, label(rec));
        }
        break;
      }
      case 'cross_record': {
        // Group by Column1; count the records where Field <condition> Expression (all records when no Field); more than Value is an error.
        const by = list(r.column1), max = +r.value, groups = new Map();
        for (const rec of recs) {
          if (f && !compare(rec[f], r.condition || '=', fieldRef(r.expression) ? rec[fieldRef(r.expression)] : r.expression)) continue;
          const k = by.map(x => str(rec[x]).trim().toUpperCase()).join('\u0001'); if (!groups.has(k)) groups.set(k, []); groups.get(k).push(rec);
        }
        for (const g of groups.values()) if (g.length > max) for (const rec of g) add(rec, f || by[0], r.name, r.check_type, msg, sev, by.map(x => str(rec[x])).join(' / '));
        break;
      }
      case 'date_continuity': {
        // Group by Column1, order by Field (start date); each row must start the day after the previous one ends (Column2,
        // the end date). Condition "no_overlap" allows gaps; the default allows neither gaps nor overlaps.
        const by = list(r.column1), endF = r.column2, groups = new Map(), fmt = byName.get(f)?.date_format;
        for (const rec of recs) { const k = by.map(x => str(rec[x]).trim().toUpperCase()).join('\u0001'); if (!groups.has(k)) groups.set(k, []); groups.get(k).push(rec); }
        for (const g of groups.values()) {
          if (g.length < 2) continue;
          const rows = g.map(rec => ({ rec, s: asDate(rec[f], fmt), e: endF ? asDate(rec[endF], byName.get(endF)?.date_format) : null })).filter(x => x.s).sort((a, b) => dnum(a.s) - dnum(b.s));
          for (let k = 1; k < rows.length; k++) {
            const prev = rows[k - 1], cur = rows[k];
            const prevEnd = prev.e ? Date.UTC(prev.e.y, prev.e.m - 1, prev.e.d) : Date.UTC(cur.s.y, cur.s.m - 1, cur.s.d) - 86400000;
            const next = Date.UTC(cur.s.y, cur.s.m - 1, cur.s.d);
            const gap = next - prevEnd > 86400000, overlap = next <= prevEnd || dnum(cur.s) === dnum(prev.s);
            if (overlap || (gap && r.condition !== 'no_overlap')) add(cur.rec, f, r.name, r.check_type, msg, sev, `${str(prev.rec[f])}${endF ? `–${str(prev.rec[endF])}` : ''} then ${str(cur.rec[f])}`);
          }
        }
        break;
      }
    }
  }
  // 3. Oracle's own rules for the object (Learning: publish dates, capacities, offering number length, D-103).
  learningChecks(template.object_name, records, (rec, field, check, message, value) => add(rec, field, 'Oracle', check, message, 'error', value));
  if (template.operation !== 'DELETE') objectChecks(template.object_name, records, (rec, field, check, message, severity = 'error') => add(rec, field, 'Oracle', check, message, severity));
  const rowsWith = sev => new Set(issues.filter(i => i.severity === sev && i.row != null).map(i => i.row));
  const errRows = rowsWith('error'), warnRows = rowsWith('warning'), skipRows = [...rowsWith('skip')].filter(x => !errRows.has(x));
  const byRule = {}; for (const i of issues) byRule[`${i.rule}: ${i.check}`] = (byRule[`${i.rule}: ${i.check}`] || 0) + 1;
  return { issues, summary: { records: records.length, with_errors: errRows.size, with_warnings: [...warnRows].filter(x => !errRows.has(x)).length,
    valid: records.length - errRows.size - skipRows.length, removed: skipRows.length, errors: issues.filter(i => i.severity === 'error').length, warnings: issues.filter(i => i.severity === 'warning').length, by_rule: byRule } };
}

// ------------------------------------------------------------------ reconciliation, field by field
/** Two values of one field are the same when they mean the same: dates in any format, numbers by value, text as written. */
export function sameValue(f, a, b) {
  const x = str(a).trim(), y = str(b).trim(); if (x === y) return true;
  if (f.data_type === 'date') { const p = asDate(a, f.date_format), q = asDate(b, f.date_format); return !!p && !!q && dnum(p) === dnum(q); }
  return ['number', 'integer'].includes(f.data_type) && !!x && !!y && +x === +y;
}
/** What the differences of each field have in common, so one cause is read once and not row by row. diffs: [[field, sent, oracle]] */
export function explainDifferences(diffs) {
  const by = new Map(); for (const [f, s, o] of diffs) { if (!by.has(f)) by.set(f, []); by.get(f).push([str(s).trim(), str(o).trim()]); }
  return [...by].map(([field, l]) => {
    const every = fn => l.every(([s, o]) => fn(s, o)), pairs = new Set(l.map(x => x.join('\u0001')));
    const why = every((s, o) => !o) ? 'Oracle has no value. The field may not have been loaded, or the report leaves it out.' : every(s => !s) ? 'The file had no value; Oracle has one, perhaps its own default.'
      : every((s, o) => s.toUpperCase() === o.toUpperCase()) ? 'Only capital and small letters differ.' : every((s, o) => s.replace(/\s+/g, '') === o.replace(/\s+/g, '')) ? 'Only spaces differ.' : every((s, o) => s.replace(/^0+/, '') === o.replace(/^0+/, '')) ? 'Only zeros at the start differ.'
      : pairs.size === 1 ? `Always "${l[0][0]}" in the file and "${l[0][1]}" in Oracle. A code and its name, or one wrong setting, looks like this.` : new Set(l.map(x => x[1])).size === 1 && l.length > 1 ? `Oracle has "${l[0][1]}" in all of them.` : 'The values differ from record to record; check them one by one.';
    return { field, count: l.length, why };
  }).sort((a, b) => b.count - a.count);
}

// ------------------------------------------------------------------ HDL
/** The .dat text for one template's records: METADATA from the template's fields in order, one MERGE per record. */
export function buildDat(template, records, { owner = null } = {}) {
  // MERGE lines carry every field; DELETE lines carry only the key fields that identify the record in Oracle.
  const op = template.operation === 'DELETE' ? 'DELETE' : 'MERGE';
  // Oracle's delete examples give the record's source key and its effective start date with the key.
  const all = normalizeFields(template.fields).filter(f => op === 'MERGE' || f.key || /^(SourceSystemOwner|SourceSystemId|EffectiveStartDate)$/.test(f.field_name));
  // Flexfield columns nobody filled stay out (D-119): Oracle checks every name in the METADATA line, so one segment it does
  // not know (another country's, say) would stop the whole file for a value that is not even there.
  const has = f => (f.input_type === 'fixed' ? !!str(f.fixed_value).trim() : records.some(r => str(r[f.field_name]).trim())), flex = new Map(all.map(f => [f, flexOf(f.field_name)]));
  const usedFlex = new Set(all.filter(f => flex.get(f) && has(f)).map(f => flex.get(f).code));
  const F = all.filter(f => { const x = flex.get(f); return !x || (x.type === 'context' ? usedFlex.has(x.code) : has(f)); });
  // A line that names its parent by source key (PositionId(SourceSystemId)) needs the owner of that key too. With no
  // SourceSystemOwner of its own, Oracle refuses the line ("...not a source system owner to uniquely reference..."), so the
  // owner goes in the matching ...(SourceSystemOwner) column, as Oracle's message says (D-106).
  const names = new Set(F.map(f => f.field_name)), extra = new Map();
  if (owner && !names.has('SourceSystemOwner')) for (const f of F) { const m = /^(.*)\(SourceSystemId\)$/.exec(f.field_name); if (m && !names.has(`${m[1]}(SourceSystemOwner)`)) extra.set(f.field_name, `${m[1]}(SourceSystemOwner)`); }
  const meta = ['METADATA', template.object_name, ...F.flatMap(f => (extra.has(f.field_name) ? [f.field_name, extra.get(f.field_name)] : [f.field_name]))].join('|');
  const lines = records.map(rec => [op, template.object_name, ...F.flatMap(f => {
    let v = f.input_type === 'fixed' ? f.fixed_value : str(rec[f.field_name]).trim();
    if (f.data_type === 'date' && v) { const p = asDate(v, f.date_format); if (p) v = formatDate(p, f.date_format); }
    return extra.has(f.field_name) ? [hdlEscape(v), v ? hdlEscape(owner) : ''] : [hdlEscape(v)];
  })].join('|'));
  return [meta, ...lines].join('\n') + '\n';
}

/** A client-facing CSV template: input fields only; required ones start with *; Oracle or friendly column names. */
export function csvTemplate(template, options) {
  const q = s => (/[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s);
  return clientColumns(template, options).map(c => q(c.header)).join(',') + '\n';
}
/** The columns a client fills in: User Input fields only, and a * on the headers of the mandatory ones. */
export function clientColumns(template, { names = 'oracle', skip = new Set(), optional = new Set() } = {}) {
  return normalizeFields(template.fields).filter(f => f.input_type === 'user' && !skip.has(f.field_name)).map(f => {
    const must = !!f.required && !f.default_value && !optional.has(f.field_name), name = names === 'friendly' ? f.column_name : f.field_name;
    return { header: `${must ? '*' : ''}${name}`, name, must, field: f };
  });
}

/** A date in the given format (or common ISO forms), as {y, m, d}, or null. */
export function readDate(v, fmt) { return asDate(v, fmt) || asDate(v, 'YYYY-MM-DD') || asDate(v, 'YYYY/MM/DD') || null; }
