// Rules in words (D-092): a person describes a check or a change in their own words, and DataWiz turns the sentence into one of
// its programmed rules. It works offline with DataWiz's built-in language understanding: no AI service, no key, and no data leaves.
// The sentence is only ever read here. What runs on the data is the programmed rule the person sees, tests and saves, so
// the same file always gives the same result. A sentence it can't turn into a rule is refused with examples, never guessed at.
import { DATE_FORMATS, normalizeFields } from './engine.js';

const NUM = { one: 1, a: 1, single: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10 };
const STOP = new Set(['code', 'name', 'date', 'number', 'id', 'type', 'the', 'of', 'effective', 'active', 'person']);
const camel = s => String(s).replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2');
const words = s => camel(s).toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
const num = s => NUM[String(s).toLowerCase()] ?? +s;

/** The template's fields named in the sentence, in order: { f, at, end } with positions in the sentence. */
function mentions(text, F) {
  const found = [], low = text.toLowerCase();
  const names = new Map(); // phrase → fields
  const add = (p, f, w) => { if (p.length < 2) return; if (!names.has(p)) names.set(p, { w, fs: new Set() }); const n = names.get(p); if (n.w === w) n.fs.add(f); else if (w > n.w) names.set(p, { w, fs: new Set([f]) }); };
  for (const f of F) {
    for (const s of [f.field_name, f.column_name]) { add(words(s), f, 3); add(words(s).replace(/ /g, ''), f, 3); }
    const ws = words(f.field_name).split(' ');
    if (f.data_type === 'date') { const k = ws.find(x => /^(start|end|from|to|hire|birth)$/.test(x)); if (k) for (const p of [`${k} date`, ...(k === 'birth' ? ['date of birth'] : []), k]) add(p, f, p === k ? 1 : 2); }
    for (const x of ws) if (!STOP.has(x) && x.length > 2) add(x, f, 1);
    if (ws.length > 1) add(ws.slice(-1)[0], f, 0);
  }
  const quoted = [...text.matchAll(/["“'‘]([^"”'’]*)["”'’]/g)].map(m => [m.index, m.index + m[0].length]);
  for (const [p, { w, fs }] of [...names].sort((a, b) => b[0].length - a[0].length || b[1].w - a[1].w)) {
    if (fs.size !== 1) continue; // a word that fits two fields names neither
    for (const m of low.matchAll(new RegExp(`(?<![a-z0-9])${p.split(' ').join('[ _-]*')}(?:s|es)?(?![a-z0-9])`, 'g'))) {
      const at = m.index, end = at + m[0].length;
      if (found.some(x => at < x.end && end > x.at) || quoted.some(([a, b]) => at >= a && end <= b)) continue;
      found.push({ f: [...fs][0], at, end, w });
    }
  }
  const best = Math.max(0, ...found.map(x => x.w));
  return found.filter(x => x.w >= Math.min(best, 1) || found.length === 1).sort((a, b) => a.at - b.at);
}
const uniq = a => [...new Set(a)];
const val = s => { const q = /["“'‘]([^"”'’]*)["”'’]/.exec(s); return (q ? q[1] : s).trim().replace(/^(the (value|text|code) |value |text |code )/i, '').replace(/[.;]+$/, '').trim(); };
const valueList = s => uniq(s.split(/\s*,\s*|\s*\/\s*|\s+or\s+|\s+and\s+/i).map(val).filter(Boolean));
const COMP = [[/(is |are |be |falls? |comes? )?(on or after|not (be )?(before|earlier than|less than|smaller than|prior to))|>=|at least/, '>='], [/(on or before|not (be )?(after|later than|greater than|more than))|<=/, '<='],
  [/before|earlier than|less than|smaller than|prior to|<(?!=)/, '<'], [/after|later than|greater than|more than|>(?!=)/, '>'], [/not (be )?(the same as|equal)|different|!=/, '!='], [/same as|equals?( to)?|=/, '=']];
const FLIP = { '<': '>=', '>': '<=', '<=': '>', '>=': '<', '=': '!=', '!=': '=' };
const OP = { '>=': 'on or after', '<=': 'on or before', '<': 'before', '>': 'after', '=': 'the same as', '!=': 'different from' };
const CW = { '=': 'is', '!=': 'is not', is_null: 'is empty', is_not_null: 'is not empty', in: 'is one of', starts_with: 'starts with', contains: 'contains' };

/** "Status is Y", "GradeName is empty", "SetCode = null" → { column1, condition, column2 } */
function clause(s, F) {
  const m = mentions(s, F)[0]; if (!m) return null;
  const rest = s.slice(m.end).trim(), c = (condition, column2 = '') => ({ column1: m.f.field_name, condition, column2 });
  if (/^(is |are |=\s*)?(not |non-?)(empty|blank|null|missing)|^has a value|^is (filled|given|present)/i.test(rest)) return c('is_not_null');
  if (/^(is |are |=\s*)?(left )?(empty|blank|null|missing)\b|^(is )?not (given|filled|present)|^has no value/i.test(rest)) return c('is_null');
  let x = /^(?:starts?|begins?) with (.+)$/i.exec(rest); if (x) return c('starts_with', val(x[1]));
  x = /^contains? (.+)$/i.exec(rest); if (x) return c('contains', val(x[1]));
  x = /^(?:is |are )?(?:one of|in|any of) (.+)$/i.exec(rest); if (x) return c('in', valueList(x[1]).join(','));
  x = /^(?:is not|isn'?t|!=|not equal to|<>) (.+)$/i.exec(rest); if (x) return c('!=', val(x[1]));
  x = /^(?:is equal to|equals?|is|are|=)\s*(.+)$/i.exec(rest); if (x) { const l = / or /i.test(x[1]) ? valueList(x[1]) : []; return l.length > 1 ? c('in', l.join(',')) : c('=', val(x[1])); }
  return null;
}
const say = c => `${c.column1} ${CW[c.condition]}${c.column2 ? ` ${c.column2}` : ''}`;
const EXAMPLES = {
  validation: ['Remove duplicate rows if all columns are the same', 'End date cannot be before start date', 'Dates for each grade code must be continuous with no gaps', 'Grade name is required', 'Status must be A or I', 'Grade code can be at most 30 characters', 'If status is I then end date is required', 'Only one row per grade code'],
  transform: ['If set code is empty use COMMON', 'Remove leading zeros from grade code', 'Copy grade code into grade name when it is empty', 'Convert status using the Status cross reference', 'Change grade name to upper case', 'Replace "Mgr" with "Manager" in grade name', 'Set status to A when end date is empty', 'Combine grade code and grade name with a space into grade name'] };

/**
 * A sentence as a rule. Returns { ok, rule, understood, notes } or { ok: false, message, examples }.
 * rule holds exactly what the rule form shows; understood says in words what it will do.
 */
export function interpretRule(kind, sentence, template = {}) {
  const raw = String(sentence ?? '').replace(/\s+/g, ' ').trim().slice(0, 1000), F = normalizeFields(template.fields);
  const no = (message, more) => ({ ok: false, message, examples: EXAMPLES[kind] || EXAMPLES.validation, ...more });
  if (!raw) return no('Describe the rule in a sentence.');
  if (!F.length) return no('Choose a template first, so DataWiz knows which fields you mean.');
  const said = /\b(?:error|message)\s*:\s*(.+)$/i.exec(raw), text = (said && kind === 'validation' ? raw.slice(0, said.index) : raw).replace(/^(please|kindly)\s+/i, '').replace(/[.;\s]+$/, ''), t = text.toLowerCase();
  const M = mentions(text, F), fs = uniq(M.map(m => m.f)), one = fs[0], dates = F.filter(f => f.data_type === 'date');
  const start = dates.find(f => /start|from/i.test(f.field_name)), end = dates.find(f => /end|to$/i.test(f.field_name)), keys = F.filter(f => f.key && f.data_type !== 'date').map(f => f.field_name);
  const base = kind === 'transform' ? { field: '', operation: 'default', column1: '', condition: '', column2: '', value: '', value_kind: 'text' } : { field: '', check_type: 'mandatory', expression: '', column1: '', condition: '', column2: '', value: '', error_message: '', severity: /\bwarn/i.test(t) ? 'warning' : 'error' };
  const ok = (r, name, understood, message, notes = []) => ({ ok: true, rule: { ...base, ...r, name: name.slice(0, 120), ...(kind === 'validation' ? { error_message: (said ? said[1] : message).trim().slice(0, 500) } : {}) }, understood, notes });
  const needField = () => no(`DataWiz couldn't tell which field you mean. Fields of this template: ${F.map(f => f.field_name).slice(0, 40).join(', ')}.`);
  return kind === 'transform' ? change() : check();

  function check() {
    let m;
    if (/duplicat|\bunique\b|\brepeat|more than once|same row|identical/.test(t)) {
      const whole = /\b(all|every|entire|whole|complete|full)\b[^.]{0,25}\b(column|field|row|data|record)|identical/.test(t) || !fs.length && !keys.length;
      const by = whole ? ['*'] : fs.length ? fs.map(f => f.field_name) : keys, keep = /\bremov|\bkeep\b|\bkept\b|\bdrop|\bdelete/.test(t) && !/report|flag/.test(t);
      return ok({ check_type: 'duplicate', field: whole ? '' : by[0], column1: by.join(','), value: keep ? 'keep_one' : '' }, 'Duplicate check', `Rows are duplicates when ${whole ? 'every column has the same value' : `${by.join(' and ')} ${by.length > 1 ? 'are' : 'is'} the same`}. ${keep ? 'The first is written to the load file; the copies are listed and left out.' : 'Every copy is shown as an error.'}`,
        keep ? 'Duplicate row, only kept 1 row in load file' : `Duplicate ${whole ? 'row' : by.join(' and ')}`, keep && !whole ? ['Copies are left out only when the whole row is identical. Rows that share the key but differ stay errors, for a person to decide.'] : []);
    }
    if (/continu|\bgaps?\b|overlap/.test(t)) {
      const s = fs.find(f => f.data_type === 'date' && f !== end) || start, e = fs.find(f => f.data_type === 'date' && f !== s) || end, by = fs.filter(f => f.data_type !== 'date').map(f => f.field_name), g = by.length ? by : keys;
      if (!s || !g.length) return no('Date continuity needs a start date and the field the history belongs to, such as Grade Code.');
      const only = /overlap/.test(t) && !/continu|\bgap/.test(t) || /gaps? (is|are) (ok|fine|allowed)/.test(t);
      return ok({ check_type: 'date_continuity', field: s.field_name, column1: g.join(','), column2: e?.field_name ?? '', condition: only ? 'no_overlap' : '' }, 'Date continuity', `For each ${g.join(' and ')}, rows are put in order of ${s.field_name}. Each one must start ${only ? `after ${e?.field_name ?? 'the previous row'} of the row before it` : `the day after ${e?.field_name ?? 'the previous row'} of the row before it`}.`, only ? 'The dates of two history rows overlap' : 'Date continuation error for history rows');
    }
    if ((m = /\b(?:only|at most|maximum(?: of)?|max|no more than)\s+(\d+|one|a single|single|two|three|four|five)\b(.*?)\b(?:per|for each|for every|for the same|in each)\b(.*)$/i.exec(text)) && !/character|digit|letter/.test(m[2])) {
      const by = uniq(mentions(m[3], F).map(x => x.f.field_name)); if (!by.length) return needField();
      const c = clause(m[2], F), n = num(m[1].replace(/^a /i, '')), eq = c && ['=', '!=', 'in', 'starts_with', 'contains', 'is_null', 'is_not_null'].includes(c.condition) ? c : null;
      if (!eq && mentions(m[2], F).length) return no(`Say which value of ${mentions(m[2], F)[0].f.field_name} to count, for example "only one row where ${mentions(m[2], F)[0].f.field_name} is X per ${by[0]}".`);
      return ok({ check_type: 'cross_record', column1: by.join(','), value: String(n), ...(eq ? { field: eq.column1, condition: eq.condition, expression: eq.column2 } : {}) }, `At most ${n} per ${by.join(' and ')}`, `At most ${n} row${n > 1 ? 's' : ''}${eq ? ` where ${say(eq)}` : ''} for each ${by.join(' and ')}.`, `More than ${n} row${n > 1 ? 's' : ''}${eq ? ` where ${say(eq)}` : ''} for the same ${by.join(' and ')}`);
    }
    if ((m = /^(?:if|when|where)\s+(.+?)(?:\s*,\s*(?:then\s+)?|\s+then\s+)(.+)$/i.exec(text))) {
      const c = clause(m[1], F), then = mentions(m[2], F)[0];
      if (c && then && /required|mandatory|must (be (given|filled|present)|have a value)|need|not (be )?(empty|blank|null|missing)/i.test(m[2])) return ok({ check_type: 'conditional', field: then.f.field_name, ...c }, `${then.f.field_name} needed when ${say(c)}`, `When ${say(c)}, ${then.f.field_name} must have a value.`, `${then.f.field_name} is required when ${say(c)}`);
      return no('DataWiz understood an "if" rule, but not both halves. Say: If FIELD is VALUE then FIELD is required.');
    }
    const dm = M.filter(x => x.f.data_type === 'date');
    const today = /\btoday\b|\bfuture\b|\bpast\b|current date/.exec(t);
    if (dm.length && (uniq(dm.map(x => x.f)).length > 1 || today || /\d{4}[/-]\d{1,2}[/-]\d{1,2}/.test(t))) {
      const a = dm[0], b = dm.find(x => x.f !== a.f), lit = /\d{4}[/-]\d{1,2}[/-]\d{1,2}/.exec(text), neg = /\b(can ?not|can't|cannot|must ?n[o']t|should ?n[o']t|must not|should not|may not|never|not allowed)\b/.test(t) || /^(flag|reject|find|show|report|error)\b/.test(t) || /\b(if|when|where)\b/.test(t) && !/\b(must|should)\b/.test(t);
      const mid = text.slice(a.end, b ? b.at : undefined).toLowerCase().replace(/\b(can ?not|can't|cannot|must not|mustn't|should not|shouldn't|may not|never)\b/g, '');
      let op = today && /future/.test(today[0]) && !b ? '>' : today && /past/.test(today[0]) && !b ? '<' : (COMP.find(([re]) => re.test(mid)) || COMP.find(([re]) => re.test(t.replace(/\b(can ?not|can't|cannot|must not|should not|never)\b/g, ''))))?.[1];
      if (op) {
        if (neg) op = FLIP[op];
        const other = b ? `{${b.f.field_name}}` : lit ? lit[0] : '{TODAY}', label = b ? b.f.field_name : lit ? lit[0] : 'today';
        const bad = { '>=': 'can not be before', '<=': 'can not be after', '<': 'must be before', '>': 'must be after', '=': 'must be the same as', '!=': 'must differ from' }[op], nice = f => camel(f.field_name).replace(/^Effective /, '');
        return ok({ check_type: 'date_compare', field: a.f.field_name, column1: a.f.field_name, condition: op, column2: other }, 'Date check', `${a.f.field_name} must be ${OP[op]} ${label}.`, `${nice(a.f)} ${bad} ${b ? nice(b.f).toLowerCase() : label}`);
      }
    }
    if (!one) return needField();
    const f = one.field_name, rest = text.slice(M[0].end);
    if ((m = /\b(exactly|at least|minimum(?: of)?|at most|maximum(?: of)?|max|up to|no more than|not (?:be )?(?:longer|more) than|longer than|under|within)?\s*(\d+)\s*(characters?|chars?|digits?|letters?|long)\b/i.exec(text))) {
      const k = (m[1] || 'at most').toLowerCase(), n = +m[2], cls = /digit/i.test(m[3]) ? '[0-9]' : /letter/i.test(m[3]) ? '[A-Za-z]' : '.';
      if (/exactly/.test(k) || (!m[1] && cls !== '.')) return ok({ check_type: 'pattern', field: f, expression: `^${cls}{${n}}$` }, `${f} length`, `${f} must be exactly ${n} ${m[3]}.`, `${f} must be exactly ${n} ${m[3]}`);
      if (/at least|minimum/.test(k)) return ok({ check_type: 'pattern', field: f, expression: `^${cls}{${n},}$` }, `${f} length`, `${f} must have at least ${n} ${m[3]}.`, `${f} must have at least ${n} ${m[3]}`);
      return cls === '.' ? ok({ check_type: 'max_length', field: f, value: String(n) }, `${f} length`, `${f} can have at most ${n} characters.`, `${f} is longer than ${n} characters`) : ok({ check_type: 'pattern', field: f, expression: `^${cls}{1,${n}}$` }, `${f} length`, `${f} can have at most ${n} ${m[3]}.`, `${f} can have at most ${n} ${m[3]}`);
    }
    const neg = /\b(not|no|never|without|can't|cannot)\b/i.test(rest);
    if (/e-?mail (address|format)|valid e-?mail/.test(t)) return ok({ check_type: 'pattern', field: f, expression: '^[^\\s@]+@[^\\s@]+\\.[^\\s@]+$' }, `${f} is an email address`, `${f} must look like an email address.`, `${f} is not an email address`);
    if (neg && /\bspaces?\b/.test(rest)) return ok({ check_type: 'pattern', field: f, expression: '^\\S*$' }, `${f} without spaces`, `${f} can't contain spaces.`, `${f} contains a space`);
    if (neg && /special char|symbol/.test(rest) || /alpha-?numeric|letters and (numbers|digits)/.test(t)) return ok({ check_type: 'pattern', field: f, expression: /space/.test(rest) ? '^[A-Za-z0-9 ]*$' : '^[A-Za-z0-9]*$' }, `${f} letters and numbers only`, `${f} can contain only letters and numbers${/space/.test(rest) ? ' and spaces' : ''}.`, `${f} contains a special character`);
    if (!neg && /only (digits|numbers)|(digits|numbers) only|numeric|\b(a|whole) number\b/.test(rest)) return ok({ check_type: 'data_type', field: f, expression: /whole|only|digits/.test(rest) ? 'integer' : 'number' }, `${f} is a number`, `${f} must be a ${/whole|only|digits/.test(rest) ? 'whole ' : ''}number.`, `${f} must be a number`);
    if (!neg && /only letters|letters only/.test(rest)) return ok({ check_type: 'pattern', field: f, expression: '^[A-Za-z ]*$' }, `${f} letters only`, `${f} can contain only letters and spaces.`, `${f} must contain only letters`);
    if (!neg && (m = /(?:starts?|begins?) with (.+)$/i.exec(rest))) { const v = val(m[1]); return ok({ check_type: 'pattern', field: f, expression: `^${v.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}` }, `${f} starts with ${v}`, `${f} must start with ${v}.`, `${f} must start with ${v}`); }
    if (/\boracle\b|\blookup\b|value ?set/.test(t) && !neg) { const lk = /(?:lookup|value ?set|list)\s+["“']?([A-Z][A-Z0-9_]{2,})/.exec(raw)?.[1] || /\b([A-Z][A-Z0-9]*_[A-Z0-9_]+)\b/.exec(raw)?.[1] || one.oracle_lookup; return lk ? ok({ check_type: 'lookup', field: f, expression: lk }, `${f} is in Oracle`, `${f} must be one of the approved Oracle values of ${lk}.`, `${f} is not a code in Oracle's ${lk}`) : no(`Say which Oracle lookup or value set holds the codes for ${f}, for example "lookup ACTIVE_INACTIVE".`); }
    if (/cross ?ref|x-?lookup|\bmapping\b/.test(t)) { const xl = /(?:using|in|through|with) (?:the )?["“']?([A-Za-z][\w]*)["”']? (?:cross|x-?lookup|mapping)/i.exec(text)?.[1] || one.xlookup; if (xl) return ok({ check_type: 'xref', field: f, expression: xl }, `${f} has a mapping`, `${f} must have a mapping in the ${xl} cross reference, or already be an Oracle code.`, `${f} has no mapping in ${xl}`); }
    if (/required|mandatory|must (be (given|filled|present|provided)|have a value)|should have a value|(not|never|n't|cannot)\s+(be\s+)?(left\s+)?(empty|blank|null|missing)|\b(is|if) (empty|blank|null|missing)\b|\bneeded\b/.test(t)) {
      if (fs.length > 1) return no('That names several fields. Make one rule for each, so each has its own message.');
      return ok({ check_type: 'mandatory', field: f }, `${f} is required`, `${f} must have a value.`, `Blank ${camel(f)}`);
    }
    if ((m = /\b(?:must|should|can|may)(?: only)? be(?: either| one of)?\s+(.+)$|\b(?:one of|allowed values?(?: are| is)?:?|only)\s+(.+)$|\bis(?: either| one of)\s+(.+)$/i.exec(rest)) && !neg) {
      const l = valueList((m[1] || m[2] || m[3]).replace(/^(either|one of|only)\s+/i, '')).filter(x => x.length <= 80);
      if (l.length && !/^(valid|correct|right|good|proper|unique|consistent|reasonable)\b/i.test(l[0]) && l.every(x => x.split(' ').length <= 4)) return ok({ check_type: 'allowed_values', field: f, value: l.join(',') }, `${f} allowed values`, `${f} must be ${l.length > 1 ? `one of ${l.join(', ')}` : l[0]}.`, `${f} must be ${l.join(' or ')}`);
    }
    return no('DataWiz didn\'t recognise a check in that sentence, so it made no rule. Try it like one of these, or fill in the form yourself.');
  }

  function change() {
    let m, body = text, cond = null;
    // A condition at the front ("If X is empty, …") or at the end ("… when X is empty").
    if ((m = /^(?:if|when|where)\s+(.+?)(?:\s*,\s*(?:then\s+)?|\s+then\s+|\s+(?=(?:set|use|put|fill|copy|make|default|replace|convert)\b))(.+)$/i.exec(text))) { cond = clause(m[1], F); if (!cond) return no('DataWiz didn\'t understand the condition. Say: If FIELD is empty, or If FIELD is VALUE.'); body = m[2]; }
    else if ((m = /^(.+?)\s+(?:if|when|where|whenever)\s+(.+)$/i.exec(text))) {
      const it = /^(?:it|it's|this|the field|the value)\b\s*(.+)$/i.exec(m[2]) || (/^(empty|blank|null|missing)$/i.test(m[2].trim()) ? [0, `is ${m[2].trim()}`] : null); body = m[1];
      if (it) cond = { self: true, ...(/empty|blank|null|missing/i.test(it[1]) ? { condition: 'is_null', column2: '' } : {}) }; else cond = clause(m[2], F);
      if (!cond || (cond.self && !cond.condition)) return no('DataWiz didn\'t understand the condition. Say: … when FIELD is empty, or … when FIELD is VALUE.');
    }
    const B = mentions(body, F), bf = uniq(B.map(x => x.f)), b = body.toLowerCase(), f0 = bf[0] || (cond?.column1 && F.find(f => f.field_name === cond.column1));
    const done = (r, name, what) => {
      if (r.operation === 'default' && !cond) cond = { self: true, condition: 'is_null', column2: '' };
      let c = cond ? (cond.self ? { column1: r.field, condition: cond.condition, column2: cond.column2 } : { column1: cond.column1, condition: cond.condition, column2: cond.column2 }) : {};
      const onlyEmpty = c.condition === 'is_null' && c.column1 === r.field;
      if (onlyEmpty && ['static', 'default'].includes(r.operation)) { r = { ...r, operation: 'default' }; c = {}; }
      return ok({ ...r, ...c }, name, `${cond ? `When ${say(onlyEmpty ? { column1: r.field, condition: 'is_null', column2: '' } : c)}, ` : ''}${what}${cond ? '' : ', in every row'}.`.replace(/^./, x => x.toUpperCase()), '', r.operation === 'static' && !cond ? [`This replaces ${r.field} in every row, also where the client gave a value. Add "when it is empty" to fill only the gaps.`] : []);
    };
    if (/leading zero|zeros? (at|from|in) the (start|front|beginning)/.test(b)) return f0 ? done({ operation: 'remove_leading_zeros', field: f0.field_name }, 'Remove leading zeros', `zeros at the start of ${f0.field_name} are removed (000123 becomes 123)`) : needField();
    if ((m = /(?:combine|join|concatenate|merge)\s+(.+?)\s+(?:into|to|in)\s+(?!between)([^,]+)$/i.exec(body))) {
      const parts = uniq(mentions(m[1], F).map(x => x.f.field_name)), to = mentions(m[2], F)[0]?.f; if (parts.length < 2 || !to) return no('Say which fields to combine and where: Combine grade code and set code with a dash into grade name.');
      const sep = /\b(?:with|by|using|separated by)\s+(?:a |an )?(.+)$/i.exec(m[1])?.[1]?.trim(), s = !sep ? '' : /^space/i.test(sep) ? ' ' : /^(dash|hyphen)/i.test(sep) ? '-' : /^underscore/i.test(sep) ? '_' : /^comma/i.test(sep) ? ', ' : /^slash/i.test(sep) ? '/' : val(sep);
      return done({ operation: 'formula', field: to.field_name, value_kind: 'formula', value: `CONCAT(${parts.map(p => `{${p}}`).join(s ? `, '${s.replace(/'/g, "''")}', ` : ', ')})` }, `Combine into ${to.field_name}`, `${to.field_name} becomes ${parts.join(s === ' ' ? ' + a space + ' : s ? ` + "${s}" + ` : ' + ')}`);
    }
    if ((m = /\breplace\s+(.+?)\s+(?:with|by)\s+(.+?)(?:\s+(?:in|from|on)\s+(?:the )?(.+))?$/i.exec(body))) { const f = (m[3] && mentions(m[3], F)[0]?.f) || f0; const o = val(m[1]), n = /^(nothing|blank|empty)$/i.test(val(m[2])) ? '' : val(m[2]); return f && o && !o.includes('|') ? done({ operation: 'replace', field: f.field_name, value: `${o}|${n}` }, `Replace in ${f.field_name}`, `"${o}" in ${f.field_name} becomes ${n ? `"${n}"` : 'nothing'}`) : needField(); }
    if (/cross ?ref|x-?lookup|\bmapping\b|legacy (code|value)/.test(b) && f0) { const xl = /(?:using|through|with|from|via|by) (?:the )?["“']?([A-Za-z]\w*)["”']? ?(?:cross|x-?lookup|mapping)/i.exec(body)?.[1] || f0.xlookup; return xl ? done({ operation: 'xref', field: f0.field_name, value: xl }, `${f0.field_name} to Oracle codes`, `${f0.field_name} is changed to the Oracle code given in the ${xl} cross reference; values without a mapping are kept and listed`) : no(`Say which cross reference to use, for example "Convert ${f0.field_name} using the Status cross reference".`); }
    if (/upper ?case|capital letters|capitals|uppercase/.test(b)) return f0 ? done({ operation: 'upper', field: f0.field_name }, `${f0.field_name} in capitals`, `${f0.field_name} is written in capital letters`) : needField();
    if (/lower ?case|small letters/.test(b)) return f0 ? done({ operation: 'lower', field: f0.field_name }, `${f0.field_name} in small letters`, `${f0.field_name} is written in small letters`) : needField();
    if (/\btrim\b|(extra|leading|trailing|unnecessary) spaces?|spaces? (at|from|around)/.test(b)) return f0 ? done({ operation: 'trim', field: f0.field_name }, `Trim ${f0.field_name}`, `spaces at the start and end of ${f0.field_name} are removed`) : needField();
    if ((m = /\bpad\b.*?(\d+)/.exec(b))) return f0 ? done({ operation: 'pad_left', field: f0.field_name, value: `${m[1]},0` }, `Pad ${f0.field_name}`, `${f0.field_name} gets zeros in front until it has ${m[1]} characters`) : needField();
    if ((m = /\b(?:first|keep the first|take the first)\s+(\d+)\s*(?:char|letter|digit)/.exec(b))) return f0 ? done({ operation: 'substring', field: f0.field_name, value: `1,${m[1]}` }, `Shorten ${f0.field_name}`, `only the first ${m[1]} characters of ${f0.field_name} are kept`) : needField();
    const fmt = DATE_FORMATS.find(x => b.includes(x.toLowerCase()));
    if (fmt && (one || f0)) { const f = bf.find(x => x.data_type === 'date') || f0; return f ? done({ operation: 'date_format', field: f.field_name, value: fmt }, `${f.field_name} format`, `${f.field_name} is read as ${fmt} and written as ${f.date_format || 'YYYY/MM/DD'}`) : needField(); }
    if ((m = /^(?:copy|use|take|put)\s+(.+?)\s+(?:in ?to|to|in|as|for)\s+(?:the )?(.+)$/i.exec(body))) { const a = mentions(m[1], F)[0]?.f, to = mentions(m[2], F)[0]?.f; if (to && a && a !== to) return done({ operation: 'copy', field: to.field_name, value: a.field_name, value_kind: 'field' }, `Copy to ${to.field_name}`, `${to.field_name} is copied from ${a.field_name}`); if (to && !a) return done({ operation: 'static', field: to.field_name, value: val(m[1]) }, `Set ${to.field_name}`, `${to.field_name} becomes ${val(m[1])}`); }
    if ((m = /^(?:set|make|fill|default|change|populate)\s+(.+?)\s+(?:to|as|with|=)\s+(.+)$/i.exec(body)) || (m = /^()(?:use|put|set it to|fill in|default to|copy)\s+(.+)$/i.exec(body)) || (m = /^(.+?)\s+(?:should be|becomes?|=|defaults? to|is always)\s+(.+)$/i.exec(body))) {
      const to = (m[1] && mentions(m[1], F)[0]?.f) || (cond?.column1 && F.find(f => f.field_name === cond.column1)); if (!to) return needField();
      const src = /["“']/.test(m[2]) ? null : mentions(m[2], F).find(x => x.f !== to && x.w >= 2)?.f, v = val(m[2]);
      if (src) return done({ operation: 'copy', field: to.field_name, value: src.field_name, value_kind: 'field' }, `Copy to ${to.field_name}`, `${to.field_name} is copied from ${src.field_name}`);
      if (v && v.length <= 200) return done({ operation: /^default/i.test(body) ? 'default' : 'static', field: to.field_name, value: v }, `${/^default/i.test(body) || cond ? 'Default' : 'Set'} ${to.field_name}`, `${to.field_name} becomes ${v}`);
    }
    return no('DataWiz didn\'t recognise a change in that sentence, so it made no rule. Try it like one of these, or fill in the form yourself.');
  }
}
export const promptExamples = kind => EXAMPLES[kind] || [];
