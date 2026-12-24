// Excel workbooks DataWiz hands to people: the business-friendly template for a business object (not the HDL file: the
// HDL structure is written by DataWiz from it), the validation report, and the reconciliation report.
// Templates use only attributes from DataWiz's HDL catalog (or the project's Oracle-generated templates): nothing invented.
import ExcelJS from 'exceljs';
import { templateColumns, samplesFor, supportOf, LEVELS } from '@datawiz/hdl';

const BLUE = 'FF1F3A93', LIGHT = 'FFE8EEFB', REQ = 'FFFDECEC', GREY = 'FF5B6475';
const head = (ws, cols) => {
  const r = ws.getRow(1);
  cols.forEach((c, i) => { const cell = r.getCell(i + 1); cell.value = c; cell.font = { bold: true, color: { argb: 'FFFFFFFF' } }; cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: BLUE } }; cell.alignment = { vertical: 'middle', wrapText: true }; });
  r.height = 30; ws.views = [{ state: 'frozen', ySplit: 1 }];
};
const widths = (ws, list) => list.forEach((w, i) => { ws.getColumn(i + 1).width = w; });
const buffer = async wb => Buffer.from(await wb.xlsx.writeBuffer());

/** The template for one object and operation: a data sheet to fill in, instructions, sample records and code lists. */
export async function templateWorkbook(catalog, object, operation = 'create') {
  const o = catalog.object(object);
  const s = supportOf(object);
  const cols = templateColumns(catalog, object, operation);
  const label = s?.label ?? o.label ?? object.replace(/([a-z])([A-Z])/g, '$1 $2');
  const wb = new ExcelJS.Workbook();
  wb.creator = 'DataWiz'; wb.created = new Date(0); // fixed, so the same template is the same file

  // 1. The data sheet (first, so it is the one read when the file is uploaded). Required columns are marked.
  const data = wb.addWorksheet(object.slice(0, 31));
  head(data, cols.map(c => c.label + (c.required ? ' *' : '')));
  cols.forEach((c, i) => {
    data.getColumn(i + 1).width = Math.max(14, Math.min(40, c.label.length + 6));
    data.getRow(1).getCell(i + 1).note = { texts: [{ text: `${c.required ? 'Required' : 'Optional'} · ${c.format}${c.max ? ` · up to ${c.max} characters` : ''}\n${c.chars}\nExample: ${c.examples[0] ?? ''}\nOracle attribute: ${c.attribute}` }] };
    if (c.required) data.getRow(1).getCell(i + 1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFB3261E' } };
    if (c.type === 'date') data.getColumn(i + 1).numFmt = 'yyyy/mm/dd';
    else if (c.type === 'number' || c.type === 'percent') data.getColumn(i + 1).numFmt = '0.##########';
    else data.getColumn(i + 1).numFmt = '@'; // text: keeps leading zeros in codes
    // A short prompt when a cell is selected, and a length check where Oracle has a limit (codes get the list check below).
    if (!c.codes.length) for (let r = 2; r <= 1001; r++) data.getRow(r).getCell(i + 1).dataValidation = c.max && !['date', 'number', 'percent'].includes(c.type)
      ? { type: 'textLength', operator: 'lessThanOrEqual', formulae: [c.max], allowBlank: true, showInputMessage: true, promptTitle: c.label.slice(0, 32), prompt: `${c.format}. ${c.chars}`.slice(0, 250),
          showErrorMessage: true, errorStyle: 'warning', errorTitle: c.label.slice(0, 32), error: `Oracle takes up to ${c.max} characters here.` }
      : { type: 'any', allowBlank: true, showInputMessage: true, promptTitle: c.label.slice(0, 32), prompt: `${c.format}. ${c.chars}`.slice(0, 250) };
  });
  // Drop-down lists for code columns, from the Lists sheet (codes from the catalog or the project's pod).
  const lists = wb.addWorksheet('Lists');
  let lc = 0;
  for (const [i, c] of cols.entries()) {
    if (!c.codes.length) continue;
    lc += 1;
    lists.getRow(1).getCell(lc).value = c.label;
    c.codes.forEach((code, k) => { lists.getRow(k + 2).getCell(lc).value = code; });
    const col = lists.getColumn(lc).letter;
    for (let r = 2; r <= 1001; r++) data.getRow(r).getCell(i + 1).dataValidation = { type: 'list', allowBlank: !c.required, formulae: [`Lists!$${col}$2:$${col}$${c.codes.length + 1}`],
      showInputMessage: true, promptTitle: c.label.slice(0, 32), prompt: `${c.format}. ${c.chars}`.slice(0, 250),
      showErrorMessage: true, errorStyle: 'warning', errorTitle: c.label.slice(0, 32), error: `Use one of Oracle's codes for ${c.label}.` };
  }
  if (lc) head(lists, Array.from({ length: lc }, (_, k) => lists.getRow(1).getCell(k + 1).value));

  // 2. Instructions.
  const ins = wb.addWorksheet('Instructions');
  widths(ins, [26, 11, 20, 52, 12, 26, 46, 26]);
  ins.getCell('A1').value = `DataWiz template: ${label} (${operation === 'update' ? 'update existing records' : 'create new records'})`;
  ins.getCell('A1').font = { bold: true, size: 14, color: { argb: BLUE } };
  const lines = [
    `Fill in the "${data.name}" sheet, one ${label.toLowerCase()} per row, from row 2. Keep the column headings as they are.`,
    'Columns marked * are required. Hover over a heading for what it holds.',
    operation === 'update'
      ? `Updating: each row names an existing ${label.toLowerCase()} by ${s?.update?.user_keys?.map(k => cols.find(c => c.attribute === k)?.label ?? k).join(' and ')}. Give only the values that change, and the date the change takes effect.`
      : `Creating: each row is a new ${label.toLowerCase()}. A code that already exists in Oracle is reported before anything is loaded.`,
    'The table below lists every column: whether it is required, its format, the characters it takes, the longest value Oracle accepts and an example. Selecting a cell on the data sheet shows the same help.',
    'The "Sample" sheet shows two records in the expected format. It is not loaded.',
    'Upload the file in DataWiz (Start New Migration). DataWiz matches the columns, checks every record and shows the HDL file it will load before anything is sent to Oracle.',
    `Support in DataWiz: ${LEVELS[s?.level ?? 'preview']}.`
  ];
  lines.forEach((t, k) => { const c = ins.getCell(`A${k + 3}`); c.value = t; ins.mergeCells(`A${k + 3}:H${k + 3}`); c.alignment = { wrapText: true }; ins.getRow(k + 3).height = 30; });
  const at = lines.length + 5;
  ['Column', 'Required', 'Format', 'Characters allowed', 'Max length', 'Example', 'What it holds', 'Oracle HDL attribute'].forEach((h, i) => { const c = ins.getRow(at).getCell(i + 1); c.value = h; c.font = { bold: true, color: { argb: 'FFFFFFFF' } }; c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: BLUE } }; });
  cols.forEach((c, k) => {
    const r = ins.getRow(at + 1 + k);
    r.values = [c.label, c.required ? 'Yes' : 'No', c.format, c.chars, c.max ?? '', c.examples.join('  ·  '), c.help, c.attribute.split('.').pop()];
    [4, 6, 7].forEach(n => { r.getCell(n).alignment = { wrapText: true, vertical: 'top' }; });
    if (c.required) r.eachCell(x => { x.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: REQ } }; });
  });

  // 3. Sample records: curated only (never made up); otherwise one row of each column's format.
  const sm = wb.addWorksheet('Sample');
  head(sm, cols.map(c => c.label));
  cols.forEach((c, i) => { sm.getColumn(i + 1).width = Math.max(14, Math.min(40, c.label.length + 6)); });
  const samples = samplesFor(object);
  // Curated records where DataWiz has them; otherwise two rows built from each column's format (fictional values).
  const rows = samples.length ? samples.slice(0, 2).map(x => cols.map(c => x[c.attribute] ?? c.examples[0] ?? ''))
    : [0, 1].map(k => cols.map(c => c.examples[k] ?? c.examples[0] ?? ''));
  rows.forEach((v, k) => { sm.getRow(k + 2).values = v; sm.getRow(k + 2).font = { italic: true, color: { argb: GREY } }; });
  const nb = sm.getCell(`A${rows.length + 3}`);
  nb.value = samples.length ? 'Example records in the format Oracle expects. This sheet is not loaded.'
    : 'Illustrative examples: the values are made up to show each column\'s format (codes, dates as YYYY/MM/DD, numbers without separators). This sheet is not loaded.';
  nb.font = { italic: true, color: { argb: GREY } };

  wb.views = [{ activeTab: 0 }];
  return { buffer: await buffer(wb), file_name: `DataWiz_${object}_${operation}_template.xlsx`, columns: cols };
}

/**
 * The validation report: one line per record and finding (record number, record key, column, the value, what is wrong,
 * how to fix it, severity), plus a summary sheet. Values are shown as the screen shows them (masked where personal).
 */
export async function validationWorkbook({ title, summary, findings }) {
  const wb = new ExcelJS.Workbook(); wb.creator = 'DataWiz';
  const sum = wb.addWorksheet('Summary');
  widths(sum, [34, 18]);
  sum.getCell('A1').value = title; sum.getCell('A1').font = { bold: true, size: 14, color: { argb: BLUE } };
  Object.entries(summary).forEach(([k, v], i) => { sum.getRow(i + 3).values = [k, v]; sum.getRow(i + 3).getCell(1).font = { bold: true }; });
  const ws = wb.addWorksheet('Errors and warnings');
  head(ws, ['Source row', 'Record', 'Column', 'Incorrect value', 'Error description', 'Suggested correction', 'Severity', 'File', 'Finding']);
  widths(ws, [11, 22, 22, 24, 60, 60, 10, 24, 12]);
  for (const f of findings) {
    const r = ws.addRow([f.row ?? '', f.record ?? '', f.column ?? '', f.value ?? '', f.description, f.suggestion ?? '', f.severity, f.file ?? '', f.code ?? '']);
    r.alignment = { vertical: 'top', wrapText: true };
    r.getCell(7).font = { bold: true, color: { argb: f.severity === 'error' ? 'FFB3261E' : f.severity === 'warning' ? 'FF9A6700' : GREY } };
  }
  ws.autoFilter = { from: 'A1', to: 'I1' };
  return buffer(wb);
}

/** The reconciliation report: the counts, and one line per record (source key, Oracle key, status, error, outcome). */
export async function reconciliationWorkbook({ title, summary, records }) {
  const wb = new ExcelJS.Workbook(); wb.creator = 'DataWiz';
  const sum = wb.addWorksheet('Summary');
  widths(sum, [40, 20]);
  sum.getCell('A1').value = title; sum.getCell('A1').font = { bold: true, size: 14, color: { argb: BLUE } };
  Object.entries(summary).forEach(([k, v], i) => { sum.getRow(i + 3).values = [k, v]; sum.getRow(i + 3).getCell(1).font = { bold: true }; });
  const ws = wb.addWorksheet('Records');
  head(ws, ['Source row', 'Source record', 'Oracle record', 'Status', 'Verified in Oracle', 'Error', 'What to do']);
  widths(ws, [11, 24, 24, 16, 18, 60, 50]);
  for (const x of records) {
    const r = ws.addRow([x.row ?? '', x.source_key ?? '', x.oracle_key ?? '', x.status, x.verified ?? '', x.error ?? '', x.action ?? '']);
    r.alignment = { vertical: 'top', wrapText: true };
    r.getCell(4).font = { bold: true, color: { argb: /fail|reject/i.test(x.status) ? 'FFB3261E' : /loaded|verified/i.test(x.status) ? 'FF1B7F3B' : GREY } };
  }
  ws.autoFilter = { from: 'A1', to: 'G1' };
  return buffer(wb);
}

/**
 * The BIP reconciliation report (D-080): what Oracle's own tables hold for the load, read through BI Publisher. Sheets:
 * Summary, Comparison (sent against Oracle, record by record, when DataWiz wrote the query), Oracle data (the rows as
 * returned) and Query (the exact SQL that ran), so the client can see how the figures were obtained.
 */
export async function bipWorkbook({ title, summary, comparison, columns, rows, sql }) {
  const wb = new ExcelJS.Workbook();
  wb.creator = 'DataWiz';
  const s = wb.addWorksheet('Summary');
  widths(s, [32, 70]);
  s.getCell('A1').value = title; s.getCell('A1').font = { bold: true, size: 14, color: { argb: BLUE } };
  Object.entries(summary).forEach(([k, v], i) => {
    const r = s.getRow(i + 3); r.values = [k, v ?? '']; r.getCell(1).font = { bold: true, color: { argb: GREY } };
    r.getCell(2).alignment = { wrapText: true };
    if (/^Differing|^Not found/.test(k) && Number(v) > 0) r.getCell(2).font = { bold: true, color: { argb: 'FFB3261E' } };
    if (/^Matching/.test(k)) r.getCell(2).font = { bold: true, color: { argb: 'FF1E7B34' } };
  });
  if (comparison) {
    const labels = [...new Set(comparison.flatMap(c => c.fields.map(f => f.label)))];
    const cs = wb.addWorksheet('Comparison');
    head(cs, ['Record', 'Outcome', ...labels.flatMap(l => [`${l} (sent)`, `${l} (in Oracle)`])]);
    widths(cs, [22, 34, ...labels.flatMap(() => [20, 20])]);
    comparison.forEach((c, k) => {
      const r = cs.getRow(k + 2);
      r.values = [c.key, c.outcome, ...labels.flatMap(l => { const f = c.fields.find(x => x.label === l); return [f?.sent ?? '', f?.oracle ?? '']; })];
      const fill = c.matches ? 'FFE8F5EC' : c.found ? 'FFFFF4E0' : 'FFFDECEC';
      r.getCell(2).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: fill } };
      labels.forEach((l, i) => { const f = c.fields.find(x => x.label === l); if (f && !f.same) r.getCell(4 + i * 2).font = { bold: true, color: { argb: 'FFB3261E' } }; });
    });
    cs.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: 2 + labels.length * 2 } };
  }
  const d = wb.addWorksheet('Oracle data');
  head(d, columns.length ? columns : ['(no columns)']);
  widths(d, columns.map(c => Math.max(14, Math.min(40, c.length + 4))));
  rows.forEach((x, k) => { d.getRow(k + 2).values = x; });
  if (columns.length) d.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: columns.length } };
  const q = wb.addWorksheet('Query');
  widths(q, [120]);
  q.getCell('A1').value = 'The query that ran on Oracle (read only, through BI Publisher):'; q.getCell('A1').font = { bold: true, color: { argb: BLUE } };
  String(sql).split('\n').forEach((l, k) => { const c = q.getCell(`A${k + 3}`); c.value = l; c.font = { name: 'Consolas', size: 10 }; });
  return buffer(wb);
}

/** A plain report: a Summary sheet and one sheet per table (configured migrations: validation, transformations, reconciliation). */
const STATUS_FILL = [[/^(loaded|matched|yes|in oracle|confirmed)/i, ['FFE3F5EA', 'FF1E7B45']], [/^(failed|not found|no\b|refused|left out)/i, ['FFFDECEC', 'FFB3261E']],
  [/^(differs|not checkable|in hdl|not written|duplicate|please check)/i, ['FFFFF4E0', 'FF8A5300']]];
export async function tableWorkbook({ title, summary = {}, sheets = [] }) {
  const wb = new ExcelJS.Workbook(); wb.creator = 'DataWiz';
  const sum = wb.addWorksheet('Summary');
  widths(sum, [36, 40]);
  sum.getCell('A1').value = title; sum.getCell('A1').font = { bold: true, size: 14, color: { argb: BLUE } };
  widths(sum, [36, 60]);
  // A key that starts with "## " is a section heading on the summary sheet (its value is left empty).
  Object.entries(summary).forEach(([k, v], i) => {
    const row = sum.getRow(i + 3);
    if (k.startsWith('## ')) { row.values = [k.slice(3)]; row.getCell(1).font = { bold: true, size: 12, color: { argb: 'FFFFFFFF' } }; for (const c of [1, 2]) row.getCell(c).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: BLUE } }; return; }
    row.values = [k, v == null ? '' : typeof v === 'object' ? JSON.stringify(v) : v]; row.getCell(1).font = { bold: true }; row.getCell(2).alignment = { wrapText: true, vertical: 'top' };
  });
  for (const s of sheets) {
    // Excel allows 31 characters, no []:*?/\\ and no name twice, whatever the capitals.
    const base = String(s.name).replace(/[[\]:*?/\\]/g, ' '); let name = base.slice(0, 31).trim(); for (let k = 2; wb.worksheets.some(w => w.name.toLowerCase() === name.toLowerCase()); k++) name = `${base.slice(0, 27).trim()} ${k}`;
    const ws = wb.addWorksheet(name);
    head(ws, s.columns); widths(ws, s.widths || s.columns.map(() => 22));
    for (const row of s.rows) {
      const r = ws.addRow(row.map(v => (v == null ? '' : v))); r.alignment = { vertical: 'top', wrapText: true };
      // A status column coloured by its value (green done, red refused, amber to check), when the sheet names one.
      if (s.status != null) { const c = r.getCell(s.status + 1), col = STATUS_FILL.find(([rx]) => rx.test(String(c.value)))?.[1]; if (col) { c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: col[0] } }; c.font = { bold: true, color: { argb: col[1] } }; } }
    }
    if (s.rows.length) ws.autoFilter = { from: 'A1', to: { row: 1, column: s.columns.length } };
    ws.views = [{ state: 'frozen', ySplit: 1 }];
    if (s.note) { const r = ws.addRow([]); const n = ws.addRow([s.note]); n.getCell(1).font = { italic: true, color: { argb: GREY } }; ws.mergeCells(n.number, 1, n.number, Math.max(2, Math.min(s.columns.length, 8))); n.getCell(1).alignment = { wrapText: true, vertical: 'top' }; n.height = 48; void r; }
    if (s.code) ws.getColumn(s.code + 1).font = { name: 'Consolas', size: 9 };
  }
  return buffer(wb);
}

const NEED = { must: ['Required', 'FFB3261E'], expected: ['Usually needed', 'FFB26A00'], if: ['Needed in some cases', 'FF6B4FA0'], optional: ['Optional', BLUE] };
/**
 * The workbook a client fills in (D-091): one sheet per part of the record, red headings where Oracle needs a value, a
 * first sheet that says what to do, a field guide and the codes. columns = client plan columns (@datawiz/hdl client.js).
 */
export async function clientWorkbook({ name, sheets, made = [], untied = [], names = 'friendly', source = '', operation = null, operations = [], lookups = [], sets = [], flex = [], guide = null }) {
  const wb = new ExcelJS.Workbook(); wb.creator = 'DataWiz'; wb.created = new Date(0);
  const what = c => ({ date: `Date, ${c.date_format || 'YYYY/MM/DD'}`, number: 'Number', integer: 'Whole number', boolean: 'Y or N' }[c.type] || 'Text');
  const headOf = c => `${c.need === 'must' ? '*' : ''}${names === 'oracle' && c.oracle ? c.oracle : c.heading || c.label}`;
  const paint = (c, argb) => { c.font = { bold: true, color: { argb: 'FFFFFFFF' } }; c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb } }; c.alignment = { vertical: 'middle', wrapText: true }; };
  const grey = (c, t) => { c.value = t; c.font = { italic: true, color: { argb: GREY } }; };

  const me = wb.addWorksheet('Read me first'); widths(me, [30, 26, 22, 78]);
  me.getCell('A1').value = operation === 'delete' ? `${name}: records to delete` : `${name}: data to send us`; me.getCell('A1').font = { bold: true, size: 16, color: { argb: BLUE } };
  ['1. Fill in the sheets listed below, one record per row, starting at row 2. Required sheets first.',
    '2. Keep the sheet names and the headings as they are. Leave a cell empty when you have no value.',
    '3. Write dates as year/month/day, such as 2026/01/05. Codes keep their zeros.',
    '4. Send this workbook back. It is checked before anything is loaded, and you get a list of anything to correct.'].forEach((t, k) => { me.getCell(`A${k + 3}`).value = t; });
  Object.values(NEED).forEach(([t, argb], k) => { const c = me.getRow(8).getCell(k + 1); c.value = t; paint(c, argb); });
  grey(me.getCell('A9'), 'The colour of a heading says how much it is needed. Select a heading or a cell to see what it takes.');
  me.getRow(11).values = ['Sheet', 'Is it needed?', 'Required columns', 'What it holds']; me.getRow(11).eachCell(c => paint(c, BLUE));
  sheets.forEach((s, k) => {
    const r = me.getRow(12 + k);
    r.values = [{ text: s.sheet, hyperlink: `#'${s.sheet.replace(/'/g, "''")}'!A1` }, { must: 'Required', recommended: 'Recommended' }[s.need] ?? 'Only if you have this data', s.columns.filter(c => c.need === 'must').length, s.note || ''];
    r.getCell(1).font = { underline: true, color: { argb: BLUE } }; r.getCell(3).alignment = { horizontal: 'left', vertical: 'top' }; r.getCell(4).alignment = { wrapText: true, vertical: 'top' };
    if (s.need === 'must') r.getCell(2).font = { bold: true, color: { argb: 'FFB3261E' } };
  });
  let at = 13 + sheets.length;
  for (const m of made) grey(me.getCell(`A${at++}`), `You don't need to send "${m.title}". ${m.note}`);
  if (untied.length) grey(me.getCell(`A${at++}`), `Not in this workbook: ${untied.join(', ')}. Oracle links it only by its own internal number; ask us if you need it.`);
  if (guide) { const c = me.getCell(`A${at++}`); c.value = { text: `Not sure what to type on the ${guide.on} sheet? The sheet ${guide.sheet} says it case by case: joining, a second job, a promotion, a move, a job that ends. You never need to work out an end date.`, hyperlink: `#'${guide.sheet}'!A1` }; c.font = { bold: true, underline: true, color: { argb: BLUE } }; }
  const more = [[flex.length, 'Flexfields', 'the additional fields your Oracle has, and in which context each applies'], [lookups.length, 'Lookup Reference', 'the codes Oracle accepts'], [sets.length, 'Value Sets', 'the values the additional fields accept'], [operations.length, 'Supported Operations', 'what can be created, updated or deleted by file']].filter(x => x[0]);
  if (sheets.some(s => s.columns.some(c => c.heading && /^Only for /.test(c.when)))) grey(me.getCell(`A${at++}`), 'Some headings start with a country, such as "Germany:". Fill those only for people of that country, and pick the country in the context column to their left. Leave the other countries empty.');
  if (more.length) grey(me.getCell(`A${at++}`), `For reference at the end: Field guide (when each column is needed), ${more.map(x => `${x[1]} (${x[2]})`).join(', ')}.`);
  if (source) grey(me.getCell(`A${at + 1}`), source);

  if (guide) guideSheet(wb, guide);

  const lists = []; // [title, codes, meanings]: two columns each on the sheet Code lists
  const listAt = c => { const key = x => `${x[1].join()}|${(x[2] ?? []).join()}`, me = [c.heading || c.label, c.codes, c.meanings]; let n = lists.findIndex(x => key(x) === key(me)); if (n < 0) n = lists.push(me) - 1; return n; };
  const pairs = c => c.codes.map((v, i) => (c.meanings?.[i] ? `${v} = ${c.meanings[i]}` : v));
  for (const s of sheets) {
    const ws = wb.addWorksheet(s.sheet, { properties: { tabColor: { argb: s.need === 'must' ? 'FFB3261E' : s.need === 'recommended' ? 'FFB26A00' : 'FF8A94A6' } } });
    head(ws, s.columns.map(headOf));
    s.columns.forEach((c, i) => {
      const col = ws.getColumn(i + 1), L = col.letter, h = ws.getRow(1).getCell(i + 1);
      const tip = `${NEED[c.need][0]}. ${what(c)}${c.length ? `, up to ${c.length} characters` : ''}. ${c.note || ''}${c.ex ? ` Example: ${c.ex}` : ''}`.trim();
      col.width = Math.max(14, Math.min(34, headOf(c).length + 5));
      col.numFmt = c.type === 'date' ? 'yyyy/mm/dd' : c.type === 'number' || c.type === 'integer' ? '0.##########' : '@'; // text keeps leading zeros
      h.numFmt = '@'; paint(h, NEED[c.need][1]);
      h.note = { texts: [{ text: `${tip}${c.oracle ? `\nOracle field: ${c.oracle}` : ''}` }] };
      const msg = { allowBlank: true, showInputMessage: true, promptTitle: c.label.slice(0, 32), prompt: tip.slice(0, 250) };
      if (c.codes?.length) {
        const n = listAt(c), K = ws.getColumn(2 * n + 1).letter, all = pairs(c).join(', ');
        msg.prompt = `Pick from the list. ${c.meanings?.some(Boolean) ? (all.length <= 150 ? all : `What each code means: sheet Code lists, column ${K}`) : ''}. ${tip}`.replace(/\. \. /, '. ').slice(0, 250);
        ws.dataValidations.add(`${L}2:${L}5001`, { ...msg, type: 'list', formulae: [`'Code lists'!$${K}$2:$${K}$${c.codes.length + 1}`], showErrorMessage: true, errorStyle: 'warning', errorTitle: c.label.slice(0, 32), error: 'This is not one of the usual codes. Keep it only if your Oracle has it.' });
      } else ws.dataValidations.add(`${L}2:${L}5001`, { ...msg, type: 'any' });
    });
  }

  const g = wb.addWorksheet('Field guide'); widths(g, [26, 30, 22, 20, 12, 20, 44, 64, 34, 52]);
  g.getRow(1).values = ['Sheet', 'Column', 'Needed?', 'Format', 'Max length', 'Example', 'Options', 'What to know', 'Oracle field', 'When it is needed']; g.getRow(1).eachCell(c => paint(c, BLUE)); g.views = [{ state: 'frozen', ySplit: 1 }];
  let n = 2;
  for (const s of sheets) for (const c of s.columns) {
    const r = g.getRow(n++); r.values = [s.sheet, c.heading || c.label, NEED[c.need][0], what(c), c.length || '', c.ex || '', c.codes?.length ? (c.codes.length > 12 ? { text: `Pick from the list: ${c.codes.length} options, on the sheet Code lists`, hyperlink: `#'Code lists'!${g.getColumn(2 * listAt(c) + 1).letter}1` } : pairs(c).join(', ')) : c.unread ? 'Oracle has a list for this field that is not in this workbook yet: ask us for it' : { date: 'No list: type a date', number: 'No list: type a number', integer: 'No list: type a whole number' }[c.type] ?? 'No list: type the text', c.note || '', c.oracle || 'Links the sheets; DataWiz turns it into Oracle\'s key', whenOf(s, c)];
    r.eachCell(x => { x.alignment = { wrapText: true, vertical: 'top' }; }); r.getCell(3).font = { bold: c.need !== 'optional', color: { argb: NEED[c.need][1] } };
  }
  g.autoFilter = { from: 'A1', to: 'J1' };
  if (lists.length) {
    const l = wb.addWorksheet('Code lists'), rows = Math.max(...lists.map(x => x[1].length));
    head(l, lists.flatMap(([t]) => [t, 'What it means'])); lists.forEach((_, i) => { l.getColumn(2 * i + 1).width = 26; l.getColumn(2 * i + 2).width = 40; l.getColumn(2 * i + 1).numFmt = '@'; });
    for (let r = 0; r < rows; r++) l.addRow(lists.flatMap(([, codes, m]) => [codes[r] ?? null, m?.[r] || null]));
    l.views = [{ state: 'frozen', ySplit: 1 }];
  }
  const sheet = (n, cols, w, rows) => { const ws = wb.addWorksheet(n); head(ws, cols); widths(ws, w); for (const r of rows) ws.addRow(r).alignment = { vertical: 'top', wrapText: true }; ws.views = [{ state: 'frozen', ySplit: 1 }]; if (rows.length) ws.autoFilter = { from: 'A1', to: { row: 1, column: cols.length } }; return ws; };
  if (flex.length) sheet('Flexfields', ['Sheet', 'Column', 'Oracle attribute', 'Format', 'Max length', 'Needed?', 'When it applies', 'Value set'], [24, 30, 52, 16, 12, 22, 56, 28], flex.map(f => [f.sheet, f.column, f.technical, what(f), f.length || '', NEED[f.need][0], f.when, f.value_set || '']));
  if (lookups.length) sheet('Lookup Reference', ['Sheet', 'Attribute', 'Column', 'Lookup type', 'Code', 'Meaning', 'Description', 'Enabled', 'Valid from', 'Valid to', 'Country'], [22, 28, 26, 28, 24, 34, 40, 10, 12, 12, 10],
    lookups.map(x => (x.note ? [x.sheet, x.attribute, x.column, x.name, '', x.note] : [x.sheet, x.attribute, x.column, x.name, x.code, x.meaning, x.description, x.enabled ? 'Y' : 'N', x.from, x.to, x.country])));
  if (sets.length) sheet('Value Sets', ['Sheet', 'Attribute', 'Column', 'Value set', 'Value', 'Description', 'Depends on', 'Only with', 'Enabled', 'Valid from', 'Valid to'], [22, 48, 26, 30, 26, 40, 24, 24, 10, 12, 12],
    sets.map(x => (x.note ? [x.sheet, x.attribute, x.column, x.name, '', x.note] : [x.sheet, x.attribute, x.column, x.name, x.code, x.meaning || x.description, x.depends_on || '', x.parent, x.enabled ? 'Y' : 'N', x.from, x.to])));
  if (operations.length) { const W = { yes: 'Supported', no: 'Not supported', unknown: 'Not confirmed' }; sheet('Supported Operations', ['Part', 'Oracle component', 'Create', 'Update', 'Delete', 'Restrictions', 'Where this comes from'], [28, 28, 16, 16, 16, 70, 60], operations.map(o => [o.title, o.component, W[o.create], W[o.update], W[o.delete], o.restrictions.join(' '), [o.basis, o.source].filter(Boolean).join(': ')])); }
  wb.views = [{ activeTab: 0 }];
  return buffer(wb);
}
const GROUPS = { first: ['A new job', 'FFE3F4EA'], add: ['A second job', 'FFE8EEFB'], change: ['A change', 'FFFFF6E0'], end: ['An end', 'FFFDECEC'], fix: ['A correction', 'FFF1ECFB'], not: ['Not here', 'FFECEEF2'] };
/** "What to fill" (D-123): what the client wants to say on the left, exactly what to type on the right, and one worked example. */
function guideSheet(wb, g) {
  const ws = wb.addWorksheet(g.sheet, { properties: { tabColor: { argb: 'FF1B7F4B' } } }); widths(ws, [16, 44, 18, 22, 34, 16, 34, 26, 40, 56]);
  ws.getCell('A1').value = g.title; ws.getCell('A1').font = { bold: true, size: 16, color: { argb: BLUE } };
  let n = 3; for (const t of g.lead) { ws.mergeCells(n, 1, n, 9); const c = ws.getCell(n++, 1); c.value = t; c.font = { bold: n === 4, size: 12 }; c.alignment = { wrapText: true, vertical: 'top' }; }
  const cols = ['', 'What happened', 'Rows to add', 'Action Code', 'Assignment Number', 'Primary Assignment', 'Effective Start Date', 'Effective End Date', 'Also fill', 'Good to know'], table = (r, list) => list.forEach((t, i) => { const c = ws.getRow(r).getCell(i + 1); c.value = t; paintHead(c); });
  n++; table(n, cols); ws.getRow(n).height = 30; ws.views = [{ state: 'frozen', ySplit: n }]; n++;
  for (const c of g.cases) {
    const r = ws.getRow(n++), [word, tint] = GROUPS[c.group] ?? ['', 'FFFFFFFF'], none = c.group === 'not' ? '' : 'Leave empty';
    r.values = [word, c.want, c.rows, c.action || none, c.number, c.primary, c.start, c.end, c.also, [c.note, c.missing ? `Your Oracle does not list the action ${c.action}: ask your Oracle team which one it uses for this.` : ''].filter(Boolean).join(' ')];
    r.eachCell({ includeEmpty: true }, (x, k) => { if (k > cols.length) return; x.alignment = { wrapText: true, vertical: 'top' }; x.border = { bottom: { style: 'thin', color: { argb: 'FFD5DBE7' } } }; if (k <= 2) x.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: tint } }; });
    r.getCell(2).font = { bold: true }; r.getCell(4).font = { name: 'Consolas', bold: /^[A-Z_]+$/.test(c.action) };
  }
  const e = g.example; n++; const h = ws.getCell(n, 1); h.value = e.title; h.font = { bold: true, size: 14, color: { argb: BLUE } }; n++;
  ws.mergeCells(n, 1, n, 9); ws.getCell(n, 1).value = e.text; n++;
  table(n, e.columns.map((_, i) => e.columns[i])); ws.getRow(n).height = 30; n++;
  for (const row of e.rows) { const r = ws.getRow(n++); r.values = row.map(v => v || '(empty)'); r.eachCell(x => { x.alignment = { wrapText: true, vertical: 'top' }; if (x.value === '(empty)') x.font = { italic: true, color: { argb: GREY } }; }); }
  const own = ws.getCell(n + 1, 1); own.value = g.checked ? 'The action codes above were compared with the ones approved for your Oracle.' : 'The action codes above are the ones Oracle delivers. Yours are listed on the sheet Code lists once they have been read from your Oracle.'; own.font = { italic: true, color: { argb: GREY } };
  if (g.elsewhere) { const c = ws.getCell(n + 2, 1); c.value = `Your Oracle has ${g.elsewhere} more actions for other things, such as people who leave, pay and job offers. They are left out of the Action Code list because they do not belong on this sheet.`; c.font = { italic: true, color: { argb: GREY } }; }
}
const paintHead = c => { c.font = { bold: true, color: { argb: 'FFFFFFFF' } }; c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: BLUE } }; c.alignment = { vertical: 'middle', wrapText: true }; };
/** When a column is needed, in one sentence (the field classification of the guide). */
function whenOf(s, c) {
  const part = s.need === 'must' ? '' : ` This sheet itself is ${s.need === 'recommended' ? 'recommended' : 'only for records that have this data'}.`;
  if (c.when) return c.when;
  if (c.need === 'must') return `On every row${s.need === 'must' ? ', when a record is created and when it is changed' : ' of this sheet'}.${part}`;
  if (c.need === 'expected') return `Not checked by DataWiz, but nearly every new record has it.${part}`;
  if (c.need === 'if') return `${c.note || 'Only in some cases.'}${part}`;
  return `Never required. Fill it when you have the value.${part}`;
}
