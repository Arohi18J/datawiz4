// DataWiz configuration-driven migration screens (D-081): Configuration Management (templates, cross references, Oracle
// configuration import, column header matching, CSV templates, validation rules, transformation rules, Oracle
// connection), Data Migration (a configured migration in 11 steps) and Reconciliation & Reports.
// Uses app.js's helpers (window.DW). Every value from the server is escaped; no inline code (the page's CSP forbids it).
'use strict';
(() => {
  const { S, api, act, esc, fmt, ico, toast, download, modal, closeModal, render, can, $ } = window.DW;
  const C = S.cs ||= { tpl: {}, xref: {}, ov: { page: 1, size: 50 }, hm: {}, csv: {}, rules: {}, mig: {}, run: {}, recon: { f: { page: 1, status: 'Missing in Oracle' } }, reuse: {} };
  const TITLES = { config: 'Set up', 'config/templates': 'Templates', 'config/xref': 'Cross reference', 'config/oracle': 'Import configuration from Oracle',
    'config/flexfields': 'Flexfields and value sets', 'config/operations': 'Supported operations', 'config/headers': 'Column header matching', 'config/csv': 'CSV template generation', 'config/validation': 'Validation rules', 'config/transform': 'Transformation rules',
    'config/connection': 'Oracle connection configuration', migrate: 'Migrate', reports: 'Results', recon: 'Reconciliation' };
  // The short names of the set-up pages, in the order of the index.
  const SHORT = { 'config/templates': 'Templates', 'config/xref': 'Cross reference', 'config/oracle': 'Import from Oracle', 'config/flexfields': 'Flexfields', 'config/operations': 'Operations', 'config/headers': 'Column matching', 'config/csv': 'CSV template', 'config/validation': 'Validation rules', 'config/transform': 'Transformation rules', 'config/connection': 'Oracle connection' };
  const page = () => S.cfg || 'config';
  // Parts that fold away remember whether the person opened them.
  const fold = (key, open, summary, body, cls = 'panel sec') => `<details class="${cls} fold" data-fold="${key}" ${(C.folds ||= {})[key] ?? open ? 'open' : ''}><summary>${summary}</summary>${body}</details>`;
  document.addEventListener('change', e => { const t = e.target; if (t.matches?.('[data-hvlines]')) { C.hvLines = +t.value; loadHdlView().then(() => render()); return; } if (!t.matches?.('[data-pvrows]')) return; C.pvRows = +t.value; loadPreview().then(() => render()); });
  document.addEventListener('toggle', e => { const k = e.target.dataset?.fold; if (k && e.target.isConnected) (C.folds ||= {})[k] = e.target.open; }, true);
  const opt = (v, label, sel) => `<option value="${esc(v)}" ${String(sel ?? '') === String(v) ? 'selected' : ''}>${esc(label ?? v)}</option>`;
  const when = d => (d ? new Date(d).toLocaleString() : '—');
  const yn = v => (v ? '<span class="chip ok">Y</span>' : '<span class="chip mut">N</span>');
  const actor = a => esc(String(a || '').replace(/^user:/, '').slice(0, 8));
  const head = (title, desc, extra = '') => `<header class="cfghead"><div><h1>${esc(title)}</h1><p class="mut">${desc}</p></div>${extra}</header>`;
  const empty = (text, more = '') => `<div class="emptybox">${ico('info')}<div><b>${esc(text)}</b>${more ? `<p class="small mut">${more}</p>` : ''}</div></div>`;
  // Every business object that has a template, by group. Templates arrive as trees, so a child belongs to the last top one.
  const spaced = n => String(n).replace(/([a-z0-9])([A-Z])/g, '$1 $2');
  function withRoots() { let root = null; return (C.templates || []).map(t => { if (!t.depth) root = t; return { t, root: root || t }; }); }
  // The ready-made Learning templates (D-103) are found by their own name in the list, not only by Oracle's object name.
  const packName = o => (C.templates || []).find(t => !t.parent_id && t.object_name === o && /^(Learning (courses|records)|Self-paced learning items)$/.test(t.name))?.name;
  const objLabel = o => (packName(o) ? `${packName(o)} (${spaced(o)})` : spaced(o));
  function objectGroups() {
    const by = new Map(), groups = new Map();
    for (const { t, root } of withRoots()) if (t === root && (!by.has(t.object_name) || by.get(t.object_name) === 'Your own')) by.set(t.object_name, t.category && t.category !== t.object_name && t.category !== spaced(t.object_name) ? t.category : 'Your own');
    for (const [o, g] of by) groups.set(g, [...(groups.get(g) || []), o]);
    return { count: by.size, list: [...groups].sort(([a], [b]) => (b === 'Your own') - (a === 'Your own') || a.localeCompare(b)).map(([g, os]) => [g, os.sort((a, b) => objLabel(a).localeCompare(objLabel(b)))]) };
  }
  const tplOptions = (sel, any) => `${any ? opt('', any, sel) : opt('', 'Choose a template…', sel)}${(C.templates || []).map(t => opt(t.id, `${'— '.repeat(t.depth)}${t.name} (${t.object_name}, ${t.dat_file})`, sel)).join('')}`;
  const pager = (total, pg, size, act) => {
    const pages = Math.max(1, Math.ceil(total / size));
    return `<nav class="pager" aria-label="Pages"><span class="small mut">${fmt(total)} ${total === 1 ? 'row' : 'rows'} · page ${pg} of ${pages}</span>
      <button class="btn sm" data-act="${act}" data-page="${pg - 1}" ${pg <= 1 ? 'disabled' : ''} aria-label="Previous page">‹ Prev</button>
      <button class="btn sm" data-act="${act}" data-page="${pg + 1}" ${pg >= pages ? 'disabled' : ''} aria-label="Next page">Next ›</button></nav>`;
  };
  const fileB64 = f => new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(String(r.result).split(',')[1] || ''); r.onerror = () => rej(new Error('the file could not be read')); r.readAsDataURL(f); });
  const pickFile = id => { const f = $(id)?.files?.[0]; if (!f) throw new Error('choose a file first'); if (f.size > 8 << 20) throw new Error('configuration files can be up to 8 MB'); return f; };
  const confirmBox = (title, text, then, label = 'Confirm') => { C.confirm = then; modal(`<h2 id="mt">${esc(title)}</h2><p>${text}</p><div class="row"><button class="btn pri" data-act="c-yes">${esc(label)}</button><button class="btn" data-act="c-no">Cancel</button></div>`); };
  const loadTemplates = async () => { C.templates = (await api('GET', '/api/config/templates')).templates; };

  // ---------------------------------------------------------------- loading per page
  async function load(pg) {
    const tasks = [];
    if (!C.templates || /templates|headers|csv|validation|transform|migrate|recon/.test(pg)) tasks.push(loadTemplates());
    if (pg === 'config') tasks.push(api('GET', '/api/config/overview').then(x => { C.overview = x; }));
    if (pg === 'config/templates') { if (!S.objects) tasks.push(api('GET', '/api/guide/objects').then(x => { S.objects = x; }).catch(() => { S.objects = []; })); if (C.tpl.editId) tasks.push(api('GET', `/api/config/template?id=${C.tpl.editId}`).then(t => { C.tpl.edit = t; })); }
    if (pg === 'config/templates') { if (!C.lib) tasks.push(api('GET', '/api/config/library').then(x => { C.lib = { ...x, sel: new Set(), q: '', area: '', all: false }; })); tasks.push(loadFetch()); if (S.me.role === 'admin') tasks.push(api('GET', '/api/connections').then(x => { C.conns = x; }).catch(() => { C.conns = { connections: [] }; })); }
    if (pg === 'config/xref') tasks.push(api('GET', '/api/config/xrefs').then(x => { C.xrefs = x; }));
    if (pg === 'config/oracle') tasks.push(loadValues());
    if (pg === 'config/validation' || pg === 'config/transform') tasks.push(loadRules(pg === 'config/transform' ? 'transform' : 'validation'));
    if (pg === 'config/connection') tasks.push(api('GET', '/api/connections').then(x => { C.conns = x; }).catch(e => { C.conns = { connections: [], error: e.message }; }));
    if (pg === 'config' && can('work')) tasks.push(api('GET', '/api/projects').then(x => { C.projects = x; }).catch(() => { C.projects = []; }));
    if (pg === 'recon') { if (!C.templates) tasks.push(loadTemplates()); if (can('work')) tasks.push(api('GET', '/api/reconciliations').then(x => { C.recon.history = x.reconciliations; })); }
    if (pg === 'migrate' || pg === 'reports') tasks.push(api('GET', '/api/configured').then(x => { C.runs = x; }));
    if (window.DWref) tasks.push(window.DWref.load(pg));
    await Promise.all(tasks);
    if (pg === 'config/headers' && C.hm.template_id) C.hm.maps = await api('GET', `/api/config/header-maps?template_id=${C.hm.template_id}`);
    if (pg === 'config/csv' && C.csv.template_id) await loadCsv();
    const m = /^cfgrun\/([0-9a-f-]{36})$/.exec(pg);
    if (m) await loadRun(m[1]);
  }
  const loadValues = async () => { const o = C.ov, q = new URLSearchParams({ page: o.page, size: o.size, ...(o.name ? { name: o.name } : {}), ...(o.status ? { status: o.status } : {}), ...(o.search ? { search: o.search } : {}) }); C.values = await api('GET', `/api/config/oracle-values?${q}`); };
  const loadRules = async kind => { const r = C.rules[kind] ||= {}; r.data = await api('GET', `/api/config/rules?kind=${kind}${r.template_id ? `&template_id=${r.template_id}` : ''}`); };
  const loadCsv = async () => { C.csv.out = await api('GET', `/api/config/csv-template?template_id=${C.csv.template_id}&names=${C.csv.names || 'oracle'}`); };

  function title() { return /^cfgrun\//.test(page()) ? (C.run.v ? `${C.run.v.run.ref} · ${C.run.v.run.name}` : 'Migration') : TITLES[page()] || 'Configuration'; }
  function screen() {
    const pg = page();
    const body = pg === 'config' ? overview() : pg === 'config/templates' ? templates() : pg === 'config/xref' ? xref() : pg === 'config/oracle' ? oracle() : pg === 'config/headers' ? headers()
      : pg === 'config/csv' ? csv() : pg === 'config/validation' ? rules('validation') : pg === 'config/transform' ? rules('transform') : pg === 'config/connection' ? connection()
      : pg === 'migrate' ? migrate() : pg === 'reports' ? reports() : pg === 'recon' ? reconPage() : /^cfgrun\//.test(pg) ? runPage() : window.DWref?.screens[pg]?.() ?? empty('Page not found');
    const sub = pg.startsWith('config/') ? `<nav class="subnav" aria-label="Configuration">${Object.entries(SHORT).map(([k, t]) => `<a href="#/${k}" class="${k === pg ? 'on' : ''}" ${k === pg ? 'aria-current="page"' : ''}>${esc(t)}</a>`).join('')}</nav>` : '';
    return `<div class="wrap cfg">${sub}${body}</div>`;
  }

  // ---------------------------------------------------------------- configuration overview
  function overview() {
    const o = C.overview || {};
    const tr = o.transform_rules_pending ? ` · ${fmt(o.transform_rules_pending)} awaiting approval` : '', ov = o.oracle_values_draft ? ` · ${fmt(o.oracle_values_draft)} to review` : '';
    // The ten pages of the tool's design, in its order.
    const pages = [['config/templates', 'file', 'Template Page', `${fmt(o.templates)} ready`, 'The fields Oracle needs for each kind of record.'],
      ['config/xref', 'link', 'Cross Reference page', `${fmt(o.xrefs)} mappings`, 'Client codes to Oracle codes, such as Y to A.'],
      ['config/oracle', 'db', 'Import Configuration from Oracle', `${fmt(o.oracle_values)} approved${ov}`, 'Lookups and legal entities from Oracle reports.'],
      ['config/flexfields', 'db', 'Flexfields and Value Sets', 'From your Oracle', 'The extra fields your client set up, and their lists of values.'],
      ['config/operations', 'shield', 'Supported Operations', 'Create, update, delete', 'What Oracle lets a file do with each component.'],
      ['config/headers', 'list', 'Column Header Matching', `${fmt(o.header_maps)} saved`, 'Match a client\'s columns to the template.'],
      ['config/csv', 'file', '.csv Template generation page', 'CSV or Excel', 'A blank file for the client to fill in.'],
      ['config/validation', 'shield', 'Validation Rules', `${fmt(o.validation_rules)} on`, 'What to check, written in words or as a form.'],
      ['config/transform', 'spark', 'Transformation Rules', `${fmt(o.transform_rules)} on${tr}`, 'What may be changed, once approved.'],
      ['config/connection', 'cloud', 'Oracle Connection Config', S.me.project?.instance ? 'Set' : 'Not set', 'Which Oracle environment this project loads into.'],
      ['migrate', 'send', 'HDL Generation Page', 'Upload to load', 'Pre-Validate, Transform, Generate HDL, Load to Oracle.'],
      ['recon', 'check', 'Reconciliation page', 'File against Oracle', 'What is missing in Oracle, and what differs.']];
    return `${head('Set up', 'The pages of DataWiz, in the order you use them. DataWiz only checks and changes what you allow here. Client files are never touched.')}
      <ol class="cfgcards ten">${pages.map(([h, i, t, n, d], k) => `<li><a class="acard" href="#/${h}" aria-label="View ${esc(t)}"><span class="pgno">${k + 1}</span><span class="aic">${ico(i)}</span><b>${esc(t)}</b><span class="small mut">${d}</span><span class="chip ${/to review|awaiting/.test(n) ? 'warn' : 'info'}">${esc(n)}</span><span class="vw">View ${ico('arrow')}</span></a></li>`).join('')}</ol>
      ${reusePanel()}`;
  }

  // ---------------------------------------------------------------- template definition
  const FIELD_KEYS = [['field_name', 'Field name', 'text'], ['input_type', 'Fixed / user input', 'input'], ['fixed_value', 'Fixed value', 'text'], ['default_value', 'Default', 'text'], ['required', 'Required', 'bool'],
    ['column_name', 'Column name in template', 'text'], ['description', 'Description', 'text'], ['length', 'Length', 'num'], ['data_type', 'Data type', 'type'], ['date_format', 'Date format', 'fmt'],
    ['key', 'Key', 'bool'], ['oracle_lookup', 'Oracle lookup', 'text'], ['xlookup', 'Xlookup', 'xl']];
  // ---------------------------------------------------------------- Fetch from Oracle (D-083): Oracle's own definitions, read only
  async function loadFetch() { C.of = await api('GET', '/api/config/oracle-fetch').catch(() => ({ state: 'none' })); }
  function pollFetch() {
    clearTimeout(C.ofPoll);
    if (!C.of || ['none', 'done', 'failed', 'cancelled', 'need_code'].includes(C.of.state)) return;
    C.ofPoll = setTimeout(async () => {
      if (location.hash !== '#/config/templates') return;
      const before = JSON.stringify([C.of.state, C.of.done, C.of.saved?.objects, C.of.message]);
      await loadFetch();
      if (JSON.stringify([C.of.state, C.of.done, C.of.saved?.objects, C.of.message]) !== before) {
        if (['done', 'failed', 'cancelled'].includes(C.of.state)) await loadTemplates();
        render();
      } else pollFetch();
    }, 3000);
  }
  const OFSTATE = { signing_in: ['Signing in', 'warn'], need_code: ['Passcode needed', 'warn'], reading: ['Reading Oracle', 'warn'], done: ['Finished', 'ok'], failed: ['Failed', 'err'], cancelled: ['Stopped', 'mut'] };
  function fetchPanel() {
    const f = C.of || { state: 'none' }, admin = S.me.role === 'admin', running = !['none', 'done', 'failed', 'cancelled'].includes(f.state);
    const conns = (C.conns?.connections || []);
    setTimeout(pollFetch, 0);
    const sv = f.saved || { created: [], updated: [], skipped: [] };
    return `<section class="panel sec" id="ofpanel"><h2>Fetch templates from Oracle</h2>
      <p class="small mut">DataWiz signs in to your Oracle instance and reads <b>Data Exchange › View Business Objects</b>: every business object, its components and their attributes (required, keys, lengths, lookups). It only reads those screens; it never refreshes, generates, downloads or changes anything in Oracle. Each component becomes a template marked “Fetched from Oracle”. Fetching again updates them and keeps what you set for this client (input type, fixed and default values, column names, cross references).</p>
      ${f.state !== 'none' ? `<div class="tiles mini">${[['Status', `<span class="chip ${OFSTATE[f.state]?.[1] || ''}">${OFSTATE[f.state]?.[0] || esc(f.state)}</span>`], ['Business objects read', f.total ? `${fmt(f.done)} of ${fmt(f.total)}` : '—'], ['Templates created', fmt(sv.created.length)], ['Templates updated', fmt(sv.updated.length)]].map(([n, x]) => `<div class="tile"><span class="small mut">${n}</span><b>${x}</b></div>`).join('')}</div>
        <p class="small" role="status">${esc(f.message || '')}${f.started_by ? ` · started by ${esc(f.started_by)}` : ''}</p>` : ''}
      ${f.state === 'need_code' && admin ? `<form class="row" data-form="ofcode"><div class="field"><label for="ofcode">Passcode Oracle sent (by email)</label><input id="ofcode" inputmode="numeric" autocomplete="one-time-code" maxlength="12" required></div>
        <button class="btn pri" type="submit">Continue</button></form><p class="small mut">The passcode goes straight into Oracle's sign-in form. DataWiz does not keep it.</p>` : ''}
      ${f.errors?.length ? `<details><summary>${f.errors.length} business object${f.errors.length > 1 ? 's' : ''} could not be read</summary><ul class="small">${f.errors.slice(0, 200).map(e => `<li><b>${esc(e.name)}</b>: ${esc(e.reason)}</li>`).join('')}</ul></details>` : ''}
      ${sv.skipped?.length ? `<details><summary>${sv.skipped.length} not saved</summary><ul class="small">${sv.skipped.slice(0, 200).map(e => `<li><b>${esc(e.name)}</b>: ${esc(e.reason)}</li>`).join('')}</ul></details>` : ''}
      ${!admin ? '<p class="small mut">An admin of this project starts the fetch (it signs in with a saved Oracle connection).</p>'
        : running ? `<button class="btn" data-act="c-ofcancel">Stop</button>`
        : `<div class="grid2"><div class="field"><label for="ofconn">Sign in with</label><select id="ofconn">${opt('', 'The active connection')}${conns.map(c => opt(c.id, `${c.name} (${c.environment_name})`)).join('')}</select>
            <p class="small mut">Use a connection that holds your own Oracle user (add one under Oracle connection configuration). If Oracle asks for an emailed passcode, you enter it here.</p></div>
          <div class="field"><label for="ofobjs">Business objects (optional)</label><input id="ofobjs" placeholder="Leave empty for all, or for example Location, Grade, Job"></div></div>
          <button class="btn pri" data-act="c-ofstart">${ico('download')}Fetch from Oracle</button>`}
    </section>`;
  }

  // ---------------------------------------------------------------- template library (D-085): public sources, no Oracle sign-in
  const libShown = () => { const l = C.lib, q = l.q.toLowerCase(); return l.objects.filter(o => (!l.area || o.area === l.area) && (!q || `${o.name} ${o.label} ${o.file_name} ${o.components.map(c => `${c.name} ${c.label}`).join(' ')}`.toLowerCase().includes(q))); };
  function libraryPanel() {
    const l = C.lib; if (!l) return '';
    const shown = libShown(), have = new Set((C.templates || []).map(t => t.name.toLowerCase())), w = can('work'), areas = [...new Set(l.objects.map(o => o.area))].sort();
    const comps = l.objects.reduce((n, o) => n + o.components.length, 0);
    return `<section class="panel sec" id="libpanel"><h2>Template library</h2>
      ${w ? `<div class="infobox lrn"><b>Oracle Learning</b>: ready-made templates for courses, offerings, sections and activities (loaded in Oracle's two loads) and for learners' records. <button class="btn sm" data-act="c-learning">${ico('plus')}Add the Learning templates</button></div>` : ''}
      <p class="small mut">${fmt(l.objects.length)} Oracle HCM business objects with ${fmt(comps)} components, ready to use. No Oracle sign-in is needed: field names come from Oracle's public loader guides, and from public worked examples where the guides show none. It is not every attribute Oracle has, and flexfields are not included, so check a template against your instance before production use.</p>
      <form class="tplsearch cfgsearch" data-form="clibq" role="search"><label class="vh" for="clq">Search the library</label><input id="clq" type="search" placeholder="Search, for example Worker, Grade or Salary" value="${esc(l.q)}">
        <label class="vh" for="cla">Area</label><select id="cla" data-lib="area">${opt('', 'All areas', l.area)}${areas.map(a => opt(a, a, l.area)).join('')}</select><button class="btn sm" type="submit">${ico('search')}Search</button></form>
      ${shown.length ? `<div class="scroll libscroll"><table class="stack cfgtable"><thead><tr>${w ? '<th><span class="vh">Select</span></th>' : ''}<th>Business object</th><th>DAT file</th><th>Area</th><th>Components</th><th>Fields</th><th>Source</th><th>Client file</th><th><span class="vh">Actions</span></th></tr></thead><tbody>
        ${shown.map(o => { const ex = o.components.filter(c => c.source === 'example').length, n = k => o.components.reduce((s, c) => s + c[k], 0);
          return `<tr>${w ? `<td data-l="Select"><input type="checkbox" data-lib="sel" value="${esc(o.name)}" aria-label="Select ${esc(o.label)}" ${l.sel.has(o.name) ? 'checked' : ''}></td>` : ''}
          <td data-l="Object"><b>${esc(o.label)}</b>${have.has(o.label.toLowerCase()) ? ' <span class="chip ok">Added</span>' : ''}</td><td data-l="DAT">${esc(o.file_name)}${o.file_sure ? '' : ' <span class="chip warn">Confirm name</span>'}</td><td data-l="Area">${esc(o.area)}</td>
          <td data-l="Components">${o.components.length}</td><td data-l="Fields">${n('main')} main · ${n('fields')} in all</td>
          <td data-l="Source">${ex === o.components.length ? 'Public examples' : ex ? `Oracle guide, ${ex} from examples` : o.components.every(c => c.source === 'datawiz') ? 'DataWiz catalog' : 'Oracle guide'}</td>
          <td data-l="Client file"><button class="btn sm" data-act="c-client" data-name="${esc(o.name)}" aria-label="Client file for ${esc(o.label)}">${ico('file')}Download</button></td>
          <td class="acts"><button class="btn sm ghost" data-act="c-libview" data-name="${esc(o.name)}" aria-label="View fields of ${esc(o.label)}">View</button></td></tr>`; }).join('')}
        </tbody></table></div>` : empty('Nothing in the library matches.', 'Import the Oracle template (.dat) for it below.')}
      ${w ? `<div class="row libadd"><button class="btn pri" data-act="c-libadd" ${l.sel.size ? '' : 'disabled'}>${ico('plus')}Add ${l.sel.size || ''} to my templates</button>
        <button class="btn" data-act="c-liball">${shown.length && shown.every(o => l.sel.has(o.name)) ? 'Clear these' : `Select these ${fmt(shown.length)}`}</button>
        <label class="small"><input type="checkbox" data-lib="all" ${l.all ? 'checked' : ''}> Include every known field, not only the main ones</label></div>` : ''}
      ${l.result ? `<div class="result" role="status">${l.result}</div>` : ''}</section>`;
  }
  const LSRC = { o: 'Oracle guide', e: 'Public example', d: 'DataWiz catalog' };
  const libraryView = o => modal(`<h2 id="mt">${esc(o.name)}</h2><p class="small mut">${esc(o.file_name)} · ${esc(o.product_area)}${o.description ? ` · ${esc(o.description)}` : ''}</p>
    ${o.components.map((c, i) => `<details ${i ? '' : 'open'}><summary><b>${esc(c.label)}</b> <code>${esc(c.name)}</code> · ${c.fields.length} fields</summary><div class="scroll"><table class="stack cfgtable"><thead><tr><th>Field</th><th>Type</th><th>Length</th><th>Required</th><th>Key</th><th>Source</th></tr></thead><tbody>
      ${c.fields.map(f => `<tr><td data-l="Field"><code>${esc(f.field_name)}</code></td><td data-l="Type">${esc(f.data_type)}</td><td data-l="Length">${f.length || '—'}</td><td data-l="Required">${f.required ? 'Yes' : '—'}</td><td data-l="Key">${f.key ? 'Yes' : '—'}</td><td data-l="Source">${LSRC[f.source]}</td></tr>`).join('')}</tbody></table></div></details>`).join('')}
    <p class="small mut">A dash under Length, Required or Key means the public sources do not say. Set it in the template once you have checked.</p><div class="row"><button class="btn" data-act="c-no">Close</button></div>`);

  // The blank file for the client: chosen here, downloaded from the server. Parts come as one file each, in a ZIP.
  // What to fill, case by case (D-123): the same guide the client's workbook has, on screen.
  const GUIDED = ['Worker'], guideBtn = ({ id, lib }, cls = 'btn') => `<button type="button" class="${cls}" data-act="c-guide" data-path="/api/config/guide?${id ? `id=${esc(id)}` : `library=${encodeURIComponent(lib)}`}">${cls === 'linkbtn' ? '' : ico('file')}What to fill, case by case</button>`;
  function guideBox({ guide: g }) {
    if (!g) return toast('This object needs no guide: every column says what it takes', 'info');
    const v = t => (t ? esc(t) : '<span class="mut">Leave empty</span>');
    modal(`<h2 id="mt">${esc(g.title)}</h2><ul class="small">${g.lead.map((t, i) => `<li>${i ? esc(t) : `<b>${esc(t)}</b>`}</li>`).join('')}</ul>
      <div class="scroll guidetable"><table class="cfgtable"><thead><tr><th>What happened</th><th>Action Code</th><th>Assignment Number</th><th>Primary</th><th>Start date</th><th>End date</th><th>Also fill</th></tr></thead><tbody>
      ${g.cases.map(c => (c.group === 'not' ? `<tr><td><b>${esc(c.want)}</b></td><td colspan="6" class="small">${esc(c.note)}</td></tr>`
        : `<tr><td><b>${esc(c.want)}</b>${c.note ? `<div class="small mut">${esc(c.note)}</div>` : ''}</td><td>${/^[A-Z_]+$/.test(c.action) ? `<code>${esc(c.action)}</code>` : v(c.action)}${c.missing ? '<div class="small err">Not in your Oracle\'s list</div>' : ''}</td><td class="small">${esc(c.number)}</td><td class="small">${esc(c.primary)}</td><td class="small">${esc(c.start)}</td><td class="small">${esc(c.end)}</td><td class="small">${esc(c.also)}</td></tr>`)).join('')}</tbody></table></div>
      <h3>${esc(g.example.title)}</h3><p class="small">${esc(g.example.text)}</p>
      <div class="scroll"><table class="cfgtable"><thead><tr>${g.example.columns.map(c => `<th>${esc(c)}</th>`).join('')}</tr></thead><tbody>${g.example.rows.map(r => `<tr>${r.map(x => `<td class="small">${x ? esc(x) : '<span class="mut">empty</span>'}</td>`).join('')}</tr>`).join('')}</tbody></table></div>
      <p class="small mut">The client has the same guide in the workbook, on the sheet ${esc(g.sheet)}.</p><div class="row"><button class="btn" data-act="c-no">Close</button></div>`);
  }
  function clientBox({ id, lib, name, parts, object }) {
    const p = k => `/api/config/download?kind=client&${id ? `id=${id}` : `library=${encodeURIComponent(lib)}`}&format=${k}`;
    modal(`<h2 id="mt">File for the client: ${esc(name)}</h2><p>A blank Excel workbook to send to the client. Each part of the record has its own sheet, and the first sheet explains what to do.</p>
      <ul class="legend small"><li><b class="lg must">Red heading</b> Oracle needs a value</li><li><b class="lg exp">Orange heading</b> usually needed</li><li><b class="lg some">Purple heading</b> needed in some cases</li><li><b class="lg opt">Blue heading</b> optional</li></ul>
      <p class="small">Technical fields, such as Oracle's keys, are left out: DataWiz fills them when the file comes back. ${typeof DEMO === 'undefined' ? 'Drop the filled workbook under <b>Migrate</b>; every sheet is read in one go.' : 'In the full app every sheet of the filled workbook is read in one go; this demo takes one sheet at a time.'}</p>
      ${parts ? `<label class="check"><input type="checkbox" id="cfevery"> Also ask for the rarely used fields and parts</label>` : ''}
      <div class="field"><label for="cfnames">Headings</label><select id="cfnames">${opt('friendly', 'Plain names, such as Grade Code', 'friendly')}${opt('oracle', 'Oracle field names, such as GradeCode', 'friendly')}</select></div>
      ${typeof DEMO === 'undefined' ? `<div class="field"><label for="cfop">What the file is for</label><select id="cfop">${opt('create', 'Create new records', 'create')}${opt('update', 'Update records already in Oracle')}${opt('delete', 'Delete records from Oracle (only where Oracle allows it)')}</select></div>` : ''}
      <div class="row"><button class="btn pri" data-act="c-clientdl" data-path="${esc(p('xlsx'))}">${ico('file')}Download Excel</button><button class="btn" data-act="c-clientdl" data-path="${esc(p('csv'))}">${ico('file')}Download CSV${parts ? ' (one file per part)' : ''}</button>${GUIDED.includes(object) && typeof DEMO === 'undefined' ? guideBtn({ id, lib }) : ''}<button class="btn ghost" data-act="c-no">Close</button></div>`);
  }
  const under = (list, i) => { let n = 0; while (list[i + n + 1]?.depth > list[i].depth) n++; return n; };

  function templates() {
    const e = C.tpl.edit;
    if (e) return templateEditor(e);
    const q = (C.tpl.q || '').toLowerCase(), list = (C.templates || []).filter(t => !q || `${t.name} ${t.object_name} ${t.category} ${t.dat_file}`.toLowerCase().includes(q));
    const objs = (S.objects || []).filter(o => o.level !== 'planned');
    return `${head('Templates', 'A template lists the fields Oracle needs for one kind of record. Field definitions must match your Oracle instance\'s HDL metadata before production use.',
      can('work') ? `<div class="row"><button class="btn pri" data-act="c-tplnew">${ico('plus')}New template</button><button class="btn" data-act="c-dl" data-path="/api/config/download?kind=templates">${ico('file')}Export all (ZIP)</button></div>` : '')}
      ${(C.templates || []).length ? '' : libraryPanel()}
      <section class="panel sec"><h2>Your templates</h2><form class="tplsearch cfgsearch" data-form="tplq" role="search"><label class="vh" for="ctq">Search templates</label><input id="ctq" type="search" placeholder="Search by name, business object, category or DAT file" value="${esc(C.tpl.q || '')}">
        <button class="btn sm" type="submit">${ico('search')}Search</button></form>
      ${list.length ? `<div class="scroll tplown"><table class="stack cfgtable"><thead><tr><th>Template</th><th>Business object</th><th>DAT file</th><th>Client file</th><th>Category</th><th>Fields</th><th>Rules</th><th>Used</th><th><span class="vh">Actions</span></th></tr></thead><tbody>
        ${list.map(t => `<tr><td data-l="Template"><span class="tree" data-depth="${t.depth}">${t.depth ? '<span class="branch" aria-hidden="true">└</span>' : ''}<b>${esc(t.name)}</b></span>${t.operation === 'DELETE' ? ' <span class="chip err">Deletes records</span>' : ''}${t.children ? ` <span class="chip mut">${t.children} child</span>` : ''}</td>
          <td data-l="Object"><code>${esc(t.object_name)}</code></td><td data-l="DAT">${esc(t.dat_file)}</td><td data-l="Client file"><button class="btn sm" data-act="c-client" data-id="${esc(t.id)}" aria-label="Client file for ${esc(t.name)}">${ico('file')}Download</button></td><td data-l="Category">${esc(t.category || '—')}</td><td data-l="Fields">${t.field_count}</td>
          <td data-l="Rules">${t.validation_rules} validation · ${t.transform_rules} transform</td><td data-l="Used">${t.runs ? `${t.runs} migration${t.runs > 1 ? 's' : ''}` : '—'}</td>
          <td class="acts"><button class="btn sm" data-act="c-tpledit" data-id="${esc(t.id)}">${can('work') ? 'Edit' : 'View'}</button>
            <button class="btn sm ghost" data-act="c-dl" data-path="/api/config/download?kind=template&id=${esc(t.id)}" title="The template's definition, one row per field">Definition</button>
            ${can('work') ? `<button class="btn sm ghost" data-act="c-tplcopy" data-id="${esc(t.id)}" data-name="${esc(t.name)}">Copy</button>${t.operation === 'DELETE' ? '' : `<button class="btn sm ghost" data-act="x-deltpl" data-id="${esc(t.id)}" data-name="${esc(t.name)}">Delete template</button>`}` : ''}
            ${can('approve') && !t.runs ? `<button class="btn sm ghost danger" data-act="c-tpldel" data-id="${esc(t.id)}" data-name="${esc(t.name)}">Delete</button>` : ''}</td></tr>`).join('')}
        </tbody></table></div>` : empty(q ? `No template matches “${C.tpl.q}”.` : 'No templates yet.', 'Create one, import a CSV or a ZIP repository (CSVs, templates.csv and/or Oracle-generated .dat templates), or start from a business object DataWiz knows.')}
      </section>
      ${(C.templates || []).length ? libraryPanel() : ''}
      <details class="ofwrap" ${C.of && !['none', 'cancelled'].includes(C.of.state) ? 'open' : ''}><summary>Optional: read the definitions from your own Oracle instance (needs a sign-in; adds your flexfields and exact lengths)</summary>${fetchPanel()}</details>
      ${can('work') ? `<details class="ofwrap" data-fold="tplimport" ${C.tpl.imp || C.folds?.tplimport ? 'open' : ''}><summary>Optional: import templates from a file, or build one from a business object</summary><div class="grid2">
        <section class="panel sec"><h2>Import templates</h2><p class="small mut">One CSV (one row per field: ${['Field Name', 'Fixed Value / User Input', 'Default Value', 'Required (Y/N)', 'Column Name in Template', 'Description', 'Length', 'Data Type', 'Date Format', 'Key', 'Oracle Lookup', 'Xlookup'].map(esc).join(', ')}),
          or a ZIP repository of such CSVs with an optional <code>templates.csv</code> (Template Name, Business Object, DAT File Name, Category, Sequence, Parent Template), and/or Oracle-generated <code>.dat</code> templates.</p>
          <div class="field"><label for="ctimpf">CSV, Excel or ZIP file</label><input id="ctimpf" type="file" accept=".csv,.xlsx,.xls,.zip"></div>
          <div class="grid2"><div class="field"><label for="ctimpn">Template name (single CSV)</label><input id="ctimpn" placeholder="For example Grade"></div>
            <div class="field"><label for="ctimpo">Business object / component (single CSV)</label><input id="ctimpo" placeholder="For example Grade"></div></div>
          <button class="btn pri" data-act="c-tplimport">${ico('upload')}Import</button>${C.tpl.imp ? `<div class="result">${C.tpl.imp}</div>` : ''}</section>
        <section class="panel sec"><h2>Start from a business object</h2><p class="small mut">Creates one template per component from DataWiz's catalog (fields, required flags, lengths, lookups). Check them against View Business Objects on your instance.</p>
          <div class="field"><label for="ctcat">Business object</label><select id="ctcat">${objs.map(o => opt(o.name, `${o.label || o.name}`)).join('')}</select></div>
          <button class="btn" data-act="c-tplcat">${ico('plus')}Create templates</button></section></div></details>` : ''}`;
  }
  function templateEditor(t) {
    const ro = !can('work'), kids = (C.templates || []).filter(x => x.parent_id === t.id);
    const cell = (f, i, [k, label, kind]) => {
      const v = f[k] ?? '', dis = ro ? 'disabled' : '', a = `data-cf="${i}:${k}" aria-label="${esc(label)} of field ${i + 1}"`;
      if (kind === 'bool') return `<td data-l="${label}"><input type="checkbox" ${a} ${v ? 'checked' : ''} ${dis}></td>`;
      if (kind === 'input') return `<td data-l="${label}"><select ${a} ${dis}>${opt('user', 'User input', v)}${opt('fixed', 'Fixed value', v)}</select></td>`;
      if (kind === 'type') return `<td data-l="${label}"><select ${a} ${dis}>${['text', 'number', 'integer', 'date', 'boolean'].map(x => opt(x, x, v)).join('')}</select></td>`;
      if (kind === 'fmt') return `<td data-l="${label}"><select ${a} ${dis}>${opt('', '—', v)}${['YYYY/MM/DD', 'YYYY-MM-DD', 'YYYYMMDD', 'DD/MM/YYYY', 'MM/DD/YYYY', 'DD-Mon-YYYY'].map(x => opt(x, x, v)).join('')}</select></td>`;
      if (k === 'fixed_value' && f.input_type !== 'fixed') return `<td data-l="${label}" class="mut small">—</td>`;
      if (k === 'default_value' && f.input_type === 'fixed') return `<td data-l="${label}" class="mut small">—</td>`;
      return `<td data-l="${label}"><input ${kind === 'num' ? 'type="number" min="1" max="4000"' : 'type="text"'} ${a} value="${esc(v ?? '')}" ${dis} ${kind === 'xl' ? 'list="cxl"' : ''}></td>`;
    };
    return `${head(t.id ? `Template: ${t.name}` : 'New template', 'Each field: fixed value or client input, required, column name in the client template, length, data type, date format, key, Oracle lookup and cross reference (Xlookup).',
      `<div class="row"><button class="btn" data-act="c-tplback">Back to templates</button>${ro ? '' : `<button class="btn pri" data-act="c-tplsave">${ico('check')}Save template</button>`}</div>`)}
      <section class="panel sec"><div class="grid4">
        <div class="field"><label for="ct_name">Template name *</label><input id="ct_name" data-ct="name" value="${esc(t.name || '')}" ${ro ? 'disabled' : ''}></div>
        <div class="field"><label for="ct_obj">Business object / component (METADATA) *</label><input id="ct_obj" data-ct="object_name" value="${esc(t.object_name || '')}" placeholder="Grade" ${ro ? 'disabled' : ''}></div>
        <div class="field"><label for="ct_dat">DAT file name *</label><input id="ct_dat" data-ct="dat_file" value="${esc(t.dat_file || '')}" placeholder="Grade.dat" ${ro ? 'disabled' : ''}></div>
        <div class="field"><label for="ct_cat">Category</label><input id="ct_cat" data-ct="category" value="${esc(t.category || '')}" ${ro ? 'disabled' : ''}></div>
        <div class="field"><label for="ct_seq">Sequence</label><input id="ct_seq" type="number" data-ct="sequence" value="${esc(t.sequence ?? 10)}" ${ro ? 'disabled' : ''}></div>
        <div class="field"><label for="ct_par">Parent template</label><select id="ct_par" data-ct="parent_id" ${ro ? 'disabled' : ''}>${opt('', 'None (top level)', t.parent_id)}${(C.templates || []).filter(x => x.id !== t.id).map(x => opt(x.id, `${x.name} (${x.dat_file})`, t.parent_id)).join('')}</select></div>
        <div class="field"><label for="ct_op">Operation in HDL</label><select id="ct_op" data-ct="operation" ${ro ? 'disabled' : ''}>${opt('MERGE', 'MERGE (create or update)', t.operation || 'MERGE')}${opt('DELETE', 'DELETE (key fields only)', t.operation)}</select></div>
        <div class="field grow"><label for="ct_desc">Description</label><input id="ct_desc" data-ct="description" value="${esc(t.description || '')}" ${ro ? 'disabled' : ''}></div></div>
        ${kids.length ? `<p class="small">Child components: ${kids.map(k => `<b>${esc(k.name)}</b> (${esc(k.object_name)})`).join(', ')}</p>` : ''}
        ${t.id ? `<p class="small mut">Version ${t.version ?? 1}. Each save keeps the previous version.</p><div class="field"><label for="ct_vn">Note for this change (optional)</label><input id="ct_vn" data-ct="version_note" value="${esc(t.version_note || '')}" ${ro ? 'disabled' : ''}></div>` : ''}
      </section>
      ${t.id && (C.tpl.versions || []).length ? `<section class="panel sec"><h2>Earlier versions (${C.tpl.versions.length})</h2><div class="scroll"><table class="stack cfgtable"><thead><tr><th>Version</th><th>Fields</th><th>Note</th><th>Saved</th><th><span class="vh">Restore</span></th></tr></thead><tbody>
        ${C.tpl.versions.map(x => `<tr><td data-l="Version">${x.version}</td><td data-l="Fields">${(x.data.fields || []).length}</td><td data-l="Note">${esc(x.note || '—')}</td><td data-l="Saved" class="small">${when(x.saved_at)} · ${actor(x.saved_by)}</td><td class="acts">${ro ? '' : `<button class="btn sm ghost" data-act="c-tplrestore" data-v="${x.version}">Restore</button>`}</td></tr>`).join('')}</tbody></table></div></section>` : ''}
      <section class="panel sec"><header class="rh"><h2>Fields (${t.fields.length})</h2>${ro ? '' : `<button class="btn sm" data-act="c-fadd">${ico('plus')}Add field</button>`}</header>
        <datalist id="cxl">${(C.xrefNames || []).map(n => `<option value="${esc(n)}">`).join('')}</datalist>
        <div class="scroll"><table class="stack fieldgrid"><thead><tr><th>#</th>${FIELD_KEYS.map(([, l]) => `<th>${esc(l)}</th>`).join('')}<th><span class="vh">Order</span></th></tr></thead><tbody>
          ${t.fields.map((f, i) => `<tr><td data-l="#">${i + 1}</td>${FIELD_KEYS.map(k => cell(f, i, k)).join('')}<td class="acts">${ro ? '' : `<button class="btn sm ghost" data-act="c-fup" data-i="${i}" aria-label="Move up" ${i ? '' : 'disabled'}>↑</button><button class="btn sm ghost danger" data-act="c-fdel" data-i="${i}" aria-label="Remove field ${i + 1}">${ico('x')}</button>`}</td></tr>`).join('')}
        </tbody></table></div>${t.fields.length ? '' : empty('No fields yet', 'Add the HDL attributes of this component, in the order of its METADATA line.')}
        ${C.tpl.problems ? `<div class="errbox" role="alert">${C.tpl.problems.map(p => `<div>${esc(p)}</div>`).join('')}</div>` : ''}
      </section>`;
  }

  // ---------------------------------------------------------------- cross reference
  // A mapping changes data only once an approver approved it (walkthrough, D-110).
  const xok = (r, kind) => (r.approved_by ? `<span class="chip ok" title="${esc(when(r.approved_at))}">Approved</span>${can('approve') ? ` <button class="btn sm ghost" data-act="x-xno" data-kind="${kind}" data-id="${esc(r.id)}">Withdraw</button>` : ''}` : `<span class="chip warn">Waiting</span>${can('approve') ? ` <button class="btn sm gate" data-act="x-xok" data-kind="${kind}" data-id="${esc(r.id)}">Approve</button>` : ''}`);
  const xall = (kind, x) => (x.waiting?.[kind] && can('approve') ? `<button class="btn sm gate" data-act="x-xok" data-kind="${kind}" data-xl="${kind === 'generic' ? esc(C.xref.filter || '') : ''}">${ico('check')}Approve all waiting (${fmt(kind === 'generic' && C.xref.filter ? x.generic.filter(r => r.xlookup === C.xref.filter && !r.approved_by).length : x.waiting[kind])})</button>` : '');
  function xref() {
    const x = C.xrefs || { actions: [], generic: [], names: [] }, f = (C.xref.filter || ''), w = can('work');
    const generic = x.generic.filter(r => !f || r.xlookup === f);
    return `${head('Cross reference', 'Legacy values to Oracle codes. A value with no approved mapping is kept as it is and reported; DataWiz never invents a replacement, and a mapping changes data only after an approver approved it. A template field with an Xlookup is converted by its cross reference when the transformations run, and action and reason codes by Section A. Mappings with a country apply to that country only. Verify every Oracle code against your instance.')}
      <section class="panel sec"><header class="rh"><h2>Section A: Action and reason mapping</h2><div class="row">${xall('action', x)}
        ${w ? `<button class="btn sm pri" data-act="c-xadd" data-kind="action">${ico('plus')}Add mapping</button>` : ''}<button class="btn sm" data-act="c-dl" data-path="/api/config/download?kind=xref&type=action">Export</button></div></header>
        ${x.actions.length ? `<div class="scroll"><table class="stack cfgtable"><thead><tr><th>Xlookup name</th><th>Legacy action code</th><th>Legacy reason code</th><th>Oracle action code</th><th>Oracle reason code</th><th>Approval</th><th><span class="vh">Actions</span></th></tr></thead><tbody>
          ${x.actions.map(r => `<tr><td data-l="Xlookup">${esc(r.xlookup)}</td><td data-l="Legacy action">${esc(r.legacy_action)}</td><td data-l="Legacy reason">${esc(r.legacy_reason || '—')}</td><td data-l="Oracle action"><code>${esc(r.oracle_action)}</code></td><td data-l="Oracle reason"><code>${esc(r.oracle_reason || '—')}</code></td>
            <td data-l="Approval">${xok(r, 'action')}</td>
            <td class="acts">${w ? `<button class="btn sm" data-act="c-xedit" data-kind="action" data-id="${esc(r.id)}">Edit</button><button class="btn sm ghost danger" data-act="c-xdel" data-kind="action" data-id="${esc(r.id)}">Delete</button>` : ''}</td></tr>`).join('')}</tbody></table></div>`
          : empty('No action and reason mappings yet', 'For example legacy “New Joiner / New” → Oracle HIRE / NEW_HIRE.')}
        ${w ? xrefUpload('action') : ''}</section>
      <section class="panel sec"><header class="rh"><h2>Section B: Generic cross reference</h2><div class="row">${xall('generic', x)}
        <label class="vh" for="cxf">Show Xlookup</label><select id="cxf" data-cx="filter">${opt('', `All (${x.generic.length})`, f)}${x.names.map(n => opt(n.xlookup, `${n.xlookup} (${n.n})`, f)).join('')}</select>
        ${w ? `<button class="btn sm pri" data-act="c-xadd" data-kind="generic">${ico('plus')}Add mapping</button>` : ''}<button class="btn sm" data-act="c-dl" data-path="/api/config/download?kind=xref&type=generic">Export</button></div></header>
        ${generic.length ? `<div class="scroll"><table class="stack cfgtable"><thead><tr><th>Xlookup name</th><th>Legacy code</th><th>Legacy name</th><th>Oracle code</th><th>Oracle name</th><th>Country</th><th>Approval</th><th><span class="vh">Actions</span></th></tr></thead><tbody>
          ${generic.map(r => `<tr><td data-l="Xlookup">${esc(r.xlookup)}</td><td data-l="Legacy code">${esc(r.legacy_code)}</td><td data-l="Legacy name">${esc(r.legacy_name || '—')}</td><td data-l="Oracle code"><code>${esc(r.oracle_code)}</code></td><td data-l="Oracle name">${esc(r.oracle_name || '—')}</td><td data-l="Country">${r.country ? `<span class="chip info">${esc(r.country)}</span>` : '<span class="small mut">Any</span>'}</td>
            <td data-l="Approval">${xok(r, 'generic')}</td>
            <td class="acts">${w ? `<button class="btn sm" data-act="c-xedit" data-kind="generic" data-id="${esc(r.id)}">Edit</button><button class="btn sm ghost danger" data-act="c-xdel" data-kind="generic" data-id="${esc(r.id)}">Delete</button>` : ''}</td></tr>`).join('')}</tbody></table></div>`
          : empty('No generic mappings yet', `Categories: ${(x.categories || []).join(', ')} and any other lookup type. For example Status Y → A, N → I; Title Doctor → Dr.`)}
        ${w ? xrefUpload('generic') : ''}</section>`;
  }
  const xrefUpload = kind => `<details class="upl"><summary>Upload a mapping file (CSV or Excel)</summary><p class="small mut">Columns: ${kind === 'action' ? 'Xlookup Name, Oracle Action Code, Legacy Action Code, Oracle Reason Code, Legacy Reason Code' : 'Xlookup Name, Oracle Code, Oracle Name, Legacy Code, Legacy Name, Country Tag'}. Each row is checked; rows that cannot be added come back with the reason.</p>
    <div class="row"><label class="vh" for="cxu${kind}">Mapping file</label><input id="cxu${kind}" type="file" accept=".csv,.xlsx,.xls"><button class="btn sm" data-act="c-ximport" data-kind="${kind}">${ico('upload')}Upload</button></div>${C.xref[`imp${kind}`] ? `<div class="result">${C.xref[`imp${kind}`]}</div>` : ''}</details>`;
  function xrefForm(kind, r = {}) {
    const f = (id, label, v, extra = '') => `<div class="field"><label for="${id}">${label}</label><input id="${id}" value="${esc(v ?? '')}" ${extra}></div>`;
    modal(`<h2 id="mt">${r.id ? 'Edit' : 'Add'} ${kind === 'action' ? 'action and reason' : 'cross-reference'} mapping</h2>
      ${kind === 'action' ? `${f('cx_xl', 'Xlookup name', r.xlookup || 'ActionReason')}${f('cx_la', 'Legacy action code *', r.legacy_action)}${f('cx_lr', 'Legacy reason code', r.legacy_reason)}${f('cx_oa', 'Oracle action code *', r.oracle_action, 'placeholder="HIRE"')}${f('cx_or', 'Oracle reason code', r.oracle_reason, 'placeholder="NEW_HIRE"')}`
        : `${f('cx_xl', 'Xlookup name *', r.xlookup || C.xref.filter || '', 'list="cxcat" placeholder="Gender, Status, Title…"')}<datalist id="cxcat">${[...new Set([...(C.xrefs?.categories || []), ...(C.xrefs?.names || []).map(n => n.xlookup)])].map(n => `<option value="${esc(n)}">`).join('')}</datalist>
          ${f('cx_lc', 'Legacy code * ((blank) means the client left it empty)', r.legacy_code)}${f('cx_ln', 'Legacy name', r.legacy_name)}${f('cx_oc', 'Oracle code *', r.oracle_code)}${f('cx_on', 'Oracle name', r.oracle_name)}${f('cx_ct', 'Country tag (two letters such as US; N, NA, All or empty = any country)', r.country, 'maxlength="3"')}`}
      <div class="row"><button class="btn pri" data-act="c-xsave" data-kind="${kind}" data-id="${esc(r.id || '')}">Save mapping</button><button class="btn" data-act="c-no">Cancel</button></div>`, 'cx_xl');
  }

  // ---------------------------------------------------------------- import configuration from Oracle
  function oracle() {
    const v = C.values || { rows: [], total: 0, names: [] }, o = C.ov, w = can('work'), ap = can('approve');
    return `${head('Import configuration from Oracle', 'Upload a report exported from Oracle (BI or OTBI: lookups, value sets, legal entities, business units, gender, active/inactive, DFF values). Values are saved as drafts to review; only approved values are used to check data. N, NA, All or a blank Country means every country.')}
      ${w ? `<section class="panel sec"><h2>Import from report from Oracle</h2><p class="small">Required columns: <b>Lookup/ValueSet Name</b>, <b>Oracle Code</b>. Optional: Oracle Name, Country. If the report is for one lookup and has no name column, give the name here.</p>
        <div class="row wrapr"><div class="field"><label for="covf">Report file (.xls, .xlsx or .csv)</label><input id="covf" type="file" accept=".csv,.xlsx,.xls"></div>
          <div class="field"><label for="covn">Lookup/ValueSet name (optional)</label><input id="covn" placeholder="For example LEGAL_EMPLOYER"></div>
          <button class="btn pri" data-act="c-ovimport">${ico('upload')}Import from report from Oracle</button></div>
        ${C.ovImp ? ovResult(C.ovImp) : ''}
        <p class="small mut">Direct retrieval from Oracle is kept separate from report import: it uses the BI Publisher query runner (Settings → BI Publisher reports) once your BI administrator has set it up.</p></section>` : ''}
      <section class="panel sec"><header class="rh"><h2>Imported values</h2><div class="row wrapr">
        <label class="vh" for="covname">Lookup</label><select id="covname" data-ov="name">${opt('', 'All lookups', o.name)}${v.names.map(n => opt(n.name, `${n.name} (${n.approved}/${n.total} approved)`, o.name)).join('')}</select>
        <label class="vh" for="covst">Status</label><select id="covst" data-ov="status">${opt('', 'Any status', o.status)}${opt('draft', 'Draft', o.status)}${opt('approved', 'Approved', o.status)}</select>
        <form class="cfgsearch" data-form="ovq" role="search"><label class="vh" for="covq">Search values</label><input id="covq" type="search" placeholder="Code or name" value="${esc(o.search || '')}"><button class="btn sm" type="submit">${ico('search')}Search</button></form></div></header>
        ${ap || w ? `<div class="row">${ap ? `<button class="btn sm gate" data-act="c-ovapprove" ${o.name ? '' : 'disabled title="Choose a lookup first"'}>${ico('check')}Approve all drafts of ${esc(o.name || 'a lookup')}</button><button class="btn sm" data-act="c-ovapprovesel">Approve selected</button>` : ''}
          ${w ? '<button class="btn sm ghost danger" data-act="c-ovdelsel">Delete selected</button>' : ''}</div>` : ''}
        ${v.rows.length ? `<div class="scroll"><table class="stack cfgtable"><thead><tr><th><span class="vh">Select</span></th><th>Lookup/ValueSet name</th><th>Oracle code</th><th>Oracle name</th><th>Country</th><th>Status</th><th>Source file</th><th>Imported</th></tr></thead><tbody>
          ${v.rows.map(r => `<tr><td><input type="checkbox" class="ovsel" value="${esc(r.id)}" aria-label="Select ${esc(r.oracle_code)}"></td><td data-l="Name">${esc(r.name)}</td><td data-l="Code"><code>${esc(r.oracle_code)}</code></td><td data-l="Oracle name">${esc(r.oracle_name || '—')}</td>
            <td data-l="Country">${esc(r.country || 'Any')}</td><td data-l="Status"><span class="chip ${r.status === 'approved' ? 'ok' : 'warn'}">${esc(r.status)}</span></td><td data-l="File" class="small">${esc(r.source_file)}</td><td data-l="Imported" class="small">${when(r.imported_at)}</td></tr>`).join('')}</tbody></table></div>
          ${pager(v.total, v.page, v.size, 'c-ovpage')}` : empty('No values imported yet', 'Import a report to make Oracle\'s codes available to validation and transformation.')}</section>`;
  }
  const ovResult = r => `<div class="result"><b>${esc(r.file)}</b>: ${fmt(r.rows)} rows read · <b>${fmt(r.added)}</b> added as drafts · ${fmt(r.already_there)} already there · ${fmt(r.duplicate_count)} duplicates in the file · ${fmt(r.problem_count)} rows not usable.
    ${r.duplicates?.length ? `<details><summary>Duplicates</summary><ul class="small">${r.duplicates.slice(0, 50).map(d => `<li>Row ${d.row}: ${esc(d.value)}</li>`).join('')}</ul></details>` : ''}
    ${r.problems?.length ? `<details><summary>Rows not usable</summary><ul class="small">${r.problems.slice(0, 50).map(d => `<li>Row ${d.row}: ${esc(d.reason)}</li>`).join('')}</ul></details>` : ''}<p class="small mut">${esc(r.note)}</p></div>`;

  // ---------------------------------------------------------------- column header matching
  const STATUS_CHIP = { Suggested: 'ok', 'Needs Review': 'warn', Unmapped: 'mut', 'Fixed value': 'info', Confirmed: 'ok' };
  function mappingTable(sug, headers, ro, prefix = 'hm') {
    return `<div class="scroll"><table class="stack cfgtable"><thead><tr><th>Oracle field</th><th>Required</th><th>Legacy field (source column)</th><th>Status</th><th>Note</th></tr></thead><tbody>
      ${sug.map((s, i) => `<tr><td data-l="Oracle field"><code>${esc(s.field)}</code>${s.key ? ' <span class="chip info">key</span>' : ''}</td><td data-l="Required">${yn(s.required)}</td>
        <td data-l="Legacy field">${s.input_type === 'fixed' ? `<span class="small mut">${esc(s.note)}</span>` : `<label class="vh" for="${prefix}s${i}">Source column for ${esc(s.field)}</label><select id="${prefix}s${i}" data-hm="${prefix}:${i}" ${ro ? 'disabled' : ''}>${opt('', 'Unmapped', s.source)}${headers.map(h => opt(h, h, s.source)).join('')}</select>`}</td>
        <td data-l="Status"><span class="chip ${STATUS_CHIP[s.status] || 'mut'}">${esc(s.status)}</span>${s.confidence ? ` <span class="small mut">${s.confidence}%</span>` : ''}</td><td data-l="Note" class="small">${esc(s.note || '')}${s.alternatives?.length ? ` <span class="mut">Also: ${s.alternatives.map(esc).join(', ')}</span>` : ''}</td></tr>`).join('')}</tbody></table></div>`;
  }
  const hmItem = key => { const [p, i] = key.split(':'); return (p === 'rm' ? C.run.mapEdit.suggestions : C.hm.match.suggestions)[+i]; };
  function headers() {
    const h = C.hm, m = h.match, w = can('work');
    return `${head('Column header matching', 'Map the client file\'s columns to the selected template\'s fields. DataWiz\'s own matching runs offline: it reads the names and, where they differ, what the values look like. Everything is a suggestion; you confirm. Ambiguous names (Designation Code could be a grade, job or position code) are always marked Needs Review, and a mapping is reused only after an approver approves it.')}
      <section class="panel sec"><div class="row wrapr"><div class="field"><label for="chtpl">Step 1: Select template</label><select id="chtpl" data-hmt="1">${tplOptions(h.template_id)}</select></div>
        ${w ? `<div class="field"><label for="chf">Step 2: Upload sample data file (.csv or Excel)</label><input id="chf" type="file" accept=".csv,.xlsx,.xls"></div>
        <button class="btn pri" data-act="c-hmmatch" ${h.template_id ? '' : 'disabled'}>${ico('spark')}Step 3: Match columns</button>` : ''}</div></section>
      ${m ? `<section class="panel sec"><header class="rh"><h2>Step 4: Mapping results for ${esc(m.template.name)}</h2>${m.reused ? `<span class="chip info">Started from approved mapping “${esc(m.reused)}”</span>` : ''}</header>
        <p class="small">${fmt(m.headers.length)} source columns read. ${m.filled_by_rules.length ? `Filled by approved rules: ${m.filled_by_rules.map(esc).join(', ')}.` : ''}</p>
        ${mappingTable(m.suggestions, m.headers, !w)}
        ${m.problems.length ? `<div class="errbox" role="alert"><b>Before it can be saved:</b>${m.problems.map(p => `<div>${esc(p)}</div>`).join('')}</div>` : ''}
        ${w ? `<div class="row"><div class="field"><label for="chname">Save as</label><input id="chname" value="${esc(h.name || `${m.template.name} mapping`)}"></div><button class="btn pri" data-act="c-hmsave">${ico('check')}Save mapping</button></div>` : ''}</section>` : ''}
      ${h.template_id ? `<section class="panel sec"><h2>Saved mappings</h2>${(h.maps || []).length ? `<div class="scroll"><table class="stack cfgtable"><thead><tr><th>Name</th><th>Mapped fields</th><th>Status</th><th>Saved</th><th><span class="vh">Actions</span></th></tr></thead><tbody>
        ${h.maps.map(x => `<tr><td data-l="Name"><b>${esc(x.name)}</b></td><td data-l="Mapped" class="small">${x.mappings.filter(y => y.source).map(y => `${esc(y.source)} → <code>${esc(y.field)}</code>`).join('<br>')}</td>
          <td data-l="Status">${x.approved_by ? `<span class="chip ok">Approved</span> <span class="small mut">${when(x.approved_at)}</span>` : '<span class="chip warn">Awaiting approval</span>'}</td><td data-l="Saved" class="small">${when(x.created_at)}</td>
          <td class="acts">${!x.approved_by && can('approve') ? `<button class="btn sm gate" data-act="c-hmapprove" data-id="${esc(x.id)}">Approve</button>` : ''}${w ? `<button class="btn sm ghost danger" data-act="c-hmdel" data-id="${esc(x.id)}">Delete</button>` : ''}</td></tr>`).join('')}</tbody></table></div>` : empty('No saved mappings for this template yet')}</section>` : ''}`;
  }

  // ---------------------------------------------------------------- CSV template generation
  function csv() {
    const c = C.csv, o = c.out;
    return `${head('CSV template generation', 'A blank file to send to the client, as Excel or CSV: only fields the client fills in; mandatory ones start with *. Fields filled by a fixed value or an approved static rule are left out; fields with a default or an approved default/copy rule are optional.')}
      <section class="panel sec"><div class="row wrapr"><div class="field"><label for="ccsvt">Template</label><select id="ccsvt" data-csv="template_id">${tplOptions(c.template_id)}</select></div>
        <div class="field"><label for="ccsvn">Column names</label><select id="ccsvn" data-csv="names">${opt('oracle', 'Oracle field names', c.names)}${opt('friendly', 'Approved legacy-friendly names (Column Name in Template)', c.names)}</select></div>
        ${o ? `<button class="btn pri" data-act="c-dl" data-path="/api/config/download?kind=csv&id=${esc(c.template_id)}&names=${esc(c.names || 'oracle')}">${ico('file')}Download CSV</button><button class="btn" data-act="c-dl" data-path="/api/config/download?kind=client&format=xlsx&id=${esc(c.template_id)}&names=${esc(c.names || 'oracle')}">${ico('file')}Download Excel</button>` : ''}</div>
        ${o ? `<h3>Preview</h3><pre class="csvprev">${esc(o.text)}</pre>${o.skipped.length ? `<p class="small">Not asked (approved static value): ${o.skipped.map(esc).join(', ')}</p>` : ''}${o.optional.length ? `<p class="small">Optional because an approved rule fills them: ${o.optional.map(esc).join(', ')}</p>` : ''}` : empty('Choose a template to make its client file')}</section>`;
  }

  // ---------------------------------------------------------------- validation and transformation rules
  const CHECK_LABEL = { sheet_missing: 'Missing on a sheet', sheet_link: 'Not on the other sheet', sheet_twice: 'On a sheet twice', mandatory: 'Mandatory field', data_type: 'Data type', max_length: 'Maximum length', pattern: 'Pattern (regular expression)', allowed_values: 'Allowed values', duplicate: 'Duplicate record',
    date_compare: 'Column Wise (compare two columns)', date_continuity: 'Date continuity', cross_record: 'Cross-record (count per group)', conditional: 'Conditional mandatory', lookup: 'Oracle lookup', xref: 'Cross reference' };
  const OP_LABEL = { static: 'Static value', default: 'Default value (when empty)', copy: 'Field copy', xref: 'Cross-reference lookup', conditional: 'Conditional mapping', date_format: 'Date formatting',
    trim: 'Trim spaces', upper: 'Upper case', lower: 'Lower case', remove_leading_zeros: 'Remove leading zeros', replace: 'Replace text (old|new)', substring: 'Substring (start,length)', pad_left: 'Pad left (length,char)', formula: 'Approved formula' };
  const COND_LABEL = { '=': '=', '!=': '≠', '<': '<', '<=': '≤', '>': '>', '>=': '≥', is_null: 'is empty', is_not_null: 'is not empty', in: 'is one of', not_in: 'is not one of', contains: 'contains', starts_with: 'starts with' };
  const HELP = {
    validation: { mandatory: 'Field must have a value.', data_type: 'Expression: number, integer or date.', max_length: 'Value: the maximum length.', pattern: 'Expression: a regular expression the value must match.', allowed_values: 'Value: codes separated by commas.',
      duplicate: 'Column1: the fields that make two rows duplicates, separated by commas (for example GradeCode,EffectiveStartDate), or * for all columns. With "Keep one", rows identical in every field are written once; rows that differ are still errors.', date_compare: 'Compares Column1 with Column2 (a {Field}, {TODAY} or a value): dates as dates, numbers as numbers. Choose whether the condition is what must be true (EffectiveEndDate ≥ {EffectiveStartDate}) or the error itself (EffectiveEndDate < {EffectiveStartDate}).',
      date_continuity: 'Field: the start date. Column1: grouping fields (for example GradeCode). Column2: the end date. Each row must start the day after the previous one ends; Condition "no_overlap" allows gaps.',
      cross_record: 'Column1: grouping fields (for example PersonNumber,AssignmentNumber). Field condition Expression picks the rows to count (ActionCode = HIRE). Value: the most allowed per group (1).', conditional: 'When Column1 condition Column2 holds, Field must have a value.',
      lookup: 'Expression: the Oracle lookup or value set name; values must be approved imported Oracle values.', xref: 'Expression: the cross reference (Xlookup) name; values must have a mapping (or already be an Oracle code).' },
    transform: { static: 'Sets Field to Value (text, a {Field} or a formula) for every matching row.', default: 'Sets Field to Value only when Field is empty.', copy: 'Value: the field to copy from.', xref: 'Value: the Xlookup name, or Name@CountryField for country-specific mappings. Unknown values are kept and reported.',
      conditional: 'When Column1 condition Column2 holds, sets Field to Value.', date_format: 'Value: the source date format; the result uses the template field\'s date format.', trim: 'Removes spaces at the start and end (not zeros).', upper: '', lower: '',
      remove_leading_zeros: '000123 becomes 123.', replace: 'Value: old|new.', substring: 'Value: start,length.', pad_left: 'Value: length,character (6,0 turns 42 into 000042).', formula: 'Allowed functions only: CONCAT, UPPER, LOWER, TRIM, REMOVE_LEADING_ZEROS, SUBSTR, LEFT, RIGHT, REPLACE, COALESCE, LPAD, IF_EMPTY; fields as {Field}, text in quotes.' } };
  function rules(kind) {
    const r = C.rules[kind] ||= {}, d = r.data || { rules: [] }, w = can('work'), ap = can('approve'), tr = kind === 'transform';
    return `${head(tr ? 'Transformation rules' : 'Validation rules', tr ? 'Write a rule in your own words or fill in the form. Rules change only the derived HDL output, never the client\'s source. A rule takes effect only once an approver activates it; changing a rule withdraws its approval. Every change made is recorded with the original and new value.'
      : 'Write a rule in your own words or fill in the form. Rules check uploaded data on top of each template\'s own checks (required, type, length, date format, lookups). Records are never deleted: errors are shown and reported.', w ? `<button class="btn pri" data-act="c-rnew" data-kind="${kind}">${ico('plus')}Add rule</button>` : '')}
      <section class="panel sec"><div class="row"><div class="field"><label for="crt${kind}">Template</label><select id="crt${kind}" data-rt="${kind}">${tplOptions(r.template_id, 'All templates')}</select></div></div>
        ${d.rules.length ? `<div class="scroll"><table class="stack cfgtable"><thead><tr><th>Rule name</th><th>Template</th><th>Field</th><th>${tr ? 'Operation' : 'Check type'}</th><th>Condition</th><th>${tr ? 'Value' : 'Error message'}</th><th>Status</th><th><span class="vh">Actions</span></th></tr></thead><tbody>
          ${d.rules.map(x => `<tr><td data-l="Rule"><b>${esc(x.name)}</b>${tr ? ` <span class="small mut">#${x.sequence}</span>` : ''}${x.prompt ? `<div class="small mut">In words: “${esc(x.prompt)}”</div>` : ''}</td><td data-l="Template">${esc(x.template_name || 'All')}</td><td data-l="Field"><code>${esc(x.field || '—')}</code></td>
            <td data-l="Type">${x.prompt ? '<span class="chip info">In words</span> ' : ''}${esc(tr ? OP_LABEL[x.operation] : CHECK_LABEL[x.check_type])}${x.country ? ` <span class="chip info">${esc(x.country)}</span>` : ''}</td>
            <td data-l="Condition" class="small">${x.column1 ? `${x.column1 === '*' ? 'all columns' : esc(x.column1)} ${esc(COND_LABEL[x.condition] || x.condition)} ${esc(x.column2)}${x.check_type === 'date_compare' ? ` <span class="mut">${x.value === 'error_when' ? '(is the error)' : '(must be true)'}</span>` : ''}` : '—'}${!tr && x.expression ? `<br><span class="mut">${esc(x.expression)}</span>` : ''}</td>
            <td data-l="${tr ? 'Value' : 'Message'}" class="small">${esc(tr ? x.value : x.error_message)}</td>
            <td data-l="Status">${x.active ? `<span class="chip ok">Active</span>${tr ? `<br><span class="small mut">approved ${when(x.approved_at)}</span>` : ''}` : `<span class="chip ${tr ? 'warn' : 'mut'}">${tr ? 'Inactive: needs approval' : 'Inactive'}</span>`}</td>
            <td class="acts">${w ? `<button class="btn sm" data-act="c-redit" data-kind="${kind}" data-id="${esc(x.id)}">Edit</button>` : ''}
              ${x.active ? (w ? `<button class="btn sm ghost" data-act="c-ract" data-kind="${kind}" data-id="${esc(x.id)}" data-on="0">Deactivate</button>` : '') : (tr ? ap : w) ? `<button class="btn sm gate" data-act="c-ract" data-kind="${kind}" data-id="${esc(x.id)}" data-on="1">Activate</button>` : ''}
              ${(tr ? ap : w) ? `<button class="btn sm ghost danger" data-act="c-rdel" data-kind="${kind}" data-id="${esc(x.id)}" data-name="${esc(x.name)}">Delete</button>` : ''}</td></tr>`).join('')}</tbody></table></div>`
          : empty('No rules yet', tr ? 'For example: SetCode is empty → COMMON; remove leading zeros from GradeCode; GradeName is empty → copy GradeCode; Title through the Title cross reference.' : 'For example: duplicate rows by GradeCode; EffectiveEndDate ≥ {EffectiveStartDate}; one HIRE per PersonNumber; date continuity per GradeCode.')}
      </section>${r.form ? ruleForm(kind, r.form) : ''}`;
  }
  function ruleForm(kind, f) {
    const tr = kind === 'transform', t = (C.templates || []).find(x => x.id === f.template_id), tf = C.rules[kind].fields || [];
    const types = tr ? Object.keys(OP_LABEL) : Object.keys(CHECK_LABEL), type = tr ? f.operation : f.check_type;
    const inWords = type === 'in_words', R = f.read, names = { validation: 'e.g. End date cannot be before start date', transform: 'e.g. If set code is empty use COMMON' };
    const prompt = inWords || f.prompt || R ? `<div class="wordbox"><label for="crf_prompt"><b>In your own words</b> <span class="small mut">Say what you want ${tr ? 'changed' : 'checked'}</span></label>
      <textarea id="crf_prompt" rows="2" maxlength="1000" data-rf="promptText" placeholder="${names[kind]}">${esc(f.promptText ?? f.prompt ?? '')}</textarea>
      <div class="row"><button class="btn pri" data-act="c-rread" data-kind="${kind}">${ico('spark')}Turn into a rule</button><span class="small mut">DataWiz reads the sentence on this computer and fills in one of its own rule types; the same rule checks apply.</span></div>
      ${R ? (R.ok ? `<div class="infobox" role="status"><b>DataWiz understood:</b> ${esc(R.understood)}${(R.notes || []).map(n => `<div class="small">${esc(n)}</div>`).join('')}<div class="small mut">Check the form, test it on a few rows, then save. The saved rule runs the same way every time.</div></div>` : `<div class="warnbox" role="alert">${esc(R.message)}<div class="offers">${(R.examples || []).map(x => `<button type="button" class="chip pick" data-act="c-rex" data-kind="${kind}" data-x="${esc(x)}">${esc(x)}</button>`).join('')}</div></div>`) : ''}</div>` : '';
    const inp = (k, label, extra = '') => `<div class="field"><label for="crf_${k}">${label}</label><input id="crf_${k}" data-rf="${k}" value="${esc(f[k] ?? '')}" ${extra}></div>`;
    return `<section class="panel sec ruleform" id="ruleform"><header class="rh"><h2>${f.id ? `Edit rule: ${esc(f.name)}` : 'New rule'}</h2><button class="btn sm ghost" data-act="c-rcancel" data-kind="${kind}">Close</button></header>
      <datalist id="crfields">${tf.map(n => `<option value="${esc(n)}">`).join('')}</datalist>
      <div class="grid4">${inp('name', 'Rule name *')}
        <div class="field"><label for="crf_template_id">Template</label><select id="crf_template_id" data-rf="template_id">${tplOptions(f.template_id, 'All templates')}</select></div>
        ${inp('field', `Field name${tr ? ' *' : ''}`, 'list="crfields"')}
        <div class="field"><label for="crf_type">${tr ? 'Operation *' : 'Check type *'}</label><select id="crf_type" data-rf="${tr ? 'operation' : 'check_type'}">${opt('in_words', 'Describe it in words', type)}${types.filter(x => !/^sheet_/.test(x)).map(x => opt(x, tr ? OP_LABEL[x] : CHECK_LABEL[x], type)).join('')}</select></div>
        ${inWords ? `</div>${prompt}` : `${tr ? '' : inp('expression', 'Condition / validation expression')}
        ${inp('column1', tr ? 'Column1 (a field, or a formula such as SUBSTR(GradeCode,1,1))' : 'Column1', 'list="crfields"')}
        <div class="field"><label for="crf_condition">Condition</label><select id="crf_condition" data-rf="condition">${opt('', '—', f.condition)}${Object.entries(COND_LABEL).map(([k, l]) => opt(k, l, f.condition)).join('')}${!tr ? opt('no_overlap', 'no overlap (gaps allowed)', f.condition) : ''}</select></div>
        ${inp('column2', 'Column2 (a value or {Field})')}
        ${!tr && type === 'duplicate' ? `<div class="field"><label for="crf_value">Identical rows</label><select id="crf_value" data-rf="value">${opt('', 'Report every copy as an error', f.value)}${opt('keep_one', 'Keep one in the load file', f.value)}</select></div>` : !tr && type === 'date_compare' ? `<div class="field"><label for="crf_value">The condition is</label><select id="crf_value" data-rf="value">${opt('', 'What must be true', f.value)}${opt('error_when', 'The error itself', f.value)}</select></div>` : inp('value', tr ? 'Value' : 'Value (length, count, allowed values)')}
        ${tr ? `<div class="field"><label for="crf_value_kind">Formula / Field / Text</label><select id="crf_value_kind" data-rf="value_kind">${opt('text', 'Text', f.value_kind)}${opt('field', 'Field', f.value_kind)}${opt('formula', 'Formula', f.value_kind)}</select></div>${inp('sequence', 'Order', 'type="number"')}`
          : `${inp('error_message', 'Error message *')}<div class="field"><label for="crf_severity">Severity</label><select id="crf_severity" data-rf="severity">${opt('error', 'Error', f.severity)}${opt('warning', 'Warning', f.severity)}</select></div>
            ${inp('country', 'Country (two letters, optional)', 'maxlength="3"')}${inp('country_field', 'Country field', 'list="crfields" placeholder="LegislationCode"')}`}</div>${prompt}`}
      ${inWords ? '' : `<p class="small mut">${esc(HELP[kind][type] || '')}${t ? ` Template fields: ${tf.map(esc).join(', ')}.` : ''}</p>`}
      ${inWords ? '' : `<div class="grid2"><div class="field"><label for="crf_sample">Test on sample rows (CSV with a header row)</label><textarea id="crf_sample" rows="5" data-rf="sample" placeholder="GradeCode,GradeName,SetCode&#10;000123,,&#10;000123,Demo,COMMON">${esc(f.sample || '')}</textarea></div>
        <div>${f.test ? testResult(kind, f.test) : '<p class="small mut">Testing changes nothing and stores nothing.</p>'}</div></div>
      <div class="row"><button class="btn" data-act="c-rtest" data-kind="${kind}">${ico('spark')}Test rule</button><button class="btn pri" data-act="c-rsave" data-kind="${kind}">${ico('check')}Save rule</button>
        ${tr ? '<span class="small mut">Saved rules are inactive until an approver activates them.</span>' : ''}</div>`}</section>`;
  }
  function testResult(kind, t) {
    if (!t.ok) return `<div class="errbox">${t.problems.map(p => `<div>${esc(p)}</div>`).join('')}</div>`;
    if (kind === 'transform') return `<p class="small"><b>${t.changes.length}</b> value${t.changes.length === 1 ? '' : 's'} would change.</p>${t.changes.length ? `<table class="mini"><thead><tr><th>Row</th><th>Field</th><th>Before</th><th>After</th></tr></thead><tbody>${t.changes.slice(0, 20).map(c => `<tr><td>${c.row}</td><td>${esc(c.field)}</td><td>${esc(c.before)}</td><td><b>${esc(c.after)}</b></td></tr>`).join('')}</tbody></table>` : ''}
      ${t.missing.length ? `<p class="small warn">No mapping for: ${t.missing.map(m => esc(m.value)).join(', ')} (kept as they are).</p>` : ''}`;
    return `<p class="small"><b>${t.issues.length}</b> finding${t.issues.length === 1 ? '' : 's'}.</p>${t.issues.length ? `<table class="mini"><thead><tr><th>Row</th><th>Field</th><th>Message</th></tr></thead><tbody>${t.issues.slice(0, 20).map(i => `<tr><td>${i.row ?? ''}</td><td>${esc(i.field)}</td><td>${esc(i.message)}</td></tr>`).join('')}</tbody></table>` : ''}`;
  }
  const parseCsv = text => {
    const lines = String(text || '').split(/\r?\n/).filter(l => l.trim()), split = l => { const o = []; let cur = '', q = false; for (let i = 0; i < l.length; i++) { const ch = l[i]; if (q) { if (ch === '"' && l[i + 1] === '"') { cur += '"'; i++; } else if (ch === '"') q = false; else cur += ch; } else if (ch === '"') q = true; else if (ch === ',') { o.push(cur); cur = ''; } else cur += ch; } o.push(cur); return o; };
    if (lines.length < 2) return [];
    const h = split(lines[0]).map(x => x.trim().replace(/^\*/, ''));
    return lines.slice(1).map(l => Object.fromEntries(split(l).map((v, i) => [h[i] || `col${i + 1}`, v])));
  };

  // ---------------------------------------------------------------- Oracle connections (D-082): several environments, one active
  const CSTAT = { verified: ['ok', 'Verified'], failed: ['err', 'Failed'], not_tested: ['mut', 'Not tested'] };
  function connection() {
    const c = C.conns || { connections: [] }, admin = S.me.role === 'admin', f = C.connForm;
    const active = c.connections.find(x => x.active);
    return `${head('Oracle connection configuration', 'The Oracle HCM environments this project can load into: TEST, DEV, production… Only one is active at a time; loads and reports use it. Passwords are stored encrypted inside DataWiz\'s Oracle component, are never shown again and never leave it.',
      admin ? `<div class="row"><button class="btn pri" data-act="c-cnew">${ico('plus')}Add connection</button></div>` : '')}
      ${c.error ? `<div class="errbox" role="alert">${esc(c.error)}</div>` : ''}
      <div class="tiles">${[['Saved connections', fmt(c.connections.length), ''], ['Active environment', active ? esc(active.environment_name) : c.legacy ? esc(String(c.legacy.environment || '').toUpperCase()) : '—', active || c.legacy ? 'ok' : ''], ['Connection status', active ? CSTAT[active.status][1] : c.legacy ? 'Set in Settings' : 'Not configured', active?.status === 'verified' ? 'ok' : active?.status === 'failed' ? 'err' : '']].map(([n, x, k]) => `<div class="tile ${k}"><span class="small mut">${n}</span><b>${x}</b></div>`).join('')}</div>
      ${f ? connForm(f) : ''}
      <section class="panel sec"><h2>Saved connections</h2>
      ${c.connections.length ? `<div class="scroll"><table class="stack cfgtable"><thead><tr><th>Connection name</th><th>Environment</th><th>Oracle instance URL</th><th>Username / authentication</th><th>Connection type</th><th>Status</th><th><span class="vh">Actions</span></th></tr></thead><tbody>
        ${c.connections.map(x => `<tr><td data-l="Name"><b>${esc(x.name)}</b> ${x.active ? '<span class="chip ok">Active</span>' : ''}</td><td data-l="Environment">${esc(x.environment_name)} <span class="chip mut">${esc(x.environment)}</span></td>
          <td data-l="URL" class="small">${esc(x.pod_url)}</td><td data-l="User">${esc(x.username || '—')} · basic</td><td data-l="Type">${x.connection_type === 'soap' ? 'SOAP / UCM' : 'REST, SOAP fallback'}</td>
          <td data-l="Status"><span class="chip ${CSTAT[x.status][0]}">${CSTAT[x.status][1]}</span>${x.tested_at ? `<div class="small mut">${when(x.tested_at)}</div>` : ''}${x.status === 'failed' && x.status_message ? `<div class="small">${esc(x.status_message)}</div>` : ''}</td>
          <td class="acts">${admin ? `<button class="btn sm" data-act="c-ctest" data-id="${esc(x.id)}">Test</button><button class="btn sm ghost" data-act="c-cedit" data-id="${esc(x.id)}">Edit</button>
            ${x.active ? '' : `<button class="btn sm ghost" data-act="c-cact" data-id="${esc(x.id)}" data-name="${esc(x.name)}" data-env="${esc(x.environment)}">Make active</button><button class="btn sm ghost danger" data-act="c-cdel" data-id="${esc(x.id)}" data-name="${esc(x.name)}">Remove</button>`}` : ''}</td></tr>`).join('')}
        </tbody></table></div>` : empty('No saved connections', c.legacy ? '' : 'Without a connection, Load to Oracle is unavailable; configuring, validating, transforming and downloading HDL still work.')}
      ${c.legacy ? `<div class="infobox"><b>A connection is set in Settings</b> (${esc(String(c.legacy.environment || '').toUpperCase())}, ${esc(c.legacy.pod_url)}) but is not a saved connection yet.${admin ? ` <button class="btn sm" data-act="c-cadopt">Save it as a connection</button>` : ''}</div>` : ''}
      ${admin ? '' : '<p class="small mut">Only admins add, test or change connections. Ask an admin of this project.</p>'}</section>
      <section class="panel sec"><h2>Integration status</h2><dl class="kv">
        <dt>HDL upload and load (REST <code>dataLoadDataSets</code>, SOAP/UCM fallback)</dt><dd>${active ? (active.status === 'verified' ? '<span class="chip ok">Operational</span> once an approver approves each zip' : '<span class="chip warn">Configured, not verified</span> test the connection first') : c.legacy ? '<span class="chip ok">Operational</span> through the connection set in Settings, once an approver approves each zip' : '<span class="chip err">Blocked</span> no active connection'}</dd>
        <dt>Load status and error messages</dt><dd>${active || c.legacy ? '<span class="chip ok">Operational</span> with the load' : '<span class="chip err">Blocked</span> needs a connection'}</dd>
        <dt>Reconciliation against Oracle</dt><dd><span class="chip ok">Operational</span> from an Oracle results file (BI Publisher or HCM extract output) on the <a href="#/recon">Reconciliation</a> page; no direct Oracle query is needed</dd></dl></section>`;
  }
  function connForm(f) {
    return `<section class="panel sec" id="connform"><h2>${f.id ? `Edit ${esc(f.name)}` : 'Add connection'}</h2><div class="grid4">
      <div class="field"><label for="cc_name">Connection name *</label><input id="cc_name" data-cc="name" value="${esc(f.name || '')}" placeholder="Client A TEST"></div>
      <div class="field"><label for="cc_envn">Environment name *</label><input id="cc_envn" data-cc="environment_name" value="${esc(f.environment_name || '')}" placeholder="TEST1"></div>
      <div class="field"><label for="cc_env">Environment kind</label><select id="cc_env" data-cc="environment">${['test', 'dev', 'production'].map(x => opt(x, x === 'production' ? 'Production' : x.toUpperCase(), f.environment)).join('')}</select></div>
      <div class="field"><label for="cc_type">Connection type</label><select id="cc_type" data-cc="connection_type">${opt('rest_soap', 'REST, with SOAP/UCM fallback', f.connection_type)}${opt('soap', 'SOAP / UCM only', f.connection_type)}</select></div>
      <div class="field grow"><label for="cc_url">Oracle instance URL *</label><input id="cc_url" data-cc="pod_url" type="url" value="${esc(f.pod_url || '')}" placeholder="https://your-pod.fa.ocs.oraclecloud.com"></div>
      <div class="field"><label for="cc_user">Username *</label><input id="cc_user" data-cc="username" value="${esc(f.username || '')}" autocomplete="off"></div>
      <div class="field"><label for="cc_pw">Password ${f.id ? '(leave empty to keep the stored one)' : '*'}</label><input id="cc_pw" type="password" autocomplete="new-password"></div></div>
      ${f.environment === 'production' ? '<div class="warnbox">A production connection: loads into it still need an approver for each zip. Test against a TEST environment first.</div>' : ''}
      <p class="small mut">Basic authentication with an Oracle user that has the HCM Data Loader duty roles. The password is sent once to DataWiz's Oracle component, which encrypts it; it is never shown again or written to logs.</p>
      <div class="row"><button class="btn pri" data-act="c-csave">${ico('check')}Save</button><button class="btn" data-act="c-ccancel">Cancel</button></div></section>`;
  }

  // ---------------------------------------------------------------- data migration: start and list
  function migrate() {
    const m = C.mig, t = (C.templates || []).find(x => x.id === m.template_id), p = S.me.project || {};
    const objs = objectGroups(), tree = withRoots();
    if (m.template_id && !m.object) m.object = tree.find(x => x.t.id === m.template_id)?.root.object_name || '';
    return `${head('Migrate', 'Three choices, then DataWiz walks you through the rest.')}
      ${can('work') ? `<section class="panel sec"><div class="launchpad">
        <div class="field"><label for="cmobj"><span class="num">1</span>What are you moving?</label><select id="cmobj" data-mig="object">${opt('', 'Choose…', m.object)}${objs.list.map(([g, os]) => `<optgroup label="${esc(g)}">${os.map(o => opt(o, objLabel(o), m.object)).join('')}</optgroup>`).join('')}</select>
          <p class="small mut">${fmt(objs.count)} ${objs.count === 1 ? 'object' : 'objects'}. Open the list and type the first letters to jump to one.</p></div>
        <div class="field"><label for="cmtpl"><span class="num">2</span>Which template?</label><select id="cmtpl" data-mig="template_id" ${m.object ? '' : 'disabled'}>${opt('', m.object ? 'Choose…' : 'Choose what you are moving first', m.template_id)}${tree.filter(x => x.root.object_name === m.object).map(x => x.t).map(x => opt(x.id, `${'— '.repeat(x.depth)}${x.name} (${x.object_name} in ${x.dat_file})`, m.template_id)).join('')}</select>
          ${t ? `<p class="small mut">${t.field_count} fields · ${t.validation_rules} checks · ${t.transform_rules} changes. <button class="linkbtn" type="button" data-act="c-client" data-id="${esc(t.id)}">Blank file for the client</button>${GUIDED.includes(t.object_name) && typeof DEMO === 'undefined' ? ` · ${guideBtn({ id: t.id }, 'linkbtn')}` : ''}</p>` : ''}</div>
        <label class="filedrop ${t ? 'lit' : ''}"><span class="litbg" aria-hidden="true"></span><span class="sic" aria-hidden="true">${ico('upload')}</span><b>Drop the client's file here</b><span class="small mut hint">or click to choose it: CSV or Excel, up to 200 MB</span><input id="cmfile" type="file" accept=".csv,.xlsx,.xls,.txt" aria-label="Client file, CSV or Excel"></label>
        <div class="end"><div class="field"><label for="cmname">Name (optional)</label><input id="cmname" data-mig="name" value="${esc(m.name || '')}" placeholder="${esc(t ? `${t.name} ${new Date().toISOString().slice(0, 10)}` : 'For example Grades wave 1')}"></div>
          <button class="btn pri big" data-act="c-migstart" ${t ? '' : 'disabled'}>${ico('spark')}Start</button></div></div>
        <p class="small mut">Project <b>${esc(p.name || '')}</b>${p.instance ? ` · ${esc(String(p.environment || '').toUpperCase())}` : ' · no Oracle instance yet'} · <a href="#/projects">Switch</a></p>
        ${!(C.templates || []).length ? '<div class="infobox">You need a template first. <a href="#/config/templates">Add one from the library</a>.</div>' : ''}</section>` : ''}
      <section class="panel sec" id="cfgruns"><h2>Your migrations</h2>${runsTable(C.runs || [], false)}</section>`;
  }
  const STAGE_WORD = { map: 'In preparation', transform: 'HDL ready', upload: 'Loading', results: 'Collecting results', closed: 'Loaded' };
  function runsTable(list, reportsCol) {
    if (!list.length) return empty('No configured migrations yet');
    return `<div class="scroll"><table class="stack cfgtable"><thead><tr><th>Migration</th><th>Template</th><th>File</th><th>Records</th><th>Errors</th><th>Written</th><th>Status</th><th>Started</th>${reportsCol ? '<th>Reports</th>' : ''}</tr></thead><tbody>
      ${list.map(r => `<tr><td data-l="Migration"><a href="#/cfgrun/${esc(r.id)}"><b class="ref">${esc(r.ref)}</b> ${esc(r.name)}</a></td><td data-l="Template">${esc(r.template || '—')}</td><td data-l="File" class="small">${esc(String(r.file || '').split('/').pop())}</td>
        <td data-l="Records">${fmt(r.records)}</td><td data-l="Errors">${r.errors == null ? '—' : r.errors ? `<span class="chip err">${fmt(r.errors)}</span>` : '<span class="chip ok">0</span>'}</td><td data-l="Written">${fmt(r.written)}</td>
        <td data-l="Status"><span class="chip ${r.status === 'waiting_approval' ? 'warn' : r.stage === 'closed' ? 'ok' : r.status === 'cancelled' ? 'mut' : 'info'}">${esc(r.status === 'cancelled' ? 'Stopped' : r.status === 'waiting_approval' ? 'Waiting for approval' : STAGE_WORD[r.stage] || r.stage)}</span></td>
        <td data-l="Started" class="small">${when(r.created_at)}</td>
        ${reportsCol ? `<td class="acts"><button class="btn sm" data-act="c-dl" data-path="/api/configured/${esc(r.id)}/report.xlsx?kind=errors">${ico('file')}Error report for the client</button>${['validation', 'transformations', 'reconciliation'].map(k => `<button class="btn sm ghost" data-act="c-dl" data-path="/api/configured/${esc(r.id)}/report.xlsx?kind=${k}">${k[0].toUpperCase() + k.slice(1)}</button>`).join('')}</td>` : ''}</tr>`).join('')}</tbody></table></div>`;
  }

  // ---------------------------------------------------------------- configured migration: the 11 steps
  // Five phases a person acts on (D-107); each holds the detailed steps above, which keep their numbers on the page.
  const PHASES = [['Set up', 0, 2], ['Your file', 3, 4], ['Check and fix', 5, 7], ['Build the Oracle file', 8, 9], ['Load and prove', 10, 10]];
  const STEPS = ['Client / project', 'Business object', 'HDL template', 'Upload source file', 'Review header mapping', 'Pre-Validate', 'Review validation errors', 'Transform', 'Generate HDL', 'Download .zip', 'Load to Oracle'];
  async function loadRun(id) {
    const r = C.run;
    if (r.id !== id) Object.assign(r, { id, oc: null, lf: null, tab: null, fr: null, frq: null, mapEdit: null, comp: null, preview: null, previewMapped: false, records: null, det: { kind: 'records', page: 1, size: 25 }, rd: { page: 1, size: 25 } });
    r.v = await api('GET', `/api/configured/${id}`);
    const cv = compView(r.v), v = cv;
    if (r.mapEdit && r.mapEdit.for !== cv.comp.id) r.mapEdit = null;
    if (cv.comp.attached && !v.steps.mapping && v.can.work && !r.mapEdit) r.mapEdit = { ...(await api('GET', `/api/configured/${id}/suggest?component=${cv.comp.id}`)), for: cv.comp.id };
    await Promise.all([loadPreview(), loadRecords(), v.steps.prevalidate || v.steps.validate ? (r.det.kind === 'records' ? null : loadDetails()) : null]);
    if (v.steps.hdl || ['results', 'closed'].includes(v.run.stage)) r.rec = await api('GET', `/api/configured/${id}/reconciliation`).catch(() => null);
    // Check against Oracle as soon as every part is checked: missing values show up before anyone builds the file (read only).
    const allReady = v.components.filter(c => c.attached).every(c => c.next === 'ready');
    // Also just before approval (D-107): a file about to go to Oracle is checked once more, so nothing Oracle refused before goes again unseen.
    if (v.oracle?.configured && (v.run.stage === 'map' || v.next === 'approve_submit') && allReady && can('work') && (!r.oc || r.oc.basis !== v.oracle_check?.basis))
      r.oc = await api('POST', `/api/configured/${id}/oracle-check`).catch(e => ({ error: e.message, groups: [] }));
    if (v.run.stage !== 'closed') r.lf = null;
    r.fl = v.fixes ? await api('GET', `/api/configured/${id}/fix-log`).catch(() => null) : null;
    r.asg = v.components.some(x => x.attached && x.object_name === 'Assignment') ? await api('GET', `/api/configured/${id}/assignments`).catch(() => null) : null;
    r.fr = null; if (v.steps.hdl && can('work') && window.DWref) await window.DWref.loadFR().catch(() => { r.fr = null; });
    await loadHdlView();
    await loadVersions();
    if (r.view === 'dash') r.dash = await api('GET', `/api/configured/${id}/dashboard`).catch(e => ({ error: e.message }));
    clearTimeout(r.poll);
    if (['upload', 'results'].includes(v.run.stage) && v.run.status !== 'cancelled') r.poll = setTimeout(() => pollLoad(id), v.loading?.error ? 15000 : 2500);
  }
  async function loadDetails() {
    const r = C.run, d = r.det, q = new URLSearchParams({ kind: d.kind, component: curComp(r.v).id, page: d.page, size: d.size, ...(d.severity ? { severity: d.severity } : {}), ...(d.field ? { field: d.field } : {}), ...(d.search ? { search: d.search } : {}) });
    r.details = await api('GET', `/api/configured/${r.id}/details?${q}`);
  }
  async function pollLoad(id) {
    if (S.cfg !== `cfgrun/${id}` || !S.token) return;
    try { const x = can('work') ? await api('POST', `/api/runs/${id}/continue`).catch(e => (e.status === 409 ? null : Promise.reject(e))) : null;
      // Prerequisites loaded: the migration went on by itself (D-105); its check against Oracle is new.
      if (x?.resumed) { C.run.oc = null; toast(x.resumed.next || x.resumed.error || 'This migration went on with its own load', x.resumed.error || x.resumed.failed ? 'err' : 'ok'); }
      await loadRun(id); render();
      const l = C.run.v?.run.stage === 'closed' ? C.run.v.loads?.at(-1) : null; if (l?.finished) { const w = loadWord(l); toast(`Load ${l.load}: ${w.word.toLowerCase()}. ${w.say}`, w.cls === 'ok' ? 'ok' : 'err'); if (w.cls === 'ok') window.DWlive?.cheer(); } }
    // Oracle not answering is shown in Step 11, not as a message every few seconds; loadRun sets the next try.
    catch (e) { try { await loadRun(id); render(); if (!C.run.v?.loading?.error) toast(`${e.message} (retrying)`, 'err'); } catch { toast(`${e.message} (retrying)`, 'err'); clearTimeout(C.run.poll); C.run.poll = setTimeout(() => pollLoad(id), 5000); } }
  }
  function stepIndex(v) {
    const n = v.next;
    return { mapping: 4, approve_mapping: 4, prevalidate: 5, transform: 7, components: 7, hdl: 8, approve_submit: 10, load: 10, loading: 10, done: 11 }[n] ?? 4;
  }
  function runPage() {
    const r = C.run, v = r.v; if (!v) return empty('Loading…');
    const cur = stepIndex(v), st = v.steps, oracleOk = !!v.oracle?.configured, cv = compView(v);
    const states = STEPS.map((_, i) => (i < cur ? 'done' : i === cur ? (['approve_mapping', 'approve_submit'].includes(v.next) ? 'needs' : 'live') : 'todo'));
    if (v.next === 'done') states[10] = 'done';
    return `${head(`${v.run.ref} · ${v.run.name}`, `Template <b>${esc(v.template.name)}</b> (<code>${esc(v.template.object_name)}</code> in ${esc(v.template.dat_file)}${v.template.operation === 'DELETE' ? ', <b>DELETE</b>' : ''}) · file ${esc(String(st.source.client?.file || st.source.file).split('/').pop())} · ${fmt(st.source.rows)} records${v.components.length > 1 ? ` · ${v.components.filter(c => c.attached).length} of ${v.components.length} parts` : ''}`,
      `<div class="row"><a class="btn sm" href="#/migrate">All migrations</a></div>`)}
      ${nextBar(v, cv, cur)}
      <div class="viewtabs" role="tablist" aria-label="Migration views">${[['steps', 'Steps', 'list'], ['dash', 'Dashboard', 'spark']].map(([k, n, i]) => `<button type="button" role="tab" class="vtab${(r.view || 'steps') === k ? ' on' : ''}" aria-selected="${(r.view || 'steps') === k}" data-act="c-view" data-view="${k}">${ico(i)}${n}</button>`).join('')}</div>
      ${r.view === 'dash' ? dashPage(r.dash) : `<ol class="gsteps cfgsteps" aria-label="Migration steps">${PHASES.map(([name, from, to], i) => { const st = states.slice(from, to + 1), g = st.every(x => x === 'done') ? 'done' : st.includes('needs') ? 'needs' : st.includes('live') ? 'live' : 'todo';
        return `<li class="${g}" title="${esc(STEPS.slice(from, to + 1).join(' · '))}" ${['live', 'needs'].includes(g) ? 'aria-current="step"' : ''}><span class="gn">${g === 'done' ? ico('check') : i + 1}</span><span>${esc(name)}</span></li>`; }).join('')}</ol>
      ${tilesRow(cv)}
      ${componentsPanel(v)}${window.DWref?.assignments(r.asg) ?? ''}
      ${v.components.length > 1 ? `<p class="small"><b>Working on: ${esc(cv.comp.name)}</b> (<code>${esc(cv.comp.object_name)}</code>)</p>` : ''}
      ${previewPanel(cv)}${cv.comp.attached ? `${mapStep(cv)}${preStep(cv)}${transStep(cv)}` : ''}${oracleStep(v, oracleOk)}${prereqStep(v)}${fixLogStep(v)}${hdlStep(v)}${loadStep(v, oracleOk)}${loadFixStep(v)}${reconStep(v)}${window.DWref?.recon(v) ?? ''}${versionsPanel(v)}`}`;
  }
  // ---------------------------------------------------------------- the migration's dashboard (D-107)
  const dur = ms => { if (ms == null) return '—'; const m = Math.round(ms / 60000); return m < 60 ? `${m} min` : m < 1440 ? `${Math.floor(m / 60)} h ${m % 60} min` : `${Math.floor(m / 1440)} d ${Math.floor((m % 1440) / 60)} h`; };
  const dwhen = t => (t ? new Date(t).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' }) : '');
  function dashPage(d) {
    if (!d) return `<section class="panel sec dash"><p class="mut">Loading the dashboard…</p></section>`;
    if (d.error) return `<section class="panel sec dash"><div class="errbox" role="alert">${esc(d.error)}</div></section>`;
    const k = d.kpi, sc = d.success ?? {}, inO = sc.in_oracle ?? k.in_oracle, chk = sc.records ?? k.checked_in_oracle, pct = chk ? Math.round((inO / chk) * 100) : null;
    const obj = (sc.object || 'record').toLowerCase(), objs = n => `${obj}${n === 1 ? '' : 's'}`;
    const ring = (p, label) => `<svg class="ring" viewBox="0 0 120 120" role="img" aria-label="${esc(label)}"><circle cx="60" cy="60" r="50" class="ringbg"/><circle cx="60" cy="60" r="50" class="ringfg" stroke-dasharray="${(p / 100) * 314.16} 314.16" transform="rotate(-90 60 60)"/><text x="60" y="58" class="ringv">${p}%</text><text x="60" y="78" class="ringl">in Oracle</text></svg>`;
    // What went well comes first (green), then the work it took (D-107).
    const kpis = [['Loaded in Oracle', `${fmt(inO)}<small> of ${fmt(chk)}</small>`, sc.proven ? 'proven: read back from Oracle' : `${objs(inO)} Oracle accepted`, 'good'],
      ['Success so far', pct == null ? '—' : `${pct}%`, sc.still_to_load ? `${fmt(sc.still_to_load)} still to load` : 'everything is in', 'good'],
      ['Won back by fixes', fmt(sc.after_fixes ?? 0), `${objs(sc.after_fixes ?? 0)} loaded after a correction`, sc.after_fixes ? 'good' : ''],
      ['Best load', sc.best_load?.total ? `${sc.best_load.rate}%` : '—', sc.best_load?.total ? `load ${sc.best_load.load}: ${fmt(sc.best_load.loaded)} of ${fmt(sc.best_load.total)} loaded` : 'no load yet', sc.best_load?.rate ? 'good' : ''],
      ['Loads to Oracle', fmt(k.loads), k.fix_rounds ? `${fmt(k.fix_rounds)} fix round${k.fix_rounds === 1 ? '' : 's'}` : 'first time', ''],
      ['Corrections in DataWiz', fmt(k.changes), `${fmt(k.rows_changed)} rows changed`, ''], ['HDL versions', fmt(k.hdl_versions), 'each one kept', ''], ['Time taken', dur(k.duration_ms), 'start to last load', '']];
    const maxT = Math.max(1, ...d.loads.map(l => l.total));
    const bars = d.loads.map(l => { const h = l.total / maxT, ok = l.total ? l.loaded / l.total : 0, tip = `Load ${l.load}${l.hdl_version ? ` (HDL v${l.hdl_version})` : ''}: ${l.loaded} of ${l.total} loaded, ${l.failed} refused; ${l.cumulative ?? l.loaded} in Oracle after it${l.top?.length ? `. Most: ${l.top.map(t => `${t.title} (${t.n})`).join(', ')}` : ''}`;
      return `<div class="lbar" tabindex="0" data-tip="${esc(tip)}" aria-label="${esc(tip)}"><div class="lstack" style="height:${Math.max(8, h * 100)}%">${l.failed ? `<span class="lfail" style="flex:${l.failed}"></span>` : ''}${l.loaded ? `<span class="lok" style="flex:${l.loaded}"></span>` : ''}</div><span class="lnum">${l.loaded ? `+${fmt(l.loaded)}` : l.rate == null ? '' : '0'}</span><span class="llab">${d.loads.length > 6 ? `#${l.load}` : `Load ${l.load}`}</span></div>`; }).join('');
    const hbars = (list, val, lab, cls = '') => { const mx = Math.max(1, ...list.map(val)); return list.map(x => `<div class="hb" tabindex="0" data-tip="${esc(lab(x))}: ${fmt(val(x))}"><span class="hbl">${esc(lab(x))}</span><span class="hbt"><span class="hbf ${cls}" style="width:${(val(x) / mx) * 100}%"></span></span><b>${fmt(val(x))}</b></div>`).join(''); };
    const icoOf = { start: 'flag', hdl: 'file', fix: 'gear', loaded: 'check', partial: 'cloud', failed: 'x', proof: 'shield' };
    const verdict = k.loads === 0 ? ['info', 'Not loaded yet', 'The dashboard fills in as the migration goes.']
      : chk && inO >= chk ? ['ok', `All ${fmt(chk)} ${objs(chk)} are in Oracle`, sc.proven ? 'Proven by reading every one back from Oracle. Well done.' : 'Oracle accepted every one. Well done.']
      : inO ? ['ok', `${fmt(inO)} of ${fmt(chk)} ${objs(chk)} are in Oracle`, `${sc.proven ? 'Proven by reading them back from Oracle. ' : ''}${fmt(sc.still_to_load)} more to go: their reasons are below, with the values that fit.`]
      : ['warn', 'Not in Oracle yet', `${fmt(k.refusals)} refusals so far; the reasons are below, with the values that fit.`];
    return `<section class="dash" aria-label="Dashboard">
      <div class="dhero ${verdict[0]}"><div>${pct != null ? ring(pct, `${inO} of ${chk} records in Oracle`) : `<div class="ring nring">${ico(k.done ? 'check' : 'spark')}</div>`}</div>
        <div><p class="small mut">${esc(d.run.ref)} · ${esc(d.run.template ?? '')} · started ${esc(dwhen(d.run.created_at))}</p><h2>${esc(verdict[1])}</h2><p>${esc(verdict[2])}${k.proof_at ? ` <span class="small mut">${k.matched_in_oracle != null ? `${fmt(k.matched_in_oracle)} with every value as sent. ` : ''}Read ${esc(dwhen(k.proof_at))}.</span>` : ''}</p>
        <div class="row">${can('work') && k.loads ? `<button class="btn pri" type="button" data-act="c-proof">${ico('shield')}Read back from Oracle now</button>` : ''}<button class="btn" type="button" data-act="c-dl" data-path="/api/configured/${esc(C.run.id)}/report.xlsx?kind=reconciliation">${ico('file')}Reconciliation with proof</button></div></div></div>
      <div class="kpis">${kpis.map(([n, v2, sub, cls]) => `<div class="kpi ${cls}"><span class="small mut">${cls === 'good' ? '✓ ' : ''}${esc(n)}</span><b>${v2}</b><span class="small mut">${esc(sub)}</span></div>`).join('')}</div>
      ${window.DWref?.counts(d.counts) ?? ''}
      ${sc.loaded?.length ? `<div class="panel sec dcard wins"><h3>✓ In Oracle now <span class="chip ok">${fmt(sc.loaded.length)}</span></h3><div class="winlist">${sc.loaded.map(x => `<div class="win" data-tip="${esc(`Oracle ID ${x.oracle_id || '—'}${x.from ? `, from ${x.from}` : ''}${x.matched ? ', every value as sent' : ', a value differs (see the reconciliation)'}`)}" tabindex="0"><span class="wck">${ico('check')}</span><b>${esc(x.key)}</b><span class="small mut">${x.from ? `from ${esc(x.from)}` : ''}</span></div>`).join('')}</div></div>` : ''}
      <div class="dgrid">
        <div class="panel sec dcard"><h3>Every load to Oracle</h3>${d.loads.length ? `<div class="legend"><span><i class="sw ok"></i>✓ Loaded</span><span><i class="sw bad"></i>✗ Refused</span></div><div class="lbars" role="img" aria-label="Records loaded and refused in each load">${bars}</div><p class="small mut">Each bar is one load: green is what Oracle loaded (+ added), red what it refused. Hover a bar for details.</p>
          <details class="small"><summary>As a table</summary><table class="cfgtable"><thead><tr><th>Load</th><th>Sent</th><th>HDL</th><th>Records</th><th>Loaded</th><th>Refused</th><th>Result</th></tr></thead><tbody>${d.loads.map(l => `<tr><td>${l.load}</td><td>${esc(dwhen(l.at))}</td><td>${l.hdl_version ? `v${l.hdl_version}` : ''}</td><td>${fmt(l.total)}</td><td>${fmt(l.loaded)}</td><td>${fmt(l.failed)}</td><td>${esc(l.status)}</td></tr>`).join('')}</tbody></table></details>` : '<p class="mut small">No load yet.</p>'}</div>
        <div class="panel sec dcard"><h3>What Oracle refused most</h3>${d.reasons.length ? hbars(d.reasons.slice(0, 7), x => x.count, x => x.title, 'bad') + `<p class="small mut">Counted across every load. Hover a bar for the count.</p>` : '<p class="mut small">Nothing refused.</p>'}</div>
        <div class="panel sec dcard"><h3>Columns corrected most</h3>${d.columns.length ? hbars(d.columns, x => x.rows, x => x.column) + (k.repeated_changes ? `<p class="small mut">${fmt(k.repeated_changes)} value${k.repeated_changes === 1 ? ' was' : 's were'} chosen more than once; DataWiz no longer offers a value already changed away from.</p>` : '') : '<p class="mut small">No corrections were needed.</p>'}</div>
        <div class="panel sec dcard"><h3>Parts of the record</h3><table class="cfgtable"><thead><tr><th>Part</th><th>Rows</th><th>Valid</th><th>With errors</th></tr></thead><tbody>${d.parts.map(p => `<tr><td>${esc(p.name)}</td><td>${fmt(p.rows)}</td><td>${fmt(p.valid)}</td><td>${p.errors ? `<span class="chip err">${fmt(p.errors)}</span>` : fmt(p.errors)}</td></tr>`).join('')}</tbody></table>
          ${k.oracle_check ? `<p class="small mut">Last check against Oracle: ${fmt(k.oracle_check.values)} values checked, ${fmt(k.oracle_check.problems)} to fix.</p>` : ''}</div>
        <div class="panel sec dcard wide"><h3>How it went</h3><ol class="tline">${d.timeline.map(e => `<li class="${esc(e.kind)}"><span class="tdot">${ico(icoOf[e.kind] || 'spark')}</span><span><b>${esc(e.what)}</b><span class="small mut"> · ${esc(dwhen(e.at))}</span></span></li>`).join('')}</ol></div>
      </div></section>`;
  }
  // One bar that always says what to do next. Checks run from here; approvals and Oracle only point to their own button.
  function nextBar(v, cv, cur) {
    const c = cv.comp, s = cv.steps, errs = v.components.reduce((n, x) => n + (x.steps.validate?.with_errors || 0), 0), w = v.can.work, a = v.can.approve;
    // A client workbook has many parts; the same step is done for all of them at once.
    const waiting = k => v.components.filter(x => x.attached && x.next === k).length, many = isClient(v) && v.components.filter(x => x.attached).length > 1;
    const all = (step, label) => `<button class="btn pri big${step === 'approve' ? ' gate' : ''}" type="button" data-act="c-all" data-step="${step}">${label}${ico('arrow')}</button>`;
    const go = (step, label) => `<button class="btn pri big" type="button" data-act="c-goto" data-step="${step}">${label}${ico('arrow')}</button>`, run = (act, label) => `<button class="btn pri big" type="button" data-act="${act}">${label}${ico('arrow')}</button>`;
    const key = v.run.status === 'cancelled' ? 'stopped' : !['map', 'transform', 'upload', 'results', 'closed'].includes(v.run.stage) ? 'stuck' : many && v.run.stage === 'map' && ['approve_mapping', 'prevalidate', 'transform'].find(waiting) ? `all_${['approve_mapping', 'prevalidate', 'transform'].find(waiting)}` : v.run.stage === 'map' && c.next !== 'ready' ? c.next : v.next;
    const failed = C.run.rec?.summary?.failed_in_oracle;
    const [icon, title, text, btn, cls] = {
      stopped: ['x', 'This migration was stopped', 'Its files and results are kept.', '', 'off'],
      stuck: ['alert', 'This migration can\'t go on', 'It was moved to a step that doesn\'t exist here. Start a new one with the same file; your set-up is kept.', w ? `<a class="btn pri big" href="#/migrate">Start a new one${ico('arrow')}</a>` : '', 'off'],
      upload: ['upload', `Add the file for ${c.name}`, 'This part has no file yet.', '', ''],
      all_approve_mapping: ['check', `Approve the matches of ${waiting('approve_mapping')} parts`, a ? 'This is DataWiz\'s own workbook, so every column is already matched. Open a part below to look first.' : 'Waiting for an approver.', a ? all('approve', 'Approve all') : '', ''],
      all_prevalidate: ['shield', `Check the data in ${waiting('prevalidate')} parts`, 'Every row on every sheet is checked, and the sheets against each other. Nothing is changed.', w ? all('prevalidate', 'Pre-Validate all') : '', ''],
      all_transform: ['spark', 'Apply the approved changes', `${v.components.some(x => x.steps.prevalidate?.errors) ? `${fmt(v.components.reduce((n, x) => n + (x.steps.prevalidate?.errors || 0), 0))} problems found so far; your rules may fix some.` : 'Looking good.'} Then every row is checked again.`, w ? all('transform', 'Transform all') : '', ''],
      mapping: ['link', 'Match the columns', 'DataWiz has suggested a match for each Oracle field. Check them.', w ? go(5, 'Check the matches') : '', ''],
      approve_mapping: ['check', 'Approve the matches', a ? 'Nothing is checked until you approve.' : 'Waiting for an approver.', a ? go(5, 'Review and approve') : '', ''],
      prevalidate: ['shield', 'Check the data', 'Every row is checked. Nothing is changed.', w ? run('c-rpre', 'Pre-Validate') : '', ''],
      transform: ['spark', 'Apply the approved changes', `${s.prevalidate?.errors ? `${fmt(s.prevalidate.errors)} problems found so far; your rules may fix some.` : 'Looking good.'} Then every row is checked again.`, w ? run('c-rtrans', 'Transform') : '', ''],
      components: ['list', 'Finish the other parts', 'Some parts of this record still need checking.', go(0, 'Show the parts'), ''],
      hdl: C.run.oc?.groups?.length ? ['flag', `${fmt(C.run.oc.groups.length)} ${C.run.oc.groups.length === 1 ? 'value is' : 'values are'} not in Oracle`, `${fmt(C.run.oc.summary.rows)} rows would be refused. Pick a value Oracle has for each, in one go.`, `<button class="btn pri big" type="button" data-act="c-goto" data-step="O">Fix them${ico('arrow')}</button>`, ''] : errs ? ['flag', `${fmt(errs)} ${errs === 1 ? 'record needs' : 'records need'} a fix`, 'Press a row number to correct it here, or send the report to the client.', many ? run('c-errs', 'Show the errors') : go(7, 'Show the errors'), ''] : ['file', 'All clean. Build the Oracle file', 'Every record passed its checks.', w ? run('c-rhdl', 'Generate HDL') : '', ''],
      approve_submit: C.run.oc?.groups?.length ? ['flag', `${fmt(C.run.oc.groups.length)} ${C.run.oc.groups.length === 1 ? 'value' : 'values'} in this file Oracle would refuse`, `${C.run.oc.groups.some(g => g.status === 'refused_before') ? 'Oracle already refused some of them in an earlier load. ' : ''}Fix them first (Open for fixes), so this load is not wasted. You can still approve it as it is.`, go('O', 'See them'), 'warn'] : ['file', 'Your Oracle file is ready', 'Download it, or approve sending it to Oracle below.', `<button class="btn pri big" type="button" data-act="c-dl" data-path="/api/runs/${esc(v.run.id)}/hdl.zip">Download .zip${ico('arrow')}</button>`, 'win'],
      load: ['cloud', 'Approved for Oracle', 'Start the load when you are ready.', w ? go(11, 'Go to the load') : '', ''],
      loading: loadSilent(v) ? ['alert', loadSilent(v).title, 'Your file was already sent; don\'t send it again. DataWiz keeps asking Oracle for the result while this page is open.', '', ''] : ['cloud', 'Oracle is loading', `${v.loading?.percent != null ? `${v.loading.percent}% done. ` : ''}You can leave this page; it carries on.`, '', ''],
      done: ['check', failed ? 'Finished, with some records refused' : 'Migration complete: every record is in Oracle', failed ? `Oracle refused ${fmt(failed)}. Fix them below; DataWiz suggests only values Oracle accepts.` : 'Well done. Read them back from Oracle for proof, and share the dashboard.',
        `${failed ? go('R', 'Fix what Oracle refused') : ''}<button class="btn ${failed ? '' : 'pri big'}" type="button" data-act="c-view" data-view="dash">${ico('spark')}See the dashboard</button>`, failed ? '' : 'win'] }[key] || ['spark', 'Keep going', '', '', 'off'];
    return `<section class="nextbar ${cls === 'off' ? '' : cls || 'lit'}" aria-label="Next step"><span class="litbg" aria-hidden="true"></span><span class="sic" aria-hidden="true">${ico(icon)}</span><div><small>${cls ? esc(v.template.name) : `Step ${Math.min(11, cur + 1)} of 11${v.components.length > 1 ? ` · ${esc(c.name)}` : ''}`}</small><h2>${esc(title)}</h2><p>${esc(text)}</p></div>${btn}</section>`;
  }
  function tilesRow(v) {
    const s = v.steps, t = [['Source records', fmt(s.source.rows), ''], ['Mapped fields', s.mapping ? fmt(s.mapping.mappings.filter(m => m.source).length) : '—', ''],
      ['Pre-validation errors', s.prevalidate ? fmt(s.prevalidate.errors) : '—', s.prevalidate?.errors ? 'err' : ''], ['Values transformed', s.transform ? fmt(s.transform.changes) : '—', ''],
      ['Valid records', s.validate ? fmt(s.validate.valid) : '—', 'ok'], ['Records with errors', s.validate ? fmt(s.validate.with_errors) : '—', s.validate?.with_errors ? 'err' : ''], ['Written to HDL', s.hdl ? fmt(s.hdl.written) : '—', '']];
    return `<div class="tiles">${t.filter(x => x[1] !== '—').map(([n, val, k]) => `<div class="tile ${k}"><span class="small mut">${n}</span><b>${val}</b></div>`).join('')}</div>`;
  }
  function mapStep(v) {
    const r = C.run, m = v.steps.mapping, s = v.steps.source, editing = r.mapEdit && (!m || r.editingMap) && v.can.work && v.run.stage === 'map';
    const fields = v.template.fields;
    if (editing) {
      const sug = r.mapEdit.suggestions;
      return `<section class="panel sec cstep"><header class="rh"><h2>Step 5: Review header mapping</h2>${r.mapEdit.reused ? `<span class="chip info">From approved mapping “${esc(r.mapEdit.reused)}”</span>` : ''}</header>
        <p class="small">Only the template's ${fields.length} fields are processed. Columns not mapped are ignored, never validated. Confirm or change each suggestion.</p>
        ${mappingTable(sug, s.headers, false, 'rm')}
        ${r.mapEdit.problems?.length ? `<div class="errbox" role="alert">${r.mapEdit.problems.map(p => `<div>${esc(p)}</div>`).join('')}</div>` : ''}
        <div class="row"><button class="btn pri" data-act="c-rmset">${ico('check')}Use this mapping</button>${m ? '<button class="btn" data-act="c-rmcancel">Cancel</button>' : ''}</div></section>`;
    }
    if (!m) return `<section class="panel sec cstep"><h2>Step 5: Review header mapping</h2>${v.can.work ? '<p>Loading suggestions…</p>' : '<p class="mut">Waiting for a consultant to map the columns.</p>'}</section>`;
    return `<section class="panel sec cstep ${m.approved_by ? 'done' : 'now'}"><header class="rh"><h2>Step 5: Header mapping ${m.approved_by ? '<span class="chip ok">Approved</span>' : '<span class="chip warn">Awaiting approval</span>'}</h2>
        ${v.can.work && v.run.stage === 'map' ? '<button class="btn sm" data-act="c-rmedit">Change mapping</button>' : ''}</header>
      ${fold(`map-${m.approved_by ? 'ok' : 'new'}`, !m.approved_by, `${fmt(m.mappings.filter(x => x.source).length)} of ${fmt(fields.length)} fields matched`, `<div class="scroll"><table class="stack cfgtable"><thead><tr><th>Oracle field</th><th>Legacy field</th><th>Required</th></tr></thead><tbody>${fields.map(f => { const x = m.mappings.find(y => y.field === f.field_name);
        return `<tr><td data-l="Oracle field"><code>${esc(f.field_name)}</code></td><td data-l="Legacy field">${f.input_type === 'fixed' ? `<span class="small mut">Fixed: ${esc(f.fixed_value)}</span>` : x?.source ? esc(x.source) : f.default_value ? `<span class="small mut">Default: ${esc(f.default_value)}</span>` : m.filled_by_rules.includes(f.field_name) ? '<span class="small mut">Filled by an approved rule</span>' : '<span class="small mut">Unmapped</span>'}</td><td data-l="Required">${yn(f.required)}</td></tr>`; }).join('')}</tbody></table></div>
      ${m.spaces_removed ? `<p class="small mut">Spaces at the start or end of ${fmt(m.spaces_removed)} value${m.spaces_removed === 1 ? '' : 's'} are left off in the working copy; the client's file stays as it is.</p>` : ''}
      ${m.unmapped_columns.length ? `<p class="small mut">Ignored source columns: ${m.unmapped_columns.map(esc).join(', ')}</p>` : ''}`, 'plain')}
      ${m.problems.length ? `<div class="errbox">${m.problems.map(p => `<div>${esc(p)}</div>`).join('')}</div>` : ''}
      ${!m.approved_by ? (v.can.approve ? `<div class="row"><div class="field"><label for="crmsave">Save for reuse as (optional)</label><input id="crmsave" placeholder="${esc(v.template.name)} mapping"></div><button class="btn gate" data-act="c-rmapprove" data-digest="${esc(m.digest)}" ${m.problems.length ? 'disabled' : ''}>${ico('check')}Approve mapping</button></div>`
        : '<p class="small mut">An approver approves this mapping before the data is checked.</p>') : `<p class="small mut">Approved by ${esc(m.approved_by_name || actor(m.approved_by))} on ${when(m.approved_at)}.</p>`}</section>`;
  }
  function preStep(v) {
    const s = v.steps, ready = s.mapping?.approved_by;
    if (!ready) return '';
    const p = s.prevalidate;
    return `<section class="panel sec cstep ${p ? 'done' : 'now'}"><header class="rh"><h2>Step 6: Pre-Validate</h2>${v.can.work && v.run.stage === 'map' ? `<button class="btn ${p ? '' : 'pri'}" data-act="c-rpre">${ico('shield')}${p ? 'Run again' : 'Pre-Validate'}</button>` : ''}</header>
      ${p ? `<p>${fmt(p.records)} records checked against the template and ${fmt(p.rules)} active validation rules (before transformations): <b>${fmt(p.errors)}</b> errors, ${fmt(p.warnings)} warnings, ${fmt(p.valid)} records without errors.</p>` : '<p class="mut">Checks the mapped data before any transformation. Nothing is changed.</p>'}
      ${p || s.validate ? issuesPanel(v) : ''}</section>`;
  }
  function issuesPanel(v) {
    const r = C.run, d = r.det, x = r.details || { rows: [], total: 0, groups: [], fields: [] };
    const tabs = [['records', 'Validation results'], ['pre', 'Pre-validation issues'], ['validate', 'Final validation issues'], ['changes', 'Transformation log'], ['missing', 'Missing cross references']].filter(([k]) => k === 'records' || (k === 'pre' ? v.steps.prevalidate : v.steps.transform));
    const isIssue = d.kind === 'pre' || d.kind === 'validate';
    const tabBar = `<div class="issues"><h3>Step 7: Review validation errors</h3><div class="tabs" role="tablist">${tabs.map(([k, l]) => `<button role="tab" aria-selected="${d.kind === k}" class="tab ${d.kind === k ? 'on' : ''}" data-act="c-dkind" data-kind="${k}">${esc(l)}</button>`).join('')}</div>`;
    if (d.kind === 'records') return `${tabBar}${recordsGrid(v)}</div>`;
    return `${tabBar}
      <div class="row wrapr">${isIssue ? `<label class="vh" for="cdsev">Severity</label><select id="cdsev" data-det="severity">${opt('', 'All severities', d.severity)}${opt('error', 'Errors', d.severity)}${opt('warning', 'Warnings', d.severity)}</select>` : ''}
        <label class="vh" for="cdfld">Field</label><select id="cdfld" data-det="field">${opt('', 'All fields', d.field)}${x.fields.map(f => opt(f, f, d.field)).join('')}</select>
        <form class="cfgsearch" data-form="detq" role="search"><label class="vh" for="cdq">Search</label><input id="cdq" type="search" placeholder="Value, record or message" value="${esc(d.search || '')}"><button class="btn sm" type="submit">${ico('search')}Search</button></form>
        <button class="btn sm ghost" data-act="c-dl" data-path="/api/configured/${esc(r.id)}/report.xlsx?kind=${isIssue ? 'validation' : 'transformations'}">${ico('file')}Download report</button></div>
      ${isIssue ? stepHelp(v) : ''}
      ${isIssue && x.groups.length ? `<details class="groups"><summary>Summary by issue (${x.groups.length})</summary><ul class="small">${x.groups.map(g => `<li><b>${fmt(g.count)}</b> × ${esc(g.issue)}</li>`).join('')}</ul></details>` : ''}
      ${x.rows.length ? `<div class="scroll"><table class="stack cfgtable"><thead><tr>${isIssue ? '<th>Row</th><th>Record</th><th>Field</th><th>Value</th><th>Message</th><th>Severity</th><th>Rule</th>' : d.kind === 'changes' ? '<th>Row</th><th>Field</th><th>Rule</th><th>Original value</th><th>New value</th>' : '<th>Row</th><th>Field</th><th>Xlookup</th><th>Legacy value (kept)</th><th>Country</th><th><span class="vh">Action</span></th>'}</tr></thead><tbody>
        ${x.rows.map(i => isIssue ? `<tr><td data-l="Row">${i.row ?? '—'}</td><td data-l="Record">${esc(i.record)}</td><td data-l="Field"><code>${esc(i.field)}</code></td><td data-l="Value">${esc(i.value)}</td><td data-l="Message">${esc(i.message)}</td><td data-l="Severity"><span class="chip ${i.severity === 'error' ? 'err' : 'warn'}">${esc(i.severity)}</span></td><td data-l="Rule" class="small">${esc(i.rule)}</td></tr>`
          : d.kind === 'changes' ? `<tr><td data-l="Row">${i.row}</td><td data-l="Field"><code>${esc(i.field)}</code></td><td data-l="Rule">${esc(i.rule)}</td><td data-l="Original">${esc(i.before) || '<span class="mut">(empty)</span>'}</td><td data-l="New"><b>${esc(i.after)}</b></td></tr>`
          : `<tr><td data-l="Row">${i.row}</td><td data-l="Field"><code>${esc(i.field)}</code></td><td data-l="Xlookup">${esc(i.xlookup)}</td><td data-l="Value">${esc(i.value)}</td><td data-l="Country">${esc(i.country || 'Any')}</td><td>${can('work') ? `<button class="btn sm" data-act="c-xaddfrom" data-xl="${esc(i.xlookup)}" data-val="${esc(i.value)}" data-ct="${esc(i.country || '')}">Add mapping</button>` : ''}</td></tr>`).join('')}</tbody></table></div>${pager(x.total, x.page, x.size, 'c-dpage')}`
        : empty(d.kind === 'changes' ? 'No values were changed' : d.kind === 'missing' ? 'Every value had a mapping' : 'No findings', '')}</div>`;
  }
  // ---- Help on the validation results, from DataWiz's own fixed logic: a summary, and what to do about each cause.
  const helpKey = v => `${curComp(v).id}:${C.run.det.kind}`;
  const help = (label, what, body, done) => act(label, async () => done(await api('POST', `/api/help/${what}`, body)));
  function stepHelp(v) {
    const H = (C.run.stepHelp ||= {})[helpKey(v)] || {}, kind = C.run.det.kind;
    return `${can('work') ? `<div class="row"><button class="btn sm" data-act="c-hsum" data-kind="${kind}">${ico('spark')}Results summary</button><button class="btn sm" data-act="c-herr" data-kind="${kind}">${ico('spark')}Explain errors</button>
        <span class="small mut">DataWiz counts and explains; nothing is changed.</span></div>` : ''}
      ${H.sum ? helpSummary(H.sum) : ''}${H.err ? helpErrors(H.err) : ''}`;
  }
  function helpSummary(x) {
    const f = x.facts, w = x.words;
    return `<section class="panel sec"><header class="rh"><h3>Results summary</h3><button class="btn sm ghost" data-act="c-hclose" data-kind="sum">Close</button></header>
      <div class="facts"><p class="small"><b>From DataWiz</b> (counted by its fixed checks)</p>
      <div class="tiles">${[['Records checked', f.checked, ''], ['Ready', f.ready, 'ok'], ['With errors', f.with_errors, f.with_errors ? 'err' : 'ok'], ['With warnings', f.with_warnings, f.with_warnings ? 'warn' : 'ok'], ...(f.duplicates_left_out ? [['Duplicates left out', f.duplicates_left_out, 'warn']] : [])].map(([l, n, c]) => `<div class="tile ${c}"><b>${fmt(n)}</b><span>${l}</span></div>`).join('')}</div>
      ${f.main_causes.length ? `<p class="small"><b>Main causes:</b> ${f.main_causes.map(c => `<code>${esc(c.field || 'record')}</code> ${esc(c.problem)} (${fmt(c.records)} records)`).join('; ')}</p>` : ''}</div>
      <p><b>${esc(w.headline)}</b></p><p>${esc(w.text)}</p><p>${esc(w.fix_first)}</p></section>`;
  }
  function helpErrors(x) {
    return `<section class="panel sec"><header class="rh"><h3>Help with errors</h3><button class="btn sm ghost" data-act="c-hclose" data-kind="err">Close</button></header>
      ${x.groups.length ? `<div class="scroll"><table class="stack cfgtable"><thead><tr><th>Field</th><th>Problem</th><th class="n">Records</th><th>Example values</th><th>What to do</th></tr></thead><tbody>
        ${x.groups.map(g => `<tr><td data-l="Field"><code>${esc(g.field || '—')}</code>${g.client_column ? `<div class="small mut">column ${esc(g.client_column)}</div>` : ''}</td>
            <td data-l="Problem"><span class="chip ${g.severity === 'error' ? 'err' : 'warn'}">${esc(g.severity)}</span> ${esc(g.check_words)}${g.rule ? `<div class="small mut">${esc(g.rule)}</div>` : ''}</td>
            <td class="n" data-l="Records">${fmt(g.records)}</td><td data-l="Examples" class="small">${g.examples.map(e => `<code>${esc(e)}</code>`).join(' ') || '—'}</td>
            <td data-l="What to do" class="small">${esc(g.builtin)}</td></tr>`).join('')}</tbody></table></div>`
        : empty('No errors or warnings to explain', '')}</section>`;
  }

  function transStep(v) {
    const s = v.steps; if (!s.prevalidate) return '';
    const t = s.transform, val = s.validate;
    return `<section class="panel sec cstep ${val ? 'done' : 'now'}"><header class="rh"><h2>Step 8: Transform</h2>${v.can.work && v.run.stage === 'map' ? `<button class="btn ${t ? '' : 'pri'}" data-act="c-rtrans">${ico('spark')}${t ? 'Transform again' : 'Transform'}</button>` : ''}</header>
      ${t ? `<p>${fmt(t.changes)} values changed in ${fmt(t.changed_records)} records by ${t.rules.length} active approved rule${t.rules.length === 1 ? '' : 's'}${t.applied['Template cross reference'] ? ', the template\'s cross references' : ''}${t.applied['Template default'] ? ' and the template defaults' : ''}. Look at the output under <b>The client\'s file</b>, <b>After transformation</b>, before generating the HDL. ${t.missing_mappings ? `<b>${fmt(t.missing_mappings)}</b> values had no cross-reference mapping and were kept as they are.` : ''}</p>
        <ul class="small">${Object.entries(t.applied).map(([n, c]) => `<li>${esc(n)}: ${fmt(c)} change${c === 1 ? '' : 's'}</li>`).join('')}</ul>
        ${val ? `<p>Final validation: <b>${fmt(val.valid)}</b> valid records, <b>${fmt(val.with_errors)}</b> with errors, ${fmt(val.warnings)} warnings.</p>` : ''}`
        : `<p class="mut">Applies only active rules an approver activated (<a href="#/config/transform">transformation rules</a>), to derived records. The source file is not changed. Then the result is validated again.</p>`}</section>`;
  }
  // ---------------------------------------------------------------- Check against Oracle and load fixes (D-096)
  const rowsText = rows => `row${rows.length === 1 ? '' : 's'} ${rows.slice(0, 12).join(', ')}${rows.length > 12 ? ` and ${fmt(rows.length - 12)} more` : ''}`;
  function fixCards(groups, p, editable) {
    const head = g => g.status ? `<span class="chip ${g.status === 'missing' ? 'err' : 'warn'}">${g.status === 'inactive' ? 'Inactive' : g.status === 'date_mismatch' ? 'Not on these dates' : g.status === 'set_mismatch' ? 'In another set' : g.status === 'not_ready' ? 'Not set up for payroll' : g.status === 'needs_contract' ? 'Needs a contract' : g.status === 'refused_valid' ? 'Refused by Oracle' : g.status === 'refused_before' ? 'Refused in an earlier load' : 'Not in Oracle'}</span>` : `<span class="chip err">${esc(g.title || 'Refused')}</span>`;
    // Reference data sets (D-106): only values in the set the rows name are offered.
    const setNote = g => (g.set ? `<div class="small mut">Only values in the <b>${esc(g.set)}</b> set are offered, ${g.set_from_bu ? `the set positions in ${esc(g.set_from_bu)} use in Oracle` : `the set ${g.count === 1 ? 'this row names' : 'these rows name'}${g.set_column ? ` in ${esc(g.set_column)}` : ''}`}.${(g.options || []).some(o => o.used) ? ' Values marked “used by” are already accepted by Oracle there.' : ''}</div>` : '');
    const triedNote = g => (g.tried_left_out ? `<div class="small mut">${fmt(g.tried_left_out)} value${g.tried_left_out === 1 ? '' : 's'} already changed away from in this migration ${g.tried_left_out === 1 ? 'is' : 'are'} not offered again.</div>` : '');
    // Date-strict matching (D-105): the rows' dates, and how many of Oracle's values were held back for not covering them.
    const dates = g => g.dates ? `<div class="small mut">${g.status === 'date_mismatch' ? '' : `Rows start ${g.dates.from === g.dates.to ? esc(g.dates.from) : `${esc(g.dates.from)} to ${esc(g.dates.to)}`}. `}Only values Oracle holds on ${g.dates.from === g.dates.to ? 'that date' : 'those dates'} are offered${g.date_filtered ? `; ${fmt(g.date_filtered)} other${g.date_filtered === 1 ? '' : 's'} left out (not valid then)` : ''}.</div>` : '';
    const optTitle = o => `${o.label}${o.from ? ` · in Oracle from ${o.from}${o.to ? ` to ${o.to}` : ''}` : ''}`;
    const staged = new Set((C.run?.v?.prereq?.status === 'staged' ? C.run.v.prereq.items : []).map(i => i.id));
    const isStaged = g => staged.has(`${g.kind}:${String(g.value).trim().toUpperCase()}`);
    const loadable = g => (g.status === 'missing' || g.status === 'set_mismatch') && ['location', 'job', 'grade', 'department', 'position', 'business_unit', 'legal_employer', 'set'].includes(g.kind) && g.id && !g.id.startsWith('load:');
    const what = g => esc(g.kind_label ? g.kind_label[0].toUpperCase() + g.kind_label.slice(1) : g.field);
    return `<div class="scroll"><table class="cfgtable fixtable"><thead><tr>${editable ? '<th><span class="vh">Change</span></th>' : ''}<th>Problem</th><th>Value sent</th><th>Where</th>${editable ? '<th>Change to</th><th>Closest in Oracle</th>' : '<th>Suggested</th>'}</tr></thead><tbody>
      ${groups.map((g, i) => `<tr>
        ${editable ? `<td><input type="checkbox" data-fx="${p}${i}" ${g.suggestion && !(loadable(g) && p === 'oc') ? 'checked' : ''} aria-label="Change ${esc(g.value || 'blank')}"></td>` : ''}
        <td>${head(g)} <b>${what(g)}</b>${['date_mismatch', 'set_mismatch', 'refused_before'].includes(g.status) || (['not_ready', 'needs_contract'].includes(g.status) && !String(g.id).startsWith('load:')) ? `<div class="small mut">${esc(g.message || g.explain)}</div>` : ''}${dates(g)}${setNote(g)}${triedNote(g)}${g.explain && (!g.status || (String(g.id).startsWith('load:') && g.status !== 'set_mismatch')) ? `<div class="small mut">${esc(g.explain)}</div>` : ''}${g.how_to_add && g.status === 'missing' && !g.suggestion && !loadable(g) ? `<div class="small mut">${esc(g.how_to_add)}</div>` : ''}${g.lookup_help ? `<div class="small mut">Your instance didn't list these codes. ${can('admin') ? '<a href="#/settings">Set the BI Publisher query runner</a>' : 'Ask an admin to set the BI Publisher query runner'} or import them in <a href="#/config/oracle-values">Set up &gt; Oracle values</a>, then <button class="linkbtn" type="button" data-act="c-lf">look again</button>.</div>` : ''}</td>
        <td><code>${esc(g.value || '(blank)')}</code></td>
        <td class="small">${esc(g.component_name.replace(/^.* - /, ''))} · ${esc(g.column || g.field)} · ${rowsText(g.rows)}</td>
        ${editable ? `<td><input class="fixval" list="dl-${p}${i}" data-fv="${p}${i}" value="${esc(g.suggestion || '')}" placeholder="${g.options?.length ? `Search ${fmt(g.option_count || g.options.length)} values` : 'Type the value'}" aria-label="New value for ${esc(g.value || g.field)}">
          <datalist id="dl-${p}${i}">${(g.options || []).map(o => `<option value="${esc(o.value)}">${esc(optTitle(o))}</option>`).join('')}</datalist></td>
        <td>${(g.options || []).slice(0, 3).map(o => `<button type="button" class="chipbtn${o.value === g.suggestion ? ' on' : ''}" data-act="c-fxpick" data-fk="${p}${i}" data-v="${esc(o.value)}" title="${esc(optTitle(o))}">${esc(o.value)}</button>`).join(' ')}${isStaged(g) && p === 'oc' ? `<div class="prq small"><span class="chip info">Staged to load first</span><a href="#prereq" class="small">See Load first, in this migration</a></div>` : loadable(g) && p === 'oc' ? `<div class="prq small"><span class="mut"><b>(a)</b> tick to map, or <b>(b)</b></span><button class="btn sm ghost" type="button" data-act="c-prq" data-g="${esc(g.id)}">${ico('plus')}${['business_unit', 'legal_employer', 'set'].includes(g.kind) ? 'Create it in Oracle first, then go on' : 'Load it first in this migration'}</button></div>` : g.can_load_first && g.status === 'missing' ? ` <button class="btn sm ghost" type="button" data-act="c-ocnew" data-kind="${esc(g.kind)}" data-v="${esc(g.value)}">${ico('plus')}New: load first</button>` : ''}${!g.options?.length && g.lookup_note && !g.lookup_help ? `<span class="small mut">${esc(g.lookup_note)}</span>` : ''}</td>`
        : `<td>${esc(g.suggestion || '')}</td>`}</tr>`).join('')}</tbody></table></div>
      ${editable ? `<p class="small mut">Suggestions are filled in and ticked (a value that is new to Oracle is left unticked: map it, or load it first); untick any you don't want, or type or search a different value. Each value is changed in every row that has it.</p>` : ''}`;
  }
  // Every quick fix made on screen: nothing changes out of sight. Each line says where, from what, to what, how many rows.
  // Every version of this migration's HDL files and reports, each downloadable again (D-102).
  function versionsPanel(v) {
    const x = C.run.vers; if (!x || (!x.hdl.length && !x.reports.length && !(x.inputs || []).length)) return '';
    const ins = (x.inputs || []).filter(p => p.versions.length), nIn = ins.reduce((n, p) => n + p.versions.length, 0);
    const dl = (f, label, cls = 'btn sm ghost') => f.available ? `<button class="${cls}" data-act="c-dl" data-path="/api/runs/${esc(v.run.id)}/versions/${esc(f.id)}">${ico('file')}${esc(label)}</button>`
      : `<span class="small mut" title="Made before DataWiz kept older files; a later version was written over it">${esc(label)}: not kept</span>`;
    const kinds = [...new Set(x.reports.map(r => r.label))];
    const body = `
      <p class="small mut">Every file of this migration at every stage: each input file (the upload and every corrected copy), each HDL file DataWiz generated, each transformed file, report and audit log as it was each time it changed. The newest is first; <b>Current</b> is the file the approval and the load use.</p>
      <div class="row"><button class="btn sm" data-act="c-dl" data-path="/api/runs/${esc(v.run.id)}/audit.csv">${ico('file')}Audit log as it is now (.csv)</button></div>
      ${(x.loads || []).length ? `<h3>Loads to Oracle</h3><div class="tablewrap"><table class="stack cfgtable"><thead><tr><th>Load</th><th>Sent</th><th>HDL file</th><th>Oracle's result</th><th>Download</th></tr></thead><tbody>
        ${x.loads.map(l => `<tr><td data-l="Load"><b>Load ${l.load}</b></td><td data-l="Sent">${esc(when(l.submitted_at))}</td><td data-l="HDL file">${l.hdl_version ? `v${l.hdl_version}` : ''}</td>
          <td data-l="Oracle's result">${l.finished ? `${fmt(l.loaded)} loaded${l.failed ? `, <span class="err"><b>${fmt(l.failed)} refused</b></span>` : ''} of ${fmt(l.total)}` : `<span class="mut">${esc(l.status)}</span>`}</td>
          <td data-l="Download" class="acts">${l.finished ? `<button class="btn sm${l.failed ? '' : ' ghost'}" data-act="c-dl" data-path="/api/configured/${esc(v.run.id)}/report.xlsx?kind=errors&load=${esc(l.id)}">${ico('file')}Errors from load ${l.load}${l.failed ? '' : ' (none)'}</button>` : ''}</td></tr>`).join('')}</tbody></table></div>
        <p class="small mut">Each load's error report is built from Oracle's own results for that load, so it can be downloaded at any time, even after the records were fixed and loaded again.</p>` : ''}
      ${ins.length ? `<h3>Input files</h3><div class="tablewrap"><table class="stack cfgtable"><thead><tr><th>Part</th><th>Version</th><th>Rows</th><th>Download</th></tr></thead><tbody>
        ${ins.map(p => p.versions.map(f => `<tr><td data-l="Part">${esc(p.part)}</td><td data-l="Version"><b>v${f.version}</b> ${f.current ? '<span class="chip ok">Current</span>' : f.replaced_at ? `<span class="chip">Replaced ${esc(when(f.replaced_at))}</span>` : ''}</td><td data-l="Rows">${f.rows == null ? '' : fmt(f.rows)}</td>
          <td data-l="Download" class="acts">${dl({ ...f, id: encodeURIComponent(f.id) }, f.name)}</td></tr>`).join('')).join('')}</tbody></table></div>` : ''}
      ${x.hdl.length ? `<h3>HDL files (.zip and .dat)</h3><div class="tablewrap"><table class="stack cfgtable"><thead><tr><th>Version</th><th>Generated</th><th>Lines</th><th>Download</th></tr></thead><tbody>
        ${x.hdl.map(h => `<tr><td data-l="Version"><b>v${h.version}</b> ${h.current ? '<span class="chip ok">Current</span>' : `<span class="chip">Replaced ${esc(when(h.replaced_at))}</span>`}</td><td data-l="Generated">${esc(when(h.created_at))}</td><td data-l="Lines">${fmt(h.lines)}</td>
          <td data-l="Download" class="acts">${dl(h.zip, h.zip.name, 'btn sm')}${h.dat.map(d => dl(d, d.name)).join('')}</td></tr>`).join('')}</tbody></table></div>` : ''}
      ${x.reports.length ? `<h3>Reports</h3><div class="tablewrap"><table class="stack cfgtable"><thead><tr><th>Report</th><th>Version</th><th>Made</th><th>By</th><th>Download</th></tr></thead><tbody>
        ${kinds.map(k => x.reports.filter(r => r.label === k).map(r => `<tr><td data-l="Report">${esc(r.label)}</td><td data-l="Version"><b>v${r.version}</b> ${r.latest ? '<span class="chip ok">Latest</span>' : ''}</td><td data-l="Made">${esc(when(r.created_at))}</td><td data-l="By">${esc(r.made_by)}</td><td data-l="Download" class="acts">${dl(r, r.name)}</td></tr>`).join('')).join('')}</tbody></table></div>` : ''}`;
    return fold('versions', false, `All versions: files and reports <span class="small mut">${fmt(nIn)} input version${nIn === 1 ? '' : 's'} · ${fmt(x.hdl.length)} HDL version${x.hdl.length === 1 ? "" : "s"} · ${fmt(x.reports.length)} saved report${x.reports.length === 1 ? "" : "s"}</span>`, body, 'panel sec cstep done');
  }
  function fixLogStep(v) {
    const b = C.run.fl?.batches; if (!b?.length) return '';
    const n = b.reduce((k, x) => k + x.items.length, 0);
    return `<section class="panel sec cstep done" id="fixlog"><header class="rh"><h2>Changes made in DataWiz <span class="chip info">${fmt(n)}</span></h2></header>
      <p class="small mut">Your uploaded file stays as it was; these changes are in DataWiz's working copy, and every check and the HDL use them.</p>
      <div class="scroll"><table class="stack cfgtable"><thead><tr><th>When</th><th>By</th><th>Where</th><th>Was</th><th>Now</th><th>Rows</th></tr></thead><tbody>
      ${b.flatMap(x => x.items.map(i => `<tr><td data-l="When" class="small">${esc(new Date(x.at).toLocaleString())}</td><td data-l="By">${esc(x.by || '')}</td><td data-l="Where">${esc(i.sheet ? `${i.sheet} sheet` : i.part)} · ${esc(i.column || i.field)}</td><td data-l="Was"><s>${esc(i.from ?? '(chosen rows)')}</s></td><td data-l="Now"><b>${esc(i.to)}</b></td><td data-l="Rows">${fmt(i.rows)}</td></tr>`)).join('')}
      </tbody></table></div></section>`;
  }
  function oracleStep(v, oracleOk) {
    const comps = v.components.filter(c => c.attached);
    if (!comps.length || comps.some(c => c.next !== 'ready') || !(v.run.stage === 'map' || (v.run.stage === 'transform' && v.next === 'approve_submit'))) return '';
    const r = C.run, oc = r.oc, w = v.can.work;
    if (!oracleOk) return `<section class="panel sec cstep"><h2>Check against Oracle</h2><div class="infobox">No Oracle instance is connected to this project, so DataWiz can't ask it which business units, legal employers, locations, jobs, grades or departments exist. An admin saves and tests the connection under <a href="#/config/connection">Oracle connection</a>; until then the Oracle values imported in Set up are checked.</div></section>`;
    if (!oc) return `<section class="panel sec cstep now"><header class="rh"><h2>Check against Oracle</h2>${w ? `<button class="btn pri" data-act="c-oc">${ico('shield')}Check against Oracle</button>` : ''}</header><p class="mut">Looks up every business unit, legal employer, location, job, grade, department and set in your files on the Oracle instance (read only).</p></section>`;
    if (oc.error) return `<section class="panel sec cstep now"><header class="rh"><h2>Check against Oracle</h2>${w ? `<button class="btn" data-act="c-oc">${ico('shield')}Try again</button>` : ''}</header><div class="errbox">${esc(oc.error)}</div></section>`;
    const n = oc.groups.length, sug = oc.groups.filter(g => g.suggestion).length;
    return `<section class="panel sec cstep ${n ? 'now' : 'done'}" id="oraclecheck"><header class="rh"><h2>Check against Oracle ${n ? `<span class="chip err">${fmt(n)} to fix</span>` : '<span class="chip ok">All found</span>'}</h2><div class="row">${n ? `<button class="btn sm" data-act="c-dl" data-path="/api/configured/${esc(v.run.id)}/report.xlsx?kind=errors">${ico('file')}Error report for the client</button>` : ''}${w ? `<button class="btn sm" data-act="c-oc">${ico('shield')}Check again</button>` : ''}</div></header>
      <p class="small">${fmt(oc.summary.values_checked)} different values looked up in Oracle (read only)${oc.at ? `, ${when(oc.at)}` : ''}.${n ? ` ${fmt(oc.summary.rows)} rows use a value Oracle doesn't have; Oracle would refuse them. Pick what each should be: DataWiz changes every row that has it, in a new version of the file (your upload stays as it was).` : ' Every one exists in Oracle.'}</p>
      ${oc.unavailable?.length ? `<p class="small mut">Not checked: ${oc.unavailable.map(u => esc(u.label)).join(', ')} (Oracle did not answer for these; your integration user may lack access).</p>` : ''}
      ${(oc.notes || []).map(x => `<div class="${x.ok ? 'infobox' : 'warnbox'}">${esc(x.message)} <span class="small mut">${esc(x.column || x.field)}, ${rowsText(x.rows)}</span></div>`).join('')}
      ${n ? `${fixCards(oc.groups, 'oc', w)}${w ? `<div class="row stick"><button class="btn pri" data-act="c-ocapply">${ico('check')}Apply the ticked changes${sug ? ` (${fmt(sug)} suggested)` : ''}</button><span class="small mut">Or leave these rows out when you generate the HDL below.</span></div>` : ''}` : ''}</section>`;
  }
  // Prerequisites in the same migration (D-105): values staged to load first, their HDL file, and the resume.
  function prereqStep(v) {
    const pq = v.prereq, h = v.steps.hdl, w = v.can.work;
    if (h?.prereq && v.run.stage !== 'map') return `<section class="panel sec cstep now" id="prereq"><header class="rh"><h2>Prerequisites load first <span class="chip info">${fmt(h.prereq.items.length)}</span></h2></header>
      <div class="infobox lrn"><span class="chip info">Step 1 of 2 in this migration</span> This HDL file carries only the values the client's rows need and Oracle doesn't have yet: ${h.prereq.items.map(i => `${esc(i.kind_label)} <b>${esc(i.value)}</b> (from ${esc(i.from)})`).join(', ')}. It needs its own submit approval, then Load to Oracle.
      <p class="small" style="margin:6px 0 0">When Oracle has loaded them, this same migration goes on by itself: it checks against Oracle again, generates its own HDL file and stops at its submit approval.</p>
      ${w && ['results', 'closed'].includes(v.run.stage) ? `<div class="row"><button class="btn pri" data-act="c-prqgo">${ico('spark')}Go on with this migration</button></div>` : ''}</div></section>`;
    if (!pq || v.run.stage !== 'map') return '';
    const items = pq.items || [], hdlItems = items.filter(i => !i.manual), manual = items.filter(i => i.manual), last = pq.last;
    if (!items.length && !last) return '';
    const lastBox = last ? `<div class="infobox ${last.failed ? 'warn' : ''}"><span class="chip ${last.failed ? 'warn' : 'ok'}">Prerequisites ${last.failed ? 'partly loaded' : 'loaded'}</span> ${esc(when(last.at))}: ${fmt(last.loaded)} loaded${last.failed ? `, <b>${fmt(last.failed)} refused</b> by Oracle${last.refused?.length ? ` (${last.refused.slice(0, 3).map(x => `${esc(x.key)}: ${esc(x.message || '')}`).join('; ')})` : ''}. Map the rows that use them to an existing value, or stage them again` : '. This migration went on with its own load'}.</div>` : '';
    return `<section class="panel sec cstep ${items.length ? 'now' : 'done'}" id="prereq"><header class="rh"><h2>Load first, in this migration ${items.length ? `<span class="chip info">${fmt(items.length)} staged</span>` : ''}</h2>
      ${w && hdlItems.length ? `<button class="btn pri" data-act="c-prqhdl">${ico('file')}Generate the prerequisite HDL file</button>` : ''}</header>${lastBox}
      ${items.length ? `<div class="scroll"><table class="stack cfgtable"><thead><tr><th>Value</th><th>How</th><th>In Oracle from</th><th>Rows waiting</th>${w ? '<th></th>' : ''}</tr></thead><tbody>
        ${items.map(i => `<tr><td data-l="Value">${esc(i.kind_label)} <code>${esc(i.value)}</code>${i.issues?.length ? `<div class="small err">${i.issues.map(esc).join('<br>')}</div>` : ''}</td>
          <td data-l="How">${i.manual ? `Create it in Oracle (${esc(i.where)}), then press <b>Check against Oracle</b> again` : `HDL: ${esc(i.object)} (${esc(i.template)})`}</td><td data-l="In Oracle from">${esc(i.record?.EffectiveStartDate || i.from)}</td><td data-l="Rows waiting">${fmt(i.rows)}</td>
          ${w ? `<td><button class="btn sm ghost" data-act="c-prqrm" data-id="${esc(i.id)}">Remove</button></td>` : ''}</tr>`).join('')}</tbody></table></div>
      <p class="small mut">${hdlItems.length ? 'The prerequisite file goes through the usual submit approval and Load to Oracle. Once Oracle has them, this migration goes on by itself to its own file.' : ''}${manual.length ? ' Values created in Oracle by hand are found by the next check against Oracle; the rows then go on in this migration.' : ''}</p>` : ''}</section>`;
  }
  // Oracle Learning (D-103): courses and offerings go in load 1; sections and activities in load 2, after load 1 is in Oracle.
  function learningNote(v) {
    const l = v.learning, h = v.steps.hdl, held = (l.held || []).filter(x => x.records);
    // Redwood self-paced learning (D-104): REST requests, one per item, then two Oracle jobs.
    if (l.rest) return `<div class="infobox lrn"><span class="chip info">Sent by REST</span> Self-paced learning items are not an HDL object: DataWiz sends each item to Oracle's <code>${esc(l.resource)}</code> REST service, one request per item${l.items ? ` (${fmt(l.items)} in this file)` : ''}, then adds its audience. The file holds exactly those requests; an item Oracle already has is not created again.
      <p class="small ${l.loaded ? '' : 'mut'}" style="margin:6px 0 0">${l.loaded ? '<b>Now in Oracle:</b> run' : 'After the load, run'} these in Oracle's <b>Scheduled Processes</b>: <b>Process Learning Catalog Items</b> (makes uploaded content playable) and <b>ESS job to run Bulk ingest to OSCS</b> (program OLC-REST), which shows the new items in the catalog.</p></div>`;
    if (l.load === 2) return `<div class="infobox lrn"><span class="chip info">Learning load 2 of 2</span> This file carries the <b>sections and activities</b>, with their offerings again (Oracle asks for the parent offering in this file). Courses are already in Oracle from load 1.</div>`;
    return `<div class="infobox lrn"><span class="chip info">Learning load 1 of 2</span> Oracle loads Learning in two steps: this file carries the <b>courses and offerings</b>.${held.length ? ` The ${held.map(x => `${fmt(x.records)} ${esc(x.name.replace(/^.* - /, '').toLowerCase())} rows`).join(', ')} wait for load 2.` : ''}
      ${l.can_start_load2 ? `<div class="row"><button class="btn pri" data-act="c-load2">${ico('spark')}Start load 2: sections and activities</button><span class="small mut">Once Oracle has loaded the courses and offerings.</span></div>` : h && ['upload', 'results'].includes(v.run.stage) ? '<span class="small mut"> Load 2 can start when this load is finished.</span>' : ''}</div>`;
  }
  function loadFixStep(v) {
    const r = C.run, failed = r.rec?.summary?.failed_in_oracle, lf = r.lf, w = v.can.work, left = r.rec?.summary?.left_out;
    if (v.run.stage !== 'closed' || (!failed && !left)) return '';
    if (!failed) return `<section class="panel sec cstep" id="loadfix"><header class="rh"><h2>Send the rows left out <span class="chip warn">${fmt(left)} left out</span></h2>${w ? `<button class="btn" data-act="c-lfopen">${ico('spark')}Open for fixes</button>` : ''}</header><p class="mut">Oracle loaded everything it was sent. ${fmt(left)} rows were left out of the file (errors or values Oracle doesn't have): open this migration for fixes, correct them on screen, and send just those, in this same migration.</p></section>`;
    if (!lf) return `<section class="panel sec cstep now" id="loadfix"><header class="rh"><h2>Fix what Oracle refused <span class="chip err">${fmt(failed)} refused</span></h2>${w ? `<button class="btn pri" data-act="c-lf">${ico('spark')}Show the fixes</button>` : ''}</header><p class="mut">DataWiz reads Oracle's reasons, looks up what Oracle has (read only) and proposes a fix for each. You approve them here, and only the refused records go again, in this same migration.</p></section>`;
    if (lf.error) return `<section class="panel sec cstep now" id="loadfix"><h2>Fix what Oracle refused</h2><div class="errbox">${esc(lf.error)}</div></section>`;
    return `<section class="panel sec cstep now" id="loadfix"><header class="rh"><h2>Fix what Oracle refused <span class="chip err">${fmt(lf.failed)} refused</span></h2></header>
      <div class="row"><button class="btn sm" data-act="c-dl" data-path="/api/configured/${esc(v.run.id)}/report.xlsx?kind=errors">${ico('file')}Error report for the client</button><span class="small mut">Excel for the client: each refused row, what Oracle said, how to fix it and the values your instance has.</span></div>
      ${lf.groups.length ? `<p class="small">Choose the right value for each; edit any of them. DataWiz changes only those rows, in a new version of the file, then you generate a new HDL file with only the refused records and send it after approval.</p>${fixCards(lf.groups, 'lf', w)}` : ''}
      ${lf.guidance.length ? `<h3>What a person needs to do</h3>${lf.guidance.map(g => `<div class="fixcard"><div class="fixhead"><span class="chip warn">${esc(g.title)}</span> <span class="small mut">${esc(g.component_name)} · ${rowsText(g.rows)}</span></div><p class="small">${esc(g.explain)}</p>${g.steps?.length ? `<ol class="small">${g.steps.map(x => `<li>${esc(x)}</li>`).join('')}</ol>` : ''}<p class="small mut">Oracle said: ${esc(g.example)}</p></div>`).join('')}` : ''}
      ${lf.unmatched.length ? `<h3>Messages DataWiz doesn't know yet</h3><ul class="small">${lf.unmatched.slice(0, 30).map(u => `<li>${esc(u.component_name)} row ${u.row}: ${esc(u.message)}</li>`).join('')}</ul><p class="small mut">Correct those rows on screen (press a row number in the records grid), then send again.</p>` : ''}
      ${w ? `<div class="row stick">${lf.groups.length ? `<button class="btn pri" data-act="c-lfapply">${ico('check')}Apply the ticked fixes and prepare a new file</button>` : ''}<button class="btn" data-act="c-lfopen">Open for fixes without changes</button></div>` : ''}</section>`;
  }
  function hdlStep(v) {
    const comps = v.components.filter(c => c.attached), pending = comps.filter(c => c.next !== 'ready');
    if (pending.length && !v.steps.hdl) return `<section class="panel sec cstep"><h2>Step 9: Generate HDL</h2><p class="mut">First finish ${pending.map(c => `<b>${esc(c.name)}</b> (${esc((NEXT_WORD[c.next] || [, c.next])[1].toLowerCase())})`).join(', ')}.</p></section>`;
    const h = v.steps.hdl, errs = comps.reduce((n, c) => n + (c.steps.validate?.with_errors || 0), 0), valid = comps.reduce((n, c) => n + (c.steps.validate?.valid || 0), 0);
    const files = h?.files || (h ? [{ name: h.dat_file, lines: h.lines }] : []);
    return `<section class="panel sec cstep ${h ? 'done' : 'now'}"><header class="rh"><h2>Step 9: Generate HDL</h2></header>
      ${h ? `<p>${fmt(h.written)} records written in ${files.map(f => `<b>${esc(f.name)}</b> (${fmt(f.lines)} lines)`).join(', ')}${h.left_out ? `; <b>${fmt(h.left_out)}</b> records left out (errors, or no parent record), listed in the reconciliation` : ''}${h.removed ? `; <b>${fmt(h.removed)}</b> identical duplicate rows written once` : ''}. Zip SHA-256 <code class="small">${esc(h.zip.sha256.slice(0, 16))}…</code></p>
        ${(h.components || []).length > 1 ? `<div class="scroll"><table class="stack cfgtable"><thead><tr><th>Component</th><th>Records</th><th>Written</th><th>Left out</th><th>No parent</th></tr></thead><tbody>${h.components.map(c => `<tr><td data-l="Component"><code>${esc(c.object)}</code></td><td data-l="Records">${fmt(c.records)}</td><td data-l="Written">${fmt(c.written)}</td><td data-l="Left out">${fmt(c.left_out)}</td><td data-l="No parent">${fmt(c.no_parent)}</td></tr>`).join('')}</tbody></table></div>` : ''}` : ''}
      ${v.learning ? learningNote(v) : ''}
      ${v.steps.hdl?.only_refused ? `<p class="small"><span class="chip info">Fix round ${fmt(v.steps.hdl.fix_round)}</span> Only the records not in Oracle yet are in this file.</p>` : !v.steps.hdl && v.fix_round?.learning_load === 2 ? '' : !v.steps.hdl && v.fix_round ? `<p class="small"><span class="chip info">Fix round ${fmt(v.fix_round.round)}</span> The new file carries the records Oracle refused (with all their parts, such as name, email and assignment) and any left out last time; the others are in Oracle already.</p>
        ${v.can.work && v.run.stage === 'map' ? `<div class="row"><button class="btn ghost sm" data-act="c-rhdl" data-all="1">${ico('file')}Generate with every row instead</button><button class="btn ghost sm" data-act="c-cancelround">End the fix round</button></div>` : ''}` : ''}
      ${v.can.work && v.run.stage === 'map' && C.run.oc?.groups?.length ? `<div class="warnbox">${fmt(C.run.oc.summary.rows)} rows use values Oracle doesn't have (see <b>Check against Oracle</b> above). Fix them there, or:</div>
        <div class="row"><button class="btn" data-act="c-rhdl" data-valid="1" data-om="leave_out" data-errs="${errs + C.run.oc.summary.rows}">${ico('file')}Leave those rows out and generate</button><button class="btn ghost" data-act="c-rhdl" data-om="send" ${errs ? `data-valid="1" data-errs="${errs}"` : ''}>Send them anyway</button></div>` : ''}
      ${v.can.work && v.run.stage === 'map' && !C.run.oc?.groups?.length ? (errs ? `<div class="warnbox">${fmt(errs)} records have errors. Press a row number to fix it here, or write only the ${fmt(valid)} valid records; the others are never silently dropped: they are listed as not loaded.</div>
          <button class="btn" data-act="c-rhdl" data-valid="1" data-errs="${errs}">${ico('file')}Generate HDL with valid records only</button>` : `<button class="btn pri" data-act="c-rhdl">${ico('file')}${h ? 'Generate again' : 'Generate HDL'}</button>`) : ''}
      ${hdlViewPanel(v)}
      ${h ? `<h3>Step 10: Download .zip</h3><div class="row"><button class="btn pri" data-act="c-dl" data-path="/api/runs/${esc(v.run.id)}/hdl.zip">${ico('file')}Download .zip</button>
        ${files.map(f => `<button class="btn ghost" data-act="c-dl" data-path="/api/runs/${esc(v.run.id)}/hdl/${encodeURIComponent(f.name)}">${esc(f.name)}</button>`).join('')}</div>` : ''}</section>`;
  }
  // The HDL file exactly as it will be sent: one table per section, the person chooses how many lines; values changed in DataWiz marked.
  function hdlViewPanel(v) {
    const x = C.run.hv; if (!v.steps.hdl || !x) return '';
    if (x.error) return `<div class="errbox">${esc(x.error)}</div>`;
    const secs = x.files.flatMap(f => f.sections.map(s => ({ ...s, file: f.name })));
    return fold('hdlview', true, `The HDL file: what goes to Oracle <span class="small mut">${fmt(x.written)} records · ${secs.length} section${secs.length === 1 ? '' : 's'}${x.learning_load ? ` · Learning load ${x.learning_load} of 2` : x.fix_round ? ` · fix round ${fmt(x.fix_round)}` : ''}</span>`, `
      <div class="row"><label class="small" for="hvlines">Lines to show per section</label><select id="hvlines" data-hvlines>${[10, 20, 50, 100, 500, 1000].map(n => `<option value="${n}" ${(C.hvLines || 20) === n ? 'selected' : ''}>${n}</option>`).join('')}</select>
        <span class="small mut">Generated ${esc(new Date(x.generated_at).toLocaleString())} · SHA-256 <code>${esc(x.zip_sha256.slice(0, 12))}…</code>. This is the exact file the approval and the load use.</span></div>
      ${secs.map(s => { const hit = new Set(s.changed); const used = s.columns.map((c, i) => i).filter(i => s.rows.some(r => r[i + 1]));
        return `<h3 class="small">${esc(s.object)} <span class="mut">${fmt(Math.min(s.rows.length, s.total))} of ${fmt(s.total)} lines · ${esc(s.file)}</span></h3>
        <div class="scroll xl"><table class="cfgtable xlgrid"><thead><tr><th>Line</th>${used.map(i => `<th>${esc(s.columns[i])}</th>`).join('')}</tr></thead><tbody>
        ${s.rows.map((r, k) => `<tr><th scope="row">${esc(r[0])}</th>${used.map(i => `<td${hit.has(`${k}|${i}`) ? ' class="chg" title="Changed in DataWiz"' : ''}>${esc(r[i + 1])}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`; }).join('')}
      <p class="small mut">Empty columns are hidden. Highlighted values were changed in DataWiz (see Changes made). To change something, fix it above and generate again: a new file needs approval again before it is loaded.</p>`);
  }
  /** How a load ended, in words and from Oracle's own counts (D-122). */
  function loadWord(l) {
    const none = !l.loaded && !l.failed;
    if (!l.finished) return { cls: 'info', word: 'Loading', say: 'Oracle is still working on it.' };
    if (l.status === 'stopped') return { cls: 'warn', word: 'Stopped', say: `The load was stopped in Oracle. ${fmt(l.loaded)} of ${fmt(l.total)} records were loaded.` };
    if (none) return l.status === 'completed' ? { cls: 'warn', word: 'Finished', say: 'Oracle finished the file but gave no counts. Read the records back from Oracle to be sure.' } : { cls: 'err', word: 'Failed', say: 'Oracle could not process this file. Nothing was loaded.' };
    if (!l.loaded) return { cls: 'err', word: 'Failed', say: l.failed === 1 ? 'Oracle refused the only record. Nothing was loaded.' : `Oracle refused all ${fmt(l.failed)} records. Nothing was loaded.` };
    if (l.failed || l.loaded < l.total) return { cls: 'warn', word: 'Partly loaded', say: `Oracle loaded ${fmt(l.loaded)} of ${fmt(l.total)} records (${Math.floor((l.loaded / l.total) * 100)}%)${l.failed ? ` and refused ${fmt(l.failed)}` : ''}.` };
    return { cls: 'ok', word: 'Successful', say: l.loaded === 1 ? 'Oracle loaded the only record. None failed.' : `Oracle loaded all ${fmt(l.loaded)} records. None failed.` };
  }
  function loadTable(list) {
    return `<div class="tablewrap"><table class="stack cfgtable"><thead><tr><th>Load</th><th>Sent</th><th>HDL file</th><th>Result</th><th>Records</th><th>Loaded</th><th>Failed</th></tr></thead><tbody>${[...list].reverse().map(l => { const w = loadWord(l);
      return `<tr><td data-l="Load"><b>Load ${l.load}</b></td><td data-l="Sent">${esc(when(l.submitted_at))}</td><td data-l="HDL file">${l.hdl_version ? `v${l.hdl_version}` : ''}</td><td data-l="Result"><span class="chip ${w.cls}">${w.word}</span></td><td data-l="Records">${fmt(l.total)}</td><td data-l="Loaded">${l.finished ? fmt(l.loaded) : '—'}</td><td data-l="Failed">${l.finished ? fmt(l.failed) : '—'}</td></tr>`; }).join('')}</tbody></table></div>`;
  }
  /** The result of the load that just finished: success or failure, how many of each, and Oracle's main reasons. */
  function loadResult(v, l) {
    const w = loadWord(l), rec = C.run.rec, rest = Math.max(0, l.total - l.loaded - l.failed), rows = v.steps.hdl?.written, why = new Map();
    for (const m of rec?.missing ?? []) if (m.status === 'Failed in Oracle' && m.reason) { if (!why.has(m.reason)) why.set(m.reason, new Set()); why.get(m.reason).add(m.key); }
    const reasons = [...why].sort((a, b) => b[1].size - a[1].size), names = s => { const n = [...s]; return `${n.slice(0, 5).join(', ')}${n.length > 5 ? ` and ${fmt(n.length - 5)} more` : ''}`; };
    return `<div class="loadres" role="status"><p><span class="chip ${w.cls}">${w.word}</span> <b>Load ${l.load}:</b> ${esc(w.say)} <span class="small mut">Finished ${esc(when(l.finished_at))}</span></p>
      <div class="tiles">${[['Records sent', l.total, ''], ['Loaded', l.loaded, l.loaded ? 'ok' : ''], ['Failed', l.failed, l.failed ? 'err' : ''], ...(rest ? [['Not processed', rest, 'warn']] : [])].map(([n, x, c]) => `<div class="tile ${c}"><span class="small mut">${n}</span><b>${fmt(x)}</b></div>`).join('')}</div>
      ${rows && l.total && rows !== l.total ? `<p class="small mut">These are Oracle's own counts: one ${esc(l.objects || 'main')} record with all its parts counts once. The file held ${fmt(rows)} rows; Reconciliation below counts those.</p>` : ''}
      ${reasons.length ? `<p class="small"><b>Why ${l.failed === 1 ? 'it' : 'they'} failed</b></p><ul class="small">${reasons.slice(0, 3).map(([m, s]) => `<li><b>${esc(names(s))}</b>: ${esc(m.length > 300 ? `${m.slice(0, 300)}…` : m)}</li>`).join('')}</ul>${reasons.length > 3 ? `<p class="small mut">${fmt(reasons.length - 3)} more reason${reasons.length === 4 ? '' : 's'} in the error report.</p>` : ''}` : ''}
      ${rec?.summary?.unnamed && l.loaded ? `<p class="small mut">Oracle did not say which ${fmt(rec.summary.unnamed)} of the failed records ${rec.summary.unnamed === 1 ? 'it was' : 'they were'}, so Reconciliation may show ${rec.summary.unnamed === 1 ? 'it' : 'them'} as loaded.</p>` : ''}
      ${l.failed && v.can.work ? `<div class="row"><button class="btn sm" data-act="c-dl" data-path="/api/configured/${esc(v.run.id)}/report.xlsx?kind=errors&load=${esc(l.id)}">${ico('file')}Errors from load ${l.load}</button><span class="small mut">The fixes are in the next box.</span></div>` : ''}</div>`;
  }
  /** Oracle can't be asked how the load is going: say so, and what that means for the file already sent (D-122). */
  function loadSilent(v) {
    const e = String(v.loading?.error || ''); if (!e) return null;
    const down = /HTTP 50[234]/.test(e), away = /timed? ?out|ECONN|ENOTFOUND|EAI_AGAIN|fetch failed|network/i.test(e), key = /HTTP 40[13]|credentials|privilege/i.test(e);
    return { title: down ? 'Oracle is not available right now' : away ? 'DataWiz can\'t reach Oracle right now' : 'Oracle did not say how the load is going',
      text: down ? 'The Oracle instance itself is not answering (it may be restarting or under maintenance), so DataWiz can\'t see how your load is going.' : away ? 'Check this computer\'s internet connection or VPN.' : key ? 'The integration user was refused. An admin checks it under Set up, Oracle connection.' : 'DataWiz will ask again.', detail: down ? /HTTP 50[234]/.exec(e)[0] : e };
  }
  function loadingBody(v, last) {
    const q = loadSilent(v), sent = last && !last.finished ? last : null, mins = sent?.submitted_at ? Math.floor((Date.now() - new Date(sent.submitted_at)) / 60000) : null;
    const since = sent ? `<p class="small mut">Load ${sent.load} was sent ${esc(when(sent.submitted_at))}${mins >= 1 ? ` (${fmt(mins)} minute${mins === 1 ? '' : 's'} ago)` : ''}: ${fmt(sent.total)} record${sent.total === 1 ? '' : 's'}.</p>` : '';
    if (q) return `<div class="warnbox" role="status"><b>${esc(q.title)}</b><br>${esc(q.text)} Your file was already sent, so don't send it again. While this page is open, DataWiz asks Oracle again by itself and shows the result here.<br><span class="small mut">Oracle's answer: ${esc(q.detail)}</span></div>${since}`;
    return `<p>${ico('cloud')} Oracle is loading the file… ${v.loading?.percent != null ? `${v.loading.percent}%` : ''} ${esc(v.loading?.status || '')}</p><div class="bar"><span style="width:${Math.max(5, +(v.loading?.percent || 5))}%"></span></div>${since}`;
  }
  function loadStep(v, oracleOk) {
    const h = v.steps.hdl, past = v.loads || [], last = past.at(-1), before = v.run.stage === 'closed' || (last && !last.finished) ? past.slice(0, -1) : past;
    const history = before.length ? `<h3 class="small">${v.run.stage === 'closed' ? 'Earlier loads' : 'Loads so far'}</h3>${loadTable(before)}` : '';
    if (!h) return history ? `<section class="panel sec cstep"><h2>Step 11: Load to Oracle</h2><p class="mut">Generate the new HDL file first. What Oracle said so far:</p>${history}</section>` : '';
    const g = v.submit_gate, approved = g?.decision === 'approved' && g.artifact_sha256 === h.zip.sha256;
    let body;
    if (!oracleOk) body = '<div class="infobox"><b>Load to Oracle is unavailable</b> <span class="chip err">Blocked</span>: no active Oracle connection for this project. An admin adds one under <a href="#/config/connection">Oracle connection configuration</a>; until then download the HDL ZIP and load it in Oracle (HCM Data Loader). DataWiz never reports a load it did not make.</div>';
    else if (v.run.stage === 'transform') body = !approved ? (v.can.approve ? `<p>An approver approves this exact zip before anything is sent to the <b>${esc(String(v.oracle.environment || '').toUpperCase())}</b> instance.</p><button class="btn gate" data-act="c-rsubmit" data-sha="${esc(h.zip.sha256)}">${ico('check')}Approve sending this zip to Oracle</button>`
        : '<p class="mut">Waiting for an approver to approve sending this zip to Oracle.</p>') : v.can.work ? `<p>Approved. ${ico('cloud')} Ready to send to the <b>${esc(String(v.oracle.environment || '').toUpperCase())}</b> instance.</p><button class="btn pri" data-act="c-rload">${ico('send')}Load to Oracle</button>` : '<p>Approved; a consultant starts the load.</p>';
    else if (['upload', 'results'].includes(v.run.stage)) body = loadingBody(v, last);
    else if (v.run.stage === 'closed') body = last ? loadResult(v, last) : '<p class="mut">This load has no result from Oracle.</p>';
    else body = '';
    return `<section class="panel sec cstep ${v.run.stage === 'closed' && last?.finished && loadWord(last).cls === 'ok' ? 'done' : 'now'}"><h2>Step 11: Load to Oracle</h2>${body}${history}</section>`;
  }
  function reconStep(v) {
    const r = C.run.rec; if (!r || !v.steps.hdl) return '';
    const s = r.summary;
    return `<section class="panel sec cstep"><header class="rh"><h2>Reconciliation</h2><div class="row">${['validation', 'transformations', 'reconciliation'].map(k => `<button class="btn sm" data-act="c-dl" data-path="/api/configured/${esc(v.run.id)}/report.xlsx?kind=${k}">${ico('file')}${k[0].toUpperCase() + k.slice(1)} report</button>`).join('')}</div></header>
      <div class="tiles">${[['Source rows', s.source_rows], ['Written to HDL', s.written], ['Left out (errors)', s.left_out], ['Loaded in Oracle', s.load_finished ? s.loaded : '—'], ['Failed in Oracle', s.load_finished ? s.failed_in_oracle : '—']].map(([n, x]) => `<div class="tile"><span class="small mut">${n}</span><b>${x === '—' ? x : fmt(x)}</b></div>`).join('')}</div>
      ${r.missing.length ? `<h3>Missing records (${fmt(r.missing.length)})</h3><div class="scroll"><table class="stack cfgtable"><thead><tr><th>Part</th><th>Source row</th><th>Record</th><th>Status</th><th>Reason</th></tr></thead><tbody>${r.missing.slice(0, 200).map(x => `<tr><td data-l="Part">${esc(x.component)}</td><td data-l="Row">${x.row}</td><td data-l="Record">${esc(x.key)}</td><td data-l="Status"><span class="chip ${/Failed|Left/.test(x.status) ? 'err' : 'mut'}">${esc(x.status)}</span></td><td data-l="Reason" class="small">${esc(x.reason)}</td></tr>`).join('')}</tbody></table></div>${r.missing.length > 200 ? '<p class="small mut">The first 200 are shown; the report lists every record.</p>' : ''}` : '<p class="small">Every source record is accounted for.</p>'}</section>`;
  }

  // ---------------------------------------------------------------- reconciliation and reports
  function reports() {
    const list = C.runs || [];
    const done = list.filter(r => r.stage === 'closed').length, errs = list.reduce((n, r) => n + (r.errors || 0), 0), recs = list.reduce((n, r) => n + (r.records || 0), 0), written = list.reduce((n, r) => n + (r.written || 0), 0);
    return `${head('Results', 'What went in, what was left out and why. Other migrations keep their reports in <a href="#/history">History</a>.', '<a class="btn pri" href="#/recon">Compare with Oracle</a>')}
      <div class="tiles">${[['Migrations', list.length], ['Loaded', done], ['Source records', recs], ['Written to HDL', written], ['Validation errors', errs]].map(([n, x]) => `<div class="tile"><span class="small mut">${n}</span><b>${fmt(x)}</b></div>`).join('')}</div>
      <section class="panel sec"><h2>Reports to download</h2>${runsTable(list, true)}</section>`;
  }

  // ---------------------------------------------------------------- components, data preview, validation results (D-082)
  const curComp = v => v.components.find(c => c.id === C.run.comp) || v.components[0];
  /** The run as seen through the selected component: its template, fields and steps (the HDL is the run's). */
  function compView(v) {
    const c = curComp(v);
    return { ...v, comp: c, template: { ...v.template, id: c.id, name: c.name, object_name: c.object_name, dat_file: c.dat_file, operation: c.operation, fields: c.fields }, steps: { ...c.steps, hdl: v.steps.hdl } };
  }
  const NEXT_WORD = { upload: ['mut', 'No file yet'], mapping: ['warn', 'Map the columns'], approve_mapping: ['warn', 'Mapping awaits approval'], prevalidate: ['info', 'Pre-validate'], transform: ['info', 'Apply transformations'], ready: ['ok', 'Ready for HDL'] };
  const isClient = v => v.components.some(c => c.steps.source?.client);
  function componentsPanel(v) {
    if (isClient(v)) return clientPartsPanel(v);
    const cur = curComp(v), edit = v.can.work && v.run.stage === 'map';
    return `<section class="panel sec"><header class="rh"><h2>${v.components.length > 1 ? 'Parts of this record' : 'File'}</h2>${v.components.length > 1 ? '<span class="small mut">A part is only written when its parent record is.</span>' : ''}</header>
      <div class="compcards">${v.components.map(c => { const [k, w] = NEXT_WORD[c.next] || ['mut', c.next]; const s = c.steps.source, val = c.steps.validate;
        return `<article class="compcard ${c.id === cur.id ? 'on' : ''}" style="--d:${c.depth}"><header><b>${esc(c.name)}</b> <code class="small">${esc(c.object_name)}</code> <span class="chip ${k}">${esc(w)}</span></header>
          <p class="small mut">${esc(c.dat_file)} · ${c.key ? 'child component' : 'main component'}${c.operation === 'DELETE' ? ' · <b>DELETE</b>' : ''}</p>
          ${s ? `<p class="small">${esc(String(s.file).split('/').pop())} · ${fmt(s.rows)} records${(s.version ?? 1) > 1 ? ` · <span class="chip info">version ${s.version}</span>` : ''}${val ? ` · ${fmt(val.valid)} valid, ${fmt(val.with_errors)} with errors` : ''}</p>` : '<p class="small mut">Optional: add this component\'s file to load it with its parent.</p>'}
          <div class="row">${c.attached ? `<button class="btn sm ${c.id === cur.id ? 'pri' : ''}" data-act="c-csel" data-id="${esc(c.id)}">${c.id === cur.id ? 'Selected' : 'Open'}</button>` : ''}
            ${edit ? `<label class="btn sm ghost filebtn">${ico('upload')}${c.attached ? 'Upload corrected file' : 'Add file'}<input type="file" accept=".csv,.xlsx,.xls,.txt" class="vh" data-srcfile="${esc(c.id)}"></label>` : ''}
            ${edit && c.key && c.attached ? `<button class="btn sm ghost danger" data-act="c-cremove" data-id="${esc(c.id)}" data-name="${esc(c.name)}">Remove</button>` : ''}</div></article>`; }).join('')}</div>
      ${cur.steps.source?.history?.length ? `<details class="small"><summary>Earlier files of ${esc(cur.name)} (${cur.steps.source.history.length}), kept unchanged</summary><ul>${cur.steps.source.history.map(h => `<li>Version ${h.version}: ${esc(h.file)} · ${fmt(h.rows)} records · replaced ${when(h.replaced_at)}</li>`).join('')}</ul></details>` : ''}</section>`;
  }
  /** The parts that came from a client's workbook: one line each, and the parts not sent folded away. */
  function clientPartsPanel(v) {
    const cur = curComp(v), edit = v.can.work && v.run.stage === 'map', on = v.components.filter(c => c.attached), off = v.components.filter(c => !c.attached);
    const add = (c, label) => `<label class="btn sm ghost filebtn">${ico('upload')}${label}<input type="file" accept=".csv,.xlsx,.xls,.txt" class="vh" data-srcfile="${esc(c.id)}"></label>`;
    const row = c => { const s = c.steps.source, x = s.client, val = c.steps.validate || c.steps.prevalidate, [k, w] = val?.with_errors ? ['err', `${fmt(val.with_errors)} to fix`] : c.next === 'ready' ? ['ok', 'Ready'] : NEXT_WORD[c.next] || ['mut', c.next];
      return `<tr class="${c.id === cur.id ? 'on' : ''}"><td data-l="Part"><b>${esc(x?.title || c.name)}</b> <code class="small">${esc(c.object_name)}</code></td>
        <td data-l="From" class="small">${x ? (x.made_from ? `made by DataWiz from the ${esc(x.made_from)} sheet` : `the ${esc(x.sheet)} sheet`) : esc(String(s.file).split('/').pop())}${x?.unknown?.length ? `<div class="warnt">Not used: ${x.unknown.map(esc).join(', ')}</div>` : ''}${x?.missing?.length ? `<div class="errt">Required column missing: ${x.missing.map(esc).join(', ')}</div>` : ''}</td>
        <td data-l="Records">${fmt(s.rows)}</td><td data-l="Status"><span class="chip ${k}">${esc(w)}</span></td>
        <td><button class="btn sm ${c.id === cur.id ? 'pri' : ''}" data-act="c-csel" data-id="${esc(c.id)}">${c.id === cur.id ? 'Open now' : 'Open'}</button></td></tr>`; };
    return `<section class="panel sec"><header class="rh"><h2>Parts of this record</h2>${edit ? add(v.components[0], 'Upload corrected workbook') : ''}</header>
      <p class="small">From the client's file <b>${esc(String(v.components[0].steps.source?.client?.file || '').split('/').pop())}</b>. Columns marked “filled by DataWiz” are Oracle's technical fields.</p>
      <div class="scroll"><table class="stack cfgtable parts"><thead><tr><th>Part</th><th>Where it comes from</th><th>Records</th><th>Status</th><th><span class="vh">Open</span></th></tr></thead><tbody>${on.map(row).join('')}</tbody></table></div>
      ${off.length && edit ? `<details class="small"><summary>${off.length} more ${off.length === 1 ? 'part' : 'parts'} the client did not send (optional)</summary><div class="offparts">${off.map(c => `<div class="row"><span>${esc(c.name)}</span>${add(c, 'Add file')}</div>`).join('')}</div></details>` : ''}
      ${cur.steps.source?.history?.length ? `<p class="small mut">Earlier versions of this part: ${cur.steps.source.history.length}, kept unchanged.</p>` : ''}</section>`;
  }
  function previewPanel(v) {
    const p = C.run.preview; if (!p) return '';
    // What will go to Oracle is shown first once it exists (the corrected values included); the person can switch views.
    const mode = C.run.previewMapped == null ? (p.result ? 2 : 0) : +C.run.previewMapped, out = mode === 2 && p.result, shown = !out && mode === 1 && p.mapped, hit = new Set(out ? p.changed : []);
    return fold('preview', true, `Your data: ${esc(v.comp.name)} <span class="small mut">${fmt(Math.min(p.rows.length, p.total))} of ${fmt(p.total)} rows shown · version ${p.version}${C.run.fl?.batches?.length ? ' · includes the changes made in DataWiz' : ''}</span>`, `<div class="row">
        <label class="small" for="pvrows">Rows to show</label><select id="pvrows" data-pvrows>${[10, 20, 50, 100, 500, 1000].map(n => `<option value="${n}" ${(C.pvRows || 20) === n ? 'selected' : ''}>${n}</option>`).join('')}</select>
        ${p.mapped ? `<button class="btn sm ${shown || out ? '' : 'pri'}" data-act="c-pvmode" data-m="0">As sent</button><button class="btn sm ${shown ? 'pri' : ''}" data-act="c-pvmode" data-m="1">As template fields</button>` : ''}${p.result ? `<button class="btn sm ${out ? 'pri' : ''}" data-act="c-pvmode" data-m="2">What goes to Oracle</button>` : ''}
        ${out ? `<button class="btn sm ghost" data-act="c-dl" data-path="/api/configured/${esc(C.run.id)}/output.csv?component=${esc(v.comp.id)}">${ico('file')}Download the output (CSV)</button>` : ''}</div>
      <div class="scroll xl"><table class="cfgtable xlgrid"><thead><tr><th>Row</th>${(out ? p.result_fields : shown ? p.fields : p.columns).map(h => `<th>${esc(h)}</th>`).join('')}</tr></thead><tbody>
        ${(out ? p.result : shown ? p.mapped : p.rows.map((r, i) => [i + 2, ...r])).map(r => `<tr>${r.map((x, i) => i ? `<td${out && hit.has(`${r[0]}|${p.result_fields[i - 1]}`) ? ' class="chg" title="Changed by an approved rule"' : ''}>${esc(x)}</td>` : `<th scope="row">${x}</th>`).join('')}</tr>`).join('')}</tbody></table></div>
      <p class="small mut">${out ? 'The output to review before the HDL is generated. Highlighted values were changed by an approved rule, a cross reference or a default. Rows with errors are shown here too, and left out of the HDL.' : shown ? 'What DataWiz processes: only the template\'s mapped fields.' : v.steps.source.client ? 'The sheet as the client filled it in, then the columns DataWiz filled. The workbook itself is never changed.' : 'The file exactly as uploaded. It is never changed.'}</p>`);
  }
  const REC_STATUS = { Error: 'err', Review: 'warn', Removed: 'mut', Valid: 'ok', 'Not checked': 'mut' };
  function recordsGrid(v) {
    const r = C.run, d = r.rd, x = r.records; if (!x) return '';
    const cols = x.columns.filter(h => !/ \(filled by DataWiz\)$/.test(h)), lines = x.rows.flatMap(rec => (rec.issues.length ? rec.issues : [null]).map((i, k) => ({ rec, i, first: k === 0, span: Math.max(1, rec.issues.length) })));
    const q = new URLSearchParams({ component: v.comp.id, ...(d.status ? { status: d.status } : {}), ...(d.type ? { type: d.type } : {}), ...(d.field ? { field: d.field } : {}), ...(d.search ? { search: d.search } : {}) });
    return `<div class="issues"><h3>Validation results: ${esc(x.component)} <span class="small mut">(${x.stage === 'validate' ? 'after transformations' : x.stage === 'prevalidate' ? 'pre-validation, before transformations' : 'not checked yet'})</span></h3>
      <div class="tiles mini">${Object.entries(x.counts).filter(([, n]) => n).map(([s, n]) => `<button class="tile ${REC_STATUS[s]} ${d.status === s ? 'on' : ''}" data-act="c-rdstat" data-s="${esc(s)}"><span class="small mut">${esc(s)}</span><b>${fmt(n)}</b></button>`).join('')}</div>
      <div class="row wrapr"><label class="vh" for="crdst">Validation status</label><select id="crdst" data-rd="status">${opt('', 'All statuses', d.status)}${['Error', 'Review', 'Removed', 'Valid'].map(s => opt(s, s, d.status)).join('')}</select>
        <label class="vh" for="crdty">Error type</label><select id="crdty" data-rd="type">${opt('', 'All error types', d.type)}${x.types.map(t => opt(t, CHECK_LABEL[t] || t, d.type)).join('')}</select>
        <label class="vh" for="crdfl">Field</label><select id="crdfl" data-rd="field">${opt('', 'All fields', d.field)}${(x.fields || []).map(f => opt(f, f, d.field)).join('')}</select>
        <form class="cfgsearch" data-form="rdq" role="search"><label class="vh" for="crdq">Search by record key or person number</label><input id="crdq" type="search" placeholder="Person number, record key or row" value="${esc(d.search || '')}"><button class="btn sm" type="submit">${ico('search')}Search</button></form>
        <button class="btn sm ghost" data-act="c-dl" data-path="/api/configured/${esc(r.id)}/records.csv?${q}">${ico('file')}CSV</button>
        <button class="btn sm ghost" data-act="c-dl" data-path="/api/configured/${esc(r.id)}/report.xlsx?kind=validation">${ico('file')}XLSX (all components)</button>
        <button class="btn sm" data-act="c-dl" data-path="/api/configured/${esc(r.id)}/report.xlsx?kind=errors">${ico('file')}Error report for the client</button></div>
      ${x.global?.length ? `<div class="warnbox">${x.global.map(g => `<div>${esc(g.message)}</div>`).join('')}</div>` : ''}
      ${lines.length ? `<div class="scroll xl"><table class="cfgtable xlgrid"><thead><tr><th>Source row</th><th>Record</th>${cols.map(h => `<th class="orig">${esc(h)}</th>`).join('')}<th>Validation status</th><th>Error type</th><th>Error message</th><th>Suggested resolution</th><th>Applicable rule</th></tr></thead><tbody>
        ${lines.map(({ rec, i, first, span }) => `<tr class="${i ? (i.severity === 'error' ? 'e' : 'w') : ''}">${first ? `<th scope="row" rowspan="${span}"><button class="linkbtn" data-act="c-recopen" data-row="${rec.row}" aria-label="Details of row ${rec.row}">${rec.row}</button></th><td rowspan="${span}">${esc(rec.key)}</td>${cols.map(h => `<td rowspan="${span}" class="orig${String(rec.values[h] ?? '').length > 40 ? ' long' : ''}">${esc(rec.values[h])}</td>`).join('')}<td rowspan="${span}"><span class="chip ${REC_STATUS[rec.status]}">${esc(rec.status)}</span></td>` : ''}
          <td>${i ? esc(CHECK_LABEL[i.type] || i.type) : ''}</td><td>${i ? `${i.field && !String(i.message).startsWith(i.field) ? `<code class="small">${esc(i.field)}</code> ` : ''}${esc(i.message)}` : ''}</td><td class="small">${i ? esc(i.resolution) : ''}</td><td class="small">${i ? esc(i.rule) : ''}</td></tr>`).join('')}</tbody></table></div>${pager(x.total, x.page, x.size, 'c-rdpage')}`
        : empty('No records match these filters')}
      <p class="small mut">Original values are shown as sent. To correct a record, press its row number to edit the values here, or fix the client file and use <b>${isClient(C.run.v) ? 'Upload corrected workbook' : 'Upload corrected file'}</b> above. Either way the original file stays unchanged.</p></div>`;
  }
  function recordModal(rec, comp) {
    const run = C.run.v, edit = can('work') && run.run.status !== 'cancelled' && !['upload', 'results', 'closed'].includes(run.run.stage), bad = new Set(rec.issues.map(i => i.field));
    const version = curComp(run).steps.source?.version ?? 1, cl = curComp(run).steps.source?.client, MADE = / \(filled by DataWiz\)$/, all = Object.entries(rec.values), mine = all.filter(([k]) => !MADE.test(k)), made = all.filter(([k]) => MADE.test(k));
    modal(`<h2 id="mt">Row ${rec.row}: ${esc(rec.key)}</h2><p><span class="chip ${REC_STATUS[rec.status]}">${esc(rec.status)}</span> ${esc(comp)}</p>
      ${cl?.made_from ? `<p class="warnbox">DataWiz makes this part from the <b>${esc(cl.made_from)}</b> sheet. Correct the value there and this follows.</p>` : ''}${edit && !cl?.made_from ? `<h3>Values</h3><p class="small mut">Correct what is wrong and save. Your file stays as it is: a new version is made and checked again.</p>
      ${mine.map(([k, x], n) => `<div class="field"><label for="crv${n}">${esc(k)}</label><input id="crv${n}" data-col="${esc(k)}" value="${esc(x)}"></div>`).join('')}${made.length ? `<details class="small"><summary>${made.length} technical fields filled by DataWiz</summary><dl class="kv">${made.map(([k, x]) => `<dt>${esc(k.replace(MADE, ''))}</dt><dd>${esc(x) || '<span class="mut">(empty)</span>'}</dd>`).join('')}</dl></details>` : ''}`
        : `<h3>Original values (as sent)</h3><dl class="kv">${Object.entries(rec.values).map(([k, x]) => `<dt>${esc(k)}</dt><dd>${esc(x) || '<span class="mut">(empty)</span>'}</dd>`).join('')}</dl>`}
      ${rec.issues.length ? `<h3>Findings (${rec.issues.length})</h3><ul>${rec.issues.map(i => `<li><span class="chip ${i.severity === 'error' ? 'err' : 'warn'}">${esc(i.severity)}</span> <b>${esc(CHECK_LABEL[i.type] || i.type)}</b> on <code>${esc(i.field)}</code>${i.value ? ` (value “${esc(i.value)}”)` : ''}: ${esc(i.message)}<div class="small">Suggested resolution: ${esc(i.resolution)}</div><div class="small mut">Rule: ${esc(i.rule)}</div></li>`).join('')}</ul>` : '<p>No findings.</p>'}
      <div class="row">${edit ? `<button class="btn pri" data-act="c-recsave" data-row="${rec.row}" data-version="${version}">Save and check again</button>` : ''}<button class="btn" data-act="c-no">Close</button></div>`);
  }
  async function loadRecords() {
    const r = C.run, d = r.rd, c = curComp(r.v);
    if (!c.steps.mapping?.approved_by) { r.records = null; return; }
    const q = new URLSearchParams({ kind: 'records', component: c.id, page: d.page, size: d.size, ...(d.status ? { status: d.status } : {}), ...(d.type ? { type: d.type } : {}), ...(d.field ? { field: d.field } : {}), ...(d.search ? { search: d.search } : {}) });
    r.records = await api('GET', `/api/configured/${r.id}/details?${q}`);
  }
  async function loadVersions() { const r = C.run; if (r) r.vers = can('work') ? await api('GET', `/api/runs/${r.id}/versions`).catch(() => null) : null; }
  async function loadHdlView() { const r = C.run; r.hv = r.v?.steps.hdl ? await api('GET', `/api/configured/${r.id}/hdl-view?lines=${C.hvLines || 20}`).catch(e => ({ error: e.message })) : null; }
  async function loadPreview() { const r = C.run, c = curComp(r.v); r.preview = c.attached ? await api('GET', `/api/configured/${r.id}/preview?component=${c.id}&rows=${C.pvRows || 20}`).catch(() => null) : null; }
  /** Uploads a file under a new folder (never over an existing file) and returns its project path. */
  async function uploadNew(f, prefix) {
    const d = new Date(), folder = `${prefix}-${d.toISOString().slice(0, 19).replace(/[-:T]/g, '').replace(/^(\d{8})(\d{6})$/, '$1-$2')}`;
    const name = f.name.replace(/[\\/:*?"<>|]/g, '_');
    const up = await fetch(`/api/files?folder=${encodeURIComponent(folder)}&name=${encodeURIComponent(name)}`, { method: 'POST', headers: { authorization: `Bearer ${S.token}` }, body: f });
    if (!up.ok) throw new Error((await up.json().catch(() => ({}))).error || `upload failed (${up.status})`);
    return `${folder}/${name}`;
  }

  // ---------------------------------------------------------------- reconciliation against Oracle's results (D-082)
  function reconPage() {
    const R = C.recon, h = R.history || [], cur = R.view, need = R.need;
    return `${head('Reconciliation', 'Compares the source file with the records Oracle holds after a load (an Oracle results file: BI Publisher report or HCM extract, CSV or Excel), by the template\'s key fields, not by row position. Records found in both are compared field by field. This is post-load reconciliation; source data checks are under Validation results in each migration.')}
      ${can('work') ? `<section class="panel sec"><h2>Run a reconciliation</h2><div class="grid4">
        <div class="field"><label for="crtpl">Template (business keys) *</label><select id="crtpl" data-rc="template_id">${tplOptions(R.template_id)}</select></div>
        <div class="field"><label for="crsrc">Source file (.csv or Excel) *</label><input id="crsrc" type="file" accept=".csv,.xlsx,.xls,.txt"></div>
        <div class="field"><label for="crtgt">Oracle results file (.xlsx, .xls or .csv) *</label><input id="crtgt" type="file" accept=".csv,.xlsx,.xls,.txt"></div>
        <div class="field"><label for="crname">Name</label><input id="crname" data-rc="name" value="${esc(R.name || '')}" placeholder="For example Grades wave 1 after load"></div></div>
        ${R.template_id ? (() => { const t = (C.templates || []).find(x => x.id === R.template_id); return t ? `<p class="small mut">Records are matched on the key fields of ${esc(t.name)}, with the source keys as DataWiz sends them to Oracle (after defaults and the active transformation rules). Column names are matched to the fields (and the approved header mapping); you choose them when they differ.</p>` : ''; })() : ''}
        ${need ? `<div class="warnbox"><p><b>Choose the key columns.</b> DataWiz could not tell for certain which columns hold ${need.keys.map(esc).join(', ')}. Anything already filled in is its suggestion; check it.</p><div class="grid4">${need.keys.map(k => `
          <div class="field"><label for="crs_${esc(k)}">${esc(k)} in the source file</label><select id="crs_${esc(k)}" data-rck="s:${esc(k)}">${opt('', 'Choose…', need.source_keys[k])}${need.source_columns.map(c => opt(c, c, need.source_keys[k])).join('')}</select></div>
          <div class="field"><label for="crt_${esc(k)}">${esc(k)} in the Oracle file</label><select id="crt_${esc(k)}" data-rck="t:${esc(k)}">${opt('', 'Choose…', need.target_keys[k])}${need.target_columns.map(c => opt(c, c, need.target_keys[k])).join('')}</select></div>`).join('')}</div></div>` : ''}
        <button class="btn pri" data-act="c-recrun" ${R.template_id ? '' : 'disabled'}>${ico('check')}${need ? 'Reconcile with these columns' : 'Reconcile'}</button></section>` : ''}
      ${cur ? reconResult(cur) : ''}
      <section class="panel sec"><h2>Reconciliation history</h2>${h.length ? `<div class="scroll"><table class="stack cfgtable"><thead><tr><th>Name</th><th>Template</th><th>Source</th><th>Oracle file</th><th>Matched</th><th>Missing</th><th>Success</th><th>When</th></tr></thead><tbody>
        ${h.map(x => `<tr><td data-l="Name"><button class="linkbtn" data-act="c-recopenh" data-id="${esc(x.id)}">${esc(x.name)}</button></td><td data-l="Template">${esc(x.template_name)}</td><td data-l="Source" class="small">${esc(String(x.source_file).split('/').pop())}</td><td data-l="Oracle" class="small">${esc(String(x.target_file).split('/').pop())}</td>
          <td data-l="Matched">${fmt(x.summary.matched)} / ${fmt(x.summary.source_records)}</td><td data-l="Missing">${x.summary.missing ? `<span class="chip err">${fmt(x.summary.missing)}</span>` : '<span class="chip ok">0</span>'}</td><td data-l="Success">${x.summary.success_percent}%</td><td data-l="When" class="small">${when(x.created_at)}</td></tr>`).join('')}</tbody></table></div>`
        : empty('No reconciliations yet')}</section>`;
  }
  function reconResult(x) {
    const s = x.summary, f = C.recon.f;
    return `<section class="panel sec"><header class="rh"><h2>${esc(x.name)} <span class="small mut">${esc(x.template)} · keys ${x.keys.fields.map(esc).join(', ')}</span></h2>
        <div class="row"><button class="btn sm" data-act="c-dl" data-path="/api/reconciliations/${esc(x.id)}/download">${ico('file')}Results (XLSX)</button><button class="btn sm" data-act="c-dl" data-path="/api/reconciliations/${esc(x.id)}/download?kind=missing">${ico('file')}Missing records (CSV)</button>${can('work') ? `<button class="btn sm" data-act="c-hrec" data-id="${esc(x.id)}">${ico('spark')}Explain the differences</button>` : ''}</div></header>
      <div class="tiles">${[['Total lines (source)', fmt(s.source_records), ''], ['Total lines (Oracle)', fmt(s.target_records), ''], ['Matched records', fmt(s.matched), 'ok'], ['Missing lines', fmt(s.missing), s.missing ? 'err' : 'ok'], ...(s.values_differ === undefined ? [] : [['Different values', fmt(s.values_differ), s.values_differ ? 'warn' : 'ok']]), ['Extra in Oracle', fmt(s.extra_in_target), ''], ['Success %', `${s.success_percent}%`, s.success_percent === 100 ? 'ok' : 'warn']].map(([n, v, k]) => `<div class="tile ${k}"><span class="small mut">${n}</span><b>${v}</b></div>`).join('')}</div>
      ${s.keys_transformed ? `<p class="small mut">${fmt(s.keys_transformed)} source keys were changed by the approved rules before comparing; the value in the client's file is shown next to them.</p>` : ''}
      ${s.duplicates_in_source || s.no_key ? `<p class="small">${s.duplicates_in_source ? `${fmt(s.duplicates_in_source)} duplicate keys in the source. ` : ''}${s.no_key ? `${fmt(s.no_key)} source rows have no key value.` : ''}</p>` : ''}
      ${C.recon.help?.[x.id] ? helpRecon(C.recon.help[x.id]) : ''}
      ${x.findings?.length ? `<h3>What differs, and the likely reason</h3><div class="scroll"><table class="stack cfgtable"><thead><tr><th>Field</th><th>Records</th><th>Likely reason</th></tr></thead><tbody>${x.findings.map(d => `<tr><td data-l="Field"><code>${esc(d.field)}</code></td><td data-l="Records">${fmt(d.count)}</td><td data-l="Reason">${esc(d.why)}</td></tr>`).join('')}</tbody></table></div>` : s.fields_compared?.length && s.matched ? `<p class="small"><span class="chip ok">Same values</span> in ${s.fields_compared.map(esc).join(', ')} for every matched record.</p>` : s.fields_compared && !s.fields_compared.length ? '<p class="small mut">The Oracle file holds only the key columns, so no other fields were compared.</p>' : ''}
      <div class="row wrapr"><label class="vh" for="crfs">Status</label><select id="crfs" data-rcf="status">${['Missing in Oracle', 'Matched, values differ', '', 'Matched', 'Matched (duplicate in source)', 'Extra in Oracle', 'No key'].map(o => opt(o, o || 'All source records', f.status)).join('')}</select>
        <form class="cfgsearch" data-form="rcq" role="search"><label class="vh" for="crfq">Search</label><input id="crfq" type="search" placeholder="Key or row" value="${esc(f.search || '')}"><button class="btn sm" type="submit">${ico('search')}Search</button></form></div>
      ${x.rows.length ? `<div class="scroll"><table class="stack cfgtable"><thead><tr><th>${f.status === 'Extra in Oracle' ? 'Oracle file row' : 'Source row'}</th><th>Record (${x.keys.fields.map(esc).join(' / ')})</th><th>Status</th><th>${f.status === 'Missing in Oracle' ? 'Source line' : 'Details'}</th></tr></thead><tbody>
        ${x.rows.map(r => `<tr><td data-l="Row">${r.row}</td><td data-l="Record">${esc(r.key)}</td><td data-l="Status"><span class="chip ${/Missing|No key/.test(r.status) ? 'err' : /Extra|differ/.test(r.status) ? 'warn' : 'ok'}">${esc(r.status)}</span></td><td data-l="Details" class="small">${r.line ? `<code>${esc(r.line)}</code>` : (r.differences || []).map(d => `<div><code>${esc(d.field)}</code> sent “${esc(d.sent)}”, Oracle has “${esc(d.oracle)}”</div>`).join('') || '—'}</td></tr>`).join('')}</tbody></table></div>${pager(x.total, x.page, x.size, 'c-recpage')}`
        : empty(f.status === 'Missing in Oracle' ? 'No missing records: every source record is in Oracle\'s results' : 'Nothing matches')}</section>`;
  }
  function helpRecon(e) {
    const c = e.facts.counts;
    return `<section class="panel sec"><header class="rh"><h3>Why records are missing or different</h3><button class="btn sm ghost" data-act="c-hrecx">Close</button></header>
      <div class="grid2"><div class="facts"><h4>Facts (from DataWiz)</h4><ul class="small">
        <li>${fmt(c.source_records)} records in the source, ${fmt(c.oracle_records)} in Oracle's file; ${fmt(c.matched)} matched.</li>
        <li>${fmt(c.missing_in_oracle)} missing in Oracle; ${fmt(c.values_differ)} with different values; ${fmt(c.extra_in_oracle)} only in Oracle.</li>
        ${c.no_key || c.duplicates_in_source ? `<li>${fmt(c.no_key)} source rows without a key; ${fmt(c.duplicates_in_source)} duplicate keys in the source.</li>` : ''}
        ${(e.facts.differences || []).map(d => `<li><code>${esc(d.field)}</code>: ${fmt(d.records)} records. ${esc(d.datawiz_reading)}</li>`).join('')}</ul></div>
      <div><h4>What to check next</h4><ol class="small">${e.next_checks.map(t => `<li>${esc(t)}</li>`).join('')}</ol></div></div></section>`;
  }
  async function loadRecon(id) {
    const R = C.recon, f = R.f, q = new URLSearchParams({ page: f.page, size: 50, ...(f.status ? { status: f.status } : {}), ...(f.search ? { search: f.search } : {}) });
    R.view = await api('GET', `/api/reconciliations/${id || R.view.id}?${q}`);
  }

  // ---------------------------------------------------------------- reusable configuration (D-082)
  function reusePanel() {
    if (!can('work')) return '';
    const others = (C.projects || []).filter(p => !p.current), R = C.reuse || {};
    return `<details class="panel sec fold reuse" data-fold="reuse" ${C.folds?.reuse || C.reuse ? 'open' : ''}><summary>Copy this set-up to another project</summary><p class="small mut">Export this project's templates (with their parent-child structure), validation and transformation rules, cross references, approved header mappings and approved Oracle values as one file, or copy them into another project. Oracle connections, passwords and client records are never included. Imported transformation rules arrive inactive, header mappings unapproved and Oracle values as drafts: review and approve them in the target project.</p>
      <div class="grid2"><div><h3>Export</h3><button class="btn" data-act="c-cfgexport">${ico('file')}Export configuration (JSON)</button></div>
        <div><h3>Import</h3><div class="field"><label for="cimpf">DataWiz configuration file (.json)</label><input id="cimpf" type="file" accept=".json,application/json"></div>
          <div class="field"><label for="cimpm">Templates with the same name</label><select id="cimpm">${opt('skip', 'Keep the existing ones (skip)')}${opt('rename', 'Import as a copy (renamed)')}</select></div>
          <button class="btn" data-act="c-cfgimport">${ico('upload')}Import</button></div>
        <div><h3>Clone into another project</h3>${others.length ? `<div class="field"><label for="cclp">Target project</label><select id="cclp">${others.map(p => opt(p.id, p.name)).join('')}</select></div><button class="btn" data-act="c-cfgclone">${ico('link')}Copy configuration</button>` : '<p class="small mut">No other projects. <a href="#/projects">Manage projects</a></p>'}</div></div>
      ${R.report ? `<div class="result">${R.report}</div>` : ''}</details>`;
  }
  const importReport = r => `<b>${r.templates_added.length}</b> templates added${r.templates_added.length ? ` (${r.templates_added.map(esc).join(', ')})` : ''}${r.templates_skipped.length ? `, ${r.templates_skipped.length} skipped (already there)` : ''};
    ${fmt(r.validation_rules)} validation rules, ${fmt(r.transform_rules)} transformation rules (inactive until approved), ${fmt(r.xrefs)} cross references, ${fmt(r.header_maps)} header mappings (to approve), ${fmt(r.oracle_values)} Oracle values (drafts).
    ${(r.problems || []).length ? `<ul class="small">${r.problems.map(p => `<li>${esc(p)}</li>`).join('')}</ul>` : ''}${(r.review || []).length ? `<p class="small"><b>Review:</b></p><ul class="small">${r.review.map(p => `<li>${esc(typeof p === 'string' ? p : p.note || JSON.stringify(p))}</li>`).join('')}</ul>` : ''}`;

  // ---------------------------------------------------------------- events
  function readTemplateForm() {
    const t = C.tpl.edit;
    for (const n of document.querySelectorAll('[data-ct]')) t[n.dataset.ct] = n.value;
    return t;
  }
  function click(a, b) {
    if (a.startsWith('x-')) return window.DWref?.click(a, b) ?? false;
    if (!a.startsWith('c-')) return false;
    const id = b.dataset.id, kind = b.dataset.kind;
    switch (a) {
      case 'c-yes': { const f = C.confirm; C.confirm = null; closeModal(); if (f) f(); return true; }
      case 'c-no': C.confirm = null; closeModal(); return true;
      case 'c-dl': act('Download', async () => { await download(b.dataset.path, 'download'); if (C.run && !/\/versions\//.test(b.dataset.path) || /audit\.csv$/.test(b.dataset.path)) { await loadVersions(); render(); } }); return true;
      case 'c-client': {
        const all = C.templates || [], i = all.findIndex(t => t.id === id), o = b.dataset.name && C.lib.objects.find(x => x.name === b.dataset.name);
        if (o) clientBox({ lib: o.name, name: o.label, parts: o.components.length - 1, object: o.name }); else if (i >= 0) clientBox({ id, name: all[i].name, parts: under(all, i), object: all[i].object_name });
        return true;
      }
      case 'c-guide': act('Open the guide', async () => guideBox(await api('GET', b.dataset.path))); return true;
      case 'c-clientdl': { const q = `&names=${$('cfnames').value}${$('cfevery')?.checked ? '&every=1' : ''}${$('cfop') ? `&operation=${$('cfop').value}` : ''}`; act('Download', async () => { await download(b.dataset.path + q, 'client file'); closeModal(); }); return true; }
      // templates
      case 'c-libview': act('Open', async () => { libraryView(await api('GET', `/api/config/library?object=${encodeURIComponent(b.dataset.name)}`)); }); return true;
      case 'c-liball': { const s = libShown(), l = C.lib, on = s.every(o => l.sel.has(o.name)); for (const o of s) l.sel[on ? 'delete' : 'add'](o.name); render(); return true; }
      case 'c-learning': act('Add the Learning templates', async () => {
        const r = await api('POST', '/api/config/learning-templates');
        C.lib.result = `Learning templates: <b>${fmt(r.created.length)}</b> added${r.kept.length ? `, <b>${fmt(r.kept.length)}</b> already there and kept` : ''}. Find them under <b>Learning courses</b> and <b>Learning records</b>; download the client file from each.`;
        await loadTemplates(); toast(`${r.created.length} Learning templates added`, 'ok');
      }); return true;
      case 'c-load2': confirmBox('Start load 2: sections and activities?', 'Oracle has loaded the courses and offerings. DataWiz now builds the second file: the sections and activities, with their offerings again as Oracle asks. It goes through the same approval before Load to Oracle.',
        () => act('Start load 2', async () => { const x = await api('POST', `/api/configured/${C.run.id}/learning-load2`); C.run.oc = null; await loadRun(C.run.id); toast(`Load 2 started for ${x.offerings} offerings`, 'ok'); }), 'Start load 2'); return true;
      case 'c-libadd': act('Add templates', async () => {
        const l = C.lib, r = await api('POST', '/api/config/library', { objects: [...l.sel], all_fields: l.all });
        l.sel.clear(); l.result = `<b>${fmt(r.created.length)}</b> added, <b>${fmt(r.updated.length)}</b> updated, <b>${fmt(r.skipped.length)}</b> left as they were.${r.skipped.length ? `<ul class="small">${r.skipped.slice(0, 100).map(s => `<li>${esc(s.name)}: ${esc(s.reason)}</li>`).join('')}</ul>` : ''}`;
        await loadTemplates(); toast(`${r.created.length} templates added`, 'ok');
      }); return true;
      case 'c-ofstart': act('Fetch from Oracle', async () => { C.of = await api('POST', '/api/config/oracle-fetch', { profile_id: $('ofconn').value || undefined, objects: $('ofobjs').value }); toast('Signing in to Oracle; this page shows the progress', 'ok'); }); return true;
      case 'c-ofcancel': act('Stop', async () => { C.of = await api('POST', '/api/config/oracle-fetch/cancel', {}); await loadFetch(); }); return true;
      case 'c-tplnew': C.tpl.versions = []; C.tpl.edit = { name: '', object_name: '', dat_file: '', category: '', sequence: 10, parent_id: null, description: '', operation: 'MERGE', fields: [{ field_name: '', input_type: 'user', required: true, data_type: 'text', key: true }] }; C.tpl.editId = null; C.tpl.problems = null; render(); return true;
      case 'c-tpledit': act('Open template', async () => { C.tpl.editId = id; C.tpl.problems = null; C.tpl.edit = await api('GET', `/api/config/template?id=${id}`); C.tpl.versions = (await api('GET', `/api/config/versions?kind=template&id=${id}`)).versions; C.xrefNames = (await api('GET', '/api/config/xrefs')).names.map(n => n.xlookup); }); return true;
      case 'c-tplback': C.tpl.edit = null; C.tpl.editId = null; render(); return true;
      case 'c-fadd': readTemplateForm().fields.push({ field_name: '', input_type: 'user', required: false, data_type: 'text' }); render(); return true;
      case 'c-fdel': readTemplateForm().fields.splice(+b.dataset.i, 1); render(); return true;
      case 'c-fup': { const f = readTemplateForm().fields, i = +b.dataset.i; [f[i - 1], f[i]] = [f[i], f[i - 1]]; render(); return true; }
      case 'c-tplsave': act('Save template', async () => {
        const t = readTemplateForm();
        try { const r = await api('POST', '/api/config/template', { ...t, id: C.tpl.editId || undefined }); C.tpl.editId = r.id; C.tpl.problems = null; C.tpl.edit = await api('GET', `/api/config/template?id=${r.id}`); C.tpl.versions = (await api('GET', `/api/config/versions?kind=template&id=${r.id}`)).versions; await loadTemplates(); toast(`Saved template ${r.name}`, 'ok'); }
        catch (e) { C.tpl.problems = [e.message]; throw e; }
      }); return true;
      case 'c-tplcopy': confirmBox(`Copy ${b.dataset.name}`, 'Makes a copy with its validation rules; copied transformation rules start inactive until an approver activates them.', () => act('Copy template', async () => { const r = await api('POST', '/api/config/template/copy', { id }); await loadTemplates(); toast(`Copied as ${r.name}`, 'ok'); }), 'Copy');
        return true;
      case 'c-tpldel': confirmBox(`Delete ${b.dataset.name}?`, 'The template, its saved mappings and its rules are deleted. Templates used by a migration cannot be deleted.', () => act('Delete template', async () => { await api('DELETE', `/api/config/template?id=${id}`); await loadTemplates(); toast('Template deleted', 'ok'); }), 'Delete'); return true;
      case 'c-tplimport': act('Import templates', async () => {
        const f = pickFile('ctimpf'), r = await api('POST', '/api/config/templates/import', { file_name: f.name, content_base64: await fileB64(f), name: $('ctimpn').value, object_name: $('ctimpo').value });
        C.tpl.imp = `<b>${r.created.length}</b> template${r.created.length === 1 ? '' : 's'} added${r.created.length ? `: ${r.created.map(esc).join(', ')}` : ''}.${r.skipped.length ? `<ul class="small">${r.skipped.map(s => `<li>${esc(s.name)}: ${esc(s.reason)}</li>`).join('')}</ul>` : ''}`;
        await loadTemplates(); toast(`Imported ${r.created.length} templates`, 'ok');
      }); return true;
      case 'c-tplcat': act('Create templates', async () => { const r = await api('POST', '/api/config/templates/from-catalog', { object: $('ctcat').value }); await loadTemplates(); toast(r.created.length ? `Added ${r.created.join(', ')}` : `Already there: ${r.skipped.map(s => s.name).join(', ')}`, 'ok'); }); return true;
      // cross references
      case 'c-xadd': xrefForm(kind); return true;
      case 'c-xedit': xrefForm(kind, (kind === 'action' ? C.xrefs.actions : C.xrefs.generic).find(x => x.id === id)); return true;
      case 'c-xaddfrom': C.xref.filter = b.dataset.xl; xrefForm('generic', { xlookup: b.dataset.xl, legacy_code: b.dataset.val, country: b.dataset.ct }); return true;
      case 'c-xsave': act('Save mapping', async () => {
        const g = k => $(k)?.value ?? '';
        const body = kind === 'action' ? { kind, xlookup: g('cx_xl'), legacy_action: g('cx_la'), legacy_reason: g('cx_lr'), oracle_action: g('cx_oa'), oracle_reason: g('cx_or') }
          : { kind, xlookup: g('cx_xl'), legacy_code: g('cx_lc'), legacy_name: g('cx_ln'), oracle_code: g('cx_oc'), oracle_name: g('cx_on'), country: g('cx_ct') };
        await api('POST', '/api/config/xref', { ...body, ...(id ? { id } : {}) }); closeModal(); if (S.cfg === 'config/xref') C.xrefs = await api('GET', '/api/config/xrefs'); toast('Mapping saved', 'ok');
      }); return true;
      case 'c-xdel': confirmBox('Delete this mapping?', 'Migrations already processed keep their results; future ones will report this value as unmapped.', () => act('Delete mapping', async () => { await api('DELETE', `/api/config/xref?kind=${kind}&id=${id}`); C.xrefs = await api('GET', '/api/config/xrefs'); toast('Mapping deleted', 'ok'); }), 'Delete'); return true;
      case 'c-ximport': act('Upload mappings', async () => { const f = pickFile(`cxu${kind}`), r = await api('POST', '/api/config/xrefs/import', { kind, file_name: f.name, content_base64: await fileB64(f) });
        C.xref[`imp${kind}`] = `<b>${r.added}</b> added, ${r.rejected_count} not added.${r.rejected.length ? `<ul class="small">${r.rejected.slice(0, 30).map(x => `<li>Row ${x.row}: ${esc(x.reason)}</li>`).join('')}</ul>` : ''}`; C.xrefs = await api('GET', '/api/config/xrefs'); toast(`Added ${r.added} mappings`, 'ok'); }); return true;
      // Oracle values
      case 'c-ovimport': act('Import report', async () => { const f = pickFile('covf'); C.ovImp = await api('POST', '/api/config/oracle-values/import', { file_name: f.name, content_base64: await fileB64(f), name: $('covn').value }); await loadValues(); toast(`Added ${C.ovImp.added} values as drafts`, 'ok'); }); return true;
      case 'c-ovapprove': act('Approve values', async () => { const r = await api('POST', '/api/config/oracle-values/approve', { name: C.ov.name }); await loadValues(); toast(`Approved ${r.approved} values`, 'ok'); }); return true;
      case 'c-ovapprovesel': case 'c-ovdelsel': {
        const ids = [...document.querySelectorAll('.ovsel:checked')].map(x => x.value);
        if (!ids.length) { toast('Select values first', 'info'); return true; }
        const del = a === 'c-ovdelsel';
        act(del ? 'Delete values' : 'Approve values', async () => { const r = await api('POST', `/api/config/oracle-values/${del ? 'delete' : 'approve'}`, { ids }); await loadValues(); toast(`${del ? 'Deleted' : 'Approved'} ${r.deleted ?? r.approved} values`, 'ok'); });
        return true;
      }
      case 'c-ovpage': C.ov.page = Math.max(1, +b.dataset.page); act('Load page', loadValues); return true;
      // header matching
      case 'c-hmmatch': act('Match columns', async () => { const f = pickFile('chf'); C.hm.match = await api('POST', '/api/config/header-maps/match', { template_id: C.hm.template_id, file_name: f.name, content_base64: await fileB64(f) }); C.hm.name = null; toast(`Read ${C.hm.match.headers.length} columns`, 'ok'); }); return true;
      case 'c-hmsave': act('Save mapping', async () => { const m = C.hm.match;
        await api('POST', '/api/config/header-maps', { template_id: C.hm.template_id, name: $('chname').value, headers: m.headers, mappings: m.suggestions.map(s => ({ field: s.field, source: s.source })) });
        C.hm.maps = await api('GET', `/api/config/header-maps?template_id=${C.hm.template_id}`); C.hm.match = null; toast('Mapping saved; an approver approves it before reuse', 'ok'); }); return true;
      case 'c-hmapprove': act('Approve mapping', async () => { await api('POST', '/api/config/header-maps/approve', { id }); C.hm.maps = await api('GET', `/api/config/header-maps?template_id=${C.hm.template_id}`); toast('Mapping approved', 'ok'); }); return true;
      case 'c-hmdel': confirmBox('Delete this saved mapping?', 'Migrations that used it keep their own copy.', () => act('Delete mapping', async () => { await api('DELETE', `/api/config/header-maps?id=${id}`); C.hm.maps = await api('GET', `/api/config/header-maps?template_id=${C.hm.template_id}`); toast('Mapping deleted', 'ok'); }), 'Delete'); return true;
      // rules
      case 'c-rnew': { const r = C.rules[kind]; r.form = { template_id: r.template_id || '', name: '', field: '', column1: '', condition: '', column2: '', value: '', ...(kind === 'transform' ? { operation: 'default', value_kind: 'text', sequence: 10 } : { check_type: 'mandatory', expression: '', error_message: '', severity: 'error', country: '', country_field: '' }) };
        ruleFields(kind).then(() => { render(); $('ruleform')?.scrollIntoView({ block: 'start' }); }); return true; }
      case 'c-redit': { const r = C.rules[kind]; r.form = { ...r.data.rules.find(x => x.id === id) }; ruleFields(kind).then(() => { render(); $('ruleform')?.scrollIntoView({ block: 'start' }); }); return true; }
      case 'c-rex': { const f = C.rules[kind].form; f.promptText = b.dataset.x; render(); click('c-rread', b); return true; }
      case 'c-rread': { const f = C.rules[kind].form, text = f.promptText ?? f.prompt ?? '';
        help('Read the sentence', 'rule', { kind, template_id: f.template_id, text }, x => {
          f.read = x; f.test = null; if (x.ok) { const keep = f.name; Object.assign(f, x.rule, { prompt: text.trim(), promptText: text, edited: false }); if (keep && f.id) f.name = keep; } }); return true; }
      case 'c-rcancel': C.rules[kind].form = null; render(); return true;
      case 'c-rtest': act('Test rule', async () => { const f = C.rules[kind].form; f.test = await api('POST', '/api/config/rules/test', { kind, rule: f, rows: parseCsv(f.sample) }); }); return true;
      case 'c-rsave': act('Save rule', async () => { const f = C.rules[kind].form, { test, sample, template_name, read, promptText, edited, ...body } = f;
        if ((body.operation || body.check_type) === 'in_words') throw new Error('press Turn into a rule first');
        if (!edited && promptText !== undefined && promptText.trim() !== (f.prompt || '')) throw new Error('the sentence changed; press Turn into a rule again');
        if (edited) body.prompt = ''; const r = await api('POST', '/api/config/rules', { ...body, kind }); C.rules[kind].form = null; await loadRules(kind); toast(r.note || 'Rule saved', 'ok'); }); return true;
      case 'c-ract': act(b.dataset.on === '1' ? 'Activate rule' : 'Deactivate rule', async () => { await api('POST', '/api/config/rules/active', { kind, id, active: b.dataset.on === '1' }); await loadRules(kind); toast(b.dataset.on === '1' ? 'Rule activated' : 'Rule deactivated', 'ok'); }); return true;
      case 'c-rdel': confirmBox(`Delete rule ${b.dataset.name}?`, 'Migrations already processed keep their results.', () => act('Delete rule', async () => { await api('DELETE', `/api/config/rules?kind=${kind}&id=${id}`); await loadRules(kind); toast('Rule deleted', 'ok'); }), 'Delete'); return true;
      // Oracle connections
      case 'c-cnew': C.connForm = { environment: 'test', connection_type: 'rest_soap' }; render(); $('connform')?.scrollIntoView({ block: 'start' }); return true;
      case 'c-cedit': C.connForm = { ...C.conns.connections.find(x => x.id === id) }; render(); $('connform')?.scrollIntoView({ block: 'start' }); return true;
      case 'c-ccancel': C.connForm = null; render(); return true;
      case 'c-csave': act('Save connection', async () => {
        const f = C.connForm; for (const n of document.querySelectorAll('[data-cc]')) f[n.dataset.cc] = n.value.trim();
        const pw = $('cc_pw').value;
        const r = await api('POST', '/api/connections', { id: f.id, name: f.name, environment_name: f.environment_name, environment: f.environment, pod_url: f.pod_url, connection_type: f.connection_type, username: f.username, ...(pw ? { password: pw } : {}) });
        $('cc_pw').value = ''; C.connForm = null; C.conns = await api('GET', '/api/connections'); toast(`Saved ${r.name || 'the connection'}; test it next`, 'ok');
      }); return true;
      case 'c-ctest': act('Test connection', async () => { const r = await api('POST', '/api/connections/test', { id }); C.conns = await api('GET', '/api/connections'); toast(r.status === 'verified' ? 'Connection works' : `Connection failed - ${r.message || 'see the status'}`, r.status === 'verified' ? 'ok' : 'err'); }); return true;
      case 'c-cact': confirmBox(`Make ${b.dataset.name} the active connection?`, `Loads and reports of this project will go to this <b>${esc(String(b.dataset.env).toUpperCase())}</b> environment. Zips approved for another environment need approval again.`, () => act('Activate', async () => { await api('POST', '/api/connections/activate', { id }); C.conns = await api('GET', '/api/connections'); toast('Active connection changed', 'ok'); }), 'Make active'); return true;
      case 'c-cdel': confirmBox(`Remove ${b.dataset.name}?`, 'The saved connection and its stored password are deleted. The active connection cannot be removed.', () => act('Remove', async () => { await api('POST', '/api/connections/remove', { id }); C.conns = await api('GET', '/api/connections'); toast('Connection removed', 'ok'); }), 'Remove'); return true;
      case 'c-cadopt': act('Save connection', async () => { await api('POST', '/api/connections/adopt', { name: `${S.me.project?.name || 'Project'} ${String(C.conns.legacy.environment || '').toUpperCase()}`, environment_name: String(C.conns.legacy.environment || 'test').toUpperCase() }); C.conns = await api('GET', '/api/connections'); toast('Saved as the active connection', 'ok'); }); return true;
      // template versions
      case 'c-tplrestore': confirmBox(`Restore version ${b.dataset.v}?`, 'The template is saved again with that version\'s fields; the current one is kept as a version too.', () => act('Restore', async () => { const r = await api('POST', '/api/config/versions/restore', { kind: 'template', id: C.tpl.editId, version: +b.dataset.v }); C.tpl.edit = await api('GET', `/api/config/template?id=${C.tpl.editId}`); C.tpl.versions = (await api('GET', `/api/config/versions?kind=template&id=${C.tpl.editId}`)).versions; await loadTemplates(); toast(`Restored as version ${r.version}`, 'ok'); }), 'Restore'); return true;
      // reusable configuration
      case 'c-cfgexport': act('Export', async () => { const doc = await api('POST', '/api/config/export', {}); const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([JSON.stringify(doc, null, 2)], { type: 'application/json' })); a.download = `DataWiz configuration ${new Date().toISOString().slice(0, 10)}.json`; document.body.append(a); a.click(); setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000); toast(`Exported ${doc.templates.length} templates`, 'ok'); }); return true;
      case 'c-cfgimport': act('Import', async () => { const f = pickFile('cimpf'); let doc; try { doc = JSON.parse(await f.text()); } catch { throw new Error('the file is not a DataWiz configuration (JSON)'); }
        const r = await api('POST', '/api/config/import', { configuration: doc, mode: $('cimpm').value }); C.reuse.report = importReport(r); await loadTemplates(); C.overview = await api('GET', '/api/config/overview'); toast(`Imported ${r.templates_added.length} templates`, 'ok'); }); return true;
      case 'c-cfgclone': { const sel = $('cclp'), name = sel.options[sel.selectedIndex]?.text;
        confirmBox(`Copy this configuration into ${name}?`, 'Templates, rules, cross references, header mappings and Oracle values are copied for review there (rules inactive, mappings unapproved). Connections and client data are not copied. Templates that already exist there are kept.', () => act('Copy', async () => { const r = await api('POST', '/api/config/clone', { project_id: sel.value }); C.reuse.report = `Copied into <b>${esc(name)}</b>: ${importReport(r)}`; toast(`Copied ${r.templates_added.length} templates`, 'ok'); }), 'Copy'); return true; }
      // reconciliation
      case 'c-recrun': act('Reconcile', async () => {
        const R = C.recon, need = R.need;
        let sp = R.paths?.source, tp = R.paths?.target;
        const sf = $('crsrc')?.files?.[0], tf = $('crtgt')?.files?.[0];
        if (sf) sp = await uploadNew(sf, 'recon-source'); if (tf) tp = await uploadNew(tf, 'recon-oracle');
        if (!sp || !tp) throw new Error('choose the source file and the Oracle results file');
        R.paths = { source: sp, target: tp };
        const body = { template_id: R.template_id, source_path: sp, target_path: tp, name: R.name || undefined, ...(need ? { source_keys: need.source_keys, target_keys: need.target_keys } : {}) };
        try { const r = await api('POST', '/api/reconciliations', body); R.need = null; R.paths = null; R.f = { page: 1, status: 'Missing in Oracle' }; await loadRecon(r.id); R.history = (await api('GET', '/api/reconciliations')).reconciliations; toast(`Matched ${r.summary.matched} of ${r.summary.source_records}; ${r.summary.missing} missing`, r.summary.missing ? 'info' : 'ok'); }
        catch (e) { if (e.code === 'NEED_COLUMNS') { R.need = e.extra; render(); toast('Choose the key columns', 'info'); return; } throw e; }
      }); return true;
      case 'c-recopenh': C.recon.f = { page: 1, status: 'Missing in Oracle' }; act('Open', () => loadRecon(id)); return true;
      case 'c-recpage': C.recon.f.page = Math.max(1, +b.dataset.page); act('Load page', () => loadRecon()); return true;
      // configured migration
      case 'c-migstart': act('Start migration', async () => {
        const f = $('cmfile')?.files?.[0]; if (!f) throw new Error('choose the source file');
        const d = new Date(), folder = `cfg-${d.toISOString().slice(0, 19).replace(/[-:T]/g, '').replace(/^(\d{8})(\d{6})$/, '$1-$2')}`;
        const name = f.name.replace(/[\\/:*?"<>|]/g, '_');
        const up = await fetch(`/api/files?folder=${encodeURIComponent(folder)}&name=${encodeURIComponent(name)}`, { method: 'POST', headers: { authorization: `Bearer ${S.token}` }, body: f });
        if (!up.ok) throw new Error((await up.json().catch(() => ({}))).error || `upload failed (${up.status})`);
        const r = await api('POST', '/api/configured', { template_id: C.mig.template_id, path: `${folder}/${name}`, name: C.mig.name || undefined });
        C.mig = {}; toast(`Started ${r.ref}`, 'ok'); location.hash = `#/cfgrun/${r.run_id}`;
      }); return true;
      case 'c-rmset': act('Set mapping', async () => { const r = C.run; const res = await api('PUT', `/api/configured/${r.id}/mapping`, { component: curComp(r.v).id, mappings: r.mapEdit.suggestions.map(s => ({ field: s.field, source: s.source })) }); r.editingMap = false; await loadRun(r.id); toast(res.problems.length ? 'Mapping saved; complete it before approval' : 'Mapping set; an approver approves it', 'ok'); }); return true;
      case 'c-rmedit': act('Change mapping', async () => { const r = C.run, cv = compView(r.v); r.mapEdit = { ...(await api('GET', `/api/configured/${r.id}/suggest?component=${cv.comp.id}`)), for: cv.comp.id }; const m = cv.steps.mapping; for (const s of r.mapEdit.suggestions) { const x = m.mappings.find(y => y.field === s.field); if (x) s.source = x.source; } r.editingMap = true; }); return true;
      case 'c-rmcancel': C.run.editingMap = false; render(); return true;
      case 'c-rmapprove': act('Approve mapping', async () => { const r = C.run; await api('POST', `/api/configured/${r.id}/mapping/approve`, { component: curComp(r.v).id, expected_digest: b.dataset.digest, save_as: $('crmsave')?.value || undefined }); await loadRun(r.id); toast('Mapping approved', 'ok'); }); return true;
      case 'c-rpre': act('Pre-validate', async () => { const r = C.run; const s = await api('POST', `/api/configured/${r.id}/prevalidate`, { component: curComp(r.v).id }); r.det = { kind: 'records', page: 1, size: 25 }; r.rd = { page: 1, size: 25 }; await loadRun(r.id); toast(`Pre-validation: ${s.errors} errors, ${s.warnings} warnings`, 'ok'); }); return true;
      case 'c-rtrans': act('Apply transformations', async () => { const r = C.run; const s = await api('POST', `/api/configured/${r.id}/transform`, { component: curComp(r.v).id }); r.det = { kind: 'records', page: 1, size: 25 }; r.rd = { page: 1, size: 25 }; await loadRun(r.id); toast(`${s.transform.changes} values changed; ${s.validate.with_errors} records with errors`, 'ok'); r.previewMapped = 2; (C.folds ||= {})['preview-later'] = true; render(); if (!s.validate.with_errors) window.DWlive?.cheer(); }); return true;
      case 'c-all': { const step = b.dataset.step, r = C.run; act('Run step', async () => {
        const x = await api('POST', `/api/configured/${r.id}/all`, { step }); r.det = { kind: 'records', page: 1, size: 25 }; r.rd = { page: 1, size: 25 }; await loadRun(r.id);
        toast(step === 'approve' ? `${x.parts.length} parts approved` : step === 'prevalidate' ? `Checked ${x.parts.length} parts: ${x.errors} errors, ${x.warnings} warnings` : `${x.changes} values changed; ${x.with_errors} records with errors`, 'ok');
        if (step === 'transform' && !x.with_errors) window.DWlive?.cheer(); }); return true; }
      case 'c-errs': { const r = C.run, bad = r.v.components.find(c => c.steps.validate?.with_errors); if (!bad) return true;
        act('Show errors', async () => { if (bad.id !== curComp(r.v).id) { r.comp = bad.id; r.mapEdit = null; r.previewMapped = false; } r.det = { kind: 'records', page: 1, size: 25 }; r.rd = { page: 1, size: 25, status: 'Error' }; await loadRun(r.id); document.querySelector('#pg .issues')?.scrollIntoView({ block: 'start' }); }); return true; }
      case 'c-oc': act('Check against Oracle', async () => { const r = C.run; r.oc = await api('POST', `/api/configured/${r.id}/oracle-check`); await loadRun(r.id); toast(r.oc.groups.length ? `${r.oc.groups.length} values are not in Oracle` : 'Every value exists in Oracle', r.oc.groups.length ? 'err' : 'ok'); }); return true;
      case 'c-ocapply': case 'c-lfapply': {
        const r = C.run, lf = a === 'c-lfapply', list = lf ? r.lf.groups : r.oc.groups, p = lf ? 'lf' : 'oc', fixes = [];
        list.forEach((g, i) => { const on = document.querySelector(`[data-fx="${p}${i}"]`)?.checked, to = document.querySelector(`[data-fv="${p}${i}"]`)?.value.trim();
          if (on && to && to !== g.value) fixes.push({ component: g.component, field: g.field, to, ...(lf ? { rows: g.rows, from: g.value } : { from: g.value }) }); });
        if (!fixes.length) { toast('Tick at least one change and choose its value'); return true; }
        act('Apply fixes', async () => {
          if (lf && r.v.run.stage === 'closed') await api('POST', `/api/configured/${r.id}/reopen`);
          const x = await api('POST', `/api/configured/${r.id}/fixes`, { fixes, reason: lf ? 'load fix' : 'not in Oracle' });
          r.oc = null; r.lf = null; await loadRun(r.id);
          toast(`${x.rows} row${x.rows === 1 ? '' : 's'} changed and checked again${lf ? '. Generate the HDL: it carries only the refused records' : ''}`, 'ok');
          if (x.skipped?.length) toast(`Not changed: ${x.skipped.map(k => `${k.field} (${k.reason})`).join('; ')}`);
          document.getElementById(lf ? 'oraclecheck' : 'oraclecheck')?.scrollIntoView({ block: 'start' });
        }); return true; }
      case 'c-lf': act('Read Oracle\'s reasons', async () => { const r = C.run; r.lf = await api('GET', `/api/configured/${r.id}/load-fixes`).catch(e => ({ error: e.message })); }); return true;
      case 'c-lfopen': confirmBox('Open this migration for fixes?', 'The migration goes back to its checks so you can correct the refused records on screen. The next HDL file carries only the records Oracle refused, and it needs approval before it is sent.',
        () => act('Open for fixes', async () => { const r = C.run; const x = await api('POST', `/api/configured/${r.id}/reopen`); r.lf = null; await loadRun(r.id); toast(`Open for fixes: ${x.refused} refused records`, 'ok'); }), 'Open for fixes'); return true;
      case 'c-prq': { const r = C.run, gid = b.dataset.g;
        act('Load first', async () => {
          const f = await api('POST', `/api/configured/${r.id}/prereq/form`, { group: gid });
          if (f.no_template) { toast(f.no_template, 'err'); return; }
          C.prq = { id: r.id, gid, f };
          modal(`<h2 id="mt">${f.manual ? `Create ${esc(f.kind_label)} “${esc(f.value)}” in Oracle first` : `Load ${esc(f.kind_label)} “${esc(f.value)}” first`}</h2>
            <p>${fmt(f.rows)} row${f.rows === 1 ? ' uses' : 's use'} it, the first on <b>${esc(f.from)}</b>. ${f.manual ? `${esc(f.kind_label[0].toUpperCase() + f.kind_label.slice(1))}s are not loaded with HDL: create it in Oracle (${esc(f.where)}) with a start date on or before ${esc(f.from)}. This migration keeps its place: once Oracle has it, check against Oracle again and the rows go on.`
              : `DataWiz loads it in this same migration with its own HDL file (its own submit approval and Load to Oracle), then goes on with these rows. Its start date must be on or before ${esc(f.from)} so Oracle holds it on every date the rows need.`}</p>
            ${f.manual ? '' : `<div class="form">${f.fields.map((x, k) => `<label class="fld"><span>${esc(x.label)}${x.required ? ' *' : ''}</span><input data-pqf="${esc(x.field)}" value="${esc(x.value || '')}" ${x.fixed_by_datawiz ? 'readonly' : ''} placeholder="${x.data_type === 'date' ? 'YYYY/MM/DD' : ''}${x.oracle_lookup ? ` ${esc(x.oracle_lookup)} code` : ''}"></label>`).join('')}</div>`}
            <div class="row"><button class="btn pri" data-act="c-prqsave">${f.manual ? 'Wait for it in this migration' : 'Stage it to load first'}</button><button class="btn" data-act="c-no">Cancel</button></div>`);
        }); return true; }
      case 'c-prqsave': { const q = C.prq; if (!q) return true; const values = {};
        document.querySelectorAll('[data-pqf]').forEach(el => { values[el.dataset.pqf] = el.value; });
        act('Stage', async () => { await api('POST', `/api/configured/${q.id}/prereq`, { group: q.gid, values }); closeModal(); C.prq = null; await loadRun(q.id); toast(q.f.manual ? 'Waiting for it in Oracle; check against Oracle again once it is there' : 'Staged to load first. Generate the prerequisite HDL file when all are staged', 'ok'); document.getElementById('prereq')?.scrollIntoView({ block: 'start' }); }); return true; }
      case 'c-prqrm': act('Remove', async () => { await api('POST', `/api/configured/${C.run.id}/prereq/remove`, { id: b.dataset.id }); await loadRun(C.run.id); }); return true;
      case 'c-prqhdl': act('Generate prerequisite HDL', async () => { const x = await api('POST', `/api/configured/${C.run.id}/prereq/hdl`); await loadRun(C.run.id); toast(`Prerequisite HDL written: ${x.lines} lines. It waits for its submit approval.`, 'ok'); }); return true;
      case 'c-prqgo': act('Go on', async () => { const x = await api('POST', `/api/configured/${C.run.id}/prereq/resume`); C.run.oc = null; await loadRun(C.run.id); toast(x.next, x.failed ? 'err' : 'ok'); }); return true;
      case 'c-ocnew': { const r = C.run, k = b.dataset.kind, val = b.dataset.v;
        confirmBox(`Load “${esc(val)}” first?`, `DataWiz starts a new migration that loads this ${esc(k.replace('_', ' '))} into Oracle, with the code filled in. You complete the other columns there, load it, then come back here and check against Oracle again. Nothing is sent without the usual approvals.`,
          () => act('Start migration', async () => { const x = await api('POST', `/api/configured/${r.id}/create-first`, { kind: k, values: [val] }); toast(`Started ${x.ref}. ${x.next}`, 'ok'); location.hash = `#/cfgrun/${x.run_id}`; }), 'Start it'); return true; }
      case 'c-rhdl': {
        const r = C.run, valid = b.dataset.valid === '1', om = b.dataset.om || undefined, go = () => act('Generate HDL', async () => {
          let h; const typed = b.dataset.typed ? { confirm_delete: b.dataset.typed } : {}; delete b.dataset.typed;
          try { h = await api('POST', `/api/configured/${r.id}/hdl`, { ...typed, ...(valid ? { valid_only: true, confirm: true } : {}), ...(om ? { oracle_missing: om } : {}), ...(b.dataset.all === '1' ? { all_rows: true } : {}) }); }
          catch (e) {
            if (e.extra?.confirm_delete) { window.DWref.confirmDelete(e.extra.confirm_delete, words => { b.dataset.typed = words; closeModal(); go(); }); return; }
            if (e.code === 'HAS_ERRORS') { confirmBox('Some records can\'t be written yet', `${esc(e.message)}<br><br>You can write the valid records now; the others stay listed as not loaded and can be fixed on screen and sent later in this same migration.`,
              () => act('Generate HDL', async () => { const x = await api('POST', `/api/configured/${r.id}/hdl`, { ...typed, valid_only: true, confirm: true, ...(om ? { oracle_missing: om } : {}), ...(b.dataset.all === '1' ? { all_rows: true } : {}) }); await loadRun(r.id); toast(`HDL written: ${x.written} records`, 'ok'); }), 'Write the valid records'); return; }
            if (e.code !== 'NOT_IN_ORACLE') throw e; r.oc = await api('POST', `/api/configured/${r.id}/oracle-check`); await loadRun(r.id); render(); document.getElementById('oraclecheck')?.scrollIntoView({ block: 'start' }); toast(e.message, 'err'); return; }
          await loadRun(r.id); toast(`HDL written: ${h.written} records`, 'ok'); window.DWlive?.cheer(); });
        if (valid && om === 'leave_out') confirmBox('Leave those rows out?', `${fmt(+b.dataset.errs)} rows (with errors, or with a value Oracle doesn't have) are left out of the HDL file. They stay in the source file, are listed in the reconciliation as not loaded, and can be fixed and sent later in this same migration.`, go, 'Leave them out and generate');
        else if (valid) confirmBox('Write only the valid records?', `${fmt(+b.dataset.errs)} records with errors (and any child record whose parent is left out) are left out of the HDL file. They stay in the source file and are listed in the reconciliation as not loaded.`, go, 'Write valid records'); else go();
        return true;
      }
      case 'c-cancelround': confirmBox('End the fix round?', 'DataWiz goes back to working on every row of your files, as before the load. Nothing is sent to Oracle and nothing in your files changes.',
        () => act('End fix round', async () => { await api('POST', `/api/configured/${C.run.id}/cancel-round`); C.run.oc = null; await loadRun(C.run.id); toast('Fix round ended: every row is back in play', 'ok'); }), 'End it'); return true;
      case 'c-rsubmit': confirmBox('Approve sending this zip to Oracle?', `The zip (${fmt(C.run.v.steps.hdl.written)} records) will be sent to the <b>${esc(String(C.run.v.oracle?.environment || '').toUpperCase())}</b> Oracle instance when someone starts the load. If it is rebuilt, it needs approval again.`,
        () => act('Approve', async () => { await api('POST', `/api/runs/${C.run.id}/approvals`, { gate: 'submit', expected_sha256: b.dataset.sha }); await loadRun(C.run.id); toast('Approved for loading', 'ok'); }), 'Approve'); return true;
      case 'c-rload': act('Load to Oracle', async () => { const r = C.run; await api('POST', `/api/runs/${r.id}/continue`); await loadRun(r.id); toast('Sent to Oracle; loading', 'ok'); }); return true;
      case 'c-view': { C.run.view = b.dataset.view; if (C.run.view === 'dash') { C.run.dash = null; api('GET', `/api/configured/${C.run.id}/dashboard`).catch(e => ({ error: e.message })).then(d => { C.run.dash = d; render(); }); } render(); return true; }
      case 'c-proof': act('Read back from Oracle', async () => { const p = await api('POST', `/api/configured/${C.run.id}/proof`); C.run.dash = await api('GET', `/api/configured/${C.run.id}/dashboard`); render();
        toast(`${fmt(p.summary.found)} of ${fmt(p.summary.checked)} records are in Oracle${p.summary.differs ? `; ${fmt(p.summary.differs)} hold a different value` : ''}`, p.summary.found === p.summary.checked ? 'ok' : 'err');
        if (p.summary.checked && p.summary.found === p.summary.checked) window.DWlive?.cheer(); }); return true;
      case 'c-goto': {
        const n = b.dataset.step, h = n === 'O' ? document.querySelector('#oraclecheck h2') : n === '0' ? document.querySelector('.compcards') : [...document.querySelectorAll('#pg h2, #pg h3')].find(x => x.textContent.trim().startsWith(n === 'R' ? 'Reconciliation' : `Step ${n}:`));
        const box = h?.closest('.issues, .cstep') || h; if (!box) return true;
        box.scrollIntoView({ block: 'start', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
        box.classList.remove('flash'); void box.offsetWidth; box.classList.add('flash'); return true;
      }
      case 'c-hsum': case 'c-herr': { const r = C.run, key = helpKey(r.v), sum = a === 'c-hsum';
        help(sum ? 'Results summary' : 'Explain errors', sum ? 'summary' : 'errors', { run_id: r.id, component: curComp(r.v).id, stage: kind }, x => { const H = (r.stepHelp ||= {})[key] ||= {}; H[sum ? 'sum' : 'err'] = x; }); return true; }
      case 'c-hclose': { const H = (C.run.stepHelp || {})[helpKey(C.run.v)]; if (H) delete H[kind]; render(); return true; }
      case 'c-hrec': help('Explain the differences', 'recon', { reconciliation_id: id }, x => { (C.recon.help ||= {})[id] = x; }); return true;
      case 'c-hrecx': C.recon.help = {}; render(); return true;
      case 'c-dkind': { const r = C.run; r.det = { kind, page: 1, size: 25 }; act('Load', kind === 'records' ? loadRecords : loadDetails); return true; }
      case 'c-csel': { const r = C.run; r.comp = id; r.mapEdit = null; r.det = { kind: 'records', page: 1, size: 25 }; r.rd = { page: 1, size: 25 }; r.previewMapped = false; act('Open component', () => loadRun(r.id)); return true; }
      case 'c-cremove': confirmBox(`Remove ${b.dataset.name} from this migration?`, 'Its file stays in the project unchanged; its mapping and results in this migration are removed.', () => act('Remove', async () => { const r = C.run; await api('POST', `/api/configured/${r.id}/component/remove`, { component: id }); r.comp = null; r.mapEdit = null; await loadRun(r.id); toast('Component removed', 'ok'); }), 'Remove'); return true;
      case 'c-fxpick': { const k = b.dataset.fk, box = document.querySelector(`[data-fv="${k}"]`), tick = document.querySelector(`[data-fx="${k}"]`);
        if (box) { box.value = b.dataset.v; box.focus(); } if (tick) tick.checked = true; return true; }
      case 'c-pvmode': C.run.previewMapped = +b.dataset.m; render(); return true;
      case 'c-rdstat': { const d = C.run.rd; d.status = d.status === b.dataset.s ? '' : b.dataset.s; d.page = 1; act('Filter', loadRecords); return true; }
      case 'c-rdpage': C.run.rd.page = Math.max(1, +b.dataset.page); act('Load page', loadRecords); return true;
      case 'c-recsave': {
        const r = C.run, row = +b.dataset.row, rec = r.records?.rows.find(x => x.row === row); if (!rec) return true;
        const values = Object.fromEntries([...document.querySelectorAll('#modal input[data-col]')].filter(i => i.value !== rec.values[i.dataset.col].replace(/[\r\n]/g, '')).map(i => [i.dataset.col, i.value]));
        if (!Object.keys(values).length) { toast('Nothing was changed', 'info'); return true; }
        const component = curComp(r.v).id; closeModal();
        act('Save the correction', async () => { const res = await api('POST', `/api/configured/${r.id}/records/edit`, { component, row, values, version: +b.dataset.version }); r.det = { kind: 'records', page: 1, size: 25 }; await loadRun(r.id); toast(res.rechecked && !res.version ? `Row ${row} saved and checked again` : res.rechecked ? `Row ${row} saved as version ${res.version} and checked again` : `Row ${row} saved as version ${res.version}; run the checks again`, 'ok'); });
        return true;
      }
      case 'c-recopen': { const rec = C.run.records?.rows.find(x => x.row === +b.dataset.row); if (rec) recordModal(rec, C.run.records.component); return true; }
      case 'c-dpage': C.run.det.page = Math.max(1, +b.dataset.page); act('Load page', loadDetails); return true;
    }
    return false;
  }
  async function ruleFields(kind) { const tid = C.rules[kind].form?.template_id; C.rules[kind].fields = tid ? (await api('GET', `/api/config/template?id=${tid}`)).fields.map(f => f.field_name) : []; }

  document.addEventListener('input', e => {
    const t = e.target;
    if (!S.cfg) return;
    // Choosing or typing a new value on a fix card ticks it.
    if (t.dataset?.fv) { const c = document.querySelector(`[data-fx="${t.dataset.fv}"]`); if (c) c.checked = !!t.value.trim(); }
    if (t.dataset.cf && C.tpl.edit) { const [i, k] = t.dataset.cf.split(':'); const f = C.tpl.edit.fields[+i]; f[k] = t.type === 'checkbox' ? t.checked : t.value; if (k === 'input_type' || k === 'data_type') { readTemplateForm(); render(); } }
    if (t.dataset.rf) { const kind = S.cfg === 'config/transform' ? 'transform' : 'validation', f = C.rules[kind]?.form; if (f) { f[t.dataset.rf] = t.value; /* a rule changed by hand no longer follows its sentence */ if (f.prompt && ['field', 'check_type', 'operation', 'expression', 'column1', 'condition', 'column2', 'value', 'value_kind'].includes(t.dataset.rf)) f.edited = true; /* a form filled by hand needs no sentence */ if (['check_type', 'operation'].includes(t.dataset.rf) && t.value !== 'in_words' && !f.prompt) { f.promptText = undefined; f.read = null; } if (t.dataset.rf === 'template_id') ruleFields(kind).then(render); else if (['operation', 'check_type'].includes(t.dataset.rf)) render(); } }
    if (t.dataset.mig) { C.mig[t.dataset.mig] = t.value; if (t.dataset.mig !== 'name') { if (t.dataset.mig === 'object') { const own = (C.templates || []).filter(x => !x.depth && x.object_name === t.value); C.mig.template_id = t.value && own.length === 1 ? own[0].id : ''; } render(); } }
  });
  document.addEventListener('change', e => {
    const t = e.target;
    if (!S.cfg) return;
    if (t.dataset.hm) { const [p, i] = t.dataset.hm.split(':'); const list = p === 'rm' ? C.run.mapEdit.suggestions : C.hm.match.suggestions; const s = list[+i]; s.source = t.value || null; s.status = t.value ? 'Confirmed' : s.required ? 'Needs Review' : 'Unmapped'; s.note = t.value ? 'Confirmed by you' : ''; render(); }
    if (t.dataset.hmt) act('Load mappings', async () => { C.hm.template_id = t.value; C.hm.match = null; C.hm.maps = t.value ? await api('GET', `/api/config/header-maps?template_id=${t.value}`) : []; });
    if (t.dataset.csv) act('Generate', async () => { C.csv[t.dataset.csv] = t.value; if (C.csv.template_id) await loadCsv(); else C.csv.out = null; });
    if (t.dataset.rt) act('Load rules', async () => { C.rules[t.dataset.rt].template_id = t.value; await loadRules(t.dataset.rt); });
    if (t.dataset.ov) { C.ov[t.dataset.ov] = t.value; C.ov.page = 1; act('Filter', loadValues); }
    if (t.dataset.cx) { C.xref.filter = t.value; render(); }
    if (t.dataset.det) { C.run.det[t.dataset.det] = t.value; C.run.det.page = 1; act('Filter', loadDetails); }
    if (t.dataset.lib) { const l = C.lib; if (t.dataset.lib === 'sel') l.sel[t.checked ? 'add' : 'delete'](t.value); else if (t.dataset.lib === 'all') l.all = t.checked; else l.area = t.value; if (t.dataset.lib !== 'all') { const top = document.querySelector('.libscroll')?.scrollTop; render(); if (t.dataset.lib === 'sel') { const s = document.querySelector('.libscroll'); if (s) s.scrollTop = top; document.querySelector(`[data-lib="sel"][value="${t.value}"]`)?.focus({ preventScroll: true }); } } }
    if (t.dataset.rd) { C.run.rd[t.dataset.rd] = t.value; C.run.rd.page = 1; act('Filter', loadRecords); }
    if (t.dataset.rc) { C.recon[t.dataset.rc] = t.value; if (t.dataset.rc === 'template_id') { C.recon.need = null; render(); } }
    if (t.dataset.rck) { const [w, k] = t.dataset.rck.split(':'); C.recon.need[w === 's' ? 'source_keys' : 'target_keys'][k] = t.value; }
    if (t.id === 'crsrc' || t.id === 'crtgt') { C.recon.paths = null; C.recon.need = null; }
    if (t.dataset.rcf) { C.recon.f[t.dataset.rcf] = t.value; C.recon.f.page = 1; act('Filter', () => loadRecon()); }
    if (t.dataset.srcfile && t.files?.[0]) { const f = t.files[0], cid = t.dataset.srcfile; act('Upload file', async () => { const r = C.run, path = await uploadNew(f, 'cfg-corrected'); const res = await api('POST', `/api/configured/${r.id}/source`, { component: cid, path }); r.comp = cid; r.mapEdit = null; r.det = { kind: 'records', page: 1, size: 25 }; r.rd = { page: 1, size: 25 }; await loadRun(r.id);
      toast(res.parts ? (res.rechecked ? 'Corrected workbook read and checked again; the earlier one is kept' : 'Corrected workbook read; the earlier one is kept') : res.version > 1 ? `Version ${res.version} uploaded; the earlier file is kept unchanged. ${res.mapping_kept ? 'The approved mapping still fits: validate again.' : 'Map the columns again.'}` : 'File added; map its columns next', 'ok'); }); }
  });
  document.addEventListener('submit', e => {
    const f = e.target.dataset?.form; if (!f || !S.cfg) return;
    e.preventDefault();
    if (f === 'clibq') { C.lib.q = $('clq').value.trim(); render(); }
    if (f === 'tplq') { C.tpl.q = $('ctq').value; render(); }
    if (f === 'ofcode') { const code = $('ofcode').value; $('ofcode').value = ''; act('Passcode', async () => { C.of = await api('POST', '/api/config/oracle-fetch/code', { code }); }); }
    if (f === 'ovq') { C.ov.search = $('covq').value; C.ov.page = 1; act('Search', loadValues); }
    if (f === 'detq') { C.run.det.search = $('cdq').value; C.run.det.page = 1; act('Search', loadDetails); }
    if (f === 'rdq') { C.run.rd.search = $('crdq').value; C.run.rd.page = 1; act('Search', loadRecords); }
    if (f === 'rcq') { C.recon.f.search = $('crfq').value; C.recon.f.page = 1; act('Search', () => loadRecon()); }
  });
  window.addEventListener('hashchange', () => { if (!/^#\/cfgrun\//.test(location.hash)) clearTimeout(C.run.poll); });

  window.DWcfg = { kit: { C, head, empty, opt, when, fold, pager, pickFile, fileB64, confirmBox, loadTemplates }, load, screen, title, click, uploadNew, setView: v => { C.run.view = v; } };
})();
