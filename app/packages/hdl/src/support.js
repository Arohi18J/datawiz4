// The business-object registry for the guided workflow (catalog/support.json): what each object supports, which Oracle
// keys find an existing record on update, the Excel template's columns and sample records. Adding an object later is a
// catalog entry plus (optionally) a support entry; nothing here names objects in code.
import { readFileSync } from 'node:fs';
import { wordsFor } from './validate.js';

const SUPPORT = JSON.parse(readFileSync(new URL('../catalog/support.json', import.meta.url), 'utf8'));
/** Where loaded objects live in Oracle's tables (catalog/oracle_tables.json), for the BIP reconciliation query. */
export const ORACLE_TABLES = JSON.parse(readFileSync(new URL('../catalog/oracle_tables.json', import.meta.url), 'utf8'));
export const LEVELS = SUPPORT.levels;
export const supportOf = name => SUPPORT.objects[name] ?? null;
const title = s => String(s).replace(/(^|\s)\S/g, c => c.toUpperCase());
const nounOf = name => String(name).replace(/([a-z])([A-Z])/g, '$1 $2');

/** Operations an object offers: create always; update only where DataWiz knows the user keys Oracle finds records by. */
export function operationsFor(catalog, name) {
  const layout = catalog.layouts?.[name];
  const s = supportOf(name);
  return ['create', ...(s?.update?.user_keys?.length && layout?.components?.length === 1 ? ['update'] : [])];
}

/** Every object a person can pick: built in, from the project's Oracle templates, and planned ones (shown, not offered). */
export function objectGuide(catalog) {
  const out = [];
  for (const [name, o] of Object.entries(catalog.objects)) {
    const s = supportOf(name), custom = !!o.template;
    const level = custom ? 'custom' : s?.level ?? 'preview';
    out.push({ name, label: s?.label ?? o.label ?? nounOf(name), level, level_text: LEVELS[level], description: s?.description ?? (custom ? 'From the template your Oracle instance generated.' : ''),
      file: o.file, wave: o.wave, operations: operationsFor(catalog, name), required: o.attributes.filter(a => a.required).length, attributes: o.attributes.length, selectable: true });
  }
  for (const [name, s] of Object.entries(SUPPORT.objects)) if (!catalog.objects[name])
    out.push({ name, label: s.label ?? nounOf(name), level: s.level, level_text: LEVELS[s.level], description: s.description ?? '', operations: [], selectable: false });
  const rank = { ready: 0, preview: 1, custom: 2, planned: 3 };
  return out.sort((a, b) => rank[a.level] - rank[b.level] || a.label.localeCompare(b.label));
}

/**
 * The catalog as an operation sees it. update: an object's record is found by Oracle's user keys, so only those and the
 * date the change takes effect are required, and no default is filled in (a default would overwrite the value Oracle holds:
 * ActiveStatus=A would reactivate an inactive grade, a 1951 start date would rewrite history).
 */
export function forOperation(catalog, operation, names) {
  if (operation !== 'update') return catalog;
  const c = Object.create(catalog);
  c.objects = { ...catalog.objects };
  c.userKeys = { ...(catalog.userKeys || {}) };
  for (const name of names || Object.keys(catalog.objects)) {
    const s = supportOf(name), o = catalog.objects[name];
    if (!o || !s?.update?.user_keys?.length) continue;
    const req = new Set(s.update.required), keys = new Set(s.update.user_keys);
    c.objects[name] = { ...o, operation: 'update', attributes: o.attributes.map(a => {
      const x = { ...a, required: req.has(a.path) };
      if (!keys.has(a.path)) delete x.default;
      return x;
    }) };
    c.userKeys[name] = s.update.user_keys;
  }
  return c;
}

/** Plain column headings for the Excel template, unique within the object (Grade Code, Set Code, Effective Start Date). */
export function templateColumns(catalog, name, operation = 'create') {
  const o = forOperation(catalog, operation, [name]).object(name), s = supportOf(name);
  const seen = new Map();
  const cols = o.attributes.filter(a => !/SourceSystem(Id|Owner)$/.test(a.path) || a.required).map(a => {
    let label = title(wordsFor(a.path));
    if (seen.has(label)) label = `${title(wordsFor(a.path.split('.').slice(-2, -1)[0] || ''))} ${label}`.trim();
    seen.set(label, true);
    const codes = a.type === 'lookup' ? catalog.lookups[a.lookup]?.codes ?? [] : [];
    const help = [a.required ? 'Required.' : 'Optional.',
      a.type === 'date' ? 'A date (Excel date, or YYYY/MM/DD).' : '', a.type === 'lookup' ? `One of Oracle's codes (${a.lookup}).` : '',
      a.ref ? `Must name ${nounOf(a.ref.object).toLowerCase()} that exists in Oracle or in this file.` : '', a.max ? `Up to ${a.max} characters.` : '',
      a.default !== undefined ? `Left empty: ${a.default}.` : ''].filter(Boolean).join(' ');
    const f = formatOf(a, codes, name);
    const curated = (s?.samples ?? []).map(x => x[a.path]).filter(v => v !== undefined && v !== '');
    return { attribute: a.path, label, required: !!a.required, type: a.type, lookup: a.lookup ?? null, codes, max: a.max ?? null, default: a.default ?? null, help,
      format: f.format, chars: f.chars, examples: curated.length ? curated.slice(0, 2) : f.examples, curated: curated.length > 0,
      example: curated[0] ?? f.examples[0] ?? null };
  });
  return cols;
}

/**
 * How a field's values are written: the format, which characters it takes and two examples. Examples are illustrations of
 * the format (fictional codes and names, marked as such in the template), never real records; dates in HDL's YYYY/MM/DD.
 */
export function formatOf(a, codes = [], object = '') {
  const pre = (object.replace(/[^A-Z]/g, '') || object.slice(0, 3)).toUpperCase().slice(0, 4) || 'X';
  const len = a.max ? ` Up to ${a.max} characters.` : '';
  if (a.ref) {
    const what = nounOf(a.ref.object).toLowerCase();
    return { format: `Code of ${/^[aeiou]/.test(what) ? 'an' : 'a'} ${what}`, chars: `Exactly as the ${what} is coded in Oracle (or earlier in this file).${len}`,
      examples: [`${(a.ref.object.replace(/[^A-Z]/g, '') || 'X').toUpperCase()}001`, `${(a.ref.object.replace(/[^A-Z]/g, '') || 'X').toUpperCase()}002`] };
  }
  switch (a.type) {
    case 'key': return { format: 'Code (unique)', chars: `Letters, digits, - and _; no spaces at the start or end; each row's value is unique.${len}`, examples: [`${pre}001`, `${pre}002`] };
    case 'date': if (/birth/i.test(a.path)) return { format: 'Date', chars: 'An Excel date, or text as YYYY/MM/DD.', examples: ['1990/05/14', '1985/11/02'] };
      return { format: 'Date', chars: 'An Excel date, or text as YYYY/MM/DD (other formats are chosen when the columns are matched).', examples: ['2026/01/01', '2026/04/01'] };
    case 'lookup': return { format: 'Code from a list', chars: codes.length ? `One of Oracle's ${codes.length} codes (drop-down in the template, all on the Lists sheet).` : "One of the codes set up in Oracle for this field.",
      examples: codes.length ? [codes[0], codes[1] ?? codes[0]] : ['(code)', '(code)'] };
    case 'number': return { format: 'Number', chars: 'Digits, an optional minus sign and decimal point; no thousands separators or currency symbols.', examples: ['1000', '2500.50'] };
    case 'percent': return { format: 'Percentage', chars: 'A number from 0 to 100, without the % sign.', examples: ['100', '50'] };
    case 'email': return { format: 'Email address', chars: `name@domain, no spaces.${len}`, examples: ['first.last@example.com', 'second.person@example.com'] };
    default: {
      const w = wordsFor(a.path).toLowerCase();
      if (/\bdate\b/.test(w)) return formatOf({ ...a, type: 'date' });
      // Common fields get believable (still fictional) values, so the sample reads like a record.
      const hint = [[/first ?name|known as/, ['Alex', 'Priya']], [/last ?name|family name|surname/, ['Morgan', 'Shah']], [/middle/, ['J', '']],
        [/address ?line ?1|address1/, ['12 Example Street', '45 Sample Road']], [/address ?line ?[2-9]/, ['Suite 4', '']], [/town|city/, ['Springfield', 'Riverton']],
        [/postal|zip/, ['560001', '400001']], [/phone ?number|phone$/, ['5550100', '5550101']], [/national identifier number|national id/, ['A1234567', 'B7654321']],
        [/legal employer/, ['Example Legal Employer', 'Example Legal Employer']], [/business unit/, ['Example Business Unit', 'Example Business Unit']],
        [/description|comments?/, ['Created by the data migration', '']], [/\bname\b/, [`Example ${title(w)} 1`, `Example ${title(w)} 2`]]].find(([re]) => re.test(w));
      if (hint) return { format: 'Text', chars: `Letters, digits, spaces and punctuation (DataWiz escapes characters HDL treats specially, such as |).${len}`, examples: hint[1].map(v => v.slice(0, a.max || 99)) };
      return { format: 'Text', chars: `Letters, digits, spaces and punctuation (DataWiz escapes characters HDL treats specially, such as |).${len}`,
        examples: [`Example ${title(wordsFor(a.path))} 1`.slice(0, a.max || 99), `Example ${title(wordsFor(a.path))} 2`.slice(0, a.max || 99)] };
    }
  }
}
/** Sample records for the template (only for objects with curated samples: they are never invented). */
export const samplesFor = name => supportOf(name)?.samples ?? [];
