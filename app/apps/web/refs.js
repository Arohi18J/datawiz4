// The screens added after the walkthrough of 23 December 2026: flexfields and value sets of the client's own Oracle,
// what Oracle lets a file do with each component, and the value-by-value reconciliation of a migration.
// Uses app.js's and cfg.js's helpers. Every value from the server is escaped; no inline code (the page's CSP forbids it).
'use strict';
(() => {
  const { S, api, act, esc, fmt, ico, toast, modal, closeModal, render, can, $ } = window.DW;
  const K = window.DWcfg.kit, { C, head, empty, opt, when, fold, pager, pickFile, fileB64, confirmBox } = K;
  const X = C.refs ||= { fx: { component: '' }, sets: {}, ops: {} };
  const table = (heads, rows) => `<div class="scroll"><table class="stack cfgtable"><thead><tr>${heads.map(h => `<th>${h || '<span class="vh">Actions</span>'}</th>`).join('')}</tr></thead><tbody>${rows.map(r => `<tr>${r.map((c, i) => `<td${heads[i] ? ` data-l="${esc(heads[i])}"` : ' class="acts"'}>${c}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`;
  const kinds = { DFF: 'Descriptive flexfield', EFF: 'Extensible flexfield' };

  // ---------------------------------------------------------------- loading
  async function load(pg) {
    if (pg === 'config/flexfields') [X.fx.d, X.sets.d] = await Promise.all([api('GET', '/api/config/flexfields'), api('GET', '/api/config/value-sets')]);
    if (pg === 'config/operations') X.ops.d = await api('GET', '/api/config/operations');
  }
  const again = () => load(S.cfg);

  // ---------------------------------------------------------------- flexfields and value sets
  function flexfields() {
    const d = X.fx.d; if (!d) return empty('Loading…');
    const w = can('work'), comps = [...new Set([...d.readable, ...d.components])].sort(), n = X.fx.note;
    return `${head('Flexfields and value sets', 'The extra fields your client set up in Oracle, and the lists of values each field accepts. They are read from the connected Oracle, or imported from the file Oracle generates. They stay drafts until an approver confirms them; DataWiz never makes one up.')}
      ${w ? `<section class="panel sec"><h2>Bring flexfields in</h2><div class="row wrapr"><div class="field"><label for="fxc">Component</label><select id="fxc">${opt('', 'Choose a component…', X.fx.component)}${comps.map(c => opt(c, d.readable.includes(c) ? c : `${c} (import only)`, X.fx.component)).join('')}</select></div>
          <button class="btn pri" data-act="x-fxread">${ico('cloud')}Read from Oracle</button></div>
        <details class="upl"><summary>Or import a file</summary><p class="small mut">The <code>.dat</code> or <code>.zip</code> Oracle generates (Data Exchange > View Business Objects > Generate File Template, with the flexfield attributes ticked), or the sheet below filled in from what you see in Oracle.</p>
          <div class="row wrapr"><label class="vh" for="fxf">Flexfield file</label><input id="fxf" type="file" accept=".dat,.zip,.csv,.xlsx"><button class="btn sm" data-act="x-fximport">${ico('upload')}Import</button><button class="btn sm ghost" data-act="c-dl" data-path="/api/config/download?kind=flexfields">${ico('file')}Download as a sheet</button></div></details>
        ${n ? `<div class="result">${n}</div>` : ''}</section>` : ''}
      <section class="panel sec"><h2>Flexfields <span class="chip info">${fmt(d.flexfields.length)}</span></h2>
      ${d.flexfields.length ? d.flexfields.map(g => fold(`fx-${g.component}-${g.flexfield_code}`, g.draft > 0, `<b>${esc(g.component)}</b> · ${g.title && g.title !== g.flexfield_code ? `${esc(g.title)} ` : ''}<code>${esc(g.flexfield_code)}</code> <span class="chip mut" title="${esc(kinds[g.kind] || '')}">${esc(g.kind)}</span> ${g.draft ? `<span class="chip warn">${fmt(g.draft)} to approve</span>` : '<span class="chip ok">Approved</span>'}${g.in_template ? ' <span class="chip info">In a template</span>' : ''}`, `
          <p class="small mut">${esc(g.source)} · contexts: ${g.contexts.map(esc).join(', ')}</p>
          ${table(['Field name', 'Name in Oracle', 'Context', 'Type', 'Needed', 'Values', 'Status'], g.segments.map(s => [`<b>${esc(s.label)}</b>`, `<code>${esc(s.attribute)}</code>`, esc(s.context_code), `${esc(s.data_type)}${s.max_length ? `, up to ${s.max_length}` : ''}`,
            s.required ? '<span class="chip warn">In this context</span>' : '<span class="small mut">Optional</span>', s.value_set ? `<code>${esc(s.value_set)}</code>${s.depends_on ? ` <span class="small mut">depends on ${esc(s.depends_on)}</span>` : ''}` : '<span class="small mut">Any</span>', `<span class="chip ${s.status === 'approved' ? 'ok' : 'warn'}">${esc(s.status)}</span>`]))}
          <div class="row wrapr">${g.draft && can('approve') ? `<button class="btn sm gate" data-act="x-fxapprove" data-c="${esc(g.component)}" data-f="${esc(g.flexfield_code)}">${ico('check')}Approve ${fmt(g.draft)} field${g.draft === 1 ? '' : 's'}</button>` : ''}
            ${g.approved && w ? `<button class="btn sm" data-act="x-fxapply" data-c="${esc(g.component)}" data-f="${esc(g.flexfield_code)}">${ico('plus')}Put into a template</button>` : ''}
            ${g.draft && w ? `<button class="btn sm ghost danger" data-act="x-fxdel" data-c="${esc(g.component)}" data-f="${esc(g.flexfield_code)}">Remove drafts</button>` : ''}</div>`, 'panel sec')).join('') : empty('No flexfields yet', 'Choose a component and read them from Oracle, or import the file Oracle generates.')}</section>
      ${setsPanel(w)}`;
  }
  function setsPanel(w) {
    const l = X.sets.d?.sets ?? [];
    return `<section class="panel sec"><header class="rh"><h2>Lookups and value sets your templates use <span class="chip info">${fmt(l.length)}</span></h2><div class="row">${w && l.length ? `<button class="btn sm" data-act="x-setall">Select all</button><button class="btn sm pri" data-act="x-setread">${ico('cloud')}Read selected from Oracle</button>` : ''}${can('approve') && l.some(s => s.to_approve) ? `<button class="btn sm pri" data-act="x-setok">Approve all ${fmt(l.reduce((n, s) => n + s.to_approve, 0))} values read from Oracle</button>` : ''}<a class="btn sm" href="#/config/oracle">Review and approve values</a></div></header>
      <p class="small mut">Only approved values check the client's data. A code that is not on the list is reported with the closest match; it is never replaced for you.</p>
      ${l.length ? table(['', 'Name', 'Kind', 'Used by', 'Values here', 'Last read'], l.map(s => [w && s.readable ? `<input type="checkbox" class="setsel" value="${esc(s.name)}" data-kind="${esc(s.kind)}" aria-label="Select ${esc(s.name)}">` : '', `<code>${esc(s.name)}</code>`, s.kind === 'lookup' ? 'Lookup' : `Value set${s.type ? ` (${esc(s.type)})` : ''}`, `<span class="small">${esc(s.fields.slice(0, 3).join(', '))}${s.fields.length > 3 ? ` and ${s.fields.length - 3} more` : ''}</span>`,
        s.readable ? (s.values ? `${fmt(s.approved)} of ${fmt(s.values)} approved${s.approved < s.values ? ' <span class="chip warn">to review</span>' : ''}` : '<span class="chip mut">None yet</span>') : `<span class="small mut">Free entry: checked by length and format only</span>`, `<span class="small">${when(s.read_at)}</span>`])) : empty('No template names a lookup or value set yet')}
      ${X.sets.note ? `<div class="result">${X.sets.note}</div>` : ''}</section>`;
  }

  // ---------------------------------------------------------------- supported operations
  const OPW = { yes: ['ok', 'Yes'], no: ['err', 'No'], unknown: ['mut', 'Not confirmed'] };
  const opChip = v => `<span class="chip ${OPW[v][0]}">${OPW[v][1]}</span>`;
  const src = s => (/^https:\/\/docs\.oracle\.com\//.test(s) ? `<a href="${esc(s)}" target="_blank" rel="noopener">Oracle's guide</a>` : esc(s));
  function operations() {
    const d = X.ops.d; if (!d) return empty('Loading…'); const w = can('work');
    return `${head('Supported operations', 'What Oracle lets a file do with each component. “Not confirmed” means Oracle\'s public guide does not say so: look it up in your Oracle (Data Exchange > View Business Objects > Supported Actions) and record it here. DataWiz only makes a delete file for a component that says Yes.')}
      <section class="panel sec">${d.operations.length ? table(['Component', 'Create', 'Update', 'Delete', 'Restrictions and source', ''], d.operations.map(o => [`<b>${esc(o.component.replace(/([a-z])([A-Z])/g, '$1 $2'))}</b>`, opChip(o.create), opChip(o.update), opChip(o.delete), `<span class="small">${o.restrictions.map(x => `${esc(x)}<br>`).join('')}<span class="mut">${esc(o.basis)}.</span>${o.source ? ` ${src(o.source)}` : ''}${o.entry && !o.entry.approved_by ? '<br><span class="chip warn">A new entry waits for approval</span>' : ''}</span>`,
        `${w ? `<button class="btn sm" data-act="x-opedit" data-c="${esc(o.component)}">Record</button>` : ''}${o.entry && !o.entry.approved_by && can('approve') ? `<button class="btn sm gate" data-act="x-opok" data-id="${esc(o.entry.id)}">${ico('check')}Approve</button>` : ''}`])) : empty('No templates yet', 'Add a template first; its components are listed here.')}</section>`;
  }
  function opForm(c) {
    const o = X.ops.d.operations.find(x => x.component === c), e = o.entry || {}, sel = (id, l, v) => `<div class="field"><label for="${id}">${l}</label><select id="${id}">${opt('unknown', 'Not confirmed', v)}${opt('yes', 'Yes', v)}${opt('no', 'No', v)}</select></div>`;
    modal(`<h2 id="mt">What Oracle allows for ${esc(c)}</h2><p class="small">Record only what you saw in Oracle. An approver confirms it before DataWiz uses it.</p>${sel('xo_c', 'Create', e.can_create || o.create)}${sel('xo_u', 'Update', e.can_update || o.update)}${sel('xo_d', 'Delete', e.can_delete || o.delete)}
      <div class="field"><label for="xo_s">Where you saw it *</label><input id="xo_s" value="${esc(e.source || '')}" placeholder="View Business Objects > ${esc(c)} > Supported Actions"></div><div class="field"><label for="xo_n">Restrictions (optional)</label><input id="xo_n" value="${esc(e.note || '')}"></div>
      <div class="row"><button class="btn pri" data-act="x-opsave" data-c="${esc(c)}">Save</button><button class="btn" data-act="c-no">Cancel</button></div>`, 'xo_c');
  }

  // ---------------------------------------------------------------- reconciliation, value by value
  const RES = { 'Exact Match': 'ok', 'Configured Equivalent': 'info', Mismatch: 'err', 'Missing in Oracle': 'err', 'Unable to Verify': 'warn' };
  const pct = v => (v == null ? '—' : `${v}%`);
  async function loadFR() {
    const r = C.run, f = r.frq ||= { page: 1, size: 50, result: '', component: '', search: '', version: '' }, q = new URLSearchParams(Object.entries(f).filter(([, v]) => v !== ''));
    [r.fr, X.eq] = await Promise.all([api('GET', `/api/configured/${r.id}/field-recon?${q}`), api('GET', '/api/config/equivalences')]);
    clearTimeout(r.frPoll);
    if (r.fr.versions[0]?.status === 'running') r.frPoll = setTimeout(async () => { if (S.cfg !== `cfgrun/${r.id}` || !S.token) return; await loadFR().catch(() => {}); render(); }, 1500);
  }
  function recon(v) {
    const r = C.run, d = r.fr; if (!d || !v.steps.hdl) return '';
    const last = d.versions[0], run = last?.status === 'running', s = d.summary, f = r.frq, p = last?.progress ?? {}, can1 = v.can.work && ['closed', 'map', 'transform'].includes(v.run.stage);
    const tiles = s ? [['Loaded records', fmt(s.loaded)], ['Match', fmt(s.matched)], ['Differ', fmt(s.mismatched)], ['Not in Oracle', fmt(s.missing)], ['Unable to verify', fmt(s.unverified)], ['Load success', pct(s.load_pct)], ['Reconciliation', pct(s.recon_pct)]] : [];
    return `<section class="panel sec cstep" id="fieldrecon"><header class="rh"><h2>Compare every value with Oracle</h2><div class="row">${can1 && !run && (r.rec?.summary.loaded || s) ? `<button class="btn ${s ? '' : 'pri'}" data-act="x-frrun">${ico('shield')}${s ? 'Compare again' : 'Compare with Oracle'}</button>` : ''}${s ? `<button class="btn sm" data-act="c-dl" data-path="/api/configured/${esc(r.id)}/comparison.csv?version=${esc(d.selected)}">${ico('file')}All values (CSV)</button>` : ''}</div></header>
      <p class="small mut">Reads each loaded record back from Oracle and compares it with the client's own file, value by value. Nothing is changed in Oracle or in the file. A loaded record is not called reconciled until its values match.</p>
      ${run ? `<p role="status">Reading from Oracle… ${p.of ? `${fmt(p.done)} of ${fmt(p.of)} records` : ''}</p><div class="bar"><span style="width:${p.of ? Math.max(4, Math.floor((p.done / p.of) * 100)) : 4}%"></span></div>` : ''}
      ${last?.status === 'failed' ? `<div class="errbox" role="alert">The last comparison stopped: ${esc(p.error || 'unknown reason')}. Press the button to continue where it stopped.</div>` : ''}
      ${s ? `<div class="tiles">${tiles.map(([n, x]) => `<div class="tile"><span class="small mut">${n}</span><b>${x}</b></div>`).join('')}</div>
        ${s.values?.unverified ? `<p class="small mut">Oracle does not show ${fmt(s.values.unverified)} of the ${fmt(s.values.total)} values, so they are marked “Unable to Verify”. A record counts as a match when every value Oracle does show is the same.</p>` : ''}
        ${s.read_errors?.length ? `<div class="warnbox">Some records could not be read: ${s.read_errors.map(esc).join('; ')}</div>` : ''}
        <div class="row wrapr"><label class="vh" for="frv">Comparison</label><select id="frv" data-frq="version">${d.versions.filter(x => x.status === 'completed').map(x => opt(x.id, `Comparison ${x.version}, ${when(x.finished_at)}`, d.selected)).join('')}</select>
          <label class="vh" for="frr">Result</label><select id="frr" data-frq="result">${opt('', 'Every result', f.result)}${d.results.map(x => opt(x, x, f.result)).join('')}</select>
          <label class="vh" for="frc">Part</label><select id="frc" data-frq="component">${opt('', 'Every part', f.component)}${d.components.map(x => opt(x, x, f.component)).join('')}</select>
          <form class="cfgsearch" data-form="frq" role="search"><label class="vh" for="frs">Search</label><input id="frs" type="search" placeholder="Record, attribute or value" value="${esc(f.search)}"><button class="btn sm" type="submit">${ico('search')}Search</button></form></div>
        ${d.rows.length ? `${table(['Record', 'Part', 'Attribute', 'Source value', 'Oracle value', 'Result'], d.rows.map(x => [`<b>${esc(x.key)}</b> <span class="small mut">row ${x.row}</span>`, esc(x.component), `<code>${esc(x.attribute)}</code>`, esc(x.source) || '<span class="small mut">(empty)</span>', esc(x.oracle) || '<span class="small mut">(nothing)</span>', `<span class="chip ${RES[x.result] || 'mut'}">${esc(x.result)}</span>${x.rule ? `<br><span class="small mut">${esc(x.rule)}</span>` : ''}`]))}${pager(d.total, d.page, d.size, 'x-frpage')}` : empty('Nothing fits this filter')}` : run ? '' : `<p class="small">${r.rec?.summary.loaded ? 'Not compared yet.' : 'Available once Oracle has loaded something from this migration.'}</p>`}
      ${equivalences()}</section>`;
  }
  function equivalences() {
    const e = X.eq; if (!e) return ''; const ap = can('approve'), vals = e.rows.filter(r => r.kind === 'value' && r.active);
    return fold('equiv', false, 'What counts as the same value', `<p class="small mut">Two values written differently count as equal only by a line switched on here. Each use is named in the report.</p>
      ${table(['Same when', 'Example', 'In use', ''], [...e.kinds.filter(k => k.kind !== 'value').map(k => { const on = k.on || e.rows.some(r => r.kind === k.kind && r.active && !r.component && !r.field); return [esc(k.label), `<span class="small">${esc(k.example)}</span>`, on ? '<span class="chip ok">On</span>' : '<span class="chip mut">Off</span>', ap ? `<button class="btn sm" data-act="x-eq" data-kind="${esc(k.kind)}" data-on="${on ? '' : '1'}">${on ? 'Switch off' : 'Switch on'}</button>` : '']; }),
        ...vals.map(r => [`${esc(r.field)}${r.component ? ` of ${esc(r.component)}` : ''}`, `<span class="small">${esc(r.source_value)} and ${esc(r.oracle_value)}</span>`, '<span class="chip ok">On</span>', ap ? `<button class="btn sm" data-act="x-eq" data-kind="value" data-on="" data-f="${esc(r.field)}" data-c="${esc(r.component)}" data-s="${esc(r.source_value)}" data-o="${esc(r.oracle_value)}">Switch off</button>` : ''])])}
      ${ap ? `<div class="row wrapr"><div class="field"><label for="eqf">Attribute</label><input id="eqf" placeholder="Country"></div><div class="field"><label for="eqs">Client's value</label><input id="eqs"></div><div class="field"><label for="eqo">Oracle's value</label><input id="eqo"></div><button class="btn sm" data-act="x-eqadd">${ico('plus')}These two mean the same</button></div>` : ''}`, 'plain');
  }

  /** People with more than one assignment in this migration's file, so nobody misses them. */
  function assignments(rows) {
    if (!rows?.length) return '';
    return fold('multiasg', true, `People with more than one assignment <span class="chip info">${fmt(rows.length)}</span>`, table(['Person', 'Assignments', 'Dated changes', 'Assignment numbers'], rows.slice(0, 200).map(r => [`<b>${esc(r.person)}</b>`, fmt(r.assignments), fmt(r.changes), `<span class="small">${r.numbers.map(esc).join(', ')}</span>`])));
  }

  // ---------------------------------------------------------------- the dashboard's record counts
  const LATEST = { preparing: 'Being prepared', hdl_ready: 'HDL file ready, not loaded', running: 'Loading', loading: 'Loading' };
  function counts(c) {
    if (!c) return '';
    const t = (n, v, sub, cls = '') => `<div class="kpi ${cls}"><span class="small mut">${n}</span><b>${v}</b><span class="small mut">${sub}</span></div>`;
    return `<div class="panel sec dcard"><h3>Records, every part counted <span class="chip info">${esc(LATEST[c.latest] || String(c.latest).replace(/_/g, ' '))}</span></h3><div class="kpis">
      ${t('Total', fmt(c.total), 'rows in the client\'s files')}${t('Submitted', fmt(c.submitted), 'sent and answered by Oracle')}${t('Loaded', fmt(c.loaded), 'accepted by Oracle', c.loaded ? 'good' : '')}${t('Failed', fmt(c.failed), c.sent_again ? 'refused; corrected and ready to send again' : 'refused by Oracle')}${t('Pending', fmt(c.pending), c.left_out ? `and ${fmt(c.left_out)} left out` : 'not sent yet')}
      ${t('Load success', pct(c.load_pct), 'loaded of submitted')}${t('Reconciled', c.reconciled == null ? '—' : fmt(c.reconciled), c.reconciled == null ? 'not compared yet' : `${fmt(c.matched)} match, ${fmt(c.mismatched)} differ`)}${t('Reconciliation', pct(c.recon_pct), c.recon_pct == null ? 'compare with Oracle first' : `${c.recon_old ? 'older than the latest file; ' : ''}comparison ${c.recon_version}`)}</div></div>`;
  }

  // ---------------------------------------------------------------- clicks
  function click(a, b) {
    const d = b.dataset, r = C.run;
    switch (a) {
      case 'x-fxread': case 'x-fxcode': {
        const component = d.c || $('fxc').value, eff_codes = d.res ? { [d.res]: $('fxeff')?.value } : undefined;
        if (!component) { toast('Choose a component first', 'info'); return true; }
        act('Read flexfields', async () => { X.fx.component = component; const x = await api('POST', '/api/config/flexfields/fetch', { component, eff_codes });
          const need = (x.flexfields || []).find(f => f.needs_code);
          X.fx.note = x.unavailable ? esc(x.message) : `<b>${esc(component)}</b>: ${fmt(x.segments)} fields read. ${fmt(x.added)} new, ${fmt(x.changed)} changed, ${fmt(x.same)} as before. ${esc(x.next || '')}${x.notes?.length ? `<ul class="small">${x.notes.slice(0, 20).map(n => `<li>${esc(n)}</li>`).join('')}</ul>` : ''}
            ${need ? `<div class="row wrapr"><div class="field"><label for="fxeff">Flexfield code of ${esc(need.title)}, from View Business Objects</label><input id="fxeff" placeholder="PER_…_EFF"></div><button class="btn sm" data-act="x-fxcode" data-c="${esc(component)}" data-res="${esc(need.resource)}">Read with this code</button></div>` : ''}`;
          await again(); }); return true; }
      case 'x-fximport': act('Import flexfields', async () => { const f = pickFile('fxf'), x = await api('POST', '/api/config/flexfields/import', { file_name: f.name, content_base64: await fileB64(f) });
        X.fx.note = `<b>${esc(f.name)}</b>: ${fmt(x.segments)} fields. ${fmt(x.added)} new, ${fmt(x.changed)} changed, ${fmt(x.same)} as before. ${esc(x.next)}${x.problems.length ? `<ul class="small">${x.problems.slice(0, 30).map(p => `<li>Row ${esc(p.row)}: ${esc(p.reason)}</li>`).join('')}</ul>` : ''}`; await again(); }); return true;
      case 'x-fxapprove': confirmBox(`Approve ${d.f}?`, 'You confirm that these field names, contexts and value lists are the ones in your Oracle. They can then go into templates, checks and HDL files.', () => act('Approve flexfield', async () => { const x = await api('POST', '/api/config/flexfields/approve', { component: d.c, flexfield_code: d.f }); await again(); toast(`Approved ${x.approved} fields`, 'ok'); }), 'Approve'); return true;
      case 'x-fxdel': confirmBox('Remove the drafts?', 'Fields already approved stay.', () => act('Remove drafts', async () => { await api('POST', '/api/config/flexfields/delete', { component: d.c, flexfield_code: d.f }); await again(); }), 'Remove'); return true;
      case 'x-fxapply': {
        const list = (C.templates || []).filter(t => t.object_name === d.c && t.operation !== 'DELETE'), g = X.fx.d.flexfields.find(x => x.component === d.c && x.flexfield_code === d.f), ctxs = g.contexts.filter(c => c !== 'Global Data Elements');
        if (!list.length) { toast(`Add a ${d.c} template first`, 'info'); return true; }
        modal(`<h2 id="mt">Put ${esc(d.f)} into a template</h2><p class="small">The template gets a new version; the earlier one is kept.</p><div class="field"><label for="fxt">Template</label><select id="fxt">${list.map(t => opt(t.id, t.name)).join('')}</select></div>
          ${ctxs.length ? `<fieldset><legend class="small">Contexts to include</legend>${ctxs.map(c => `<label class="check"><input type="checkbox" class="fxctx" value="${esc(c)}" checked> ${esc(c)}</label>`).join('')}</fieldset>` : ''}
          <div class="row"><button class="btn pri" data-act="x-fxapplygo" data-f="${esc(d.f)}">Add the fields</button><button class="btn" data-act="c-no">Cancel</button></div>`, 'fxt'); return true; }
      case 'x-fxapplygo': act('Add the fields', async () => { const all = [...document.querySelectorAll('.fxctx')], on = all.filter(x => x.checked).map(x => x.value), x = await api('POST', '/api/config/flexfields/apply', { template_id: $('fxt').value, flexfield_code: d.f, ...(all.length ? { contexts: on.length ? on : ['Global Data Elements'] } : {}) }); closeModal(); await again(); toast(`${x.segments} fields added to the template`, 'ok'); }); return true;
      case 'x-setall': { const l = [...document.querySelectorAll('.setsel')], on = l.every(x => x.checked); l.forEach(x => { x.checked = !on; }); return true; }
      case 'x-setok': act('Approve values', async () => { const r = await api('POST', '/api/config/oracle-values/approve', { read_from_oracle: true }); toast(`Approved ${fmt(r.approved)} values`, 'ok'); await again(); }); return true;
      case 'x-setread': { const names = [...document.querySelectorAll('.setsel:checked')].map(x => ({ name: x.value, kind: x.dataset.kind })); if (!names.length) { toast('Select a lookup or value set first', 'info'); return true; }
        act('Read values', async () => { const out = []; for (let i = 0; i < names.length; i += 10) { if (i) toast(`Read ${i} of ${names.length} lists…`, 'info'); out.push(...(await api('POST', '/api/config/value-sets/fetch', { names: names.slice(i, i + 10) })).sets); }
          X.sets.note = `<ul class="small">${out.map(s => `<li><code>${esc(s.name)}</code>: ${s.note ? esc(s.note) : `${fmt(s.values)} values, ${fmt(s.added)} new, ${fmt(s.changed)} changed`}</li>`).join('')}</ul><p class="small mut">New and changed values are drafts: review and approve them next.</p>`; await again(); }); return true; }
      case 'x-delgo': { const w = $('xdel').value.trim(); if (w.toUpperCase() !== X.del.words) { toast(`Type ${X.del.words} to go on`, 'err'); $('xdel').focus(); return true; } const go = X.del.go; X.del = null; closeModal(); go(w); return true; }
      case 'x-opedit': opForm(d.c); return true;
      case 'x-opsave': act('Save', async () => { await api('POST', '/api/config/operation', { component: d.c, can_create: $('xo_c').value, can_update: $('xo_u').value, can_delete: $('xo_d').value, source: $('xo_s').value, note: $('xo_n').value }); closeModal(); await again(); toast('Saved; an approver confirms it', 'ok'); }); return true;
      case 'x-opok': act('Approve', async () => { await api('POST', '/api/config/operation/approve', { id: d.id }); await again(); toast('Approved', 'ok'); }); return true;
      case 'x-frrun': act('Compare with Oracle', async () => { r.frq = null; await api('POST', `/api/configured/${r.id}/field-recon`, {}); await loadFR(); }); return true;
      case 'x-frpage': r.frq.page = Math.max(1, +d.page); act('Load page', loadFR); return true;
      case 'x-eq': case 'x-eqadd': act('Save', async () => { await api('POST', '/api/config/equivalence', a === 'x-eqadd' ? { kind: 'value', field: $('eqf').value.trim(), source_value: $('eqs').value, oracle_value: $('eqo').value } : { kind: d.kind, active: d.on === '1', ...(d.f ? { field: d.f, component: d.c, source_value: d.s, oracle_value: d.o } : {}) }); X.eq = await api('GET', '/api/config/equivalences'); toast('Saved. The next comparison uses it', 'ok'); }); return true;
      case 'x-xok': confirmBox('Approve these mappings?', 'Approved mappings change client codes to Oracle codes when the transformations run. Each change is listed with the mapping and who approved it.', () => act('Approve mappings', async () => { const x = await api('POST', '/api/config/xrefs/approve', { kind: d.kind, ...(d.id ? { ids: [d.id] } : d.xl ? { xlookup: d.xl } : { all: true }) }); C.xrefs = await api('GET', '/api/config/xrefs'); toast(`Approved ${x.approved} mappings${x.own_left ? `; ${x.own_left} of your own need someone else` : ''}`, 'ok'); }), 'Approve'); return true;
      case 'x-xno': act('Withdraw approval', async () => { await api('POST', '/api/config/xrefs/withdraw', { kind: d.kind, ids: [d.id] }); C.xrefs = await api('GET', '/api/config/xrefs'); toast('Approval withdrawn: the mapping no longer changes data', 'ok'); }); return true;
      case 'x-deltpl': confirmBox(`Make a delete template from ${d.name}?`, 'It carries only what identifies a record. Every row of a file used with it is a record to delete from Oracle. Writing the file asks for the number of records, and an approver still approves it.', () => act('Make delete template', async () => { await api('POST', '/api/config/template/delete-version', { template_id: d.id }); await K.loadTemplates(); toast('Delete template made', 'ok'); }), 'Make it'); return true;
    }
    return false;
  }
  /** The typed confirmation before a DELETE file is written: go(words) runs once they are right. */
  function confirmDelete(x, go) {
    X.del = { words: x.words, go };
    modal(`<h2 id="mt">Delete ${fmt(x.records)} record${x.records === 1 ? '' : 's'} from Oracle?</h2><p>This file deletes records. A deleted record cannot be brought back.</p><p class="small">${x.sample.slice(0, 10).map(esc).join(', ')}${x.records > 10 ? ' and more' : ''}</p>
      <div class="field"><label for="xdel">Type <b>${esc(x.words)}</b> to write the file</label><input id="xdel" autocomplete="off"></div><div class="row"><button class="btn danger" data-act="x-delgo">Write the delete file</button><button class="btn" data-act="c-no">Cancel</button></div>`, 'xdel');
  }
  document.addEventListener('change', e => { const t = e.target; if (!S.cfg) return; if (t.id === 'fxc') X.fx.component = t.value; if (t.dataset?.frq) { C.run.frq[t.dataset.frq] = t.value; C.run.frq.page = 1; act('Filter', loadFR); } });
  document.addEventListener('submit', e => { if (e.target.dataset?.form !== 'frq') return; e.preventDefault(); C.run.frq.search = $('frs').value; C.run.frq.page = 1; act('Search', loadFR); });

  window.DWref = { load, click, recon, loadFR, counts, assignments, confirmDelete, screens: { 'config/flexfields': flexfields, 'config/operations': operations } };
})();
