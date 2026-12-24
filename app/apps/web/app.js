// DataWiz web app: an agent-style workspace (timeline + command bar) over the deterministic stage engine, with the classic
// command-center view one click away. No language model drives these screens.
// Plain JavaScript, no build step. Every value from the server is escaped before it reaches the page.
'use strict';
(() => {
  const $ = id => document.getElementById(id);
  const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const fmt = n => (n == null ? '—' : Number(n).toLocaleString());
  const STAGES = [['ingest', 'Read'], ['discover', 'Discover'], ['scope', 'Scope'], ['verify', 'Verify'], ['fix', 'Fix'], ['map', 'Map'], ['transform', 'HDL'], ['upload', 'Upload'], ['results', 'Results'], ['closed', 'Closed']];
  const GATE_LABEL = { scope: 'list of what to move', fixes: 'fixes', mapping: 'column matches', submit: 'send to Oracle' };
  const S = { talk: {}, classic: false, token: (localStorage.getItem('dw.token') || sessionStorage.getItem('dw.token')), me: null, view: null, activity: [], runId: null, busy: false, catalog: {}, chat: { id: null, msgs: [] }, poll: null, seq: 0, live: { runId: null, seq: 0, events: [] }, up: [], folder: '', name: '', projOpen: false, auto: '' };
  const can = what => S.me && ({ work: ['consultant', 'approver', 'admin'], approve: ['approver', 'admin'] }[what] || []).includes(S.me.role);

  function toast(t, kind) {
    const el = $('toast'); const text = String(t ?? '');
    kind ||= /could not|couldn.t|failed|error|refus|not allowed|denied|invalid|missing|too many|: /i.test(text) ? 'err' : /saved|started|done|approved|stopped|sent|loaded|added|connected|copied|signed in|ok\b/i.test(text) ? 'ok' : 'info';
    el.className = `toast on ${kind}`;
    el.innerHTML = `${ico({ err: 'alert', ok: 'okc', info: 'info' }[kind])}<span>${esc(text)}</span><button class="tx" type="button" aria-label="Dismiss">${ico('x')}</button>`;
    el.querySelector('.tx').onclick = () => el.classList.remove('on');
    clearTimeout(toast.t); toast.t = setTimeout(() => el.classList.remove('on'), kind === 'err' ? 8000 : 3600);
  }
  async function api(method, path, body) {
    const r = await fetch(path, { method, headers: { authorization: `Bearer ${S.token}`, ...(body ? { 'content-type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined });
    const j = await r.json().catch(() => ({ error: `HTTP ${r.status}` }));
    if (r.status === 401) { signOut(j.error); throw new Error(j.error); }
    if (!r.ok) throw Object.assign(new Error(j.error || `HTTP ${r.status}`), { status: r.status, code: j.code, extra: j.extra, problems: j.problems });
    return j;
  }
  async function act(label, fn) {
    if (S.busy) return;
    S.busy = true; document.body.classList.add('working');
    const btns = [...document.querySelectorAll('#pg button')].filter(x => !x.disabled);
    btns.forEach(x => { x.disabled = true; });
    let ok = false;
    try { await fn(); ok = true; } catch (err) { toast(`${label}: ${err.message}`); } finally {
      S.busy = false; document.body.classList.remove('working');
      // Redraw only after success; on failure the page keeps what the person typed or ticked.
      if (ok) render(); else btns.forEach(x => { x.disabled = false; });
    }
  }
  function signOut(why) {
    clearTimeout(S.poll); S.seq++;
    localStorage.removeItem('dw.token'); sessionStorage.removeItem('dw.token');
    S.why = why || null; // shown on the sign-in screen, so a person knows why they were signed out
    Object.assign(S, { token: null, me: null, view: null, runs: null, runId: null, activity: [], catalog: {}, chat: { id: null, msgs: [] }, projects: null, ws: null, up: [], live: { runId: null, seq: 0, events: [] } });
    closeAll(); render(); if (why) toast(why);
  }

  // ---------------------------------------------------------------- top bar and routing
  function top() {
    const logo = '<span class="logo"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M4 6h16M4 12h10M4 18h16"/></svg>DataWiz</span>';
    if (!S.me) return logo;
    const p = S.me.project || {}, need = (S.runs || []).filter(r => r.status === 'waiting_approval').length;
    const run = S.runId && (S.runs || []).find(r => r.id === S.runId);
    const here = S.settings ? 'Settings' : S.cfg && window.DWcfg ? window.DWcfg.title() : run ? `${run.ref ? `${run.ref} · ` : ''}${run.name}` : S.runId ? 'Migration' : PAGE_T[S.page] || 'Home';
    const crumbs = [`<a href="#/runs">${ico('home')}<span>${esc(p.name || 'Home')}</span></a>`, ...(run || S.runId ? ['<a href="#/history">Migrations</a>'] : []), `<span aria-current="page">${esc(here)}</span>`];
    return `<nav class="crumbs" aria-label="Breadcrumb">${crumbs.join('<span class="sep" aria-hidden="true">/</span>')}</nav>
      ${p.environment ? `<span class="envtag ${String(p.environment).toLowerCase() === 'prod' || /prod/i.test(p.environment) ? 'prod' : ''}" title="Oracle environment">${esc(String(p.environment).toUpperCase())}</span>` : ''}
      <span class="sp"></span>
      <button class="cmdk-btn" data-act="cmdk" aria-label="Search and commands (Ctrl+K)">${ico('search')}<span>Find anything</span><kbd>Ctrl K</kbd></button>
      <button class="ibtn" data-act="needs" aria-label="${need} migration${need === 1 ? '' : 's'} waiting for you" title="Waiting for you">${ico('bell')}${need ? `<span class="badge">${need > 99 ? '99+' : need}</span>` : ''}</button>
      <button class="ibtn" data-act="theme" aria-label="Switch to ${isDark() ? 'light' : 'dark'} theme" title="Theme (T)">${ico(isDark() ? 'sun' : 'moon')}</button>
      <button class="ibtn" data-act="help" aria-label="Help, tour and shortcuts" title="Help (?)">${ico('help')}</button>
      <button class="btn sm cop" data-act="chat" title="Copilot (C)">${ico('chat')}<span>Copilot</span></button>`;
  }
  function route() {
    if (location.hash === '#/settings') return { settings: true };
    const m = location.hash.match(/^#\/run\/([0-9a-f-]{36})$/i); if (m) return { run: m[1] };
    // Configuration management, configured migrations and reports (cfg.js).
    const c = location.hash.match(/^#\/(config(?:\/[a-z-]+)?|migrate|cfgrun\/[0-9a-f-]{36}|reports|recon)$/i); if (c) return { cfg: c[1].toLowerCase() };
    const pg = { '#/start': 'start', '#/templates': 'templates', '#/history': 'history', '#/projects': 'projects', '#/quick': 'quick' }[location.hash];
    return pg ? { page: pg } : { runs: true };
  }
  window.addEventListener('hashchange', () => { if (S.navOpen) { S.navOpen = false; document.body.classList.remove('navopen'); } load(); });

  // ---------------------------------------------------------------- screens
  function signin() {
    const why = S.why ? `<p class="err-text small" role="alert">${esc(S.why)}.</p>` : '';
    const tokenForm = `<p class="mut small">Paste the session token your administrator issued (<code>npm run dw -- token &lt;tenant&gt; &lt;user&gt;</code>). Single sign-on replaces this later.</p>
      <div class="field"><label for="tok">Session token</label><textarea id="tok" autocomplete="off" spellcheck="false"></textarea></div>
      <button class="btn${S.local?.available ? '' : ' pri'}" data-act="signin">Sign in with token</button>`;
    // On the computer running DataWiz (when its owner turned it on), one click signs that person in; no token to copy.
    return S.local?.available
      ? `<section class="panel signin"><div class="hello" aria-hidden="true">${ico('spark')}</div><h1>Welcome back</h1>${why}
          <p class="mut">Old HR data in, Oracle-ready data out.</p>
          <button class="btn pri" data-act="localsignin">Sign in as ${esc(S.local.name)}</button>
          <details class="subh"><summary class="small">Use a session token instead</summary>${tokenForm}</details></section>`
      : `<section class="panel signin"><div class="hello" aria-hidden="true">${ico('spark')}</div><h1>Sign in</h1>${why}${tokenForm}</section>`;
  }
  function runsScreen(runs) {
    return `<div class="hd"><h1>Migration runs</h1></div>
      ${can('work') ? `<section class="panel sec"><h2>New run</h2><div class="row">
        <div class="field"><label for="rn">Name</label><input id="rn" placeholder="Brightline wave 1"></div>
        <div class="field"><label for="rf">Legacy folder</label>${S.ws?.folders?.length ? `<select id="rf">${S.ws.folders.map(f => `<option value="${esc(f.folder)}">${esc(f.folder)} (${f.supported} of ${f.files} files readable)</option>`).join('')}</select>` : '<input id="rf" value="legacy">'}</div>
        <button class="btn pri" data-act="newrun" ${S.busy ? 'disabled' : ''}>${S.busy ? 'Reading the files…' : 'Start run'}</button></div>
        ${S.ws ? `<p class="small mut">Put each set of legacy files (CSV, Excel, JSON, XML, fixed width) in its own folder under <code>${esc(S.ws.path)}</code>, then refresh this page.${S.ws.folders.length ? '' : ' No folders there yet.'}</p>` : ''}</section>` : ''}
      <section class="panel scroll"><table class="stack"><thead><tr><th>Run</th><th>Stage</th><th>Status</th><th>Started</th></tr></thead><tbody>
      ${runs.map(r => `<tr><td data-l="Run"><a href="#/run/${esc(r.id)}">${r.ref ? `<b class="ref">${esc(r.ref)}</b> ` : ''}${esc(r.name)}</a></td><td data-l="Stage">${esc(stageName(r.current_stage))}</td>
        <td data-l="Status">${statusChip(r.status)}</td><td data-l="Started">${esc(new Date(r.created_at).toLocaleString())}</td></tr>`).join('') || '<tr><td colspan="4" class="mut">No runs yet.</td></tr>'}
      </tbody></table></section>`;
  }
  const stageName = s => (STAGES.find(x => x[0] === s) || [s, s])[1];
  const STATUS_WORDS = { active: 'in progress', waiting_approval: 'needs you', completed: 'done', failed: 'some records failed', closed: 'finished', cancelled: 'stopped' };
  const statusChip = s => `<span class="chip ${{ active: 'info', waiting_approval: 'warn', completed: 'ok', failed: 'err' }[s] || 'mut'}">${esc(STATUS_WORDS[s] || String(s).replace('_', ' '))}</span>`;
  function stageBar(cur) {
    const i = STAGES.findIndex(x => x[0] === cur);
    return `<div class="stages" aria-label="Stages">${STAGES.slice(1).map(([k, l], j) => `<span class="${j + 1 < i ? 'done' : j + 1 === i ? 'cur' : ''}">${l}</span>`).join('')}</div>`;
  }

  function runScreen() {
    const v = S.view, st = v.state, run = st.run;
    const errs = st.issues.filter(i => i.severity === 'error' && i.status === 'open').reduce((n, i) => n + i.n, 0);
    const warns = st.issues.filter(i => i.severity === 'warning' && i.status === 'open').reduce((n, i) => n + i.n, 0);
    const load = v.loading, objs = load?.objects ?? v.results;
    const total = objs?.reduce((n, o) => n + (o.total ?? 0), 0);
    return `<div class="hd"><div><h1>${run.run_no ? `<span class="ref">DW-${String(run.run_no).padStart(4, '0')}</span> ` : ''}${esc(run.name)}</h1><p class="mut small" style="margin:4px 0 0">Folder <code>${esc(run.source_folder)}</code> · started ${esc(new Date(run.created_at).toLocaleString())} · ${statusChip(run.status)}</p></div>
      <span class="sp"></span>${stageBar(v.stage)}</div>
      <div class="kv"><div><b>${fmt(new Set(st.mappings.map(m => m.object_name)).size || v.review?.scope?.length || v.review?.files?.length || Object.keys(v.review?.results || {}).length || objs?.length || null)}</b><span>business objects</span></div>
        <div><b style="color:var(--err)">${fmt(errs)}</b><span>errors open</span></div><div><b>${fmt(warns)}</b><span>warnings open</span></div>
        <div><b>${load ? `${Number(load.percent) || 0}%` : v.results ? '100%' : '—'}</b><span>loaded into Oracle</span></div>
        <div><b>${load ? fmt(load.objects.reduce((n, o) => n + o.remaining, 0)) : fmt(total)}</b><span>${load ? 'records left' : 'records sent'}</span></div></div>
      ${gatebar()}
      <div class="grid"><div>${stageBody()}</div>
        <aside class="panel sec log"><h3 style="margin-bottom:8px">Activity and audit</h3><ul>${groupActivity(S.activity).map(a => `<li><time>${esc(new Date(a.at).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }))}</time><span><b>${esc(a.who)}</b> ${esc(a.action.replace(/^tool\./, '').replace(/[._]/g, ' '))}${a.n > 1 ? ` <span class="mut">×${a.n}</span>` : ''}</span></li>`).join('') || '<li class="mut">Nothing yet.</li>'}</ul></aside></div>`;
  }
  // Consecutive identical entries (same person, same action) show once with a count.
  // The audit trail in plain words: who did what, newest first, grouped by day. Routine bookkeeping is folded away.
  const GATE_WORDS = { scope: 'the list of what to move', fixes: 'the fixes', mapping: 'the column matches', submit: 'sending to Oracle' };
  function auditWords(a) {
    const gate = String(a.target || '').split('/')[1];
    const m = {
      'tool.create_run': ['spark', 'started this migration'], 'file.uploaded': ['upload', 'added a file'], 'tool.register_files': ['file', 'read the files'],
      'tool.save_scope': ['search', 'worked out what is in the files'], 'scope.edited': ['search', 'changed what to move'],
      'tool.save_issues': ['shield', 'checked every record for problems'], 'fixes.chosen': ['shield', 'chose how to fix the problems'], 'tool.resolve_issue': ['check', 'sorted out a problem', 'quiet'],
      'tool.save_mappings': ['link', 'matched the columns to Oracle'], 'mapping.edited': ['link', 'changed a column match'],
      'mapping.remembered': ['spark', 'remembered the matches for next time', 'quiet'], 'tool.remember_approved_mappings': ['spark', 'remembered the matches for next time', 'quiet'],
      'tool.advance_stage': ['spark', 'moved on to the next step', 'quiet'], 'approval.approved': ['check', `approved ${GATE_WORDS[gate] || 'a step'}`],
      'approval.rejected': ['x', `sent back ${GATE_WORDS[gate] || 'a step'}`, 'warn'], 'run.rewound': ['x', 'went back a step', 'warn'],
      'hdl.written': ['file', 'got the file ready for Oracle'], 'hdl.downloaded': ['file', 'downloaded the HDL file'], 'oracle.submitting': ['cloud', 'started sending the file to Oracle'], 'oracle.submitted': ['cloud', 'Oracle received the file'],
      'oracle.completed': ['check', 'Oracle finished loading'], 'oracle.completed_with_errors': ['flag', "Oracle finished, but some records didn't go in", 'warn'],
      'oracle.failed': ['x', 'Oracle could not load the file', 'err'], 'oracle.results_collected': ['list', 'collected the results from Oracle', 'quiet'],
      'oracle.counts_refreshed': ['list', 'refreshed the numbers from Oracle', 'quiet'], 'run.correction_started': ['spark', 'started fixing the records that failed']
    }[a.action];
    return m ? { icon: m[0], text: m[1], tone: m[2] || '' } : { icon: 'list', text: String(a.action).replace(/^tool\./, '').replace(/[._]/g, ' '), tone: 'quiet' };
  }
  function historyBody(list) {
    if (!list?.length) return '<p class="mut">Nothing has happened yet.</p>';
    const person = w => w && !/^(system|orchestrator|oracle-hcm-mcp|files-mcp|store-mcp|copilot|user:)/i.test(w);
    const all = list.map(a => ({ ...a, w: auditWords(a) })), shown = S.histAll ? all : all.filter(a => a.w.tone !== 'quiet');
    const rows = groupActivity(shown.map(a => ({ ...a, action: a.w.text }))), hidden = all.length - shown.length;
    const more = hidden || S.histAll ? `<p class="small"><button class="lnk" data-act="histall">${S.histAll ? 'Show only the main events' : `Show every step (${fmt(hidden)} more)`}</button></p>` : '';
    let day = '';
    return `${more}<ol class="hist">${rows.map((x, i) => {
      const d = new Date(x.at), dl = d.toLocaleDateString([], { weekday: 'long', day: 'numeric', month: 'long' });
      const head = dl !== day ? `<li class="day">${esc((day = dl))}</li>` : '';
      const me = person(x.who), who = me ? x.who : 'DataWiz', next = rows[i + 1];
      const last = !next || new Date(next.at).toLocaleDateString([], { weekday: 'long', day: 'numeric', month: 'long' }) !== dl;
      return `${head}<li class="ev ${me ? 'person' : ''} ${x.w.tone} ${last ? 'last' : ''}"><span class="av" aria-hidden="true">${me ? esc(who.slice(0, 1).toUpperCase()) : ico(x.w.icon)}</span>
        <span class="txt"><b>${esc(who)}</b> ${esc(x.w.text)}${x.n > 1 ? ` <small>${fmt(x.n)} times</small>` : ''}</span>
        <time datetime="${esc(x.at)}">${esc(d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }))}</time></li>`;
    }).join('')}</ol>`;
  }
  function groupActivity(list) {
    const out = [];
    for (const a of list) { const p = out[out.length - 1]; if (p && p.who === a.who && p.action === a.action) p.n++; else out.push({ ...a, n: 1 }); }
    return out;
  }
  function gatebar() { const g = gateParts(); return `<div class="gatebar"><span class="chip info">Next</span><b>${g.text}</b><span class="sp"></span>${g.btns}</div>`; }
  function gateParts() {
    const v = S.view, w = v.waiting_for, busy = S.busy ? 'disabled' : '';
    if (w === 'columns') return { text: 'Check how your columns are matched, then confirm.', btns: '' };
    if (w === 'paused') return { text: 'Paused to reprepare the file.', btns: '' };
    let text, btns = '';
    if (w) {
      text = { scope: 'Check what I found in your files, then tell me it looks right.', fixes: v.review.open_errors ? `${v.review.open_errors} problems need your decision first.` : 'No problems left. Give me the go-ahead to carry on.',
        mapping: 'Check how I matched your columns, change anything that is wrong, then confirm.', submit: 'The file is ready. Confirming sends exactly this file to Oracle.' }[w];
      const yes = { scope: 'Looks right', fixes: 'Looks good', mapping: 'Matches look right', submit: 'Send to Oracle' }[w];
      if (can('approve')) btns += `<button class="btn" data-act="reject" data-g="${w}" ${busy}>Not yet</button><button class="btn gate" data-act="approve" data-g="${w}" ${busy || (w === 'fixes' && v.review.open_errors ? 'disabled title="Sort out the problems first"' : '')}>${esc(yes)}</button>`;
      else text += ' Someone who can approve needs to confirm it.';
      if (can('work') && w !== 'fixes') btns = `<button class="btn" data-act="continue" ${busy}>Refresh</button>` + btns;
      if (can('work') && w === 'fixes') btns = `<button class="btn" data-act="recheck" ${busy} title="Read your files and your Oracle instance's values again">Check again</button>` + btns;
    } else if (v.loading) text = `Sending to Oracle · ${Number(v.loading.percent) || 0}%`;
    else if (v.results) text = 'Finished. Click a number to see the records.';
    else { text = 'Ready for the next step.'; if (can('work')) btns = `<button class="btn pri" data-act="continue" ${busy}>${S.busy ? 'On it…' : 'Carry on'}</button>`; }
    // Approvers can send a run back (before anything is submitted), for example to change an approved scope.
    const back = ['scope', 'fix', 'map'].filter(st => STAGES.findIndex(x => x[0] === st) < STAGES.findIndex(x => x[0] === v.stage));
    if (can('approve') && back.length && ['fix', 'map', 'transform'].includes(v.stage))
      btns += `<span class="row"><label class="small" for="rwto">Go back to</label><select id="rwto">${back.map(st => `<option value="${st}">${esc(stageName(st))}</option>`).join('')}</select><button class="btn sm" data-act="rewind" ${busy}>Go back</button></span>`;
    // Approvers can stop a migration that was never sent to Oracle (a test, a wrong file); it keeps its history.
    if (can('approve') && !v.cancelled && !v.loading && !v.results && v.stage !== 'upload')
      btns += `<button class="btn sm ghost" data-act="cancelrun" ${busy} title="Stop this migration; nothing has been sent to Oracle">Stop this migration</button>`;
    if (v.cancelled) { text = 'Stopped. Nothing from this migration was sent to Oracle; start a new one to load these files.'; btns = ''; }
    return { text, btns };
  }
  function stageBody() {
    const v = S.view;
    if (v.waiting_for === 'columns') return columnsBody(v.review);
    if (v.waiting_for === 'paused') return pausedBody();
    if (v.waiting_for === 'scope') return scopeBody(v.review);
    if (v.waiting_for === 'fixes') return (v.state.run.guided ? validationPanel() : '') + fixBody(v.review);
    if (v.waiting_for === 'mapping') return mapBody(v.review);
    if (v.waiting_for === 'submit') return v.state.run.guided ? hdlReview() + submitBody({ ...v.review, preview: null }) : submitBody(v.review); // the guided review pages through the lines itself
    if (v.loading) return loadBody(v.loading);
    if (v.results) return resultsBody(v.results);
    return '<section class="panel sec"><p class="mut">Nothing to review at this stage.</p></section>';
  }
  function scopeBody(r) {
    const sug = Object.fromEntries((r.suggestions || []).map(s => [s.path, s]));
    const edit = can('work'), all = [...r.scope.map(x => ({ ...x, on: true })), ...(r.excluded || []).map(x => ({ ...x, on: false }))];
    const box = x => (edit ? `<input type="checkbox" data-scope="${esc(x.object)}" ${x.on ? 'checked' : ''} aria-label="Migrate ${esc(x.object)}"> ` : '');
    r = { ...r, scope: all };
    return `<section class="panel sec scroll"><h2>What I found</h2>${edit ? '<p class="small mut">Untick anything to leave it out this time.</p>' : ''}<table class="stack"><thead><tr><th>What it is</th><th>Your file</th><th class="n">Records</th><th>How sure I am</th><th>Could also be</th></tr></thead><tbody>
      ${r.scope.map(s => { const g = sug[s.path]; return `<tr class="${s.on ? '' : 'mut'}"><td data-l="What">${box(s)}<b>${esc(s.object)}</b><div class="small mut">order ${esc(g?.best?.load_wave ?? '')}</div></td><td data-l="Your file"><code>${esc(s.path)}</code></td>
        <td class="n" data-l="Records">${fmt(g?.rows)}</td><td data-l="How sure I am">${conf(g?.best?.confidence)}</td><td data-l="Could also be" class="small mut">${esc((g?.alternatives || []).map(a => a.object_name).join(', ') || '—')}</td></tr>`; }).join('')}
      </tbody></table>${edit ? `<button class="btn sm" data-act="savescope" ${S.busy ? 'disabled' : ''}>Save scope</button>` : ''}</section>`;
  }
  const conf = c => (c == null ? '—' : `<span class="conf"><i style="width:${Math.max(0, Math.min(100, c))}%;background:${c >= 75 ? 'var(--ok)' : c >= 50 ? 'var(--warn)' : 'var(--err)'}"></i></span>${Math.round(c)}`);

  // Fix round: one card per open finding, each with the choices that fit it.
  function fixBody(r) {
    const card = i => {
      const sev = i.severity === 'error' ? 'err' : 'warn', d = `data-code="${esc(i.code)}"`;
      const masked = (i.missing_values || []).some(x => /…|\*/.test(String(x)));
      const opts = [];
      // Values the field can take, from the Oracle instance (or the allowed codes): picked from a list, or typed.
      if (i.rule_id === 'NOT_IN_ORACLE' && i.closest && i.options?.length) { const best = [...new Set(Object.values(i.closest && i.options?.length).filter(Boolean))]; if (best.length) i.options = [...best, ...i.options.filter(o => !best.includes(o))]; }
      const listId = i.options?.length ? `ov-${esc(i.code)}` : '';
      const list = (listId ? ` list="${listId}" placeholder="${esc(i.options_from === 'oracle' ? `pick one of ${i.options.length} from Oracle, or type` : i.options_from === 'load' ? `pick one of ${i.options.length} in this load, or type` : 'pick a code, or type')}"` : '') + (i.suggested ? ` value="${esc(i.suggested.value)}"` : '');
      const dl = listId ? `<datalist id="${listId}">${i.options.map(o => `<option value="${esc(o)}">`).join('')}</datalist>` : '';
      const from = listId ? `<select class="pick" aria-label="Choose a value"><option value="">${i.options_from === 'oracle' ? `Choose from your Oracle instance (${fmt(i.options.length)})` : i.options_from === 'load' ? `Choose from this load (${fmt(i.options.length)})` : `Choose an allowed code (${fmt(i.options.length)})`}…</option>${i.options.map(o => `<option>${esc(o)}</option>`).join('')}</select>` : '';
      // New identifiers (codes and source system IDs a record gets for the first time): DataWiz can make them up, uniquely.
      const gen = i.generate && can('work') ? `<button class="btn sm" data-act="editrecs" data-path="${esc(i.file_path)}" data-col="${esc(i.column || i.attribute?.split('.').pop() || '')}" ${i.records?.length ? `data-recs="${esc(JSON.stringify(i.records.slice(0, 100)))}"` : ''} data-code="${esc(i.code)}" data-gen="1">${ico('spark')}Suggest unique values</button><span class="small mut optsfrom">This is a new identifier for each record, not a value Oracle already has; DataWiz suggests one per record from the record's own details, and you can change any of them.</span>` : '';
      if (i.auto_fixable) opts.push(`<label><input type="checkbox" data-c="auto" ${d}> Apply the recommended fix</label>`);
      if (i.rule_id === 'REQUIRED_MISSING' || i.rule_id === 'COUNTRY_REQUIRED') opts.push(`<label>One value for all records: <input type="text" data-c="const" ${d} data-attr="${esc(i.needs_value)}" data-path="${esc(i.file_path)}" aria-label="Value for ${esc(i.needs_value)}"${list}>${from}</label>${gen}`);
      if (i.rule_id === 'REFERENCE_MISSING' && i.ref_key && !masked) opts.push(`<label><input type="checkbox" data-c="ref" ${d} data-key="${esc(i.ref_key)}" data-vals="${esc(JSON.stringify(i.missing_values))}"> These ${esc(i.missing_values.length)} values already exist in Oracle</label>`);
      if (i.rule_id === 'REQUIRED_BLANK' && i.records?.length) opts.push(`<label>Fill the blanks${i.records_truncated ? ' (first 1,000)' : ''} with: <input type="text" data-c="fill" ${d} data-path="${esc(i.file_path)}" data-col="${esc(i.column)}" data-recs="${esc(JSON.stringify(i.records))}"${list}>${from}</label>${i.rule_id === 'REQUIRED_BLANK' ? gen : ''}`);
      if (i.rule_id === 'WRONG_SET' && i.set_column && i.records?.length) { const to = Object.values(i.set_of || {})[0]?.[0]; if (to) opts.push(`<label>Or change ${esc(i.set_attribute.split('.').pop())} to <input type="text" data-c="fill" ${d} data-path="${esc(i.file_path)}" data-col="${esc(i.set_column)}" data-recs="${esc(JSON.stringify(i.records))}" value="" placeholder="${esc(to)}"></label>`); }
      if (['REFERENCE_MISSING', 'LOOKUP_VALUE', 'NOT_IN_ORACLE', 'WRONG_SET', 'NOT_ACTIVE_ON_DATE', 'ORPHAN_RECORD'].includes(i.rule_id) && i.records?.length && listId && i.column) opts.push(`<label>Replace them with: <input type="text" data-c="fill" ${d} data-path="${esc(i.file_path)}" data-col="${esc(i.column)}" data-recs="${esc(JSON.stringify(i.records))}"${list}>${from}</label>`);
      if (i.rule_id === 'DUPLICATE_KEY') opts.push(gen);
      if (i.records?.length && !i.auto_fixable) opts.push(`<label><input type="checkbox" data-c="exclude" ${d} data-path="${esc(i.file_path)}" data-recs="${esc(JSON.stringify(i.records))}"> Do not migrate these ${fmt(i.records.length)} records${i.records_truncated ? ' (first 1,000)' : ''}</label>`);
      if (i.severity === 'warning') opts.push(`<label><input type="checkbox" data-c="ignore" ${d}> Ignore this warning</label>`);
      // Or change the values record by record, right here.
      if (i.records?.length && i.column) opts.push(`<button class="btn sm" data-act="editrecs" data-path="${esc(i.file_path)}" data-col="${esc(i.column)}" data-recs="${esc(JSON.stringify(i.records.slice(0, 100)))}" data-code="${esc(i.code)}">${ico('file')}Edit these ${fmt(Math.min(i.records.length, 100))} records</button>`);
      else if (i.rule_id === 'REQUIRED_MISSING' && i.needs_value) opts.push(`<button class="btn sm" data-act="editrecs" data-path="${esc(i.file_path)}" data-col="${esc(i.needs_value.split('.').pop())}" data-code="${esc(i.code)}">${ico('file')}Enter a value per record</button>`);
      const fileName = String(i.file_path || '').split('/').pop();
      return `<div class="iss ${sev}"><div class="hd"><span class="chip ${sev}">${esc(i.severity)}</span><b>${esc(i.title)}</b><span class="small mut">${esc(i.object_name)} · ${esc(fileName)} · ${fmt(i.affected_rows)} records · ${esc(i.code)}</span></div>
        ${i.detail ? `<div class="small"><b>What's wrong:</b> ${esc(i.detail)}</div>` : ''}<div class="rec"><b>How to fix:</b> ${esc(i.recommendation)}</div>
        ${i.suggested ? `<div class="small sugg">${ico('spark')} Suggested: <b>${esc(i.suggested.value)}</b>, ${esc(i.suggested.why)}. It is filled in below; change it if it's wrong.</div>` : ''}
        ${i.sample?.length ? `<div class="sample">Records ${i.sample.map(s => `${esc(s.record)}${s.value !== undefined ? ` (${esc(s.value)})` : ''}`).join(', ')}${i.records?.length && can('work') ? ` · <button class="lnk" data-act="rows" data-path="${esc(i.file_path)}" data-rec="${esc(i.records[0])}">view records</button>` : ''}</div>` : ''}
        ${can('work') ? `<div class="choices">${opts.join('') || '<span class="mut">Fix this in the legacy source and start a new run.</span>'}${dl}</div>` : ''}</div>`;
    };
    const errs = r.issues.filter(i => i.severity === 'error'), warns = r.issues.filter(i => i.severity !== 'error');
    return `<section class="panel sec"><h2>Problems found</h2>
      <p class="small mut">${r.rounds ? `${r.rounds} fix rounds applied. ` : ''}Your choices are applied to copies of the files; the originals never change. Everything is checked again after each round.</p>
      ${can('work') && r.files?.length ? `<div class="row editfiles"><span class="small">Edit the data yourself:</span>${r.files.map(f => `<button class="btn sm" data-act="editrecs" data-path="${esc(f.path)}">${ico('file')}${esc(String(f.path).split('/').pop())}</button>`).join('')}</div>` : ''}
      ${errs.map(card).join('')}${warns.length ? `<h3 style="margin:14px 0 8px">Warnings</h3>${warns.map(card).join('')}` : ''}
      ${!r.issues.length ? '<p>No open findings.</p>' : ''}
      ${can('work') && r.issues.length ? `<div class="applybar"><button class="btn pri" data-act="applyfixes" ${S.busy ? 'disabled' : ''}>${S.busy ? 'Applying and re-checking…' : 'Apply my choices'}</button><span class="small mut">Choices are recorded in the audit log.</span></div>` : ''}</section>`;
  }
  // The record editor: a file's records as a grid of editable cells. Only changed cells are sent, as edits in a fix round,
  // so everything is checked again at once. Personal values arrive masked; typing in such a cell replaces the value.
  async function openEditor(o) {
    const q = o.records?.length ? `records=${o.records.join(',')}` : `offset=${o.offset || 0}&n=50`;
    const r = await api('GET', `/api/runs/${S.runId}/rows?path=${encodeURIComponent(o.path)}&${q}`);
    const keep = S.ed && S.ed.path === o.path ? S.ed.changes : new Map();
    S.ed = { ...o, data: r, changes: keep };
    if (o.generate) suggestKeys(false);
    drawer(`Edit ${String(o.path).split('/').pop()}`, editorBody());
  }
  // Meaningful unique identifiers: a prefix for the kind of record, words from the record's own name or description,
  // and its record number (so no two records in the file get the same one). They are suggestions: every cell stays editable.
  function suggestKeys(repaint) {
    const { data: r, col, generate: g = { prefix: 'REC', max: 30 }, changes } = S.ed; if (!col) return;
    const nameCol = r.columns.find(c => c !== col && /name|title|descr|description|label/i.test(c) && !(r.pii || []).includes(c))
      || r.columns.find(c => c !== col && !(r.pii || []).includes(c) && r.rows.some(x => x[c] && /[A-Za-z]/.test(x[c])));
    const seen = new Map(); for (const row of r.rows) { const v = row[col]; if (v) seen.set(v, (seen.get(v) || 0) + 1); }
    r.rows.forEach((row, k) => {
      const rec = r.records[k], key = `${rec}\u0001${col}`, cur = changes.has(key) ? changes.get(key) : row[col];
      if (cur && seen.get(cur) === 1 && !S.ed.forceGen) return; // keep a value that is already unique
      const words = String(row[nameCol] ?? '').toUpperCase().replace(/[^A-Z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 18).replace(/_+$/, '');
      const v = [g.prefix, words, String(rec).padStart(3, '0')].filter(Boolean).join('_').slice(0, g.max || 30);
      changes.set(key, v);
    });
    S.ed.forceGen = true; // a second press regenerates every record
    if (repaint) drawer(`Edit ${String(S.ed.path).split('/').pop()}`, editorBody());
  }
  function editorBody() {
    const { data: r, col, records, offset = 0, changes } = S.ed;
    const cols = [...new Set([...(col ? [col] : []), ...r.columns])];
    const pii = new Set(r.pii || []);
    const cell = (rec, c, v) => { const k = `${rec}\u0001${c}`, val = changes.has(k) ? changes.get(k) : v ?? '';
      return `<td class="${c === col ? 'focus' : ''}${pii.has(c) ? ' pii' : ''}"><input class="cell${changes.has(k) ? ' changed' : ''}" data-rec="${rec}" data-col="${esc(c)}" value="${esc(val)}" aria-label="${esc(c)} of record ${rec}"${c === col && S.ed.options?.length ? ' list="edopts"' : ''}${pii.has(c) ? ' title="Personal value hidden; type to replace it"' : ''}></td>`; };
    const pages = !records?.length && r.total > 50 ? `<div class="row small"><button class="btn sm" data-act="edpage" data-off="${Math.max(0, offset - 50)}" ${offset ? '' : 'disabled'}>Previous</button>
      <span>Records ${fmt(offset + 1)}–${fmt(Math.min(offset + 50, r.total))} of ${fmt(r.total)}</span><button class="btn sm" data-act="edpage" data-off="${offset + 50}" ${offset + 50 < r.total ? '' : 'disabled'}>Next</button></div>` : '';
    return `<p class="small mut">${records?.length ? `The ${fmt(r.records.length)} records this problem is about.` : `All ${fmt(r.total)} records.`} Change any value, then save: the changes go into the copy of your file (never the original) and everything is checked again.${r.masked && pii.size ? ' Personal values are hidden; type in such a cell to replace it.' : ''}</p>
      ${col ? `<div class="row small fillrow"><label>Set <b>${esc(col)}</b> for all records shown to <input id="edfill" autocomplete="off"${S.ed.options?.length ? ' list="edopts"' : ''}>${S.ed.options?.length ? `<select class="pick" aria-label="Choose a value"><option value="">Choose from your Oracle instance (${fmt(S.ed.options.length)})…</option>${S.ed.options.map(o => `<option>${esc(o)}</option>`).join('')}</select>` : ''}</label><button class="btn sm" data-act="edfill">Fill</button>
        ${S.ed.generate ? `<button class="btn sm" data-act="edgen">${ico('spark')}Suggest unique values</button>` : ''}</div>
        ${S.ed.generate ? '<p class="small mut">Suggested values are filled in (highlighted): a prefix, words from the record\'s name and its record number, so each is unique. Change any of them before saving.</p>' : ''}` : ''}
      ${S.ed.options?.length ? `<datalist id="edopts">${S.ed.options.map(o => `<option value="${esc(o)}">`).join('')}</datalist>` : ''}
      ${pages}
      <div class="scroll edgrid"><table><thead><tr><th>Record</th>${cols.map(c => `<th class="${c === col ? 'focus' : ''}">${esc(c)}</th>`).join('')}</tr></thead><tbody>
        ${r.rows.map((row, k) => `<tr><td class="n">${fmt(r.records[k])}</td>${cols.map(c => cell(r.records[k], c, row[c])).join('')}</tr>`).join('')}
      </tbody></table></div>
      <div class="applybar"><button class="btn pri" data-act="edsave">Save changes and check again</button><span class="small mut" id="edcount">${changes.size ? `${fmt(changes.size)} changed` : 'No changes yet'}</span></div>`;
  }
  document.addEventListener('input', e => {
    const t = e.target; if (!S.ed || !t.matches?.('#drawer input.cell')) return;
    S.ed.changes.set(`${t.dataset.rec}\u0001${t.dataset.col}`, t.value); t.classList.add('changed');
    const n = $('edcount'); if (n) n.textContent = `${fmt(S.ed.changes.size)} changed`;
  });

  function collectFixes() {
    const c = { codes: [], constants: [], cell_edits: [], exclude_records: [], ignore: [], reference_data: {} };
    for (const el of document.querySelectorAll('.choices [data-c]')) {
      const k = el.dataset.c, on = el.type === 'checkbox' ? el.checked : el.value.trim() !== '';
      if (!on) continue;
      if (k === 'auto') c.codes.push(el.dataset.code);
      if (k === 'ignore') c.ignore.push(el.dataset.code);
      if (k === 'const') c.constants.push({ path: el.dataset.path, attribute: el.dataset.attr, value: el.value.trim() });
      if (k === 'fill') for (const record of JSON.parse(el.dataset.recs)) c.cell_edits.push({ path: el.dataset.path, record, column: el.dataset.col, value: el.value.trim() });
      if (k === 'exclude') c.exclude_records.push({ path: el.dataset.path, records: JSON.parse(el.dataset.recs) });
      if (k === 'ref') c.reference_data[el.dataset.key] = [...new Set([...(c.reference_data[el.dataset.key] || []), ...JSON.parse(el.dataset.vals)])];
    }
    return c;
  }

  // Mapping: one table per business object; a changed row is saved with the person as its origin.
  function mapBody(r) {
    const by = {};
    for (const m of r.mappings) (by[`${m.object_name}\u0001${m.source_path}`] ||= []).push(m);
    return `<section class="panel sec"><h2>Column matches</h2>${Object.entries(by).map(([k, rows]) => {
      const [obj, path] = k.split('\u0001'), attrs = S.catalog[obj]?.attributes || [];
      const missing = r.missing_required?.[path] || [], unmapped = r.unmapped_columns?.[path] || [];
      return `<h3 style="margin:14px 0 6px">${esc(obj)} <span class="small mut">from <code>${esc(path)}</code></span></h3>
        ${missing.length ? `<p class="small err-text">Required without a source: ${esc(missing.join(', '))}</p>` : ''}
        <div class="scroll"><table data-obj="${esc(obj)}" data-path="${esc(path)}"><thead><tr><th>Your column</th><th>Oracle field</th><th>Change made</th><th>How sure I am</th><th>Source</th></tr></thead><tbody>
        ${rows.map((m, n) => `<tr data-n="${n}"><td><code>${esc(m.source_field)}</code></td><td>${can('work') && attrs.length ? `<select data-act-change="maprow" aria-label="Oracle attribute for ${esc(m.source_field)}">
            ${attrs.some(a => a.path === m.target_attribute) ? '' : `<option selected>${esc(m.target_attribute)}</option>`}${attrs.map(a => `<option value="${esc(a.path)}" ${a.path === m.target_attribute ? 'selected' : ''}>${esc(a.path)}${a.required ? ' *' : ''}</option>`).join('')}<option value="">(do not map)</option></select>` : `<code>${esc(m.target_attribute)}</code>`}</td>
          <td class="small">${esc(m.transform)}</td><td>${conf(Number(m.confidence))}</td><td class="small mut">${esc(m.origin)}</td></tr>`).join('')}
        </tbody></table></div>
        ${unmapped.length ? `<p class="small mut">Not used: ${esc(unmapped.join(', '))}</p>` : ''}
        ${can('work') ? `<button class="btn sm" data-act="savemap" data-obj="${esc(obj)}" data-path="${esc(path)}" ${S.busy ? 'disabled' : ''}>Save ${esc(obj)} mapping</button>` : ''}`;
    }).join('')}</section>`;
  }
  function submitBody(r) {
    return `<section class="panel sec"><h2>Ready to send to Oracle</h2>
      <p class="small">Zip <code>${esc(r.zip?.path)}</code><br>SHA-256 <code>${esc(r.zip?.sha256)}</code></p>
      ${r.zip && can('work') ? `<p><button class="btn sm" data-act="dlzip">${ico('file')}Download the HDL file</button></p>` : ''}
      <div class="scroll"><table class="stack"><thead><tr><th>What it is</th><th class="n">Records</th><th class="n">Ready</th><th class="n">Left out</th></tr></thead><tbody>
      ${Object.entries(r.results || {}).map(([o, x]) => `<tr><td data-l="What"><b>${esc(o)}</b></td><td class="n" data-l="Records">${fmt(x.records)}</td><td class="n" data-l="Ready">${fmt(x.written)}</td><td class="n" data-l="Left out">${x.rejected ? `<span class="chip warn">${fmt(x.rejected)}</span>` : '0'}</td></tr>`).join('')}
      </tbody></table></div>
      ${r.unproven?.length ? `<p class="small warn">Not yet proven on an Oracle pod: <b>${r.unproven.map(esc).join(', ')}</b>. DataWiz writes these with Oracle's documented HDL attributes; load them to a TEST instance first and check the results.</p>` : ''}
      ${r.notes?.length ? `<h3 style="margin:14px 0 6px">Notes</h3><ul class="small">${r.notes.map(n => `<li>${esc(n.note)} (${fmt(n.count)})</li>`).join('')}</ul>` : ''}
      ${r.source_system_owner ? `<p class="small">Source system owner: <code>${esc(r.source_system_owner)}</code> <span class="mut">(must exist in the pod's HRC_SOURCE_SYSTEM_OWNER lookup; change it in Settings)</span></p>` : ''}</section>
      ${r.mappings?.length ? `<section class="panel sec"><h2>How your columns are matched</h2><div class="scroll"><table class="stack"><thead><tr><th>What it is</th><th>Your column</th><th>Oracle field</th><th>Change made</th></tr></thead><tbody>
        ${r.mappings.map(m => `<tr><td data-l="What">${esc(m.object_name)}</td><td data-l="Your column"><code>${esc(m.source_field)}</code></td><td data-l="Oracle field">${esc(m.target_attribute)}</td><td data-l="Change made" class="small">${esc(m.transform)}</td></tr>`).join('')}
        </tbody></table></div></section>` : ''}
      ${r.preview ? `<section class="panel sec"><h2>What Oracle will receive</h2>
        <p class="small mut">Exactly what Oracle will get${r.preview.files?.some(f => f.masked_columns) ? '; sensitive columns are shown as •••' : ''}.</p>
        ${r.preview.error ? `<p class="err-text small">${esc(r.preview.error)}</p>` : r.preview.files.map(f => `<h3 class="subh">${esc(f.name)} <span class="small mut">${fmt(f.total_lines)} lines${f.total_lines > f.lines.length ? `, first ${fmt(f.lines.length)} shown` : ''}</span></h3>
          <pre class="dat">${esc(f.lines.join('\n'))}</pre>`).join('')}</section>` : ''}`;
  }
  function loadBody(l) {
    return `<section class="panel sec"><h2>Sending to Oracle</h2><div class="bar big" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${Number(l.percent) || 0}" aria-label="Overall load"><i style="width:${Number(l.percent) || 0}%"></i></div>
      <div class="scroll" style="margin-top:12px"><table class="stack"><thead><tr><th>What it is</th><th>Now</th><th>Progress</th><th class="n">Went in</th><th class="n">Didn't go in</th><th class="n">Left</th></tr></thead><tbody>
      ${l.objects.map(o => `<tr><td data-l="What"><b>${esc(o.object)}</b></td><td data-l="Now">${esc(o.phase)}</td><td data-l="Progress"><div class="bar ${o.percent >= 100 ? 'ok' : ''}" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${Number(o.percent) || 0}" aria-label="${esc(o.object)}"><i style="width:${Number(o.percent) || 0}%"></i></div></td>
        <td class="n" data-l="Went in">${fmt(o.loaded)}</td><td class="n" data-l="Didn't go in">${o.failed ? `<span class="chip err">${fmt(o.failed)}</span>` : '0'}</td><td class="n" data-l="Still to go">${fmt(o.remaining)}</td></tr>`).join('')}
      </tbody></table></div></section>`;
  }
  // Records that didn't go in: Oracle counts a record of a refused file as not loaded, not as failed.
  const notIn = o => Math.max(Number(o.failed) || 0, (Number(o.total) || 0) - (Number(o.loaded) || 0));
  const anyNotIn = objs => (objs || []).some(o => notIn(o) > 0);
  function resultsBody(objs) {
    // Why the rest didn't go in, read from Oracle as soon as the results show it (no click needed).
    if (anyNotIn(objs) && can('work') && S.whyFor !== S.runId) {
      S.whyFor = S.runId; S.why = null;
      const id = S.runId;
      api('GET', `/api/runs/${id}/resolution`).then(r => { if (S.runId === id) { S.why = r; S.resolution = r; render(); } }).catch(err => { if (S.runId === id) { S.why = { error: err.message }; render(); } });
    }
    return `<section class="panel sec"><h2>How it went</h2><div class="scroll"><table class="stack"><thead><tr><th>What it is</th><th class="n">Sent</th><th class="n">Went in</th><th class="n">Didn't go in</th><th>Details</th></tr></thead><tbody>
      ${objs.map(o => `<tr><td data-l="What"><b>${esc(o.object)}</b></td><td class="n" data-l="Sent">${fmt(o.total)}</td>
        <td class="n" data-l="Went in">${o.record_detail && o.loaded ? `<button class="lnk s" data-act="records" data-obj="${esc(o.object)}" data-st="loaded">${fmt(o.loaded)}</button>` : fmt(o.loaded)}</td>
        <td class="n" data-l="Didn't go in">${o.record_detail && o.failed ? `<button class="lnk e" data-act="records" data-obj="${esc(o.object)}" data-st="failed">${fmt(notIn(o))}</button>` : notIn(o) ? `<b class="err-text">${fmt(notIn(o))}</b>` : '0'}</td>
        <td data-l="Details" class="small mut">${o.record_detail ? 'each record' : 'totals only'}</td></tr>`).join('')}
      </tbody></table></div>
      ${can('work') ? `<p style="margin-top:10px"><button class="btn sm" data-act="dlzip">${ico('file')}Download the HDL file that was loaded</button></p>` : ''}
      ${anyNotIn(objs) && can('work') ? whyPanel() : ''}</section>`;
  }
  // Why records didn't go in, in plain words, with what to do and the button that does it.
  function whyPanel() {
    const w = S.why;
    if (!w) return '<div class="iss warn" style="margin-top:12px"><b>Finding out why…</b><p class="small">Reading Oracle\'s messages for this load.</p></div>';
    if (w.error) return `<div class="iss err" style="margin-top:12px"><b>Couldn't read Oracle's messages</b><p class="small">${esc(w.error)}</p><button class="btn sm" data-act="resolve">Try again</button></div>`;
    const items = [...(w.proposals || []).map(p => ({ t: p.strategy === 'drop_field' ? `${p.object}: Oracle refused the whole file` : `${p.object}: ${p.title || 'a value Oracle refused'}`, d: p.explanation || p.message, fix: true })),
      ...(w.guidance || []).map(g => ({ t: `${g.object}: ${g.title}`, d: g.explain, steps: g.steps })),
      ...(w.unmatched || []).slice(0, 5).map(u => ({ t: `${u.object}: Oracle said`, d: u.message }))];
    if (!items.length) return `<div class="iss warn" style="margin-top:12px"><b>Oracle gave no reason</b><p class="small">Oracle counted the records but sent no message about them. Open the load in Oracle (My Client Groups &gt; Data Exchange &gt; Import and Load Data, request ${esc(S.view?.loading?.request_id || '')}) to see its log, or send the records again.</p></div>`;
    return `<div class="why" style="margin-top:14px"><h3 class="subh">Why it didn't go in, and how to fix it</h3>
      ${items.map(x => `<div class="iss ${x.fix ? 'info' : 'warn'}" style="margin-bottom:10px"><b>${esc(x.t)}</b><p class="small">${esc(x.d || '')}</p>${x.steps?.length ? `<ol class="small steps">${x.steps.map(st => `<li>${esc(st)}</li>`).join('')}</ol>` : ''}</div>`).join('')}
      <div class="row"><button class="btn pri" data-act="resolve">${(w.proposals || []).length ? 'Fix it' : 'See the details'}</button>
        <span class="small mut">${(w.proposals || []).length ? 'Choose the fixes; DataWiz then opens a correction migration that goes through the usual approvals.' : 'Every message Oracle gave, with the records it is about.'}</span></div></div>`;
  }
  // Load errors: proposed corrections, each with Oracle's message, what DataWiz found and the value to use.
  function resolutionBody(f) {
    const drops = f.proposals.filter(p => p.strategy === 'drop_field').map(p => `<div class="iss info" style="margin-bottom:12px">
        <label class="row" style="gap:8px"><input type="checkbox" id="rc-${esc(p.id)}" checked><b>${esc(p.object)}: leave out ${esc(p.fields.join(', '))}</b></label>
        <p class="small"><b>${esc(p.title || '')}</b></p><p class="small">Oracle said: ${esc(p.message)}</p><p class="small">${esc(p.explanation || '')}</p></div>`).join('');
    const props = f.proposals.filter(p => p.strategy !== 'drop_field').map(p => `<div class="iss ${p.suggestion ? 'info' : 'warn'}" style="margin-bottom:12px">
        <label class="row" style="gap:8px"><input type="checkbox" id="rc-${esc(p.id)}" ${p.suggestion ? 'checked' : ''}>
          <b>${esc(p.object)}: ${esc(p.attribute.split('.').slice(1).join('.'))}</b> <span class="small mut">${fmt(p.keys.length)} record${p.keys.length === 1 ? '' : 's'} (${esc(p.keys.slice(0, 4).join(', '))}${p.keys.length > 4 ? '…' : ''})</span></label>
        ${p.title ? `<p class="small"><b>${esc(p.title)}</b></p>` : ''}<p class="small">${p.precheck ? 'Found while checking the whole record: ' : 'Oracle said: '}${esc(p.message)}</p>
        <p class="small">${esc(p.explanation || '')}</p>
        <div class="row"><div class="field"><label for="rv-${esc(p.id)}">Use this value${p.current != null ? ` (now <code>${esc(p.current)}</code>)` : ''}</label>
          <input id="rv-${esc(p.id)}" autocomplete="off" spellcheck="false" value="${esc(p.suggestion ?? '')}" ${p.options?.length ? `list="ro-${esc(p.id)}"` : ''}>
          ${p.options?.length ? `<select class="pick" aria-label="Choose a value"><option value="">${p.strategy === 'code' ? 'Choose one of Oracle\'s codes' : 'Choose from your Oracle instance'} (${fmt(p.options.length)})…</option>${p.options.map(o => `<option${o === p.suggestion ? ' selected' : ''}>${esc(o)}</option>`).join('')}</select>` : ''}
          ${p.options?.length ? `<datalist id="ro-${esc(p.id)}">${p.options.map(o => `<option value="${esc(o)}">${p.paired?.by_option?.[o] ? `set ${esc(p.paired.by_option[o])}` : ''}</option>`).join('')}</datalist>` : ''}</div></div>
        ${p.paired ? `<p class="small mut">Pick from the list: ${esc(p.paired.attribute.split('.').pop())} is then set to that ${esc(p.attribute.split('.').pop().replace(/Code$/, '').toLowerCase())}'s set.</p>` : ''}</div>`).join('');
    const recs = k => `${fmt(k.length)} record${k.length === 1 ? '' : 's'} (${esc(k.slice(0, 4).join(', '))}${k.length > 4 ? '…' : ''})`;
    const guides = (f.guidance || []).map(g => `<div class="iss warn guide" style="margin-bottom:12px">
        <b>${esc(g.title)}</b> <span class="small mut">${esc(g.object)}${g.attribute ? ` · ${esc(g.attribute.split('.').slice(1).join('.'))}` : ''} · ${recs(g.keys)}</span>
        <p class="small">${esc(g.explain)}</p>
        <ol class="small steps">${(g.steps || []).map(x => `<li>${esc(x)}</li>`).join('')}</ol>
        <p class="small mut">Oracle said: ${esc(g.example)}</p>
        ${(g.records || []).some(r => r.detail) ? `<details class="small"><summary>The records (${fmt(g.records.length)}${g.keys.length > g.records.length ? ` of ${fmt(g.keys.length)}` : ''})</summary><ul class="recs">${g.records.map(r => `<li><b>${esc(r.detail || r.key)}</b>${r.message !== g.example ? ` · ${esc(r.message)}` : ''}</li>`).join('')}</ul></details>` : ''}</div>`).join('');
    const un = (guides ? `<h3 class="subh">What these mean and what to do</h3>${guides}` : '')
      + (f.unmatched.length ? `<h3 class="subh">Messages DataWiz hasn't seen before (${fmt(f.unmatched.length)})</h3><p class="small mut">Read Oracle's words below; if they name a value or field, correct it in your file. Tell us the message and DataWiz will learn it.</p>${table(['object', 'record', 'message'], f.unmatched.map(x => ({ object: x.object, record: x.detail || x.key, message: x.message })))}` : '');
    if (f.counts_only) return '<p>Oracle reported how many records failed but gave no messages for them. Check the load in Oracle (Data Exchange &gt; Import and Load Data) for its details, or load the records again.</p>';
    return `<p class="small mut">${f.from_messages ? `Oracle refused files as a whole, not single records, so here is what each message means and what to do.${f.proposals.length ? ' Tick the fixes and start a correction run: every record of those files is sent again.' : ''}` : `${fmt(f.failed)} record${f.failed === 1 ? '' : 's'} didn't go in. I checked everything they point to in Oracle, not only what Oracle complained about.`} Choose the corrections to make: DataWiz writes corrected copies of only those records
        (your files stay unchanged) and opens a correction migration, which goes through the usual approvals before anything is sent.</p>
      ${drops || props ? `<h3 class="subh">Corrections I can make</h3>${drops}${props}` : ''}${un}
      ${f.proposals.length ? `<div class="row"><button class="btn pri" data-act="correct">Start correction run</button></div>` : ''}`;
  }

  // ---------------------------------------------------------------- agent workspace
  // The run as a conversation: DataWiz narrates each step from the run's own data and puts the decision cards inline,
  // with a command bar and suggestion chips. Every sentence is built from server state; no language model is involved.
  const STEPS = [
    { k: 'find', stages: ['ingest', 'discover', 'scope'], wait: 'scope', icon: 'search', title: 'Understanding your files' },
    { k: 'check', stages: ['verify', 'fix'], wait: 'fixes', icon: 'shield', title: 'Checking for problems' },
    { k: 'map', stages: ['map'], wait: 'mapping', icon: 'link', title: 'Matching your columns to Oracle' },
    { k: 'hdl', stages: ['transform'], wait: 'submit', icon: 'file', title: 'Getting the file ready for Oracle' },
    { k: 'load', stages: ['upload'], icon: 'upload', title: 'Sending to Oracle' },
    { k: 'done', stages: ['results', 'closed'], icon: 'flag', title: 'How it went' }];
  const ICON = {
    sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/>',
    moon: '<path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z"/>',
    bell: '<path d="M18 8a6 6 0 1 0-12 0c0 7-3 9-3 9h18s-3-2-3-9"/><path d="M13.7 21a2 2 0 0 1-3.4 0"/>',
    help: '<circle cx="12" cy="12" r="10"/><path d="M9.1 9a3 3 0 0 1 5.8 1c0 2-3 3-3 3"/><path d="M12 17h.01"/>',
    chat: '<path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/>',
    home: '<path d="M3 10.5 12 3l9 7.5V20a1 1 0 0 1-1 1h-5v-6H9v6H4a1 1 0 0 1-1-1z"/>',
    logout: '<path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"/><path d="m16 17 5-5-5-5M21 12H9"/>',
    kbd: '<rect x="2" y="6" width="20" height="12" rx="2"/><path d="M6 10h.01M10 10h.01M14 10h.01M18 10h.01M7 14h10"/>',
    okc: '<circle cx="12" cy="12" r="10"/><path d="m8 12 3 3 5-6"/>',
    alert: '<path d="M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z"/><path d="M12 9v4M12 17h.01"/>',
    info: '<circle cx="12" cy="12" r="10"/><path d="M12 16v-4M12 8h.01"/>',
    arrow: '<path d="M5 12h14M13 6l6 6-6 6"/>',
    clock: '<circle cx="12" cy="12" r="10"/><path d="M12 6v6l4 2"/>',
    search: '<circle cx="11" cy="11" r="6"/><path d="m20 20-4.5-4.5"/>',
    shield: '<path d="M12 3 5 6v6c0 4 3 7 7 9 4-2 7-5 7-9V6z"/><path d="m9 12 2 2 4-4"/>',
    link: '<path d="M10 14a4 4 0 0 0 5.6 0l3-3a4 4 0 0 0-5.6-5.6l-1 1"/><path d="M14 10a4 4 0 0 0-5.6 0l-3 3a4 4 0 0 0 5.6 5.6l1-1"/>',
    file: '<path d="M6 3h8l4 4v14H6z"/><path d="M14 3v4h4M9 13h6M9 17h6"/>',
    upload: '<path d="M12 16V4M7 9l5-5 5 5"/><path d="M5 20h14"/>',
    flag: '<path d="M5 21V4h11l-2 4 2 4H5"/>',
    check: '<path d="m5 12 5 5 9-10"/>',
    spark: '<path d="M12 2l2.2 6.2L20 10l-5.8 1.8L12 18l-2.2-6.2L4 10l5.8-1.8z"/>',
    send: '<path d="M4 12 20 4l-6 16-3-7z"/>',
    folder: '<path d="M3 6h6l2 2h10v11H3z"/>',
    list: '<path d="M8 6h13M8 12h13M8 18h13M3 6h.01M3 12h.01M3 18h.01"/>',
    plus: '<path d="M12 5v14M5 12h14"/>',
    user: '<circle cx="12" cy="8" r="4"/><path d="M4 21c1-4 4-6 8-6s7 2 8 6"/>',
    x: '<path d="M6 6l12 12M18 6 6 18"/>',
    db: '<ellipse cx="12" cy="5" rx="8" ry="3"/><path d="M4 5v14c0 1.7 3.6 3 8 3s8-1.3 8-3V5M4 12c0 1.7 3.6 3 8 3s8-1.3 8-3"/>',
    chev: '<path d="m6 9 6 6 6-6"/>',
    menu: '<path d="M4 7h16M4 12h16M4 17h16"/>',
    cloud: '<path d="M7 18a5 5 0 1 1 1-9.9A6 6 0 0 1 19 10a4 4 0 0 1-1 8z"/>',
    gear: '<circle cx="12" cy="12" r="3"/><path d="M12 2v3M12 19v3M2 12h3M19 12h3M4.9 4.9l2.1 2.1M17 17l2.1 2.1M4.9 19.1 7 17M17 7l2.1-2.1"/>' };
  const ico = (n, cls = '') => `<svg class="ico ${cls}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICON[n]}</svg>`;
  const stageIdx = s => STAGES.findIndex(x => x[0] === s);
  const when = d => (d ? new Date(d).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }) : '');
  const plural = (n, w) => `${fmt(n)} ${w}${Number(n) === 1 ? '' : 's'}`;
  const list = a => (a.length <= 2 ? a.join(' and ') : `${a.slice(0, -1).join(', ')} and ${a[a.length - 1]}`);

  function side() {
    const p = S.me.project || {};
    const others = (S.projects || []).filter(x => !x.current);
    const ini = n => esc(String(n || '?').slice(0, 2).toUpperCase());
    return `<div class="brand">${ico('spark')}<span>DataWiz</span>
        <button class="navbtn" data-act="nav" aria-label="${S.navOpen ? 'Close menu' : 'Open menu'}" aria-expanded="${!!S.navOpen}">${ico(S.navOpen ? 'x' : 'menu')}</button></div>
      <div class="sidebody">
      <div class="proj">
        <button class="projbtn" data-act="projmenu" aria-expanded="${S.projOpen}" aria-haspopup="true"><span class="pav" aria-hidden="true">${ini(p.name)}</span>
          <span class="pn"><b>${esc(p.name || 'Project')}</b><small>${p.instance ? `${esc(p.instance)} · ${esc(String(p.environment || '').toUpperCase())}` : 'No Oracle instance yet'}</small></span>${ico('chev')}</button>
        ${S.projOpen ? `<div class="projmenu" role="menu"><div class="sidelabel">Switch project</div>
          <div class="pitem on" aria-current="true"><span class="pav sm" aria-hidden="true">${ini(p.name)}</span><span class="pn"><b>${esc(p.name || '')}</b><small>${esc(instLine(p))}</small></span>${ico('check')}</div>
          ${others.map(x => `<button class="pitem" role="menuitem" data-act="projswitch" data-id="${esc(x.id)}" data-name="${esc(x.name)}"><span class="pav sm" aria-hidden="true">${ini(x.name)}</span><span class="pn"><b>${esc(x.name)}</b><small>${esc(instLine(x))} · ${esc(x.role)}</small></span></button>`).join('')}
          ${S.projects == null ? '<p class="small pad">Loading…</p>' : !others.length ? '<p class="small pad mut">No other projects yet.</p>' : ''}
          ${S.me.role === 'admin' ? `<button class="pitem add" role="menuitem" data-act="projnew">${ico('plus')}<span class="pn"><b>New project</b><small>Another client or Oracle instance</small></span></button>` : ''}</div>` : ''}
      </div>
      ${can('work') ? `<a class="btn pri newmig" href="#/migrate">${ico('plus')}New migration</a>` : ''}
      <nav class="mainnav" aria-label="Main">${[['#/runs', 'home', 'Home', 'home'], ['#/migrate', 'upload', 'Migrate', 'migrate'], ['#/reports', 'list', 'Results', 'results'], ['#/config', 'gear', 'Set up', 'setup']].map(navLink).join('')}
        <button class="more" type="button" data-act="more" aria-expanded="${moreOpen()}">${ico('folder')}More${ico('chev')}</button>
        ${moreOpen() ? `<div class="submenu">${[...(can('work') ? [['#/start', 'spark', 'Guided load'], ['#/quick', 'upload', 'Load mixed files']] : []), ['#/templates', 'file', 'Excel templates'], ['#/history', 'clock', 'History'], ['#/projects', 'folder', 'Projects']].map(navLink).join('')}</div>` : ''}</nav>
      <div class="sidehd"><span class="sidelabel">Recent</span><button class="ibtn" type="button" data-act="findrun" aria-expanded="${!!S.findOpen}" aria-label="Find a migration">${ico('search')}</button></div>
      ${S.findOpen || S.runQ ? `<form class="runsearch" role="search" data-act="runsearch"><label class="vh" for="runq">Find a migration</label>
        <input id="runq" type="search" placeholder="DW-0012, Position…" value="${esc(S.runQ || '')}" autocomplete="off" spellcheck="false"></form>` : ''}
      <nav class="runlist" id="runlist" aria-label="Migrations">${runItems()}</nav>
      <div class="sidefoot">
        ${S.me.role === 'admin' ? `<a href="#/settings" class="${S.settings ? 'on' : ''}">${ico('gear')}Settings</a>` : ''}
        <div class="who"><span class="av" aria-hidden="true">${esc((S.me.name || '?').slice(0, 1).toUpperCase())}</span><span><b>${esc(S.me.name)}</b><br><span class="small mut">${esc(S.me.role)}</span></span>
          <button class="btn sm ghost" data-act="signout">Sign out</button></div>
      </div></div>`;
  }

  // The menu holds the four places people use every day; the rest is under More, which opens by itself when you are there.
  const MORE = ['#/start', '#/quick', '#/templates', '#/history', '#/projects'];
  const moreOpen = () => S.more ?? MORE.includes(location.hash);
  const navLink = ([h, i, t, k]) => {
    const here = location.hash || '#/runs';
    const on = here === h || (h === '#/config' && here.startsWith('#/config/')) || (h === '#/migrate' && /^#\/cfgrun\//.test(here)) || (h === '#/reports' && here === '#/recon');
    return `<a href="${h}" ${k ? `data-k="${k}"` : ''} class="${on ? 'on' : ''}" ${on ? 'aria-current="page"' : ''}>${ico(i)}${t}</a>`;
  };
  // A configured migration has its own screen; every link goes straight there.
  const runHref = r => `#/${r.mode === 'configured' ? 'cfgrun' : 'run'}/${esc(r.id)}`;

  // One line per migration: its number, name, objects and where it stands. Search results replace the list in place.
  const dot = r => ({ waiting_approval: 'warn', active: 'info', completed: 'ok', failed: 'err' }[r.status] || 'mut');
  function runItems() {
    const list = S.runQ ? S.runHits : S.runs;
    if (S.runQ && list == null) return '<p class="small mut pad">Searching…</p>';
    const at = S.runId || /^#\/cfgrun\/(.+)$/.exec(location.hash)?.[1], few = S.runQ ? list : (list || []).filter((r, i) => i < 5 || r.id === at);
    return (few || []).map(r => `<a href="${runHref(r)}" class="${r.id === at ? 'on' : ''}" ${r.id === at ? 'aria-current="page"' : ''} title="${esc([r.ref, r.name, (r.objects || []).join(', ')].filter(Boolean).join(' · '))}">
        <span class="dot ${dot(r)}" aria-hidden="true"></span><span class="t">${r.ref ? `<b class="ref">${esc(r.ref)}</b> ` : ''}${esc(r.name)}</span><span class="s">${esc(r.status === 'waiting_approval' ? 'needs you' : r.status === 'cancelled' ? 'stopped' : stageName(r.current_stage))}${r.objects?.length ? ` · ${esc(r.objects.slice(0, 3).join(', '))}${r.objects.length > 3 ? '…' : ''}` : ''}</span></a>`).join('') + (!S.runQ && (list || []).length > 5 ? '<a class="seeall" href="#/history">See all</a>' : '')
      || (S.runQ ? `<p class="small mut pad">No migration matches “${esc(S.runQ)}”. Try its number (DW-0012 or 12), part of its name, or an object such as Position.</p>` : '<p class="small mut pad">No migrations yet.</p>');
  }
  let runSearchTimer = null;
  function searchRuns(q) {
    S.runQ = q.trim(); S.runHits = null; clearTimeout(runSearchTimer);
    const paint = () => { const n = document.getElementById('runlist'); if (n) n.innerHTML = runItems(); };
    paint();
    if (!S.runQ) return;
    const asked = S.runQ;
    runSearchTimer = setTimeout(() => api('GET', `/api/runs?q=${encodeURIComponent(asked)}`).then(r => { if (S.runQ === asked) { S.runHits = r; paint(); } }).catch(() => { if (S.runQ === asked) { S.runHits = []; paint(); } }), 250);
  }
  const instLine = p => (p.instance ? `${p.instance} (${String(p.environment || '').toUpperCase()})${p.connected ? '' : ', not tested'}` : 'no Oracle instance connected');
  const FMT_OK = /\.(csv|tsv|txt|dat|prn|psv|xls|xlsx|xlsm|json|ndjson|jsonl|xml)$/i;
  const size = b => (b == null ? '' : b < 1024 ? `${b} B` : b < 1048576 ? `${(b / 1024).toFixed(1)} KB` : `${(b / 1048576).toFixed(1)} MB`);
  const extOf = n => (String(n).match(/\.([a-z0-9]+)$/i)?.[1] || '?').toUpperCase();
  const slug = t => String(t || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40);
  // Files the reader cannot use are still kept; this says why they are skipped and how to make them usable.
  const why = n => (FMT_OK.test(n) ? '' : 'kept, but this is not a data table DataWiz can read; it is skipped');
  // Each new set of files gets its own folder behind the scenes, so one migration's files never mix with another's.
  function newSet() {
    const d = new Date(), pad = n => String(n).padStart(2, '0'), r = [...crypto.getRandomValues(new Uint8Array(2))].map(x => x.toString(16).padStart(2, '0')).join('');
    return `files-${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}-${r}`;
  }
  const setOf = f => (S.ws?.folders || []).find(x => x.folder === f);
  const setLabel = f => (/^files-\d{8}-\d{6}-[0-9a-f]{4}$/.test(f) ? `Files added ${f.slice(12, 14)}/${f.slice(10, 12)}/${f.slice(6, 10)} ${f.slice(15, 17)}:${f.slice(17, 19)}` : f);
  // The files of the set being prepared: those uploading now, then those already stored.
  function uploadList() {
    if (!S.folder) return '';
    const mine = S.up.filter(u => u.folder === S.folder);
    const have = (setOf(S.folder)?.items || []).filter(i => !mine.some(u => u.name === i.name));
    const rm = n => (S.reuse ? '' : `<button class="btn sm ghost rmf" data-act="rmfile" data-n="${esc(n)}" aria-label="Remove ${esc(n)}">${ico('x')}</button>`);
    const rows = [...mine.map(u => `<li class="uf ${u.state === 'ok' && why(u.name) ? 'skip' : u.state}"><span class="fx">${esc(extOf(u.name))}</span><span class="fn"><b>${esc(u.name)}</b><small>${esc(size(u.size))}${u.state === 'err' ? ` · <span class="err-text">${esc(u.err)}</span>` : u.state === 'ok' ? ` · ${esc(why(u.name) || u.note || 'uploaded')}` : ` · uploading ${u.pct}%`}</small>
        ${u.state === 'up' ? `<span class="bar thin"><i style="width:${u.pct}%"></i></span>` : ''}</span>${u.state === 'ok' && !why(u.name) ? ico('check', 'okc') : u.state === 'err' ? ico('x', 'errc') : u.state === 'up' ? '<span class="spin" aria-hidden="true"></span>' : ''}${u.state === 'up' ? '' : rm(u.name)}</li>`),
      ...have.map(i => `<li class="uf ${i.supported ? 'ok' : 'skip'}"><span class="fx">${esc(extOf(i.name))}</span><span class="fn"><b>${esc(i.name)}</b><small>${esc(size(i.size_bytes))} · ${esc(why(i.name) || 'ready')}</small></span>${i.supported ? ico('check', 'okc') : ''}${rm(i.name)}</li>`)];
    const ready = mine.filter(u => u.state === 'ok' && !why(u.name)).length + have.filter(i => i.supported).length;
    return rows.length ? `<div class="sethd"><b>${S.reuse ? esc(setLabel(S.folder)) : 'Files for this migration'}</b><span class="small mut">${plural(ready, 'readable file')}</span>
        <button class="lnk small" data-act="newset">${S.reuse ? 'Use new files instead' : 'Start over'}</button></div><ul class="ufl" aria-label="Files for this migration">${rows.join('')}</ul>` : '';
  }
  const folderCards = () => (S.ws?.folders || []).filter(f => f.folder !== S.folder).map(f => `<button class="fcard" data-act="usefolder" data-f="${esc(f.folder)}">${ico('folder')}<b>${esc(setLabel(f.folder))}</b><span class="small mut">${plural(f.supported, 'readable file')}${f.files > f.supported ? ` of ${fmt(f.files)}` : ''}</span><span class="small mut fnames">${esc((f.items || []).slice(0, 3).map(i => i.name).join(', '))}${(f.items || []).length > 3 ? '…' : ''}</span></button>`).join('');
  function paintUploads() {
    const el = $('uplist'); if (el) paint(el, uploadList());
    const fl = $('flist'); if (fl) paint(fl, folderCards());
    const go = $('gobtn'); if (go) go.disabled = S.busy || S.up.some(u => u.state === 'up');
    const has = !!S.folder && (S.up.some(u => u.folder === S.folder) || (setOf(S.folder)?.items || []).length > 0);
    $('go2')?.classList.toggle('hide', !has); document.querySelector('.agent')?.classList.toggle('has', has);
  }
  function upload(files) {
    if (!S.folder || S.reuse) { S.folder = newSet(); S.reuse = false; }
    const folder = S.folder;
    for (const file of files) {
      const u = { name: file.name, size: file.size, folder, pct: 0, state: 'up' };
      if (file.size > 200 * 1048576) Object.assign(u, { state: 'err', err: 'larger than 200 MB; split it into smaller files' });
      else if (!file.size) Object.assign(u, { state: 'err', err: 'the file is empty' });
      S.up = S.up.filter(x => !(x.name === u.name && x.folder === folder)).concat(u);
      if (u.state === 'err') continue;
      const x = new XMLHttpRequest();
      x.open('POST', `/api/files?folder=${encodeURIComponent(folder)}&name=${encodeURIComponent(file.name)}`);
      x.setRequestHeader('authorization', `Bearer ${S.token}`);
      x.upload.onprogress = e => { if (e.lengthComputable) { u.pct = Math.min(99, Math.round(e.loaded * 100 / e.total)); paintUploads(); } };
      x.onload = () => {
        let j = {}; try { j = JSON.parse(x.responseText); } catch { /* not JSON */ }
        if (x.status === 401) return signOut(j.error);
        if (x.status === 200) Object.assign(u, { state: 'ok', pct: 100, note: j.split?.length ? (j.split.length === 1 ? `added; its data sheet is read (${j.split[0].name.split(' - ').pop().replace(/\.csv$/, '')}), other sheets are left out` : `added; its ${j.split.length} data sheets are read as separate files`) : j.unchanged ? 'already added' : j.replaced ? 'added, replaced the earlier copy' : 'added' }); else Object.assign(u, { state: 'err', err: j.error || `HTTP ${x.status}` });
        if (!S.up.some(v => v.state === 'up')) api('GET', '/api/workspace').then(w => { S.ws = w; paintUploads(); }).catch(() => {});
        paintUploads();
      };
      x.onerror = () => { Object.assign(u, { state: 'err', err: 'the upload was interrupted; drop the file again' }); paintUploads(); };
      x.send(file);
    }
    paintUploads();
  }

  function homeScreen(runs) {
    const ws = S.ws, busy = S.busy || S.up.some(u => u.state === 'up') ? 'disabled' : '', p = S.me.project || {};
    const waiting = runs.filter(r => r.status === 'waiting_approval');
    const first = String(S.me.name || '').split(' ')[0];
    const hasFiles = !!S.folder && ((S.up.some(u => u.folder === S.folder)) || (setOf(S.folder)?.items || []).length);
    const inst = p.instance
      ? `<span class="where">${ico('cloud')}Sending to <b>${esc(p.instance)}</b> <span class="chip ${p.environment === 'production' ? 'err' : 'info'}">${p.environment === 'production' ? 'LIVE' : 'TEST'}</span>${S.me.role === 'admin' ? ' <a href="#/settings">change</a>' : ''}</span>`
      : `<span class="where warn">${ico('cloud')}No Oracle connected yet: you can still prepare everything.${S.me.role === 'admin' ? ' <a href="#/settings">Connect</a>' : ''}</span>`;
    return `<div class="home home2">
      <div class="hero2">
        <h1>${first ? `Hi ${esc(first)}, what` : 'What'} are we moving to Oracle today?</h1>
        <p class="mut">Drop your old HR files. I'll read them, sort out the problems and load them, and I'll ask you before anything is sent.</p>
      </div>
      ${can('work') ? `<div class="agent ${hasFiles ? 'has' : ''}">
        <div class="ring" aria-hidden="true"></div>
        <label class="drop drop2" id="drop" for="fpick">
          <span class="orb2" aria-hidden="true">${ico('upload')}</span>
          <b>Drop your files here</b>
          <span class="small mut">or click to pick them: Excel, CSV, text, JSON or XML, from any folder</span>
          <input type="file" id="fpick" multiple class="vh"></label>
      </div>
      <div id="uplist">${uploadList()}</div>
      <div class="composer big go2 ${hasFiles ? '' : 'hide'}" id="go2">
          <div class="field"><label for="rn">Give it a name (optional)</label><input id="rn" value="${esc(S.name)}" placeholder="For example: Wave 1, locations and jobs" autocomplete="off"></div>
          <button class="btn pri go" id="gobtn" data-act="newrun" ${busy}>${S.busy ? 'Starting…' : `${ico('spark')}Let's go`}</button></div>
      <div class="homefoot">${inst}
        ${ws?.folders?.length ? `<details class="reuse"><summary class="small">Use files you added before (${fmt(ws.folders.length)})</summary><div class="folders" id="flist">${folderCards()}</div></details>` : ''}</div>` : `<div class="homefoot">${inst}</div>`}
      ${waiting.length ? `<section><h2 class="subh2">${ico('flag')}Waiting for you</h2><div class="rcards">${waiting.slice(0, 3).map(rcard).join('')}</div></section>` : ''}
      ${runs.length ? `<section><h2 class="subh2">Recent</h2><div class="rcards">${runs.filter(r => !waiting.includes(r)).slice(0, 3).map(rcard).join('') || '<p class="small mut">Nothing else yet.</p>'}</div></section>` : ''}
    </div>`;
  }
  const rcard = r => `<a class="rcard" href="${runHref(r)}"><b>${esc(r.name)}</b><span class="small mut">${esc(when(r.created_at))}</span>${statusChip(r.status)}</a>`;

  function stepState(stp) {
    const cur = stageIdx(S.view.stage), idx = stp.stages.map(stageIdx);
    return cur > Math.max(...idx) ? 'done' : cur >= Math.min(...idx) ? 'active' : 'todo';
  }
  const gateOf = g => (S.view.state.gates || []).find(x => x.gate === g);
  function objNames() {
    const n = [...new Set((S.view.state.mappings || []).map(m => m.object_name))];
    return n.length ? n : (S.view.review?.scope || []).map(x => x.object);
  }
  function doneLine(stp) {
    const st = S.view.state, g = stp.wait && gateOf(stp.wait);
    const appr = g?.approved ? `<span class="appr">${ico('check')}approved ${esc(when(g.at))}</span>` : '';
    const resolved = st.issues.filter(i => i.status !== 'open').reduce((n, i) => n + i.n, 0);
    const nMap = (st.mappings || []).reduce((n, m) => n + m.n, 0);
    const txt = {
      find: () => { const o = objNames(); return o.length ? `Found ${list(o.map(x => `<b>${esc(x)}</b>`))} in your files` : 'Agreed what to move'; },
      check: () => (resolved ? `${plural(resolved, 'problem')} sorted out; every record is now fine` : 'No problems found'),
      map: () => `${plural(nMap, 'column')} matched to Oracle`,
      hdl: () => 'File ready and sent to Oracle',
      load: () => 'Oracle has finished',
      done: () => 'Finished' }[stp.k]();
    return `${txt} ${appr}`;
  }
  function activeSay(stp) {
    const v = S.view, r = v.review, folder = `<code>${esc(v.state.run.source_folder)}</code>`;
    if (v.waiting_for === 'paused') return 'This migration is paused so the file can be corrected. Nothing was sent to Oracle.';
    if (v.waiting_for === 'columns') {
      const miss = r.files.reduce((n, f) => n + f.missing_required.length, 0), amb = r.files.reduce((n, f) => n + f.ambiguous.length, 0);
      return `I read your file and matched its columns to <b>${esc(objLabel(r.object))}</b>. ${miss ? `<b>${plural(miss, 'required field')}</b> still need${miss === 1 ? 's' : ''} a column. ` : ''}${amb ? `Please check the <b>${plural(amb, 'column')}</b> I'm not sure about. ` : ''}Change anything that's wrong, then confirm: I check the data only after that.`;
    }
    if (v.stopped && !v.waiting_for && stp.stages.includes(v.stage) && /Fix problems/.test(v.stopped) && can('approve')) return `I had to stop here: <b>${esc(v.stopped)}</b>.<br><button class="btn pri sm" data-act="backtofix" style="margin-top:8px">${ico('file')}Go back to Fix problems</button>`;
    if (v.stopped && !v.waiting_for && stp.stages.includes(v.stage)) return `I had to stop here: <b>${esc(v.stopped)}</b>. Go back a step to change what's needed (the menu below), or start again with corrected files.`;
    if (v.waiting_for === 'scope' && stp.k === 'find') {
      const sug = Object.fromEntries((r.suggestions || []).map(x => [x.path, x]));
      const items = (r.scope || []).map(x => `<b>${esc(x.object)}</b> (${plural(sug[x.path]?.rows, 'record')})`);
      return `I've been through your files and found ${list(items)}. Untick anything you don't want to move, then tell me it looks right.`;
    }
    if (v.waiting_for === 'fixes' && stp.k === 'check') {
      const warns = (r.issues || []).filter(i => i.severity === 'warning').length;
      const autoLeft = (r.issues || []).some(i => i.auto_fixable);
      return r.open_errors
        ? (autoLeft
          ? `I checked every record and found <b>${plural(r.open_errors, 'problem')}</b> Oracle would refuse${warns ? `, plus ${plural(warns, 'thing')} worth a look` : ''}. Where I suggest a fix, just tick it; otherwise fill in the right value or leave those records out. Your own files never change.`
          : `<b>${plural(r.open_errors, 'problem')}</b> left that I can't fix on my own: fill in the missing value (for example your company or business unit), tell me the values already exist in Oracle, or leave those records out.`)
        : `Every record looks fine now${r.rounds ? ` after ${plural(r.rounds, 'round')} of fixes` : ''}. Give me the go-ahead and I'll match your columns to Oracle.`;
    }
    if (v.waiting_for === 'mapping' && stp.k === 'map') {
      const low = (r.mappings || []).filter(m => Number(m.confidence) < 80).length;
      return `I matched <b>${plural((r.mappings || []).length, 'column')}</b> to Oracle${low ? `; I'm not so sure about ${fmt(low)} of them` : ", and I'm confident about all of them"}. Change anything that's wrong, save, then tell me it looks right.`;
    }
    if (v.waiting_for === 'submit' && stp.k === 'hdl') {
      const res = Object.entries(r.results || {}).map(([o, x]) => `<b>${esc(o)}</b> ${fmt(x.written)} of ${fmt(x.records)}`);
      return `The file for Oracle is ready: ${list(res)} records. Below is exactly what Oracle will receive. Nothing is sent until you say so.`;
    }
    if (stp.k === 'load' && v.loading) {
      const L = v.loading, sum = k => L.objects.reduce((n, o) => n + (o[k] || 0), 0);
      if (L.finished) return `Oracle has finished: <b>${plural(sum('loaded'), 'record')} went in</b>${sum('failed') ? `, <b class="err-text">${fmt(sum('failed'))} didn't</b>` : ''}. Getting the details…`;
      const doing = { submitted: 'has the file in its queue', importing: 'is reading the file', loading: 'is saving the records' }[L.status] || `says: ${esc(L.status)}`;
      return `Oracle ${doing}: <b>${Number(L.percent) || 0}%</b> done. I'm keeping an eye on it, no need to refresh.`;
    }
    if (stp.k === 'done' && v.results) {
      const loaded = v.results.reduce((n, o) => n + (o.loaded || 0), 0), failed = v.results.reduce((n, o) => n + notIn(o), 0);
      const sent = v.results.reduce((n, o) => n + (o.total || 0), 0);
      if (failed && !loaded) return `<b class="err-text">Nothing went in</b>: Oracle refused all ${plural(sent, 'record')}. Below is why, in plain words, and how to fix it.`;
      return failed ? `<b>${plural(loaded, 'record')} went in</b> and <b class="err-text">${fmt(failed)} didn't</b>. I can look into what went wrong and suggest fixes.`
        : `All done: all <b>${plural(loaded, 'record')}</b> are in Oracle.`;
    }
    return null;
  }
  function stepBody(stp) {
    const v = S.view;
    if (v.waiting_for === 'columns' || v.waiting_for === 'paused') return stageBody();
    if (v.waiting_for === stp.wait) return stageBody();
    if (stp.k === 'load' && v.loading) return loadBody(v.loading);
    if (stp.k === 'done' && v.results) return resultsBody(v.results) + (v.state.run.guided ? reconPanel() : '') + bipPanel();
    return '';
  }

  // The pipeline rail: every step from upload to results, and what each is doing now.
  const RAIL = [
    { k: 'upload', t: 'Your files', st: [] }, { k: 'discover', t: 'Understand', st: ['ingest', 'discover', 'scope'], gate: 'scope' },
    { k: 'validate', t: 'Check', st: ['verify'] }, { k: 'fix', t: 'Fix problems', st: ['fix'], gate: 'fixes' },
    { k: 'map', t: 'Match columns', st: ['map'], gate: 'mapping' }, { k: 'hdl', t: 'Get file ready', st: ['transform'], gate: 'submit' },
    { k: 'load', t: 'Send to Oracle', st: ['upload'] }, { k: 'done', t: 'Done', st: ['results', 'closed'] }];
  function rail() {
    const v = S.view, cur = stageIdx(v.stage);
    const failed = (v.results || []).reduce((n, o) => n + notIn(o), 0), loadedAll = (v.results || []).reduce((n, o) => n + (Number(o.loaded) || 0), 0);
    return `<ol class="rail" aria-label="Migration steps">${RAIL.map(r => {
      let st = 'done', note = 'Done';
      if (r.st.length) {
        const idx = r.st.map(stageIdx), lo = Math.min(...idx), hi = Math.max(...idx);
        if (cur < lo) { st = 'todo'; note = ''; } else if (cur <= hi) {
          st = r.k === 'done' ? (v.results ? (failed ? 'warn' : 'done') : 'live') : v.waiting_for && v.waiting_for === r.gate ? 'needs' : 'live';
          note = { needs: 'Your turn', live: r.k === 'load' && v.loading ? `${Number(v.loading.percent) || 0}%` : 'On it…', done: 'Done', warn: `${fmt(failed)} didn't go in` }[st];
        }
      }
      // Sending counts as done only if Oracle took the records; the last step says what is left to do.
      if (v.results && failed && r.k === 'load') { st = loadedAll ? 'warn' : 'fail'; note = loadedAll ? `${fmt(failed)} refused` : 'Refused by Oracle'; }
      if (v.results && failed && r.k === 'done') { st = 'warn'; note = `${fmt(failed)} to fix`; }
      if (v.cancelled && (st === 'live' || st === 'needs')) { st = 'fail'; note = 'Stopped'; } // a stopped migration never looks in progress
      return `<li class="${st}" ${st === 'live' || st === 'needs' || st === 'fail' ? 'aria-current="step"' : ''}><span class="rn">${st === 'done' ? ico('check') : st === 'warn' ? '!' : st === 'fail' ? ico('x') : ''}</span><b>${esc(r.t)}</b><small>${esc(note)}</small></li>`;
    }).join('')}</ol>`;
  }
  // The live feed: what DataWiz is doing, newest first. The start and end of one task show as one line.
  const STAGE_TXT = { ingest: 'Reading your files', discover: 'Working out what is in them', scope: 'Agreeing what to move', verify: 'Checking every record for problems',
    fix: 'Sorting out the problems', map: 'Matching your columns to Oracle', transform: 'Getting the file ready for Oracle', upload: 'Sending to Oracle', results: 'Finding out how it went', closed: 'All done' };
  function evText(e) {
    if (e.kind === 'stage') return ['spark', STAGE_TXT[e.stage] || e.stage, 'stage'];
    if (e.kind === 'wait') return ['flag', `Waiting for you: ${GATE_LABEL[e.gate] || e.gate}`, 'wait'];
    if (e.kind === 'human') return ['user', e.text, 'human'];
    if (e.kind === 'done') return ['check', 'Migration finished', 'ok'];
    if (e.kind === 'stop') return ['x', `Stopped: ${e.reason}`, 'err'];
    const go = e.phase === 'start', objs = a => list((a || []).map(String));
    const nice = p => (/^work\/[^/]+\/fixed\//.test(String(p)) ? `${String(p).replace(/^work\/[^/]+\/fixed\//, '')} (fixed copy)` : p);
    const t = {
      analyze_folder: () => (go ? `Scanning folder ${e.folder}` : `Found ${plural(e.files, 'readable file')}${e.skipped ? `; skipped ${fmt(e.skipped)}` : ''}`),
      profile_file: () => (go ? `Reading ${nice(e.path)}` : `${nice(e.path)}: ${e.rows != null ? `${fmt(e.rows)} rows, ` : ''}${fmt(e.columns)} columns profiled`),
      register_files: () => `Registered ${plural(e.files, 'file')}`,
      save_scope: () => `Scope: ${objs(e.objects)}`,
      validate_files: () => (go ? `Validating ${objs(e.objects)} against HDL rules` : `HDL check: ${plural(e.errors, 'error')}, ${plural(e.warnings, 'warning')}`),
      apply_fixes: () => (go ? 'Applying fixes to copies of your files' : 'Fixes applied to the copies'),
      propose_mappings: () => (go ? 'Matching your columns to Oracle attributes' : `Proposed ${plural(e.mappings, 'field mapping')}`),
      write_hdl: () => (go ? 'Writing the HDL .dat files' : `HDL zip built with ${plural(e.written, 'record')}`),
      submit_hdl: () => (go ? 'Uploading the HDL zip to Oracle' : `Oracle accepted the file${e.request_id ? ` (request ${e.request_id})` : ''}`),
      get_status: () => (e.status ? `Oracle load: ${String(e.status).toLowerCase().replace(/_/g, ' ')}${e.percent != null ? ` · ${e.percent}%` : ''}` : 'Checking how the Oracle load is going'),
      get_results: () => (go ? 'Fetching record-level results' : 'Record-level results collected') }[e.tool];
    const text = t ? t() : e.tool;
    if (e.phase === 'error') return ['x', `${text}: ${e.error}`, 'err'];
    return [e.side === 'oracle' ? 'cloud' : e.side === 'store' ? 'db' : 'file', text, go ? 'run' : 'tool'];
  }
  function liveRows() {
    const out = [];
    let stage = null;
    for (const e of S.live.events) {
      if (e.kind === 'stage') { if (e.stage === stage) continue; stage = e.stage; }
      const key = e.kind === 'tool' ? `${e.tool}|${e.path || ''}` : null;
      if (e.kind === 'tool' && e.phase !== 'start') {
        const open = [...out].reverse().find(r => r.key === key && r.running);
        if (open) { Object.assign(open, { e, running: false }); continue; }
      }
      if (e.kind === 'tool' && e.tool === 'get_status') { const last = out[out.length - 1]; if (last?.e.tool === 'get_status') { last.e = e; last.running = e.phase === 'start'; continue; } }
      out.push({ key, e, running: e.kind === 'tool' && e.phase === 'start' });
    }
    return out.slice(-150).reverse();
  }
  function liveFeed() {
    const rows = liveRows();
    if (!rows.length) return '<li class="lv mut small">Every step DataWiz takes on this migration appears here as it happens.</li>';
    const t = d => new Date(d).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
    return rows.map(r => { const [ic, text, cls] = evText(r.e); return `<li class="lv ${cls}${r.running ? ' run' : ''}">${r.running ? '<span class="spin" aria-hidden="true"></span>' : ico(ic)}<span class="lt">${esc(text)}${r.e.ms != null && r.e.ms > 400 ? ` <small>${(r.e.ms / 1000).toFixed(1)} s</small>` : ''}</span><time>${esc(t(r.e.at))}</time></li>`; }).join('');
  }
  function paintLive() {
    const el = $('livefeed'); if (el) paint(el, liveFeed());
    const n = $('livenow'); if (!n) return;
    const r = liveRows().find(x => x.running);
    n.textContent = r ? evText(r.e)[1] : S.view?.waiting_for ? 'Waiting for you' : S.view?.results ? 'Finished' : S.busy ? 'Working…' : 'Idle';
    $('livep')?.classList.toggle('busy', !!r || S.busy);
  }
  // Long poll the run's live feed while it is on screen; a new step also refreshes the run.
  async function liveLoop(runId) {
    if (S.live.runId === runId && S.live.on) return;
    S.live = { runId, seq: 0, events: [], on: true };
    while (S.live.runId === runId && S.token) {
      try {
        const r = await api('GET', `/api/runs/${runId}/live?since=${S.live.seq}&wait=1`);
        if (S.live.runId !== runId) return;
        if (r.seq < S.live.seq) S.live.events = [];
        S.live.seq = r.seq; S.live.events.push(...r.events);
        if (S.live.events.length > 500) S.live.events.splice(0, S.live.events.length - 500);
        paintLive();
        if (r.events.some(e => ['stage', 'wait', 'done', 'stop'].includes(e.kind))) refreshSoon(runId);
      } catch { await new Promise(res => setTimeout(res, 3000)); }
    }
    if (S.live.runId === runId) S.live.on = false;
  }
  function refreshSoon(runId) {
    clearTimeout(refreshSoon.t);
    refreshSoon.t = setTimeout(() => {
      const typing = ['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement?.tagName) && document.activeElement.value;
      if (S.runId === runId && !typing && !$('modal').classList.contains('open') && !S.busy) loadRun().then(render).catch(() => {});
    }, 400);
  }

  function agentScreen() {
    const v = S.view, run = v.state.run, g = gateParts();
    const cur = STEPS.find(x => stepState(x) === 'active') || STEPS[STEPS.length - 1];
    const ci = STEPS.indexOf(cur);
    const say = v.cancelled ? 'This migration was stopped, so nothing more happens here. Nothing from it was sent to Oracle; to load these files, start a new migration. Its history stays under <b>History</b>.' : activeSay(cur);
    const working = !say;
    const steps = STEPS.map((stp, i) => {
      const state = stepState(stp);
      if (state === 'todo') return '';
      if (state === 'done') return `<div class="step done"><span class="node">${ico('check')}</span><div class="line"><b>${esc(stp.title)}</b><span>${doneLine(stp)}</span></div></div>`;
      return `<div class="step active" id="now"><span class="node">${ico(stp.icon)}</span>
        <div class="amsg"><div class="who">DataWiz <span class="mut small">· ${esc(stp.title)}</span></div>
          ${working ? `<p class="typing"><span></span><span></span><span></span> Working on ${esc(stp.title.toLowerCase())}…</p>` : `<p>${say}</p>`}
          ${g.btns && (v.waiting_for || working) ? `<div class="acts">${g.btns}</div>` : ''}
        </div>
        ${working || v.cancelled ? '' : `<div class="card">${stepBody(stp)}</div>`}</div>`;
    }).join('');
    const next = STEPS[ci + 1];
    const talk = (S.talk[S.runId] || []).map(m => `<div class="bubble ${m.me ? 'me' : 'ai'}">${m.me ? esc(m.text) : m.html}</div>`).join('');
    return `<div class="conv">
      <div class="runtop" id="runtop"><header class="convhd"><div class="ttl"><h1>${run.run_no ? `<span class="ref">DW-${String(run.run_no).padStart(4, '0')}</span> ` : ''}${esc(run.name)}</h1><p class="small mut">started ${esc(when(run.created_at))} · ${statusChip(v.results ? (v.results.some(o => o.loaded) ? 'completed' : 'failed') : v.waiting_for ? 'waiting_approval' : run.status)}</p></div>
        <span class="sp"></span>
        <span class="chip info inst-chip">${ico('cloud')}${esc(S.me.project?.instance ? `${S.me.project.instance} · ${String(S.me.project.environment || '').toUpperCase()}` : 'no Oracle instance')}</span>
        <button class="btn sm ghost" data-act="activity">${ico('list')}History</button><button class="btn sm ghost" data-act="classic">Classic view</button></header>
      ${run.guided ? guidedRail() : rail()}</div>
      <div class="runwrap"><div class="tlcol">
      <div class="timeline" id="tl">
        <div class="bubble me req">${run.guided ? `Please ${run.operation === 'update' ? 'update existing' : 'create new'} ${esc(objLabel(run.object_name))} records in Oracle.` : 'Please move my files to Oracle.'}</div>
        ${steps}
        ${next && stepState(next) === 'todo' ? `<div class="step todo"><span class="node"></span><div class="line mut">Next: ${esc(next.title)}</div></div>` : ''}
        ${talk}
      </div>
      <div class="composer dock">
        <div class="chips">${chips().map(c => `<button class="chip-btn" data-act="cmd" data-cmd="${esc(c[0])}">${esc(c[1])}</button>`).join('')}</div>
        <div class="inrow"><input id="cmd" autocomplete="off" placeholder="Talk to DataWiz, for example: looks good, carry on" aria-label="Message to DataWiz">
          <button class="btn pri" id="say" data-act="say" aria-label="Send">${ico('send')}</button></div>
      </div></div>
      <aside class="livep ${S.liveOpen ? 'open' : ''}" id="livep" aria-label="Live activity"><header><button class="livetg" data-act="livetoggle" aria-expanded="${!!S.liveOpen}">${S.liveOpen ? 'Hide' : 'Show'}</button><span class="ldot" aria-hidden="true"></span><b>Live</b><span class="small mut" id="livenow" aria-live="polite"></span></header>
        <ol id="livefeed" class="feed">${liveFeed()}</ol></aside></div>
    </div>`;
  }
  // Scroll the live step into view once, when a run is opened or moves to a new step.
  function afterAgent() {
    if (S.classic || !S.view) return;
    const rt = $('runtop'); if (rt) document.documentElement.style.setProperty('--toph', `${rt.offsetHeight}px`); // the live panel sits below the fixed steps bar
    const cur = document.querySelector('.rail [aria-current="step"]') || [...document.querySelectorAll('.rail li.done, .rail li.warn')].pop();
    const rl = cur?.closest('.rail'); if (rl && rl.scrollWidth > rl.clientWidth) rl.scrollLeft = cur.offsetLeft - (rl.clientWidth - cur.offsetWidth) / 2;
    const key = `${S.runId}|${S.view.stage}|${S.view.waiting_for}|${(S.talk[S.runId] || []).length}`;
    if (afterAgent.key === key) return;
    afterAgent.key = key;
    const tl = $('tl'), now = $('now');
    if ((S.talk[S.runId] || []).length && tl) tl.lastElementChild?.scrollIntoView({ block: 'end' });
    else now?.scrollIntoView({ block: 'start' });
  }

  // Suggestion chips: what makes sense right now.
  function chips() {
    const v = S.view, w = v.waiting_for, out = [];
    if (w === 'scope') out.push(['approve', 'Looks right, carry on']);
    if (w === 'fixes') {
      if ((v.review.issues || []).some(i => i.auto_fixable)) out.push(['fixall', 'Fix what you can']);
      if (v.review.open_errors) out.push(['need', 'What do you need from me?']); else out.push(['approve', 'Looks good, carry on']);
    }
    if (w === 'mapping') out.push(['approve', 'Matches look right'], ['lowconf', "Which ones aren't you sure about?"]);
    if (w === 'submit') out.push(['preview', 'Show me the file'], ['submit', 'Send it to Oracle']);
    if (v.loading) out.push(['refresh', 'How far along is it?']);
    if (anyNotIn(v.results)) out.push(['failed', "Why didn't it go in?"], ...(can('work') ? [['resolve', 'Help me fix them']] : []));
    if (!w && !v.loading && !v.results) out.push(['refresh', 'Carry on']);
    out.push(['activity', 'What happened so far?'], ['help', 'What can you do?']);
    return out;
  }
  // Plain keyword matching: a command bar, not a chatbot.
  function parseCmd(q) {
    const t = q.toLowerCase();
    if (/\b(help|what can|how)\b/.test(t)) return 'help';
    if (/\b(reject|decline|no\b)/.test(t)) return 'reject';
    if (/\b(submit|load into|send to oracle|upload)\b/.test(t)) return 'submit';
    if (/\b(need|decide|decision|left|remaining|stuck)\b/.test(t)) return 'need';
    if (/\b(apply|fix all|fix them|fix it|recommended)\b/.test(t)) return 'fixall';
    if (/\b(approve|looks good|lgtm|ok|okay|yes|go ahead|proceed)\b/.test(t)) return 'approve';
    if (/\b(preview|hdl|dat|file|lines)\b/.test(t)) return 'preview';
    if (/\b(uncertain|unsure|low|confidence)\b/.test(t)) return 'lowconf';
    if (/\b(fix|resolve|correct|repair)\b/.test(t) && /\b(fail|error|record|load|refus|reject)/.test(t)) return 'resolve';
    if (/\b(fail\w*|errors?|reject\w*|refus\w*|went wrong|why\b.*(not|n't|didn)|didn'?t (go|load)|not (go|load)\w*)/.test(t)) return 'failed';
    if (/\b(activity|history|log|audit|happened)\b/.test(t)) return 'activity';
    if (/\b(refresh|status|progress|continue|next|update)\b/.test(t)) return 'refresh';
    if (/\b(classic|table|details)\b/.test(t)) return 'classic';
    return 'unknown';
  }
  function reply(me, html) {
    const t = (S.talk[S.runId] ||= []);
    if (me) t.push({ me: true, text: me });
    t.push({ html });
    if (t.length > 40) t.splice(0, t.length - 40);
    render();
  }
  // Open errors that only a person can settle, named so they know where to look.
  function needList() {
    const v = S.view;
    if (v.waiting_for !== 'fixes') return '';
    const need = (v.review.issues || []).filter(i => i.severity === 'error' && !i.auto_fixable);
    return need.length ? `<br>These need a decision from you, on their cards above:<ul>${need.slice(0, 8).map(i => `<li><b>${esc(i.object_name)}</b>: ${esc(i.title)}</li>`).join('')}${need.length > 8 ? `<li>…and ${fmt(need.length - 8)} more</li>` : ''}</ul>` : '';
  }
  // Run an action that goes through act(), then say what happened once it has finished.
  function track(start) {
    const v = S.view, before = `${v.stage}|${v.waiting_for}|${v.review?.rounds ?? ''}`;
    const ok = start();
    if (!ok) return false;
    if (!S.busy) return true;
    const run = S.runId, t0 = Date.now();
    const iv = setInterval(() => {
      if (S.busy && Date.now() - t0 < 300000) return;
      clearInterval(iv);
      if (S.runId !== run || !S.view) return;
      const now = S.view, after = `${now.stage}|${now.waiting_for}|${now.review?.rounds ?? ''}`;
      if (after === before) return reply(null, `That didn't go through; the message at the bottom of the screen says why.${needList()}`);
      const cur = STEPS.find(x => stepState(x) === 'active');
      reply(null, `Done. ${(cur && activeSay(cur)) || 'Working on the next step…'}${needList()}`);
    }, 200);
    return true;
  }
  const clickAct = (sel, label) => { const el = document.querySelector(sel); if (!el || el.disabled) return false; el.click(); return true; };
  function command(cmd, said) {
    const v = S.view, w = v.waiting_for, gate = { scope: 'scope', fixes: 'fixes', mapping: 'mapping', submit: 'submit' }[w];
    const r = (html) => reply(said, html);
    switch (cmd) {
      case 'help': return r(`Here's what I can do on this run: <b>approve</b> or <b>reject</b> the current step, <b>apply the recommended fixes</b>, <b>show uncertain mappings</b>, <b>show the HDL file</b>, <b>submit to Oracle</b> (you confirm it), <b>check progress</b>, <b>show failed records</b>, or tell you <b>what happened so far</b>.`);
      case 'activity': { reply(said, `Opening the activity log: every step, approval and change, with who did it and when.`); return $('pg').querySelector('[data-act="activity"]')?.click(); }
      case 'classic': S.classic = true; return render();
      case 'refresh': reply(said, 'Checking…'); return track(() => clickAct('#pg [data-act="continue"]')) || load();
      case 'approve':
        if (!gate) return r(`There's nothing waiting for approval right now${v.loading ? ': Oracle is loading the data' : ''}.`);
        if (gate === 'submit') return command('submit', said);
        if (gate === 'fixes' && v.review.open_errors) return r(`I can't approve yet: ${plural(v.review.open_errors, 'error')} still need a decision. Say <b>apply fixes</b> to use my recommendations.`);
        if (!can('approve')) return r('Only an approver can approve this step.');
        reply(said, `Approving the ${esc(GATE_LABEL[gate])}…`);
        return track(() => clickAct(`#pg [data-act="approve"][data-g="${gate}"]`)) || reply(null, 'The approve button is not available right now.');
      case 'reject':
        if (!gate) return r('There is nothing to reject right now.');
        return clickAct(`#pg [data-act="reject"][data-g="${gate}"]`) || r('Only an approver can reject this step.');
      case 'fixall': {
        if (w !== 'fixes') return r('There are no fixes to apply at this step.');
        const n = document.querySelectorAll('#pg [data-c="auto"]').length;
        if (!n) return r(`None of the open findings has an automatic fix; each card needs your value or decision.${needList()}`);
        reply(said, `Applying ${fmt(n)} recommended fix${n === 1 ? '' : 'es'} to copies of your files, then checking every record again…`);
        // reply() redraws the page, so tick the boxes on the fresh cards, then apply.
        document.querySelectorAll('#pg [data-c="auto"]').forEach(x => { x.checked = true; });
        return track(() => clickAct('#pg [data-act="applyfixes"]'));
      }
      case 'need': return r(v.waiting_for === 'fixes' && v.review.open_errors ? `${plural(v.review.open_errors, 'error')} still open.${needList() || ' Each has a recommended fix: say <b>apply fixes</b>.'}` : 'Nothing needs a decision right now.');
      case 'lowconf': {
        if (w !== 'mapping') return r('Mappings are shown at the mapping step.');
        const low = (v.review.mappings || []).filter(m => Number(m.confidence) < 80);
        return r(low.length ? `These are the mappings I'm least sure about:<ul>${low.map(m => `<li><code>${esc(m.source_field)}</code> → <b>${esc(m.target_attribute)}</b> (${Math.round(m.confidence)}%, ${esc(m.transform)})</li>`).join('')}</ul>Fixed values like a start date or set code are my defaults; change them in the table if your pod differs.` : 'All mappings are 80% or more.');
      }
      case 'preview': {
        if (w !== 'submit') return r('The HDL file is shown once it is built, at the submit step.');
        reply(said, 'Here is the HDL file, exactly as Oracle will receive it.');
        return document.querySelector('#pg pre.dat')?.scrollIntoView({ block: 'center' });
      }
      case 'submit': {
        if (w !== 'submit') return r(v.loading ? 'It is already submitted; Oracle is loading it.' : 'Nothing is ready to submit yet.');
        const res = Object.entries(v.review.results || {}).map(([o, x]) => `${fmt(x.written)} ${esc(o)}`);
        r(`Ready to send <b>${list(res)}</b> record${res.length ? 's' : ''} to Oracle${v.review.source_system_owner ? ` with source system owner <code>${esc(v.review.source_system_owner)}</code>` : ''}. This writes data into the pod, so please confirm with the <b>Approve submit to Oracle</b> button.`);
        const btn = document.querySelector('#pg [data-act="approve"][data-g="submit"]');
        if (btn) { btn.classList.add('pulse'); btn.scrollIntoView({ block: 'center' }); btn.focus(); }
        return;
      }
      case 'resolve': {
        if (!anyNotIn(v.results)) return r('Every record went in, so there is nothing to fix.');
        reply(said, 'Reading Oracle\'s messages and looking the right values up in your Oracle instance.');
        return clickAct('#pg [data-act="resolve"]') || reply(null, 'Open the results first, then choose Help me fix them.');
      }
      case 'failed': {
        if (!v.results) return r('Nothing has been sent to Oracle yet.');
        if (!anyNotIn(v.results)) return r('Every record went in.');
        const w = S.why;
        if (w && !w.error && ((w.proposals || []).length || (w.guidance || []).length)) {
          const lines = [...(w.proposals || []).map(p => p.explanation || p.message), ...(w.guidance || []).map(g => `${g.object}: ${g.title}. ${g.explain}`)].slice(0, 6);
          r(`Here is why:<ul>${lines.map(x => `<li>${esc(x)}</li>`).join('')}</ul>${(w.proposals || []).length ? 'Say <b>fix it</b>, or use <b>Fix it</b> under the results.' : ''}`);
          return document.querySelector('#pg .why')?.scrollIntoView({ block: 'center' });
        }
        const o = v.results.find(x => x.failed);
        if (!o) { reply(said, "Reading Oracle's messages for this load."); return clickAct('#pg [data-act="resolve"]'); }
        reply(said, `Opening the failed ${esc(o.object)} records with Oracle's messages.`);
        return clickAct(`#pg [data-act="records"][data-obj="${CSS.escape(o.object)}"][data-st="failed"]`) || reply(null, 'Oracle gave counts only for this object, so there is no per-record list.');
      }
      default: return r(`I didn't catch that. Try <b>approve</b>, <b>apply fixes</b>, <b>show the HDL file</b>, <b>submit</b>, <b>check progress</b> or <b>what can you do</b>.`);
    }
  }

  // ---------------------------------------------------------------- settings (admins): Oracle connection and people
  async function loadSettings() {
    const [oracle, users, hdl, objects] = await Promise.all([api('GET', '/api/settings/oracle'), api('GET', '/api/users'), api('GET', '/api/settings/hdl'), api('GET', '/api/settings/objects')]);
    const bip = await api('GET', '/api/settings/bip').catch(() => null);
    S.settings = { oracle, users, hdl, objects, bip, test: S.settings?.test ?? null };
  }
  function settingsScreen() {
    const o = S.settings.oracle, busy = S.busy ? 'disabled' : '', t = S.settings.test;
    const when = d => (d ? new Date(d).toLocaleString() : 'never');
    return `<div class="hd"><h1>Settings</h1><span class="chip info">${esc(S.me.project?.name || '')}</span></div>
      <section class="panel sec"><h2>Oracle instance for this project</h2>
        <p class="small mut">Use a dedicated integration user with the HDL roles, not a personal account. The password is encrypted with your organisation's key
          by the Oracle connector, the only part of DataWiz that can read it. It is never shown again, never sent to the copilot, and only sent to this pod.</p>
        ${o.configured ? `<div class="kv"><div><b>${esc(o.environment)}</b><span>environment</span></div><div><b>${esc(new URL(o.pod_url).hostname.split('.')[0])}</b><span>pod</span></div>
          <div><b>${o.verified_at ? 'yes' : 'not yet'}</b><span>connection tested (${esc(when(o.verified_at))})</span></div></div>` : '<p><span class="chip warn">not connected</span></p>'}
        <div class="row">
          <div class="field"><label for="opod">Pod URL</label><input id="opod" type="url" autocomplete="off" spellcheck="false" placeholder="https://your-pod.fa.ocs.oraclecloud.com" value="${esc(o.pod_url ?? '')}"></div>
          <div class="field"><label for="oenv">Environment</label><select id="oenv"><option value="test" ${o.environment !== 'production' ? 'selected' : ''}>Test</option><option value="production" ${o.environment === 'production' ? 'selected' : ''}>Production</option></select></div>
        </div>
        <div class="row">
          <div class="field"><label for="ouser">Integration user name</label><input id="ouser" autocomplete="off" spellcheck="false" value="${esc(o.username ?? '')}"></div>
          <div class="field"><label for="opass">Password</label><input id="opass" type="password" autocomplete="new-password" placeholder="${o.configured ? 'leave blank to keep the stored password' : ''}"></div>
        </div>
        <div class="row"><button class="btn pri" data-act="osave" ${busy}>Save connection</button>
          <button class="btn" data-act="otest" ${busy || (!o.configured ? 'disabled' : '')}>Test connection</button>
          ${t ? `<span class="${t.ok ? '' : 'err-text'} small" role="status">${t.ok ? `Connected to ${esc(new URL(t.pod_url).hostname)} (${esc(t.environment)}).` : esc(t.error)}</span>` : ''}</div>
        <p class="small mut">The test makes one read-only call to the pod. Production loads stay blocked unless your organisation allows them.</p>
      </section>
      <section class="panel sec"><h2>HDL file settings</h2>
        <div class="row"><div class="field"><label for="sso">Source system owner</label><input id="sso" autocomplete="off" spellcheck="false" value="${esc(S.settings.hdl.source_system_owner)}"></div>
          <button class="btn" data-act="ssosave" ${busy}>Save</button></div>
        <p class="small mut">Written as SourceSystemOwner on every HDL line. It must be a code in your pod's HRC_SOURCE_SYSTEM_OWNER lookup (HRC_SQLLOADER is always there); otherwise Oracle rejects every record. Applies to HDL files built after saving.
          Four-eyes rule: <b>${S.settings.hdl.require_four_eyes ? 'on' : 'off'}</b>.</p>
      </section>
      ${S.settings.bip ? `<section class="panel sec"><h2>BI Publisher reports</h2>
        <p class="small">DataWiz runs reconciliation queries on Oracle through one BI Publisher report, the <b>DataWiz query runner</b>, which a BI administrator uploads once (see <code>docs/bip-query-runner.md</code>). Queries are read only.</p>
        <div class="row"><div class="field grow"><label for="bippath">Query runner report (catalog path)</label><input id="bippath" autocomplete="off" spellcheck="false" placeholder="${esc(S.settings.bip.default_report_path)}" value="${esc(S.settings.bip.report_path || '')}"></div></div>
        <label class="row small"><input type="checkbox" id="bippers" ${S.settings.bip.show_personal ? 'checked' : ''}> Show personal columns (national IDs, birth dates, bank, salary, contact details) in BIP reports. Off: they are masked.</label>
        <div class="row"><button class="btn" data-act="bipsave" ${busy}>Save</button><span class="small mut">${S.settings.bip.report_path ? 'Set.' : 'Not set: BIP reports are off.'}</span></div>
      </section>` : ''}
      <section class="panel sec"><h2>Oracle business objects</h2>
        <p class="small mut">DataWiz has ${fmt(S.settings.objects.builtin.length)} objects built in: ${S.settings.objects.builtin.map(o => esc(o.name)).join(', ')}.
          To load any other HDL object (for example balances, accrual balances, grade rates, talent profiles or goals), add the file template your Oracle instance generates:
          in Oracle open <b>Data Exchange &gt; View Business Objects</b>, find the object, choose <b>Generate File Template</b>, pick the attributes you need and download it.
          DataWiz then recognises files for it, maps their columns to its attributes, and writes and loads it like the built-in objects.</p>
        ${S.settings.objects.templates.length ? `<div class="scroll"><table class="stack"><thead><tr><th>Business object</th><th>Components</th><th class="n">Attributes</th><th>Added</th><th></th></tr></thead><tbody>
          ${S.settings.objects.templates.map(t => `<tr><td data-l="Object"><b>${esc(t.name)}</b> <span class="small mut">${esc(t.file)}</span></td>
            <td data-l="Components" class="small">${t.components.map(c => esc(c.name)).join(', ')}</td><td class="n" data-l="Attributes">${fmt(t.attributes)}</td>
            <td data-l="Added" class="small">${esc(new Date(t.added_at).toLocaleDateString())}${t.added_by ? ` by ${esc(t.added_by)}` : ''}</td>
            <td data-l=""><button class="btn sm" data-act="tpldel" data-name="${esc(t.name)}" ${busy}>Remove</button></td></tr>`).join('')}
          </tbody></table></div>` : '<p class="small">No templates added yet.</p>'}
        <div class="row"><div class="field"><label for="tplfile">Template file (.dat, or a .zip of them)</label><input id="tplfile" type="file" accept=".dat,.zip"></div>
          <button class="btn" data-act="tpladd" ${busy}>Add template</button></div>
        <p class="small mut">A template holds attribute names only, no records. Objects added this way have not been proven on an Oracle pod by DataWiz, so load them to a TEST instance first.</p>
      </section>
      <section class="panel sec"><h2>People</h2>
        <div class="scroll"><table class="stack"><thead><tr><th>Name</th><th>Email</th><th>Role</th><th>Status</th><th></th></tr></thead><tbody>
        ${S.settings.users.map(u => `<tr class="${u.disabled ? 'mut' : ''}"><td data-l="Name"><b>${esc(u.name)}</b>${u.id === S.me.id ? ' <span class="small mut">(you)</span>' : ''}</td><td data-l="Email">${esc(u.email)}</td>
          <td data-l="Role">${esc(u.role)}</td><td data-l="Status">${u.disabled ? '<span class="chip err">disabled</span>' : u.live_sessions ? `<span class="chip ok">${u.live_sessions} signed in</span>` : '<span class="chip mut">signed out</span>'}</td>
          <td data-l="">${u.disabled ? '' : `<button class="btn sm" data-act="utoken" data-id="${esc(u.id)}" data-name="${esc(u.name)}" ${busy}>Sign-in token</button>
            ${u.live_sessions ? `<button class="btn sm" data-act="uend" data-id="${esc(u.id)}" ${busy}>End sessions</button>` : ''}
            ${u.id !== S.me.id ? `<button class="btn sm" data-act="udisable" data-id="${esc(u.id)}" data-name="${esc(u.name)}" ${busy}>Disable</button>` : ''}`}</td></tr>`).join('')}
        </tbody></table></div>
        <h3 class="subh">Add a person</h3>
        <div class="row"><div class="field"><label for="nname">Name</label><input id="nname" autocomplete="off"></div>
          <div class="field"><label for="nmail">Email</label><input id="nmail" type="email" autocomplete="off"></div>
          <div class="field"><label for="nrole">Role</label><select id="nrole"><option value="consultant">Consultant (prepares runs)</option><option value="approver">Approver (approves gates)</option><option value="viewer">Viewer (read only)</option><option value="admin">Admin (settings and people)</option></select></div>
          <button class="btn" data-act="uadd" ${busy}>Add</button></div>
        <p class="small mut">With the four-eyes rule, whoever changes fixes or mappings cannot approve them, so add at least two approvers.</p>
      </section>`;
  }

  // ---------------------------------------------------------------- drawers
  function drawer(title, body) {
    paint($('drawer'), `<header><h2 style="flex:1">${esc(title)}</h2><button class="btn sm" data-act="close">Close</button></header><div class="body">${body}</div>`);
    closeAll.back = document.activeElement;
    $('drawer').classList.add('open'); $('ov').classList.add('open'); $('drawer').querySelector('button')?.focus();
  }
  // The content security policy forbids style attributes in markup, so styles travel as data-style and are applied via the CSSOM.
  function paint(el, html) {
    el.innerHTML = html.replace(/ style="/g, ' data-style="');
    for (const n of el.querySelectorAll('[data-style]')) n.style.cssText = n.dataset.style;
    // Uploaded files live in a set named files-<date>-<time>-<id> behind the scenes; people see only their own file names.
    const w = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    for (let t = w.nextNode(); t; t = w.nextNode()) if (t.data.includes('files-')) {
      t.data = t.data.replace(/from folder files-\d{8}-\d{6}-[0-9a-f]{4}(?!\/)/g, 'with the uploaded files').replace(/files-\d{8}-\d{6}-[0-9a-f]{4}\//g, '').replace(/files-\d{8}-\d{6}-[0-9a-f]{4}/g, 'your uploaded files');
    }
  }
  // A small dialog that asks for a reason (replaces window.prompt, which the policy-free page can still show but is not accessible).
  function ask(title, text, then) {
    ask.then = then; ask.back = document.activeElement;
    paint($('modal'), `<h2 id="mt">${esc(title)}</h2><p class="small">${esc(text)}</p><div class="field"><label for="mreason">Reason</label><textarea id="mreason" maxlength="500"></textarea></div>
      <div class="row"><button class="btn pri" data-act="mok">Confirm</button><button class="btn" data-act="mcancel">Cancel</button></div>`);
    $('modal').classList.add('open'); $('ov').classList.add('open'); $('mreason').focus();
  }
  function closeModal() { $('modal').classList.remove('open'); if (!['drawer', 'chat'].some(id => $(id).classList.contains('open'))) $('ov').classList.remove('open'); ask.back?.focus?.(); }
  function closeAll() {
    for (const id of ['drawer', 'chat', 'modal', 'ov']) $(id).classList.remove('open');
    if (closeAll.back?.isConnected) closeAll.back.focus(); // focus goes back to what opened the panel
    closeAll.back = null;
  }
  function table(cols, rows) {
    return `<div class="scroll"><table><thead><tr>${cols.map(c => `<th>${esc(c)}</th>`).join('')}</tr></thead><tbody>${rows.map(r => `<tr>${cols.map(c => `<td>${esc(r[c])}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`;
  }
  function chatRender() {
    const c = S.chat;
    paint($('chat'), `<header><h2 style="flex:1">Copilot</h2><button class="btn sm" data-act="newchat">New</button><button class="btn sm" data-act="close">Close</button></header>
      <div class="msgs" id="msgs">${c.msgs.map(m => `<div class="msg ${m.me ? 'me' : 'ai'}">${esc(m.text)}${m.tools?.length ? `<div class="tools">Looked at: ${esc([...new Set(m.tools)].join(', '))}</div>` : ''}</div>`).join('') ||
        '<p class="small mut">Ask about this run: problems, column matching, why records failed, what an Oracle field or error means. The copilot works offline (no AI service, no key) and cannot approve, fix or submit; you do those here. Type <b>help</b> for examples.</p>'}
        ${c.wait ? '<div class="msg ai mut">Thinking…</div>' : ''}</div>
      <div class="chatin"><textarea id="q" aria-label="Message" placeholder="Which workers failed and why?"></textarea><button class="btn pri" data-act="ask" ${c.wait ? 'disabled' : ''}>Send</button></div>`);
    const m = $('msgs'); m.scrollTop = m.scrollHeight;
  }

  // ---------------------------------------------------------------- render, load, polling
  function render() { draw(); window.DWlive?.after(); }
  function draw() {
    document.body.classList.toggle('app', !!S.me);
    { const run = S.runId && (S.runs || []).find(r => r.id === S.runId); document.title = `${S.settings ? 'Settings' : S.cfg && window.DWcfg ? window.DWcfg.title() : run ? `${run.ref || ''} ${run.name}`.trim() : S.me ? 'Migrations' : 'Sign in'} · DataWiz`; }
    paint($('top'), top());
    if (!S.me) {
      paint($('side'), ''); paint($('pg'), signin());
      if (S.local === undefined) { // ask once whether one-click sign-in is offered here
        S.local = null;
        fetch('/api/session/local').then(r => r.json()).then(j => { S.local = j; if (!S.me) paint($('pg'), signin()); }).catch(() => {});
      }
      return;
    }
    { // keep the cursor in the search box when the sidebar is redrawn while typing
      const f = document.activeElement?.id === 'runq' ? document.activeElement : null, at = f && [f.selectionStart, f.selectionEnd];
      paint($('side'), side());
      if (f) { const n = $('runq'); if (n) { n.focus(); try { n.setSelectionRange(...at); } catch { /* search inputs may not allow it */ } } }
    }
    if (S.settings) paint($('pg'), `<div class="wrap">${settingsScreen()}</div>`);
    else if (S.runId && S.view) { paint($('pg'), S.classic ? `<div class="wrap">${runScreen()}<p class="small"><button class="lnk" data-act="classic">Back to the main view</button></p></div>` : agentScreen()); afterAgent(); paintLive(); }
    else if (S.runId) paint($('pg'), `<div class="wrap" aria-busy="true" aria-label="Loading the migration"><span class="skel" style="width:38%;height:22px"></span><br>${[90, 70, 80, 55].map(w => `<span class="skel" style="width:${w}%"></span><br>`).join('')}<span class="skel" style="height:180px;border-radius:12px"></span></div>`);
    else if (S.cfg && window.DWcfg) { paint($('pg'), window.DWcfg.screen()); window.DWcfg.after?.(); }
    else if (S.runs) paint($('pg'), S.page === 'start' ? (can('work') ? startScreen() : '<div class="wrap"><p class="mut">Your role can view migrations but not start them.</p></div>')
      : S.page === 'templates' ? templatesScreen() : S.page === 'history' ? historyScreen() : S.page === 'projects' ? projectsScreen() : S.page === 'quick' ? homeScreen(S.runs) : welcomeScreen(S.runs));
  }
  async function loadRun() {
    const id = S.runId, seq = ++S.seq;
    const [v, a] = await Promise.all([api('GET', `/api/runs/${id}/view`), api('GET', `/api/runs/${id}/activity`)]);
    if (v.waiting_for === 'mapping') for (const o of new Set(v.review.mappings.map(m => m.object_name))) if (!S.catalog[o]) S.catalog[o] = await api('GET', `/api/catalog?object=${encodeURIComponent(o)}`);
    if (seq !== S.seq || id !== S.runId) return; // a newer load or another run has taken over
    if (v.state?.run?.mode === 'configured') { location.replace(`#/cfgrun/${id}`); return; } // it has its own screen
    S.view = v; S.activity = a;
    clearTimeout(S.poll);
    liveLoop(id);
    // Steps that need no decision run by themselves: reading, checking, proposing mappings, building HDL, collecting results.
    const key = `${id}|${v.stage}|${v.review?.rounds ?? ''}`;
    if (can('work') && !v.cancelled && !v.waiting_for && !v.loading && !v.results && ['ingest', 'discover', 'verify', 'map', 'transform', 'results'].includes(v.stage) && S.auto !== key) {
      S.auto = key;
      setTimeout(() => { if (S.runId === id && !S.busy) act('Working', async () => { paintLive(); await api('POST', `/api/runs/${id}/continue`); await loadRun(); }); }, 60);
    }
    // While Oracle loads: people who work on runs move it on; everyone else just watches.
    if (v.loading || (v.stage === 'upload' && !v.waiting_for)) S.poll = setTimeout(() => {
      if (id !== S.runId || !S.token) return;
      (can('work') ? api('POST', `/api/runs/${id}/continue`).catch(e => (e.status === 409 ? null : Promise.reject(e))) : Promise.resolve())
        .then(loadRun).then(render).catch(e => { toast(`${e.message} (retrying)`); S.poll = setTimeout(() => loadRun().then(render).catch(() => {}), 5000); });
    }, 2500);
  }
  async function load() {
    if (!S.token) return render();
    try {
      S.me = S.me || await api('GET', '/api/me');
      if (S.projects == null) { S.projects = undefined; api('GET', '/api/projects').then(p => { S.projects = p; if (S.projOpen) render(); }).catch(() => { S.projects = []; }); }
      const r = route();
      clearTimeout(S.poll); S.seq++;
      S.runId = r.run || null; S.view = null; S.settings = null; S.page = r.page || null; S.cfg = r.cfg || null;
      S.runs = await api('GET', '/api/runs'); // the sidebar lists every migration on every page
      if (S.page === 'start' || S.page === 'templates') S.objects ||= await api('GET', '/api/guide/objects');
      if (S.page === 'start' || S.page === 'projects') S.projects = await api('GET', '/api/projects').catch(() => S.projects || []);
      if (r.settings) await loadSettings();
      else if (S.cfg) await window.DWcfg.load(S.cfg);
      else if (S.runId) await loadRun();
      else if (!S.page) [S.home, S.homeRuns] = await Promise.all([api('GET', '/api/config/overview').catch(() => null), api('GET', '/api/configured').catch(() => [])]);
      else S.ws = can('work') ? await api('GET', '/api/workspace').catch(() => null) : null;
      render();
    } catch (err) {
      if (!S.token) return;
      render();
      if (!S.view && !S.settings && (S.runId || !S.runs)) paint($('pg'), `<section class="panel sec"><h2>Could not load this page</h2><p class="err-text">${esc(err.message)}</p><p><a href="#/runs">Back to runs</a></p></section>`);
    }
  }

  // A session in another project: start over there, keeping nothing from this project on screen.
  function enterProject(r, msg, hash = '#/runs') {
    clearTimeout(S.poll); S.seq++;
    S.token = r.token; localStorage.setItem('dw.token', S.token);
    Object.assign(S, { me: null, view: null, runs: null, runId: null, activity: [], catalog: {}, chat: { id: null, msgs: [] }, projects: null, ws: null, up: [], folder: '', name: '', projOpen: false, settings: null, live: { runId: null, seq: 0, events: [] } });
    if (location.hash === hash) load(); else location.hash = hash;
    toast(msg);
  }

  // ---------------------------------------------------------------- guided, template-driven migration (D-077)
  // Home → Start New Migration (project, business object, create or update, template or own file) → column review →
  // validation → fixes → HDL review → Oracle load → reconciliation, plus the Template Repository, history and projects.
  const PAGE_T = { start: 'Start new migration', templates: 'Template repository', history: 'Migration history', projects: 'Manage projects', quick: 'Load any files' };
  const LEVEL_CHIP = { ready: 'ok', preview: 'warn', custom: 'info', planned: 'mut' };
  const OPS = { create: 'Create new records', update: 'Update existing records' };
  const GSTEPS = ['Project', 'Business object', 'Template / upload', 'Mapping', 'Validation', 'HDL review', 'Oracle load', 'Reconciliation'];
  const DATE_FMTS = ['YYYY-MM-DD', 'YYYY/MM/DD', 'DD/MM/YYYY', 'MM/DD/YYYY', 'DD-Mon-YYYY'];
  const opWord = o => (o === 'update' ? 'Update' : o === 'create' ? 'Create' : '—');
  const objLabel = n => (S.objects || []).find(o => o.name === n)?.label || String(n || '').replace(/([a-z])([A-Z])/g, '$1 $2');

  async function download(path, fallback) {
    const r = await fetch(path, { headers: { authorization: `Bearer ${S.token}` } });
    if (!r.ok) { const j = await r.json().catch(() => ({})); throw new Error(j.error || `HTTP ${r.status}`); }
    const name = /filename="([^"]+)"/.exec(r.headers.get('content-disposition') || '')?.[1] || fallback;
    const url = URL.createObjectURL(await r.blob()), link = document.createElement('a');
    link.href = url; link.download = name; document.body.appendChild(link); link.click(); link.remove(); setTimeout(() => URL.revokeObjectURL(url), 5000);
    toast(`Downloaded ${name}`);
  }
  function modal(html, focus) { ask.back = document.activeElement; paint($('modal'), html); $('modal').classList.add('open'); $('ov').classList.add('open'); if (focus) $(focus)?.focus(); }

  // The status words of the migration history.
  function histStatus(r) {
    if (r.status === 'cancelled') return ['Stopped', 'mut'];
    if (r.paused_at) return ['Paused', 'warn'];
    const s = r.submission_status;
    if (s) return ({ uploading: ['Submitted', 'info'], submitted: ['Submitted', 'info'], importing: ['Importing', 'info'], loading: ['Loading', 'info'],
      completed: [r.failed ? 'Completed with errors' : 'Completed', r.failed ? 'warn' : 'ok'], completed_with_errors: ['Completed with errors', 'warn'], failed: ['Failed', 'err'], stopped: ['Stopped', 'mut'] })[s] || [s, 'mut'];
    return ({ ingest: ['Draft', 'mut'], discover: ['Draft', 'mut'], scope: [r.guided ? 'Mapping review' : 'Ready for review', 'warn'], verify: ['Validation in progress', 'info'],
      fix: [r.status === 'waiting_approval' ? 'Validation: needs review' : 'Validation in progress', 'warn'], map: ['Ready for review', 'warn'], transform: ['Ready for Oracle submission', 'warn'],
      upload: ['Submitted', 'info'], results: ['Completed', 'ok'], closed: ['Completed', 'ok'] })[r.current_stage] || [r.status, 'mut'];
  }
  const hchip = r => { const [t, k] = histStatus(r); return `<span class="chip ${k}">${esc(t)}</span>`; };
  const objOf = r => r.object_name ? objLabel(r.object_name) : (r.objects || []).join(', ') || '—';

  // The eight steps, shown on the start screen and on a guided migration.
  function gsteps(cur, states = {}) {
    return `<ol class="gsteps" aria-label="Migration steps">${GSTEPS.map((t, i) => {
      const st = states[i] || (i < cur ? 'done' : i === cur ? 'live' : 'todo');
      return `<li class="${st}" ${i === cur ? 'aria-current="step"' : ''}><span class="gn">${st === 'done' ? ico('check') : st === 'fail' ? ico('x') : i + 1}</span><span class="gt">${esc(t)}</span>${states.note?.[i] ? `<small>${esc(states.note[i])}</small>` : ''}</li>`;
    }).join('')}</ol>`;
  }
  // Where a guided migration is, as the eight steps (the first three are done once it exists).
  function guidedRail() {
    const v = S.view, st = v.stage, note = {}, s = { note };
    let cur = { ingest: 3, discover: 3, scope: 3, verify: 4, fix: 4, map: 5, transform: 5, upload: 6, results: 7, closed: 7 }[st] ?? 3;
    if (st === 'scope' && v.waiting_for === 'scope') { s[3] = 'done'; cur = 4; s[4] = 'needs'; note[4] = 'Waiting for an approver'; }
    if (v.waiting_for === 'columns') { s[3] = 'needs'; note[3] = 'Your turn'; }
    if (v.waiting_for === 'fixes') { s[4] = 'needs'; note[4] = v.review?.open_errors ? `${fmt(v.review.open_errors)} to sort out` : 'Your turn'; }
    if (v.waiting_for === 'submit') { s[5] = 'needs'; note[5] = 'Approve to send'; }
    if (v.waiting_for === 'paused') { s[cur] = 'needs'; note[cur] = 'Paused'; }
    if (v.loading) note[6] = `${Number(v.loading.percent) || 0}%`;
    if (v.results) { const f = v.results.reduce((n, o) => n + notIn(o), 0); s[6] = f ? 'warn' : 'done'; s[7] = f ? 'warn' : 'done'; note[7] = f ? `${fmt(f)} didn't go in` : 'Done'; }
    if (v.cancelled) { s[cur] = 'fail'; note[cur] = 'Stopped'; }
    return gsteps(cur, s);
  }

  // Home answers one question: what next? Then the three places, and what was done lately.
  const CFG_PCT = { map: 45, transform: 80, upload: 90, results: 95, closed: 100 };
  function welcomeScreen(runs) {
    const o = S.home || {}, mine = S.homeRuns || [], w = can('work'), first = String(S.me.name || '').split(' ')[0], hour = new Date().getHours();
    const open = mine.find(r => r.status !== 'cancelled' && ['map', 'transform'].includes(r.stage)), sum = k => mine.reduce((n, r) => n + (Number(r[k]) || 0), 0);
    const hello = `${hour < 12 ? 'Good morning' : hour < 18 ? 'Good afternoon' : 'Good evening'}${first ? `, ${esc(first)}` : ''}`;
    const line = open ? `<b>${esc(open.name)}</b> is ${open.stage === 'transform' ? 'ready: its Oracle file is built.' : open.errors ? `${plural(open.errors, 'error')} away from clean data.` : 'waiting where you left it.'}`
      : 'Drop a client\'s old HR file. DataWiz finds the problems, you decide the fixes, and Oracle gets clean data.';
    const todo = [['Add a template', o.templates > 0, '#/config/templates'], ['Turn on a checking rule', o.validation_rules > 0, '#/config/validation'], ['Start a migration', mine.length > 0, '#/migrate'],
      ['Match a client\'s columns', o.header_maps > 0 || mine.some(r => r.written), '#/migrate'], ['Build an Oracle file', mine.some(r => r.written), '#/migrate']];
    const done = todo.filter(t => t[1]).length, next = todo.findIndex(t => !t[1]), checked = sum('records'), written = sum('written'), share = checked ? Math.min(100, Math.round(written * 100 / checked)) : 0;
    const row = r => {
      const c = mine.find(x => x.id === r.id), stage = r.current_stage || r.stage, pct = r.status === 'completed' || stage === 'closed' ? 100 : c ? CFG_PCT[stage] ?? 30 : Math.round(Math.max(0, stageIdx(stage)) / (STAGES.length - 1) * 100);
      const k = r.status === 'cancelled' ? 'mut' : pct === 100 ? 'ok' : r.status === 'waiting_approval' ? 'warn' : '';
      return `<a class="rr" href="${runHref(r)}"><span class="dial ${k}" style="--p:${pct}">${r.status === 'cancelled' ? ico('x') : pct === 100 ? ico('check') : pct}</span><span><b>${esc(r.name)}</b><small>${esc([r.ref, when(r.created_at)].filter(Boolean).join(' · '))}</small></span>${statusChip(r.status)}</a>`;
    };
    const stop = (cls, h, i, t, d, st) => `<a class="stop ${cls}" href="${h}"><span class="sic">${ico(i)}</span><b>${t}</b><p>${d}</p><span class="st">${st}${ico('arrow')}</span></a>`;
    return `<div class="hm">
      <section class="stage1"><div><h1>${hello}</h1><p>${line}</p>
        <div class="row">${!w ? '<a class="btn pri big" href="#/reports">See the results</a>' : open ? `<a class="btn pri big" href="#/cfgrun/${esc(open.id)}">Continue ${esc(open.ref || '')}${ico('arrow')}</a><a class="btn line big" href="#/migrate">New migration</a>` : `<a class="btn pri big" href="#/migrate">${ico('upload')}Start a migration</a>`}
          ${open && w ? '' : '<button class="btn line big" type="button" data-act="tour">Show me around</button>'}</div></div>
        <div class="orbit" aria-hidden="true"><div class="o o2"><span class="s s1">${ico('shield')}</span><span class="s s2">${ico('file')}</span></div><div class="o o1"><span class="s">${ico('cloud')}</span></div><div class="core">${ico('spark')}</div></div></section>
      <nav class="path" aria-label="The three parts of DataWiz">
        ${stop('setup', '#/config', 'gear', 'Set up', 'Templates, rules and value mappings. Do it once.', o.templates ? plural(o.templates, 'template') : 'Start here')}
        ${stop('migrate', '#/migrate', 'upload', 'Migrate', 'Drop the client\'s file, fix what is flagged, build the Oracle file.', mine.length ? plural(mine.length, 'migration') : 'Drop a file')}
        ${stop('results', '#/reports', 'list', 'Results', 'What went in, what was left out and why.', written ? `${plural(written, 'record')} written` : 'Reports')}</nav>
      <div class="duo"><section class="panel"><header class="rh"><h2>Pick up where you left off</h2>${runs.length > 5 ? '<a href="#/history" class="small">See all</a>' : ''}</header>
          ${runs.length ? runs.slice(0, 5).map(row).join('') : '<p class="mut">Your migrations will show up here, with how far each one has come.</p>'}</section>
        <section class="panel">${done < todo.length ? `<header class="rh"><h2>Getting started</h2></header><div class="dial bigdial" style="--p:${done * 100 / todo.length}"><span>${done}/${todo.length}<small>done</small></span></div>
            <ul class="todo">${todo.map(([t, ok, h], i) => `<li class="${ok ? 'ok' : i === next ? 'next' : ''}"><a href="${h}"><i>${ok ? ico('check') : ''}</i><span>${t}</span></a></li>`).join('')}</ul>`
          : `<header class="rh"><h2>So far</h2></header><div class="dial bigdial ok" style="--p:${share}"><span>${share}%<small>written</small></span></div>
            <div class="sums"><div><b data-count="${checked}">${fmt(checked)}</b><span class="small mut">records received</span></div><div><b data-count="${written}">${fmt(written)}</b><span class="small mut">written for Oracle</span></div></div>`}</section></div>
    </div>`;
  }

  // ---- Start New Migration: project → business object → operation → template or own file
  function startScreen() {
    const g = S.g ||= { step: 0 }, p = S.me.project || {};
    const objs = S.objects || [], o = objs.find(x => x.name === g.object);
    let body = '';
    if (g.step === 0) {
      const others = (S.projects || []).filter(x => !x.current);
      body = `<h2>Which project are you working on?</h2><p class="mut">A project is one Oracle HCM instance with its own files, people and migrations.</p>
        <div class="choices">
          <div class="choice on"><span class="pav" aria-hidden="true">${esc(String(p.name || '?').slice(0, 2).toUpperCase())}</span><span><b>${esc(p.name || '')}</b><small>${esc(p.instance ? `${p.instance} · ${String(p.environment || '').toUpperCase()}` : 'No Oracle instance connected yet')}</small></span>${ico('check')}</div>
          ${others.map(x => `<button class="choice" data-act="gproj" data-id="${esc(x.id)}" data-name="${esc(x.name)}"><span class="pav" aria-hidden="true">${esc(String(x.name).slice(0, 2).toUpperCase())}</span><span><b>${esc(x.name)}</b><small>${esc(instLine(x))}</small></span><span class="small">Switch</span></button>`).join('')}
        </div>
        ${p.instance ? '' : `<p class="small warn">${ico('alert')}You can prepare and check everything now; sending to Oracle needs the instance connected${S.me.role === 'admin' ? ' in <a href="#/settings">Settings</a>' : ' by an admin'}.</p>`}
        <div class="wizbar"><span></span><button class="btn pri" data-act="gnext">Continue with ${esc(p.name || 'this project')}${ico('arrow')}</button></div>`;
    } else if (g.step === 1) {
      body = `<h2>Which Oracle HCM business object would you like to load or update today?</h2>
        <div class="combo"><label class="vh" for="gobjq">Search business objects</label><span class="cic">${ico('search')}</span>
          <input id="gobjq" type="search" role="combobox" aria-controls="objlist" aria-expanded="true" placeholder="Search: Grade, Location, Worker…" value="${esc(S.gq || '')}" autocomplete="off"></div>
        <div id="objlist" class="objlist" role="listbox" aria-label="Business objects">${objList()}</div>
        <p class="small mut">${ico('info')}<b>Ready</b>: proven end to end in DataWiz. <b>Available, not yet proven</b>: DataWiz can map, check and write it; load it to a TEST instance first. Objects from your own Oracle templates are added in Settings.</p>
        <div class="wizbar"><button class="btn" data-act="gback">Back</button><button class="btn pri" data-act="gnext" ${o?.selectable ? '' : 'disabled'}>Continue${ico('arrow')}</button></div>`;
    } else if (g.step === 2) {
      const ops = o?.operations || [];
      body = `<h2>What would you like to do?</h2><p class="mut">With <b>${esc(o?.label || '')}</b> records.</p>
        <div class="opcards">${['create', 'update'].map(k => {
          const ok = ops.includes(k);
          const d = k === 'create' ? `Each row becomes a new ${esc((o?.label || '').toLowerCase())}. DataWiz checks the codes don't already exist in Oracle.`
            : `Each row names an existing ${esc((o?.label || '').toLowerCase())} by Oracle's own keys; only the values you give change, from the date you give.`;
          return `<button class="opcard ${g.operation === k ? 'on' : ''}" data-act="gop" data-op="${k}" ${ok ? '' : 'disabled'} aria-pressed="${g.operation === k}">
            <span class="aic">${ico(k === 'create' ? 'plus' : 'file')}</span><b>${OPS[k]}</b><span class="small mut">${ok ? d : `Not available for ${esc(o?.label || 'this object')} yet: DataWiz does not know the keys Oracle uses to find existing records.`}</span></button>`;
        }).join('')}</div>
        <p class="small mut">${ico('info')}Oracle HDL sends both as <code>MERGE</code> lines. For new records DataWiz writes its own source keys; for updates it finds each record by Oracle's user keys, so records created in Oracle's screens can be updated too, and no default overwrites a value Oracle holds.</p>
        <div class="wizbar"><button class="btn" data-act="gback">Back</button><button class="btn pri" data-act="gnext" ${g.operation && ops.includes(g.operation) ? '' : 'disabled'}>Continue${ico('arrow')}</button></div>`;
    } else {
      const hasFiles = !!S.folder && (S.up.some(u => u.folder === S.folder && u.state === 'ok') || (setOf(S.folder)?.items || []).length);
      const busy = S.busy || S.up.some(u => u.state === 'up');
      body = `<h2>Use the template, or your own file</h2>
        ${g.previous ? `<p class="small info-box">${ico('info')}This replaces the paused migration <b>${esc(g.previousRef || '')}</b>. The column matches you confirmed there are used again.</p>` : ''}
        <div class="twocol">
          <section class="panel sec tplbox"><h3>${ico('file')}${esc(o?.label || '')} template</h3>
            <p class="small">An Excel file with the fields Oracle needs for <b>${esc(OPS[g.operation].toLowerCase())}</b>: required columns marked, drop-down lists for codes, instructions and sample records.</p>
            <button class="btn" data-act="gdl" data-path="/api/templates/${esc(g.object)}?operation=${esc(g.operation)}">${ico('file')}Download the template</button>
            <p class="small mut">Fill it in and drop it here. Any other Excel or CSV file works too: you match its columns in the next step.</p></section>
          <section><div class="agent ${hasFiles ? 'has' : ''}"><div class="ring" aria-hidden="true"></div>
            <label class="drop drop2" id="drop" for="fpick"><span class="orb2" aria-hidden="true">${ico('upload')}</span><b>Drop your file here</b>
              <span class="small mut">or click to pick it: Excel, CSV, text, JSON or XML</span><input type="file" id="fpick" class="vh"></label></div>
            <div id="uplist">${uploadList()}</div></section>
        </div>
        <div class="field"><label for="rn">Name this migration (optional)</label><input id="rn" value="${esc(S.name)}" placeholder="For example: Grades wave 1" autocomplete="off"></div>
        <div class="wizbar"><button class="btn" data-act="gback">Back</button><button class="btn pri" id="gobtn" data-act="gstart" ${busy ? 'disabled' : ''}>${ico('spark')}Read the file and match its columns</button></div>`;
    }
    const sel = [p.name, o?.label, g.operation && OPS[g.operation]].filter(Boolean);
    return `<div class="wrap wiz"><header class="pghd"><h1>Start new migration</h1>${sel.length ? `<p class="small mut">${sel.map(esc).join(' · ')}</p>` : ''}</header>
      ${gsteps([0, 1, 1, 2][g.step])}<section class="panel wizcard">${body}</section></div>`;
  }
  function objList() {
    const q = String(S.gq || '').trim().toLowerCase();
    const objs = (S.objects || []).filter(o => !q || `${o.label} ${o.name} ${o.description}`.toLowerCase().includes(q));
    return objs.map(o => `<button class="objrow ${S.g?.object === o.name ? 'on' : ''}" role="option" aria-selected="${S.g?.object === o.name}" data-act="gobj" data-n="${esc(o.name)}" ${o.selectable ? '' : 'disabled'}>
        <span class="ot"><b>${esc(o.label)}</b><small>${esc(o.description || '')}</small></span><span class="chip ${LEVEL_CHIP[o.level]}">${esc(o.level_text)}</span></button>`).join('')
      || `<p class="small mut pad">No business object matches “${esc(S.gq)}”.</p>`;
  }

  // ---- Template Repository
  function templatesScreen() {
    const objs = S.objects || [], n = l => objs.filter(o => o.level === l).length;
    const filt = S.tlv || 'all';
    return `<div class="wrap wide"><header class="pghd"><h1>Template repository</h1><p class="mut">An Excel template for each Oracle HCM business object: required fields, the format of every field, code lists and two example records. Fill one in and upload it in <a href="#/start">Start New Migration</a>.</p></header>
      <div class="info-box small">${ico('info')}<span>A template is <b>not</b> the HDL file: DataWiz writes Oracle's HDL structure from it after checking every record. Fields come only from DataWiz's HDL catalog or from the templates your Oracle instance generates: nothing is invented. Example values are made up to show the format.</span></div>
      <form class="tplsearch" role="search"><div class="combo"><label class="vh" for="gtplq">Search business objects</label><span class="cic">${ico('search')}</span>
        <input id="gtplq" type="search" placeholder="Search by name, for example Grade, Location, Assignment" value="${esc(S.tq || '')}" autocomplete="off"></div>
        <button class="btn primary" type="submit">${ico('search')}Search</button></form>
      <div class="row tplfilt" role="group" aria-label="Show">${[['all', `All (${objs.length})`], ['ready', `Ready (${n('ready')})`], ['preview', `Available (${n('preview')})`], ['custom', `From your Oracle instance (${n('custom')})`], ['planned', `Not yet supported (${n('planned')})`]]
        .map(([k, t]) => `<button class="chipbtn ${filt === k ? 'on' : ''}" data-act="gtplfilt" data-k="${k}" aria-pressed="${filt === k}">${esc(t)}</button>`).join('')}</div>
      <section class="panel tpllist"><div class="tplhead" aria-hidden="true"><span>Business object</span><span>Support</span><span>Fields</span><span>HDL file</span><span>Template</span></div>
        <div id="tplgrid">${tplCards()}</div></section>
      ${tplImport()}</div>`;
  }
  function tplCards() {
    const q = String(S.tq || '').trim().toLowerCase().replace(/\s+/g, ''), filt = S.tlv || 'all';
    const rows = (S.objects || []).filter(o => (filt === 'all' || o.level === filt) && (!q || `${o.label}${o.name}${o.description || ''}`.toLowerCase().replace(/\s+/g, '').includes(q)));
    S.tcount = rows.length;
    return rows.map(o => {
      const open = S.topen === o.name;
      return `<div class="tplrow ${open ? 'open' : ''}">
        <div class="tplmain"><span class="tn"><b>${esc(o.label)}</b><small class="mut">${esc(o.description || o.name)}</small></span>
          <span><span class="chip ${LEVEL_CHIP[o.level]}" title="${esc(o.level_text)}">${esc({ ready: 'Ready', preview: 'Available', custom: 'From Oracle', planned: 'Not yet supported' }[o.level] || o.level_text)}</span></span>
          <span class="small">${o.selectable ? `<b>${fmt(o.required)}</b> required of ${fmt(o.attributes)}` : '—'}</span>
          <span class="small">${o.file ? `<code>${esc(o.file)}</code>` : '—'}</span>
          <span class="row nowrap">${o.selectable ? o.operations.map(op => `<button class="btn sm" data-act="gdl" data-path="/api/templates/${esc(o.name)}?operation=${op}" title="Download the ${op} template">${ico('file')}${op === 'create' ? 'Create' : 'Update'}</button>`).join('')
            + `<button class="btn sm ghost" data-act="gtplfields" data-name="${esc(o.name)}" aria-expanded="${open}">${open ? 'Hide fields' : 'Fields'}</button>` : '<span class="small mut">Add its Oracle template below</span>'}</span></div>
        ${open ? `<div class="tplfields">${tplFields(o)}</div>` : ''}</div>`;
    }).join('') || `<p class="mut small pad">Nothing matches “${esc(S.tq || '')}”. ${can('admin') ? 'If Oracle has this object, add its template below.' : 'Ask an admin to add its Oracle template.'}</p>`;
  }
  function tplFields(o) {
    const op = S.top || 'create', f = S.tplf?.[`${o.name}:${op}`];
    const ops = o.operations.length > 1 ? `<div class="row" role="group" aria-label="Operation">${o.operations.map(x => `<button class="chipbtn ${x === op ? 'on' : ''}" data-act="gtplop" data-name="${esc(o.name)}" data-op="${x}">${x === 'create' ? 'Create new records' : 'Update existing records'}</button>`).join('')}</div>` : '';
    if (!f) return `${ops}<p class="small mut">Loading the fields…</p>`;
    return `${ops}<div class="scroll"><table class="stack fields"><thead><tr><th>Column</th><th>Required</th><th>Format</th><th>Characters allowed</th><th class="n">Max length</th><th>Examples</th><th>Oracle attribute</th></tr></thead><tbody>
      ${f.columns.map(c => `<tr class="${c.required ? 'req' : ''}"><td data-l="Column"><b>${esc(c.label)}</b>${c.required ? ' <span class="err-text">*</span>' : ''}</td><td data-l="Required">${c.required ? '<b>Yes</b>' : 'No'}</td>
        <td data-l="Format">${esc(c.format)}${c.code_count ? `<br><span class="small mut">${fmt(c.code_count)} codes${c.code_count <= 8 ? `: ${c.codes.map(esc).join(', ')}` : ''}</span>` : ''}</td>
        <td data-l="Characters" class="small">${esc(c.chars)}</td><td class="n" data-l="Max length">${c.max ? fmt(c.max) : '—'}</td>
        <td data-l="Examples"><code>${c.examples.filter(x => x !== '').map(esc).join('</code> <code>') || '—'}</code></td><td data-l="Oracle attribute" class="small"><code>${esc(c.attribute.split('.').pop())}</code></td></tr>`).join('')}</tbody></table></div>
      <p class="small mut">* required. ${f.columns.some(c => c.curated) ? 'Examples come from DataWiz\'s sample records.' : 'Examples are made up to show the format.'}</p>`;
  }
  function tplImport() {
    const steps = `<ol class="small steps"><li>Sign in to your Oracle HCM instance and open <b>My Client Groups → Data Exchange → View Business Objects</b>.</li>
      <li>Select a business object and choose <b>Generate File</b>, then download its template (a <code>.dat</code> file; several can be put in one zip).</li>
      <li>Add the file or zip here. Every object in it appears in this list with its Excel template; objects DataWiz already has are skipped.</li></ol>`;
    return `<section class="panel tplimp"><h2>${ico('upload')}Add business objects from your Oracle instance</h2>
      <p class="small mut">Oracle offers no service that lists its HDL business objects, so DataWiz reads them from the template files Oracle generates. Each template holds the object's exact components and attribute names, flexfields included.</p>${steps}
      ${can('admin') ? `<div class="row"><label class="vh" for="tplimpfile">Oracle template file or zip</label><input id="tplimpfile" type="file" accept=".dat,.zip"><button class="btn primary" data-act="gtplimport">${ico('upload')}Add to the repository</button></div>
        ${S.timp ? `<div class="info-box small">${ico('info')}<span>${esc(S.timp)}</span></div>` : ''}` : '<p class="small">Only an admin can add templates.</p>'}</section>`;
  }

  // ---- Migration History
  function historyScreen() {
    return `<div class="wrap wide"><header class="pghd"><h1>Migration history</h1><p class="mut">Every migration in <b>${esc(S.me.project?.name || 'this project')}</b>, newest first.</p></header>
      <div class="combo"><label class="vh" for="ghq">Filter migrations</label><span class="cic">${ico('search')}</span><input id="ghq" type="search" placeholder="Filter by number, name, object or status" value="${esc(S.hq || '')}" autocomplete="off"></div>
      <section class="panel"><div class="scroll"><table class="stack hist"><thead><tr><th>Migration ID</th><th>Project</th><th>Business object</th><th>Operation</th><th>Source file</th><th>Created</th><th>Status</th>
        <th class="n">Records</th><th class="n">Loaded</th><th class="n">Failed</th><th>Import / load</th><th>Content ID</th><th>Open</th></tr></thead><tbody id="histbody">${histRows()}</tbody></table></div></section></div>`;
  }
  function histRows() {
    const q = String(S.hq || '').trim().toLowerCase(), proj = S.me.project?.name || '';
    const rows = (S.runs || []).filter(r => !q || `${r.ref} ${r.name} ${objOf(r)} ${histStatus(r)[0]} ${r.operation || ''}`.toLowerCase().includes(q));
    return rows.map(r => {
      const built = ['transform', 'upload', 'results', 'closed'].includes(r.current_stage);
      const acts = [`<a class="btn sm" href="${runHref(r)}">Open</a>`,
        r.current_stage === 'fix' && can('work') ? `<button class="btn sm ghost" data-act="gdl" data-path="/api/runs/${esc(r.id)}/validation.xlsx" title="Validation report">${ico('file')}Report</button>` : '',
        built && can('work') ? `<button class="btn sm ghost" data-act="gdl" data-path="/api/runs/${esc(r.id)}/hdl.zip" title="HDL zip">${ico('file')}HDL</button>` : '',
        r.content_id && can('work') ? `<button class="btn sm ghost" data-act="gdl" data-path="/api/runs/${esc(r.id)}/reconciliation.xlsx" title="Reconciliation report">${ico('file')}Reconciliation</button>` : '',
        r.paused_at && can('work') ? `<button class="btn sm" data-act="gresume" data-id="${esc(r.id)}">Resume</button>` : ''].join('');
      return `<tr><td data-l="ID"><b class="ref">${esc(r.ref)}</b><br><span class="small mut">${esc(r.name)}</span></td><td data-l="Project">${esc(proj)}</td><td data-l="Object">${esc(objOf(r))}</td>
        <td data-l="Operation">${esc(opWord(r.operation))}</td><td data-l="Source file" class="small">${esc(String(r.source_file || '').split('/').pop() || '—')}</td><td data-l="Created" class="small mut">${esc(when(r.created_at))}</td>
        <td data-l="Status">${hchip(r)}</td><td class="n" data-l="Records">${fmt(r.total_records)}</td><td class="n" data-l="Loaded">${r.content_id ? fmt(r.loaded) : '—'}</td><td class="n" data-l="Failed">${r.content_id ? (r.failed ? `<b class="err-text">${fmt(r.failed)}</b>` : '0') : '—'}</td>
        <td data-l="Import / load" class="small">${esc(r.phase || (r.submission_status ? r.submission_status : '—'))}</td><td data-l="Content ID" class="small"><code>${esc(r.content_id || '—')}</code></td><td data-l="Open"><div class="row nowrap">${acts}</div></td></tr>`;
    }).join('') || `<tr><td colspan="13" class="mut small">${q ? 'No migration matches the filter.' : 'No migrations yet.'}</td></tr>`;
  }

  // ---- Manage Projects
  function projectsScreen() {
    const list = S.projects || [];
    return `<div class="wrap"><header class="pghd"><h1>Manage projects</h1><p class="mut">Each project is one Oracle HCM instance with its own files, migrations, people and encryption key.</p></header>
      <div class="tplgrid">${list.map(x => `<article class="panel tpl ${x.current ? 'cur' : ''}"><header><b>${esc(x.name)}</b>${x.current ? '<span class="chip ok">Current</span>' : ''}</header>
          <p class="small mut">${esc(instLine(x))}</p>
          <div class="row">${x.current ? (S.me.role === 'admin' ? `<a class="btn sm" href="#/settings">${ico('gear')}Oracle connection and settings</a>` : '') : `<button class="btn sm" data-act="gproj" data-id="${esc(x.id)}" data-name="${esc(x.name)}" data-to="#/runs">Switch to this project</button>`}</div></article>`).join('') || '<p class="small mut">Loading…</p>'}
        ${S.me.role === 'admin' ? `<button class="panel tpl addp" data-act="projnew">${ico('plus')}<b>New project</b><span class="small mut">Another client or Oracle instance</span></button>` : ''}</div></div>`;
  }

  // ---- Inside a guided migration
  function columnsBody(r) {
    const tlabel = Object.fromEntries(r.targets.map(t => [t.attribute, t]));
    return `<section class="panel sec"><h2>Match your columns to ${esc(objLabel(r.object))}</h2>
      <p class="small mut">${esc(OPS[r.operation] || '')}. Required fields are marked *. Nothing is checked or sent until you confirm. Confirmed matches are remembered for files like this one.</p>
      ${r.files.map((f, fi) => {
        const byCol = Object.fromEntries(f.mappings.filter(m => !m.source_field.startsWith('(')).map(m => [m.source_field, m]));
        const consts = f.mappings.filter(m => m.source_field.startsWith('('));
        const amb = Object.fromEntries(f.ambiguous.map(a => [a.source_field, a]));
        const cols = f.columns.length ? f.columns.map(c => c.name) : Object.keys(byCol);
        const opts = cur => [`<option value="">Not used</option>`, ...r.targets.map(t => `<option value="${esc(t.attribute)}" ${t.attribute === cur ? 'selected' : ''}>${esc(t.label)}${t.required ? ' *' : ''}</option>`),
          ...(cur && !tlabel[cur] ? [`<option value="${esc(cur)}" selected>${esc(cur)}</option>`] : [])].join('');
        return `<h3 class="subh">${ico('file')}${esc(f.path.split('/').pop())}</h3>
          ${f.missing_required.length ? `<p class="small err-text">${ico('alert')}No column gives: ${f.missing_required.map(a => `<b>${esc(tlabel[a]?.label || a)}</b>`).join(', ')}. Pick the column that holds it.</p>` : ''}
          ${f.conflicts.length ? `<p class="small err-text">${ico('alert')}${f.conflicts.map(c => `${c.columns.map(esc).join(' and ')} both go to <b>${esc(tlabel[c.attribute]?.label || c.attribute)}</b>`).join('; ')}. Keep one.</p>` : ''}
          <div class="scroll"><table class="stack cols" data-fi="${fi}" data-path="${esc(f.path)}"><thead><tr><th>Your column</th><th>Oracle field</th><th>Date format</th><th>How sure</th><th>Check</th></tr></thead><tbody>
          ${cols.map(c => { const m = byCol[c], a = amb[c], t = m && tlabel[m.target_attribute];
            return `<tr class="${a ? 'amb' : ''}" data-col="${esc(c)}"><td data-l="Your column"><code>${esc(c)}</code></td>
              <td data-l="Oracle field">${can('work') ? `<select class="gmap" aria-label="Oracle field for ${esc(c)}">${opts(m?.target_attribute)}</select>` : esc(t?.label || m?.target_attribute || 'Not used')}</td>
              <td data-l="Date format">${t?.type === 'date' || m?.transform_spec?.type === 'date' ? `<select class="gfmt" aria-label="Date format of ${esc(c)}">${DATE_FMTS.map(d => `<option ${m?.transform_spec?.from === d ? 'selected' : ''}>${d}</option>`).join('')}</select>` : '<span class="mut small">—</span>'}</td>
              <td data-l="How sure">${m ? conf(Number(m.confidence)) : '<span class="mut small">—</span>'}</td>
              <td data-l="Check">${a ? `<label class="small ack"><input type="checkbox" class="gack" value="${esc(c)}"> ${esc(a.reason)} I checked it</label>` : m ? `<span class="small okc-t">${ico('check')}</span>` : ''}</td></tr>`; }).join('')}
          </tbody></table></div>
          ${consts.length ? `<p class="small mut">Filled in by DataWiz: ${consts.map(m => `<b>${esc(tlabel[m.target_attribute]?.label || m.target_attribute)}</b> = <code>${esc(m.transform_spec?.value ?? '')}</code>`).join(', ')} (Oracle's usual value; a column you match replaces it).</p>` : ''}`;
      }).join('')}
      ${can('work') ? `<div class="wizbar"><button class="btn" data-act="gsavecols">Save changes</button><button class="btn pri" data-act="gconfirm">${ico('check')}Confirm mapping and check the data</button></div>` : '<p class="small mut">Someone who works on migrations confirms the mapping.</p>'}
    </section>`;
  }
  function pausedBody() {
    const v = S.view, run = v.state.run;
    return `<section class="panel sec"><h2>${ico('clock')}Paused to reprepare the file</h2>
      <p>${run.pause_note ? esc(run.pause_note) : 'The file is being corrected outside DataWiz.'} <span class="small mut">Paused ${esc(when(run.paused_at))}.</span></p>
      <p class="small">Nothing was sent to Oracle. The validation report stays available; correct your file, then upload it as a new migration (the column matches are reused), or carry on here.</p>
      ${can('work') ? `<div class="row">${v.stage === 'fix' ? `<button class="btn" data-act="gdl" data-path="/api/runs/${esc(run.id)}/validation.xlsx">${ico('file')}Download the validation report</button>` : ''}
        <button class="btn pri" data-act="gprev">${ico('upload')}Upload the corrected file</button><button class="btn" data-act="gresume" data-id="${esc(run.id)}">Resume this migration</button></div>` : ''}</section>`;
  }
  function tiles(list) { return `<div class="tiles">${list.map(([n, t, k]) => `<div class="tile ${k || ''}"><b>${n}</b><span>${esc(t)}</span></div>`).join('')}</div>`; }
  function validationPanel() {
    const id = S.runId, key = `${id}|${S.view.review?.rounds ?? 0}|${S.view.review?.open_errors}`;
    if (S.gval?.key !== key) { S.gval = { key }; api('GET', `/api/runs/${id}/validation`).then(v => { if (S.gval?.key === key) { S.gval.v = v; render(); } }).catch(e => { if (S.gval?.key === key) { S.gval.err = e.message; render(); } }); }
    const v = S.gval.v, s = v?.summary;
    return `<section class="panel sec"><h2>Validation results</h2>
      ${s ? tiles([[fmt(s.total), 'Total records'], [fmt(s.valid), 'Valid records', 'ok'], [fmt(s.with_errors), 'Records with errors', s.with_errors ? 'err' : ''], [fmt(s.warnings_only), 'With warnings only', s.warnings_only ? 'warn' : ''], [fmt(s.eligible), 'Eligible to load', 'info']])
        : S.gval.err ? `<p class="small err-text">${esc(S.gval.err)}</p>` : '<span class="skel" style="width:60%"></span>'}
      ${can('work') ? `<p class="small mut">What you can do: <b>fix the errors here</b> (below), <b>download the report</b> and correct your file, <b>exit and reprepare</b> it, or <b>load only the valid records</b>.</p>
      <div class="row"><button class="btn" data-act="gdl" data-path="/api/runs/${esc(id)}/validation.xlsx">${ico('file')}Download validation report</button>
        <button class="btn" data-act="gpause">${ico('clock')}Exit and Reprepare File</button>
        ${s && s.with_errors && s.eligible ? `<button class="btn" data-act="gvalid">Proceed with ${fmt(s.eligible)} valid records</button>` : ''}</div>` : ''}</section>`;
  }
  function hdlReview() {
    const id = S.runId, zip = S.view.review?.zip; if (!zip) return '';
    const h = S.ghdl?.zip === zip.sha256 ? S.ghdl : (S.ghdl = { zip: zip.sha256, offset: 0, file: null });
    const key = `${h.file}|${h.offset}`;
    if (h.key !== key) { h.key = key; api('GET', `/api/runs/${id}/hdl/lines?offset=${h.offset}&n=100${h.file ? `&file=${encodeURIComponent(h.file)}` : ''}`).then(d => { if (S.ghdl === h && h.key === key) { h.d = d; render(); } }).catch(e => { h.err = e.message; render(); }); }
    recon(); const rc = S.grec?.v?.summary;
    const written = Object.values(S.view.review.results || {}).reduce((n, x) => n + (x.written || 0), 0);
    const f = h.d?.files?.[0];
    return `<section class="panel sec"><h2>HDL review</h2>
      ${tiles([[fmt(written), 'Records in this file', 'ok'], [rc ? fmt(rc.left_out_before_load) : '…', 'Left out (in the validation report)', rc?.left_out_before_load ? 'warn' : ''], [rc ? fmt(rc.source_records) : '…', 'Records in your file']])}
      <div class="row">${(h.d?.files || []).length ? '' : ''}${f ? `<span class="small"><b>${esc(f.name)}</b> · ${fmt(f.total_lines)} lines</span>` : ''}<span class="sp"></span>
        ${f ? `<button class="btn sm" data-act="gcopy" data-name="${esc(f.name)}">${ico('file')}Copy HDL</button><button class="btn sm" data-act="gdl" data-path="/api/runs/${esc(id)}/hdl/${esc(encodeURIComponent(f.name))}">${ico('file')}Download .dat</button>` : ''}
        <button class="btn sm" data-act="dlzip">${ico('file')}Download ZIP</button></div>
      ${h.err ? `<p class="small err-text">${esc(h.err)}</p>` : f ? `<pre class="dat">${esc([...(h.offset ? f.metadata : []), ...f.lines].join('\n'))}</pre>
        <div class="row small"><button class="btn sm" data-act="ghdlpage" data-off="${Math.max(0, h.offset - 100)}" ${h.offset ? '' : 'disabled'}>Previous</button>
          <span class="mut">Lines ${fmt(h.offset + 1)}–${fmt(Math.min(f.total_lines, h.offset + f.lines.length))} of ${fmt(f.total_lines)}</span>
          <button class="btn sm" data-act="ghdlpage" data-off="${h.offset + 100}" ${h.offset + 100 < f.total_lines ? '' : 'disabled'}>Next</button></div>` : '<span class="skel" style="width:80%"></span>'}
      <p class="small mut">${ico('shield')}Nothing is sent until an approver presses <b>Send to Oracle</b> and confirms.</p></section>`;
  }
  function recon() {
    const id = S.runId, key = `${id}|${S.view.stage}|${!!S.view.results}`;
    if (S.grec?.key !== key) { S.grec = { key }; api('GET', `/api/runs/${id}/reconciliation`).then(v => { if (S.grec?.key === key) { S.grec.v = v; render(); } }).catch(e => { if (S.grec?.key === key) { S.grec.err = e.message; render(); } }); }
    return S.grec;
  }
  // ---- BIP reconciliation (D-080): the query DataWiz writes, the table check, runs, saved queries and the shareable report.
  function bipState() {
    const id = S.runId, key = `${id}|${S.view.stage}|${S.bipTick || 0}`;
    if (S.gbip?.key !== key) { const last = S.gbip?.run === id ? S.gbip.last : null, chk = S.gbip?.run === id ? S.gbip.check : null;
      S.gbip = { key, run: id, last, check: chk }; api('GET', `/api/runs/${id}/bip`).then(v => { if (S.gbip?.key === key) { S.gbip.v = v; render(); } }).catch(e => { if (S.gbip?.key === key) { S.gbip.err = e.message; render(); } }); }
    return S.gbip;
  }
  function bipPanel() {
    if (!can('work')) return '';
    const g = bipState(), v = g.v, id = S.runId;
    if (!v) return `<section class="panel sec"><h2>BIP reconciliation report</h2>${g.err ? `<p class="small err-text">${esc(g.err)}</p>` : '<span class="skel" style="width:60%"></span>'}</section>`;
    const intro = `<p class="small mut">Reads the loaded records back from Oracle's own tables through BI Publisher (read only) and compares them with what DataWiz sent. The report can be shared with the client; it is separate from DataWiz's reconciliation report.</p>`;
    if (!v.configured) return `<section class="panel sec"><h2>BIP reconciliation report</h2>${intro}<div class="info-box small">${ico('info')}<span>BI Publisher reports are off for this project. ${can('admin') ? '<a href="#/settings">Set the query runner report in Settings</a>' : 'An admin sets the query runner report in Settings'} after a BI administrator has uploaded it once (<code>docs/bip-query-runner.md</code>).</span></div></section>`;
    const last = g.last, sql = g.sql ?? v.generated?.sql ?? '';
    const res = last ? `<div class="bipres"><h3>${esc(last.name)}</h3>
        ${last.summary ? tiles([[fmt(last.summary.sent), 'Records sent'], [fmt(last.summary.found), 'Found in Oracle', 'ok'], [fmt(last.summary.matching), 'Matching', 'ok'], [fmt(last.summary.differing), 'Differing', last.summary.differing ? 'warn' : ''], [fmt(last.summary.not_found), 'Not found', last.summary.not_found ? 'err' : '']]) : `<p class="small">${fmt(last.row_count)} rows from Oracle${last.truncated ? ' (first rows only)' : ''}.</p>`}
        ${last.comparison ? `<div class="scroll"><table class="stack"><thead><tr><th>Record</th><th>Outcome</th><th>Differences</th></tr></thead><tbody>${last.comparison.map(c => `<tr><td data-l="Record"><code>${esc(c.key)}</code></td>
            <td data-l="Outcome"><span class="chip ${c.matches ? 'ok' : c.found ? 'warn' : 'err'}">${esc(c.outcome)}</span></td>
            <td data-l="Differences" class="small">${c.fields.filter(f => !f.same && c.found).map(f => `${esc(f.label)}: sent <code>${esc(f.sent)}</code>, Oracle <code>${esc(f.oracle)}</code>`).join('<br>') || '—'}</td></tr>`).join('')}</tbody></table></div>`
          : `<div class="scroll"><table class="stack"><thead><tr>${last.columns.map(c => `<th>${esc(c)}</th>`).join('')}</tr></thead><tbody>${last.rows.map(r => `<tr>${r.map((x, i) => `<td data-l="${esc(last.columns[i])}">${esc(x)}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`}
        <p><button class="btn pri" data-act="gdl" data-path="/api/runs/${esc(id)}/bip.xlsx?result=${esc(last.id)}">${ico('file')}Download BIP reconciliation report (Excel)</button></p></div>` : '';
    const chk = g.check ? (g.check.ok ? `<span class="small okc-t" role="status">${ico('check')}All ${fmt(g.check.checked)} tables and columns exist on Oracle.</span>`
      : `<span class="small err-text" role="status">Not on this Oracle instance: ${g.check.missing.map(esc).join(', ')}. The query would fail; a person can adjust it.</span>`) : '';
    return `<section class="panel sec bip"><h2>BIP reconciliation report</h2>${intro}
      ${v.generated ? `<p class="small">DataWiz wrote this query for the <b>${fmt(v.generated.records)}</b> ${esc(v.object)} records sent${v.generated.truncated ? ' (the first ones only)' : ''}. It finds them through Oracle's key map and reads ${v.generated.tables.map(t => `<code>${esc(t)}</code>`).join(', ')}.</p>`
        : `<div class="info-box small">${ico('info')}<span>${esc(v.not_generated)}</span></div>`}
      <label class="vh" for="bipsql">Query</label><textarea id="bipsql" class="sql" rows="12" spellcheck="false" ${v.can_edit ? '' : 'readonly'}>${esc(sql)}</textarea>
      <p class="small mut">${v.can_edit ? 'You can change the query or write your own; only one SELECT runs, nothing that writes. ' : 'Approvers and admins can change the query; you can run DataWiz\'s query or a saved one. '}Values you can use: ${v.params.map(p => `<code>:${p}</code>`).join(' ')} (this migration's).</p>
      <div class="row">${v.generated ? `<button class="btn" data-act="gbipcheck">${ico('search')}Check tables in Oracle</button><button class="btn pri" data-act="gbiprun">${ico('send')}Run DataWiz's query</button>` : ''}
        ${v.can_edit ? `<button class="btn" data-act="gbipown">${ico('send')}Run the query as written</button>` : ''}</div>
      ${chk ? `<p>${chk}</p>` : ''}
      ${v.can_edit ? `<div class="row"><div class="field"><label for="bipname">Save as</label><input id="bipname" placeholder="Name, for example Grade check"></div><button class="btn" data-act="gbipsave">Save query</button></div>` : ''}
      ${v.saved.length ? `<div class="row"><div class="field grow"><label for="bipsaved">Saved queries</label><select id="bipsaved">${v.saved.map(q => `<option value="${esc(q.id)}">${esc(q.name)}${q.object_name ? ` (${esc(q.object_name)})` : ''}</option>`).join('')}</select></div>
        <button class="btn" data-act="gbipsaved">${ico('send')}Run saved query</button>${v.can_edit ? '<button class="btn ghost" data-act="gbipload">Show</button><button class="btn ghost" data-act="gbipdel">Delete</button>' : ''}</div>` : ''}
      ${res}
      ${v.results.length ? `<details class="small"><summary>Earlier runs (${v.results.length})</summary><ul>${v.results.map(r => `<li>${esc(when(r.ran_at))} · ${esc(r.query_name)} · ${fmt(r.row_count)} rows · ${esc(r.ran_by || '')}
        <button class="btn sm ghost" data-act="gdl" data-path="/api/runs/${esc(id)}/bip.xlsx?result=${esc(r.id)}">${ico('file')}Report</button></li>`).join('')}</ul></details>` : ''}
    </section>`;
  }

  function reconPanel() {
    const g = recon(), r = g.v, s = r?.summary;
    if (!r) return `<section class="panel sec"><h2>Reconciliation</h2>${g.err ? `<p class="small err-text">${esc(g.err)}</p>` : '<span class="skel" style="width:70%"></span>'}</section>`;
    return `<section class="panel sec"><h2>Reconciliation</h2>
      ${tiles([[fmt(s.source_records), 'Source records'], [fmt(s.left_out_before_load), 'Skipped before loading', s.left_out_before_load ? 'warn' : ''], [fmt(s.submitted), 'Submitted'], [fmt(s.accepted_by_oracle), 'Accepted by Oracle'],
        [fmt(s.loaded), 'Loaded', 'ok'], [fmt(s.failed), 'Failed', s.failed ? 'err' : ''], [fmt(s.to_investigate), 'To investigate', s.to_investigate ? 'warn' : ''], [`${s.success_pct}%`, 'Success', 'info'],
        [s.verified_in_oracle == null ? 'n/a' : fmt(s.verified_in_oracle), 'Verified in Oracle', 'ok']])}
      <p class="small">${esc(s.verification)}.${s.content_id ? ` Oracle content ID <code>${esc(s.content_id)}</code>${s.request_id ? `, load request <code>${esc(s.request_id)}</code>` : ''}.` : ''}</p>
      <ul class="small mut">${r.notes.map(n => `<li>${esc(n)}</li>`).join('')}</ul>
      ${r.records.length ? `<div class="scroll"><table class="stack"><thead><tr><th>Source record</th><th>Oracle record</th><th>Status</th><th>Verified</th><th>Error</th></tr></thead><tbody>
        ${r.records.slice(0, 50).map(x => `<tr><td data-l="Source"><code>${esc(x.source_key)}</code></td><td data-l="Oracle">${esc(x.oracle_key || '—')}</td><td data-l="Status"><span class="chip ${x.status === 'Loaded' ? 'ok' : 'err'}">${esc(x.status)}</span></td>
          <td data-l="Verified" class="small">${esc(x.verified || '')}</td><td data-l="Error" class="small">${esc(x.error || '')}</td></tr>`).join('')}</tbody></table></div>${r.records.length > 50 ? `<p class="small mut">First 50 of ${fmt(r.records.length)}; the Excel report has them all.</p>` : ''}` : ''}
      ${can('work') ? `<p><button class="btn" data-act="gdl" data-path="/api/runs/${esc(S.runId)}/reconciliation.xlsx">${ico('file')}Download reconciliation report (Excel)</button></p>` : ''}</section>`;
  }

  // Clicks of the guided screens; true when handled.
  function guidedClick(a, b) {
    const g = S.g ||= { step: 0 };
    if (a === 'gnext') { g.step = Math.min(3, g.step + 1); if (g.step === 3 && !g.keepFiles) { S.folder = ''; S.up = []; } render(); return true; }
    if (a === 'gback') { g.step = Math.max(0, g.step - 1); render(); return true; }
    if (a === 'gobj') { if (g.object !== b.dataset.n) g.operation = null; g.object = b.dataset.n; const o = (S.objects || []).find(x => x.name === g.object); if (o?.operations.length === 1) g.operation = o.operations[0]; paint($('objlist'), objList()); render(); return true; }
    if (a === 'gop') { g.operation = b.dataset.op; render(); return true; }
    if (a === 'gproj') { act('Switch project', async () => { const r = await api('POST', '/api/projects/switch', { project_id: b.dataset.id }); S.objects = null; enterProject(r, `Switched to ${b.dataset.name}`, b.dataset.to || '#/start'); }); return true; }
    if (a === 'gbipcheck') { act('Check tables', async () => { S.gbip.check = await api('POST', `/api/runs/${S.runId}/bip/check`); render(); }); return true; }
    if (['gbiprun', 'gbipown', 'gbipsaved'].includes(a)) {
      const body = a === 'gbiprun' ? {} : a === 'gbipsaved' ? { query_id: $('bipsaved').value } : { sql: $('bipsql').value, name: ($('bipname')?.value || '').trim() || 'Custom query' };
      if (a === 'gbipown') S.gbip.sql = $('bipsql').value;
      act('Run on Oracle', async () => { const r = await api('POST', `/api/runs/${S.runId}/bip/run`, body); S.gbip.last = r; S.bipTick = (S.bipTick || 0) + 1; toast(`${fmt(r.row_count)} rows from Oracle`); render(); });
      return true;
    }
    if (a === 'gbipsave') {
      const name = ($('bipname').value || '').trim(); if (!name) { toast('Give the query a name'); return true; }
      act('Save query', async () => { await api('POST', '/api/settings/bip-queries', { name, sql: $('bipsql').value, object_name: S.gbip.v?.object || null }); S.bipTick = (S.bipTick || 0) + 1; toast(`Saved ${name}`); render(); });
      return true;
    }
    if (a === 'gbipload') { const q = S.gbip.v.saved.find(x => x.id === $('bipsaved').value); if (q) { S.gbip.sql = q.sql_text; render(); } return true; }
    if (a === 'gbipdel') {
      const q = S.gbip.v.saved.find(x => x.id === $('bipsaved').value); if (!q || !confirm(`Delete the saved query ${q.name}?`)) return true;
      act('Delete query', async () => { await api('DELETE', `/api/settings/bip-queries?id=${encodeURIComponent(q.id)}`); S.bipTick = (S.bipTick || 0) + 1; toast('Deleted'); render(); });
      return true;
    }
    if (a === 'gtplfilt') { S.tlv = b.dataset.k; render(); return true; }
    if (a === 'gtplfields' || a === 'gtplop') {
      const name = b.dataset.name;
      if (a === 'gtplfields' && S.topen === name) { S.topen = null; paint($('tplgrid'), tplCards()); return true; }
      S.topen = name; if (a === 'gtplop') S.top = b.dataset.op; else S.top = 'create';
      paint($('tplgrid'), tplCards());
      const k = `${name}:${S.top}`; S.tplf = S.tplf || {};
      if (!S.tplf[k]) act('Fields', async () => { S.tplf[k] = await api('GET', `/api/guide/fields?object=${encodeURIComponent(name)}&operation=${S.top}`); paint($('tplgrid'), tplCards()); });
      return true;
    }
    if (a === 'gtplimport') {
      const f = $('tplimpfile').files?.[0];
      if (!f) { toast('Choose the Oracle template file or zip first'); return true; }
      act('Add templates', async () => {
        const bytes = new Uint8Array(await f.arrayBuffer());
        let bin = ''; for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
        const r = await api('POST', '/api/settings/objects', { file_name: f.name, content_base64: btoa(bin) });
        S.timp = `Added ${r.added.length} business object${r.added.length === 1 ? '' : 's'}${r.added.length ? `: ${r.added.slice(0, 12).map(x => x.name).join(', ')}${r.added.length > 12 ? '…' : ''}` : ''}.`
          + (r.skipped?.length ? ` Skipped ${r.skipped.length} (${[...new Set(r.skipped.map(x => x.reason))].join('; ')}).` : '');
        S.objects = await api('GET', '/api/guide/objects'); toast(S.timp); render();
      });
      return true;
    }
    if (a === 'gdl') { act('Download', () => download(b.dataset.path, 'DataWiz.xlsx')); return true; }
    if (a === 'gstart') {
      const ready = S.up.filter(u => u.folder === S.folder && u.state === 'ok').length + (setOf(S.folder)?.supported || 0);
      if (!S.folder || !ready) { toast('Add the filled-in template or your own file first'); return true; }
      const d = new Date();
      const body = { name: $('rn')?.value.trim() || `${objLabel(g.object)} ${g.operation === 'update' ? 'update' : 'load'} ${d.toLocaleDateString()}`, source_folder: S.folder, object_name: g.object, operation: g.operation, defer: true, ...(g.previous ? { previous_run_id: g.previous } : {}) };
      act('Start migration', async () => { const r = await api('POST', '/api/runs', body); S.g = { step: 0 }; S.name = ''; S.up = []; S.folder = ''; location.hash = `#/run/${r.run_id}`; });
      return true;
    }
    if (a === 'gsavecols' || a === 'gconfirm') {
      const r = S.view.review, saveAll = async () => {
        for (const tb of document.querySelectorAll('table.cols')) {
          const f = r.files[Number(tb.dataset.fi)], prev = Object.fromEntries(f.mappings.map(m => [m.source_field, m]));
          const rows = [];
          for (const tr of tb.querySelectorAll('tbody tr')) {
            const c = tr.dataset.col, t = tr.querySelector('select.gmap')?.value; if (!t) continue;
            const p = prev[c], tt = r.targets.find(x => x.attribute === t), fm = tr.querySelector('select.gfmt')?.value;
            const spec = tt?.type === 'date' ? { type: 'date', from: fm || (p?.transform_spec?.from) || 'YYYY-MM-DD' } : p && p.target_attribute === t ? p.transform_spec : { type: 'trim' };
            rows.push({ source_field: c, target_attribute: t, transform: p && p.target_attribute === t ? p.transform : tt?.type === 'date' ? 'date' : 'as is', transform_spec: spec,
              confidence: p && p.target_attribute === t ? Number(p.confidence) : 100, origin: p && p.target_attribute === t && p.transform_spec?.from === spec.from ? (p.origin || 'auto') : 'user' });
          }
          for (const m of f.mappings.filter(m => m.source_field.startsWith('(') && !rows.some(x => x.target_attribute === m.target_attribute)))
            rows.push({ source_field: m.source_field, target_attribute: m.target_attribute, transform: m.transform, transform_spec: m.transform_spec, confidence: Number(m.confidence), origin: m.origin || 'auto' });
          await api('PUT', `/api/runs/${S.runId}/mappings`, { object_name: f.object, source_path: f.path, mappings: rows });
        }
      };
      const acknowledged = [...document.querySelectorAll('input.gack:checked')].map(x => x.value);
      act(a === 'gconfirm' ? 'Confirm mapping' : 'Save', async () => {
        await saveAll();
        if (a === 'gconfirm') { const res = await api('POST', `/api/runs/${S.runId}/columns/confirm`, { acknowledged }); toast(res.scope?.error ? `Mapping confirmed; ${res.scope.error}` : 'Mapping confirmed'); }
        else toast('Saved');
        await loadRun();
      });
      return true;
    }
    if (a === 'gpause') {
      modal(`<h2 id="mt">Exit and reprepare the file?</h2><p class="small">The migration is paused: nothing is lost and nothing is sent. The validation report stays available, and when you upload the corrected file the column matches are reused.</p>
        <div class="field"><label for="gnote">Note for the team (optional)</label><textarea id="gnote" maxlength="500" placeholder="For example: correcting grade names in the source system"></textarea></div>
        <div class="row"><button class="btn" data-act="gdl" data-path="/api/runs/${esc(S.runId)}/validation.xlsx">${ico('file')}Download the report first</button><span class="sp"></span><button class="btn pri" data-act="gpauseyes">Pause and reprepare</button><button class="btn" data-act="mcancel">Cancel</button></div>`, 'gnote');
      return true;
    }
    if (a === 'gpauseyes') {
      const note = $('gnote')?.value.trim(); closeModal();
      act('Pause', async () => { const r = await api('POST', `/api/runs/${S.runId}/pause`, { note }); toast('Paused. Upload the corrected file when it is ready'); prevFrom(r.next); });
      return true;
    }
    if (a === 'gprev') { const run = S.view.state.run; prevFrom({ object_name: run.object_name, operation: run.operation, previous_run_id: run.id }); render(); return true; }
    if (a === 'gresume') { act('Resume', async () => { await api('POST', `/api/runs/${b.dataset.id}/pause`, { resume: true }); toast('Resumed'); if (S.runId === b.dataset.id) await loadRun(); else location.hash = `#/run/${b.dataset.id}`; }); return true; }
    if (a === 'gvalid') {
      act('Check', async () => {
        const p = await api('POST', `/api/runs/${S.runId}/valid-only`, {});
        modal(`<h2 id="mt">Load only the valid records?</h2>
          ${tiles([[fmt(p.included), 'Included', 'ok'], [fmt(p.excluded), 'Left out', 'warn'], [fmt(p.total), 'Total']])}
          <ul class="small">${p.impact.map(t => `<li>${esc(t)}</li>`).join('')}</ul>
          ${p.files.filter(f => f.excluded).map(f => `<p class="small mut">${esc(f.path.split('/').pop())}: records ${esc(f.excluded_records.slice(0, 30).join(', '))}${f.excluded > 30 ? ` and ${fmt(f.excluded - 30)} more` : ''}</p>`).join('')}
          <div class="row"><button class="btn pri" data-act="gvalidyes" data-round="${p.round}">Leave out ${fmt(p.excluded)} and continue</button><button class="btn" data-act="mcancel">Cancel</button></div>`);
      });
      return true;
    }
    if (a === 'gvalidyes') {
      const round = Number(b.dataset.round); closeModal();
      act('Valid records only', async () => { const r = await api('POST', `/api/runs/${S.runId}/valid-only`, { confirm: true, expected_round: round }); toast(`${fmt(r.excluded)} records left out; ${fmt(r.included)} go on`); await loadRun(); });
      return true;
    }
    if (a === 'ghdlpage') { S.ghdl.offset = Number(b.dataset.off) || 0; render(); return true; }
    if (a === 'gcopy') {
      act('Copy', async () => {
        const r = await fetch(`/api/runs/${S.runId}/hdl/${encodeURIComponent(b.dataset.name)}`, { headers: { authorization: `Bearer ${S.token}` } });
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        await navigator.clipboard.writeText(await r.text()); toast('HDL copied');
      });
      return true;
    }
    if (a === 'approve' && b.dataset.g === 'submit' && S.view?.state.run.guided && !b.dataset.ok) {
      const p = S.me.project || {}, n = Object.values(S.view.review.results || {}).reduce((k, x) => k + (x.written || 0), 0);
      modal(`<h2 id="mt">Send to Oracle?</h2><p>${fmt(n)} ${esc(objLabel(S.view.state.run.object_name))} records (${esc(OPS[S.view.state.run.operation] || '').toLowerCase()}) go to <b>${esc(p.instance || 'the Oracle instance')}</b> <span class="chip ${/prod/i.test(p.environment || '') ? 'err' : 'info'}">${esc(String(p.environment || '').toUpperCase())}</span>.</p>
        <p class="small mut">Exactly the HDL file you reviewed (SHA-256 ${esc(String(S.view.review.zip?.sha256 || '').slice(0, 12))}…). DataWiz then follows Oracle's import and load and reports each record.</p>
        <div class="row"><button class="btn pri" data-act="gsendyes">Yes, send to Oracle</button><button class="btn" data-act="mcancel">Cancel</button></div>`);
      return true;
    }
    if (a === 'gsendyes') { closeModal(); const x = document.querySelector('[data-act="approve"][data-g="submit"]'); if (x) { x.dataset.ok = '1'; x.click(); } return true; }
    return false;
  }
  function prevFrom(n) {
    const prev = (S.runs || []).find(r => r.id === n.previous_run_id);
    S.g = { step: 3, object: n.object_name, operation: n.operation, previous: n.previous_run_id, previousRef: prev?.ref || '' };
    S.folder = ''; S.up = [];
    location.hash = '#/start';
  }
  document.addEventListener('input', e => {
    if (e.target.id === 'gobjq') { S.gq = e.target.value; paint($('objlist'), objList()); }
    if (e.target.id === 'gtplq') { S.tq = e.target.value; paint($('tplgrid'), tplCards()); }
    if (e.target.id === 'ghq') { S.hq = e.target.value; paint($('histbody'), histRows()); }
  });

  // ---------------------------------------------------------------- actions
  // Files dropped or picked on the home screen go straight into the chosen folder.
  document.addEventListener('change', e => { if (e.target.id === 'fpick' && e.target.files?.length) { upload([...e.target.files]); e.target.value = ''; } });
  document.addEventListener('input', e => { if (e.target.id === 'rn') S.name = e.target.value; if (e.target.id === 'runq') searchRuns(e.target.value); });
  document.addEventListener('submit', e => { if (e.target.matches('form.tplsearch:not(.cfgsearch)')) { e.preventDefault(); S.tq = $('gtplq').value; S.topen = null; paint($('tplgrid'), tplCards()); toast(`${S.tcount} business object${S.tcount === 1 ? '' : 's'} found`); return; } });
  document.addEventListener('submit', e => { if (e.target.matches('form.runsearch')) { e.preventDefault(); searchRuns(document.getElementById('runq').value); } });
  document.addEventListener('keydown', e => { if (e.target.id === 'runq' && e.key === 'Escape') { e.target.value = ''; searchRuns(''); } });
  for (const ev of ['dragenter', 'dragover']) document.addEventListener(ev, e => { const d = e.target.closest?.('#drop'); if (d) { e.preventDefault(); d.classList.add('over'); } });
  document.addEventListener('dragleave', e => { const d = e.target.closest?.('#drop'); if (d && !d.contains(e.relatedTarget)) d.classList.remove('over'); });
  document.addEventListener('drop', e => { const d = e.target.closest?.('#drop'); if (!d) return; e.preventDefault(); d.classList.remove('over'); if (e.dataTransfer?.files?.length) upload([...e.dataTransfer.files]); });
  document.addEventListener('change', e => {
    if (e.target.matches?.('select.pick')) { // the drop-down fills the box next to it
      const box = e.target.closest('label, .fillrow, td, .field')?.querySelector('input:not([type]), input[type="text"], input#edfill, input.cell');
      if (box && e.target.value) { box.value = e.target.value; box.dispatchEvent(new Event('input', { bubbles: true })); }
      return;
    }
    const s = e.target.closest('[data-act-change="maprow"]');
    if (s) s.closest('tr').classList.add('changed');
  });
  document.addEventListener('click', e => {
    const b = e.target.closest('[data-act]');
    if (S.projOpen && !e.target.closest('.proj')) { S.projOpen = false; paint($('side'), side()); }
    if (!b) { if (e.target.id === 'ov') closeAll(); return; }
    const a = b.dataset.act;
    if (S.me && window.DWcfg?.click(a, b)) return;
    if (S.me && guidedClick(a, b)) return;
    if (a === 'localsignin') {
      return act('Sign in', async () => {
        const r = await fetch('/api/session/local', { method: 'POST', headers: { 'x-datawiz-local': '1' } });
        const j = await r.json().catch(() => ({}));
        if (!r.ok || !j.token) throw new Error(j.error || 'one-click sign-in did not work');
        S.token = j.token; S.why = null; localStorage.setItem('dw.token', S.token); await load();
      });
    }
    if (a === 'signin') { S.token = $('tok').value.trim(); localStorage.setItem('dw.token', S.token); return load(); }
    if (a === 'signout') return api('POST', '/api/session/end').catch(() => {}).finally(() => signOut());
    if (a === 'close') return closeAll();
    if (a === 'chat') { closeAll.back = b; chatRender(); $('chat').classList.add('open'); $('ov').classList.add('open'); return $('q')?.focus(); }
    if (a === 'newchat') { S.chat = { id: null, msgs: [] }; return chatRender(); }
    if (a === 'ask') {
      const q = $('q').value.trim(); if (!q) return;
      if (S.chat.id && S.chat.run !== S.runId) S.chat = { id: null, msgs: [{ text: 'New conversation for this run.' }] };
      S.chat.run = S.runId;
      S.chat.msgs.push({ me: true, text: q }); S.chat.wait = true; chatRender();
      return api('POST', '/api/copilot', { conversation_id: S.chat.id || undefined, run_id: S.runId || undefined, message: q })
        .then(r => { S.chat.id = r.conversation_id; S.chat.msgs.push({ text: r.reply, tools: r.tool_calls }); })
        .catch(err => S.chat.msgs.push({ text: `Could not answer: ${err.message}` })).finally(() => { S.chat.wait = false; chatRender(); });
    }
    if (a === 'newrun') {
      const folder = S.folder;
      const ready = (setOf(folder)?.supported || 0) + S.up.filter(u => u.folder === folder && u.state === 'ok' && !why(u.name)).length;
      if (!folder || !ready) return toast('Add at least one file DataWiz can read first');
      const d = new Date();
      const body = { name: ($('rn')?.value.trim() || `Migration ${d.toLocaleDateString()} ${d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`), source_folder: folder, defer: true }; // read before act() redraws the form
      return act('Start migration', async () => { const r = await api('POST', '/api/runs', body); S.name = ''; S.up = []; S.folder = ''; S.reuse = false; location.hash = `#/run/${r.run_id}`; });
    }
    if (a === 'projmenu') { S.projOpen = !S.projOpen; if (S.projOpen) api('GET', '/api/projects').then(p => { S.projects = p; if (S.projOpen) render(); }).catch(() => {}); return render(); }
    if (a === 'projswitch') return act('Switch project', async () => { const r = await api('POST', '/api/projects/switch', { project_id: b.dataset.id }); enterProject(r, `Switched to ${b.dataset.name}`); });
    if (a === 'projnew') {
      S.projOpen = false; render();
      ask.back = document.activeElement;
      paint($('modal'), `<h2 id="mt">New project</h2><p class="small">A project has its own Oracle instance, data files, migrations and people. You become its admin; connect its Oracle instance in Settings next.</p>
        <div class="field"><label for="pname">Project name</label><input id="pname" maxlength="80" placeholder="Client B: HCM TEST" autocomplete="off"></div>
        <div class="row"><button class="btn pri" data-act="projcreate">Create project</button><button class="btn" data-act="mcancel">Cancel</button></div>`);
      $('modal').classList.add('open'); $('ov').classList.add('open'); return $('pname').focus();
    }
    if (a === 'projcreate') {
      const name = $('pname').value.trim(); if (name.length < 2) return toast('Give the project a name');
      closeModal();
      return act('New project', async () => { const r = await api('POST', '/api/projects', { name }); enterProject(r, `Project ${name} created: connect its Oracle instance next`, '#/settings'); });
    }
    if (a === 'classic') { S.classic = !S.classic; return render(); }
    if (a === 'activity') return drawer('History', historyBody(S.activity));
    if (a === 'nav') { S.navOpen = !S.navOpen; document.body.classList.toggle('navopen', S.navOpen); paint($('side'), side()); return; }
    if (a === 'livetoggle') { S.liveOpen = !S.liveOpen; $('livep')?.classList.toggle('open', S.liveOpen); b.textContent = S.liveOpen ? 'Hide' : 'Show'; b.setAttribute('aria-expanded', S.liveOpen); return; }
    if (a === 'histall') { S.histAll = !S.histAll; return drawer('History', historyBody(S.activity)); }
    if (a === 'cmd') return command(b.dataset.cmd, b.textContent.trim());
    if (a === 'say') { const q = $('cmd')?.value.trim(); if (q) { $('cmd').value = ''; return command(parseCmd(q), q); } return; }
    if (a === 'usefolder') { S.folder = b.dataset.f; S.reuse = true; paintUploads(); return $('rn')?.focus(); }
    if (a === 'newset') { S.folder = ''; S.reuse = false; S.up = []; return paintUploads(); }
    if (a === 'rmfile') {
      const n = b.dataset.n, folder = S.folder, u = S.up.find(x => x.folder === folder && x.name === n);
      if (u?.state === 'err') { S.up = S.up.filter(x => x !== u); return paintUploads(); }
      return api('DELETE', `/api/files?folder=${encodeURIComponent(folder)}&name=${encodeURIComponent(n)}`)
        .then(() => { S.up = S.up.filter(x => x !== u); return api('GET', '/api/workspace'); }).then(w => { S.ws = w; paintUploads(); }).catch(err => toast(err.message));
    }
    if (a === 'continue') return act('Continue', async () => { await api('POST', `/api/runs/${S.runId}/continue`); await loadRun(); });
    if (a === 'approve' || a === 'reject') {
      if (a === 'reject' && !b.dataset.reason) return ask(`Not yet: ${GATE_LABEL[b.dataset.g]}`, 'What needs to change? The person preparing it will see this.', reason => {
        b.dataset.reason = reason; b.click(); delete b.dataset.reason;
      });
      const comment = a === 'reject' ? b.dataset.reason : null;
      return act('Approval', async () => {
        const sha = b.dataset.g === 'submit' ? S.view.review?.zip?.sha256 : null;
        await api('POST', `/api/runs/${S.runId}/approvals`, { gate: b.dataset.g, decision: a === 'approve' ? 'approved' : 'rejected', ...(comment ? { comment } : {}), ...(sha ? { expected_sha256: sha } : {}) });
        toast(a === 'approve' ? 'Approved' : 'Rejected');
        try { if (a === 'approve' && can('work')) await api('POST', `/api/runs/${S.runId}/continue`); } finally { await loadRun(); }
      });
    }
    if (a === 'backtofix') return act('Go back', async () => {
      await api('POST', `/api/runs/${S.runId}/rewind`, { to: 'fix', reason: 'Records could not be written; correct them at Fix problems' });
      toast('Back at Fix problems: the records to change are listed'); await loadRun();
    });
    if (a === 'recheck') return act('Check again', async () => { const r = await api('POST', `/api/runs/${S.runId}/recheck`); toast(r.issues ? `Checked again: ${r.issues} to look at` : 'Checked again: nothing to fix'); await loadRun(); });
    if (a === 'cancelrun') return ask('Stop this migration', 'It stops here and keeps its history. Nothing from it has been sent to Oracle. Why?', reason =>
      act('Stop', async () => { await api('POST', `/api/runs/${S.runId}/cancel`, { reason }); toast('Migration stopped'); await loadRun(); }));
    if (a === 'rewind') {
      const to = $('rwto').value;
      return ask(`Send the run back to ${stageName(to)}`, 'Approvals from that stage on are revoked and later stages start again. Why?', reason =>
        act('Send back', async () => { const r = await api('POST', `/api/runs/${S.runId}/rewind`, { to, reason }); toast(`Back at ${stageName(r.to)}${r.revoked.length ? `; revoked ${r.revoked.join(', ')}` : ''}`); await loadRun(); }));
    }
    if (a === 'savescope') {
      const objects = [...document.querySelectorAll('[data-scope]')].map(x => ({ object_name: x.dataset.scope, included: x.checked }));
      return act('Save scope', async () => { await api('PUT', `/api/runs/${S.runId}/scope`, { objects }); toast('Scope saved'); await loadRun(); });
    }
    if (a === 'mok') { const v = $('mreason').value.trim(); if (v.length < 3) return toast('Give a reason of a few words'); const f = ask.then; closeModal(); return f(v); }
    if (a === 'mcancel') return closeModal();
    if (a === 'osave') {
      const body = { pod_url: $('opod').value.trim(), environment: $('oenv').value, username: $('ouser').value.trim(), password: $('opass').value };
      $('opass').value = ''; // never kept in the page
      if (!body.pod_url || !body.username) return toast('Enter the pod URL and the user name');
      if (body.environment === 'production' && !confirm('Save this as a PRODUCTION connection?')) return;
      return act('Save connection', async () => { await api('PUT', '/api/settings/oracle', body); S.settings.test = null; toast('Connection saved'); await loadSettings(); });
    }
    if (a === 'otest') return act('Test', async () => {
      try { S.settings.test = await api('POST', '/api/settings/oracle/test'); } catch (err) { S.settings.test = { ok: false, error: err.message }; }
      await loadSettings();
    });
    if (a === 'bipsave') {
      return act('Save', async () => { await api('PUT', '/api/settings/bip', { report_path: $('bippath').value.trim() || null, show_personal: $('bippers').checked }); toast('BI Publisher settings saved'); await loadSettings(); render(); });
    }
    if (a === 'ssosave') {
      const v = $('sso').value.trim().toUpperCase();
      return act('Save', async () => { await api('PUT', '/api/settings/hdl', { source_system_owner: v }); toast('Source system owner saved'); await loadSettings(); });
    }
    if (a === 'tpladd') {
      const f = $('tplfile').files?.[0];
      if (!f) return toast('Choose the template file first');
      return act('Add template', async () => {
        const bytes = new Uint8Array(await f.arrayBuffer());
        let bin = ''; for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
        const r = await api('POST', '/api/settings/objects', { file_name: f.name, content_base64: btoa(bin) });
        toast(`Added ${r.added.map(x => x.name).join(', ')}`); await loadSettings();
      });
    }
    if (a === 'tpldel') {
      if (!confirm(`Remove ${b.dataset.name}? Files can no longer be loaded as this object until its template is added again.`)) return;
      return act('Remove template', async () => { await api('DELETE', `/api/settings/objects?name=${encodeURIComponent(b.dataset.name)}`); toast(`${b.dataset.name} removed`); await loadSettings(); });
    }
    if (a === 'uadd') {
      const body = { display_name: $('nname').value.trim(), email: $('nmail').value.trim(), role: $('nrole').value };
      return act('Add person', async () => { await api('POST', '/api/users', body); toast(`${body.display_name} added`); await loadSettings(); });
    }
    if (a === 'utoken') return act('Sign-in token', async () => {
      const r = await api('POST', `/api/users/${b.dataset.id}/token`);
      await loadSettings();
      setTimeout(() => {
        ask.back = document.activeElement;
        paint($('modal'), `<h2 id="mt">Sign-in token for ${esc(b.dataset.name)}</h2>
          <p class="small">Give this to ${esc(b.dataset.name)} privately. It works for ${esc(r.expires_in_hours)} hours and is shown only now; "End sessions" cancels it.</p>
          <textarea id="tokout" readonly rows="4">${esc(r.token)}</textarea>
          <div class="row"><button class="btn pri" data-act="tokcopy">Copy</button><button class="btn" data-act="mcancel">Close</button></div>`);
        $('modal').classList.add('open'); $('ov').classList.add('open'); $('tokout').select();
      });
    });
    if (a === 'tokcopy') { navigator.clipboard?.writeText($('tokout').value).then(() => toast('Copied'), () => { $('tokout').select(); toast('Press Ctrl+C to copy'); }); return; }
    if (a === 'uend' || a === 'udisable') {
      const disable = a === 'udisable';
      if (disable && !confirm(`Disable ${b.dataset.name}? They are signed out and cannot sign in until re-enabled.`)) return;
      return act(disable ? 'Disable' : 'End sessions', async () => { await api('POST', `/api/users/${b.dataset.id}/revoke`, { disable }); toast(disable ? 'Disabled' : 'Sessions ended'); await loadSettings(); });
    }
    if (a === 'applyfixes') {
      const c = { ...collectFixes(), expected_round: S.view.review.rounds ?? 0 };
      if (!c.codes.length && !c.constants.length && !c.cell_edits.length && !c.exclude_records.length && !c.ignore.length && !Object.keys(c.reference_data).length) return toast('Choose at least one fix');
      return act('Fixes', async () => { const r = await api('POST', `/api/runs/${S.runId}/fixes`, c); toast(r.review ? `${r.review.open_errors} errors left` : 'Fixes applied'); await loadRun(); });
    }
    if (a === 'savemap') {
      const t = document.querySelector(`table[data-obj="${CSS.escape(b.dataset.obj)}"][data-path="${CSS.escape(b.dataset.path)}"]`);
      const rows = S.view.review.mappings.filter(m => m.object_name === b.dataset.obj && m.source_path === b.dataset.path);
      const out = [];
      t.querySelectorAll('tbody tr').forEach((tr, n) => {
        const m = rows[n], sel = tr.querySelector('select'), target = sel ? sel.value : m.target_attribute;
        if (!target) return; // "do not map"
        // Only a real change of target counts as the person's mapping; a new target starts with a plain trim.
        const moved = target !== m.target_attribute;
        out.push({ source_field: m.source_field, target_attribute: target, transform: moved ? 'trim' : m.transform, transform_spec: moved ? { type: 'trim' } : m.transform_spec,
          confidence: moved ? 100 : Number(m.confidence), origin: moved ? 'user' : m.origin });
      });
      return act('Save mapping', async () => { await api('PUT', `/api/runs/${S.runId}/mappings`, { object_name: b.dataset.obj, source_path: b.dataset.path, mappings: out }); toast(`${b.dataset.obj} mapping saved`); await loadRun(); });
    }
    if (a === 'editrecs') {
      const iss = (S.view?.review?.issues || []).find(x => x.code === b.dataset.code);
      return act('Open records', () => openEditor({ path: b.dataset.path, col: b.dataset.col || null, records: b.dataset.recs ? JSON.parse(b.dataset.recs) : null,
        options: iss?.options || null, generate: b.dataset.gen ? iss?.generate || { prefix: 'REC', max: 30 } : null }));
    }
    if (a === 'edgen') { suggestKeys(true); return; }
    if (a === 'dlzip') return act('Download', async () => {
      const r = await fetch(`/api/runs/${S.runId}/hdl.zip`, { headers: { authorization: `Bearer ${S.token}` } });
      if (!r.ok) { const j = await r.json().catch(() => ({})); throw new Error(j.error || `HTTP ${r.status}`); }
      const name = /filename="([^"]+)"/.exec(r.headers.get('content-disposition') || '')?.[1] || 'DataWiz_HDL.zip';
      const url = URL.createObjectURL(await r.blob()), link = document.createElement('a');
      link.href = url; link.download = name; document.body.appendChild(link); link.click(); link.remove(); setTimeout(() => URL.revokeObjectURL(url), 5000);
      toast(`Downloaded ${name}`);
    });
    if (a === 'edpage') return act('Open records', () => openEditor({ ...S.ed, offset: Number(b.dataset.off) || 0 }));
    if (a === 'edfill') {
      const v = $('edfill')?.value ?? ''; if (!S.ed?.col) return;
      for (const inp of document.querySelectorAll(`#drawer input.cell[data-col="${CSS.escape(S.ed.col)}"]`)) { inp.value = v; inp.dispatchEvent(new Event('input', { bubbles: true })); }
      return;
    }
    if (a === 'edsave') {
      if (!S.ed?.changes.size) return toast('Change a value first');
      const cell_edits = [...S.ed.changes].map(([k, value]) => { const [record, column] = k.split('\u0001'); return { path: S.ed.path, record: Number(record), column, value: String(value).trim() }; });
      return act('Save changes', async () => {
        const r = await api('POST', `/api/runs/${S.runId}/fixes`, { cell_edits, expected_round: S.view.review.rounds ?? 0 });
        S.ed = null; closeAll(); toast(r.review ? `Saved ${cell_edits.length} changes; ${r.review.open_errors} problems left` : `Saved ${cell_edits.length} changes`); await loadRun();
      });
    }
    if (a === 'rows') return api('GET', `/api/runs/${S.runId}/rows?path=${encodeURIComponent(b.dataset.path)}&offset=${Math.max(0, b.dataset.rec - 1)}&n=25`)
      .then(r => drawer(`${b.dataset.path} from record ${b.dataset.rec}`, `${r.masked ? '<p class="small mut">Personal values are masked.</p>' : ''}${table(r.columns, r.rows)}`)).catch(err => toast(err.message));
    if (a === 'resolve') return act('Fix failed records', async () => {
      S.resolution = await api('GET', `/api/runs/${S.runId}/resolution`);
      drawer('Fix failed records', resolutionBody(S.resolution));
    });
    if (a === 'correct') {
      const drop_fields = (S.resolution?.proposals || []).filter(p => p.strategy === 'drop_field' && $(`rc-${p.id}`)?.checked).map(p => ({ object: p.object, fields: p.fields }));
      const changes = (S.resolution?.proposals || []).filter(p => p.strategy !== 'drop_field' && $(`rc-${p.id}`)?.checked).flatMap(p => {
        const value = $(`rv-${p.id}`).value.trim(), set = p.paired?.by_option?.[value];
        // Choosing a location (job, grade...) that Oracle has also sets the record's set code to that one's set.
        return [{ object: p.object, attribute: p.attribute, value, keys: p.keys }, ...(set ? [{ object: p.object, attribute: p.paired.attribute, value: set, keys: p.keys }] : [])];
      });
      if (!changes.length && !drop_fields.length) return toast('Tick at least one correction');
      if (changes.some(c => !c.value)) return toast('Every ticked correction needs a value');
      return act('Start correction run', async () => {
        const r = await api('POST', `/api/runs/${S.runId}/corrections`, { changes, drop_fields });
        closeAll(); toast(`Correction run started with ${r.files.reduce((n, f) => n + f.records, 0)} records`); location.hash = `#/run/${r.run_id}`;
      });
    }
    if (a === 'records') return api('GET', `/api/runs/${S.runId}/results?object_name=${encodeURIComponent(b.dataset.obj)}&status=${b.dataset.st}&limit=200`)
      .then(r => drawer(`${b.dataset.obj}: ${b.dataset.st} records`, `${r.records.length >= 200 ? '<p class="small mut">Showing the first 200 records.</p>' : ''}${table(['key', 'status', 'message'], r.records)}`)).catch(err => toast(err.message));
  });
  document.addEventListener('keydown', e => {
    const open = ['modal', 'drawer', 'chat'].map($).find(x => x.classList.contains('open'));
    if (e.key === 'Tab' && open) {
      const f = [...open.querySelectorAll('button, input, select, textarea, a[href]')].filter(x => !x.disabled);
      if (f.length && (e.shiftKey ? document.activeElement === f[0] : document.activeElement === f[f.length - 1])) { e.preventDefault(); (e.shiftKey ? f[f.length - 1] : f[0]).focus(); }
      else if (f.length && !open.contains(document.activeElement)) { e.preventDefault(); f[0].focus(); }
    }
    if (e.key === 'Escape') { if ($('modal').classList.contains('open')) return closeModal(); closeAll(); } if (e.key === 'Enter' && !e.isComposing && e.target.id === 'cmd') { e.preventDefault(); $('say')?.click(); return; } if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && e.target.id === 'q') { e.preventDefault(); document.querySelector('[data-act="ask"]')?.click(); } });
  // ---------------------------------------------------------------- theme, command palette, shortcuts
  function isDark() { const t = document.documentElement.dataset.theme; return t ? t === 'dark' : matchMedia('(prefers-color-scheme: dark)').matches; }
  function setTheme(t) { document.documentElement.dataset.theme = t; localStorage.setItem('dw.theme', t); render(); toast(`${t === 'dark' ? 'Dark' : 'Light'} theme`, 'info'); }
  { const t = localStorage.getItem('dw.theme'); if (t) document.documentElement.dataset.theme = t; }

  const SHORTCUTS = [['Ctrl K', 'Search migrations and run commands'], ['/', 'Find a migration in the sidebar'], ['N', 'New migration'], ['C', 'Open the copilot'], ['T', 'Switch light / dark theme'], ['?', 'Show these shortcuts'], ['Esc', 'Close a panel or dialog']];
  function commands() {
    const click = sel => () => document.querySelector(sel)?.click();
    const out = [
      can('work') && { k: 'New migration', d: 'Choose a template and drop the client file', i: 'plus', go: () => { location.hash = '#/migrate'; } },
      can('work') && { k: 'Guided load', d: 'Choose a business object, then an Excel template or your own file', i: 'spark', go: () => { location.hash = '#/start'; } },
      { k: 'Set up', d: 'Templates, rules and value mappings', i: 'gear', go: () => { location.hash = '#/config'; } },
      { k: 'Results', d: 'Reports and comparison with Oracle', i: 'list', go: () => { location.hash = '#/reports'; } },
      { k: 'Take the tour', d: 'A one-minute look around', i: 'spark', go: () => window.DWlive?.tour() },
      can('work') && { k: 'Load any files', d: 'Drop mixed files and let DataWiz work out what they are', i: 'upload', go: () => { location.hash = '#/quick'; } },
      { k: 'Template repository', d: 'Excel templates per business object', i: 'file', go: () => { location.hash = '#/templates'; } },
      { k: 'Migration history', d: 'Every migration and its results', i: 'clock', go: () => { location.hash = '#/history'; } },
      { k: 'Manage projects', d: 'Oracle instances and clients', i: 'folder', go: () => { location.hash = '#/projects'; } },
      { k: 'Home', d: 'Welcome page', i: 'home', go: () => { location.hash = '#/runs'; } },
      { k: 'Open the copilot', d: 'Ask about this migration, Oracle fields and errors', i: 'chat', go: click('[data-act="chat"]') },
      S.me?.role === 'admin' && { k: 'Settings', d: 'Oracle connection, HDL settings, people', i: 'gear', go: () => { location.hash = '#/settings'; } },
      { k: `Switch to ${isDark() ? 'light' : 'dark'} theme`, d: 'Appearance', i: isDark() ? 'sun' : 'moon', go: () => setTheme(isDark() ? 'light' : 'dark') },
      { k: 'Keyboard shortcuts', d: 'Help', i: 'kbd', go: () => help() },
      { k: 'Sign out', d: S.me?.name || '', i: 'logout', go: click('.sidefoot [data-act="signout"]') }
    ].filter(Boolean).map(c => ({ ...c, group: 'Commands' }));
    const st = r => (r.status === 'waiting_approval' ? 'needs you' : r.status === 'cancelled' ? 'stopped' : r.status === 'completed' || r.current_stage === 'closed' ? 'closed' : (r.current_stage || r.status || ''));
    for (const r of S.runs || []) out.push({ k: `${r.ref ? `${r.ref} · ` : ''}${r.name}`, d: `${st(r)} · ${(r.objects || []).join(', ')}`, i: r.status === 'waiting_approval' ? 'flag' : 'list', group: 'Migrations', needs: r.status === 'waiting_approval', go: () => { location.hash = runHref(r); } });
    return out;
  }
  function palette(q0 = '') {
    let box = $('cmdk');
    if (!box) { box = document.createElement('div'); box.id = 'cmdk'; box.setAttribute('role', 'dialog'); box.setAttribute('aria-modal', 'true'); box.setAttribute('aria-label', 'Search and commands'); document.body.append(box); }
    palette.back = document.activeElement; palette.sel = 0;
    box.innerHTML = `<div class="cmdk-in">${ico('search')}<input id="cmdq" type="text" role="combobox" aria-expanded="true" aria-controls="cmdl" aria-autocomplete="list" placeholder="Search migrations by number, name or object, or type a command" autocomplete="off" spellcheck="false"><kbd>Esc</kbd></div>
      <div class="cmdk-l" id="cmdl" role="listbox"></div><div class="cmdk-f"><span><kbd>↑</kbd><kbd>↓</kbd> move</span><span><kbd>Enter</kbd> open</span><span><kbd>Esc</kbd> close</span></div>`;
    box.classList.add('open'); $('ov').classList.add('open');
    const inp = $('cmdq'); inp.value = q0;
    const draw = () => {
      const q = inp.value.trim().toLowerCase(), all = commands();
      const words = q.split(/\s+/).filter(Boolean);
      const hit = c => words.every(w => `${c.k} ${c.d}`.toLowerCase().includes(w) || (w === 'needs' && c.needs));
      palette.items = (q ? all.filter(hit) : all).slice(0, 60);
      palette.sel = Math.min(palette.sel, Math.max(0, palette.items.length - 1));
      let g = '';
      $('cmdl').innerHTML = palette.items.map((c, i) => `${c.group !== g ? `<div class="cmdk-g">${esc(g = c.group)}</div>` : ''}<div class="cmdk-i${i === palette.sel ? ' on' : ''}" role="option" id="cmdo${i}" aria-selected="${i === palette.sel}" data-i="${i}">${ico(c.i)}<span class="ck"><b>${esc(c.k)}</b><small>${esc(c.d)}</small></span>${i === palette.sel ? ico('arrow', 'go') : ''}</div>`).join('')
        || `<p class="cmdk-e">${ico('search')}Nothing matches “${esc(inp.value)}”. Try a number such as DW-0012, a name, or an object such as Position.</p>`;
      inp.setAttribute('aria-activedescendant', palette.items.length ? `cmdo${palette.sel}` : '');
      $(`cmdo${palette.sel}`)?.scrollIntoView({ block: 'nearest' });
    };
    inp.oninput = () => { palette.sel = 0; draw(); };
    inp.onkeydown = e => {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); const n = palette.items.length; if (n) palette.sel = (palette.sel + (e.key === 'ArrowDown' ? 1 : n - 1)) % n; draw(); }
      else if (e.key === 'Enter') { e.preventDefault(); const c = palette.items[palette.sel]; if (c) { closePalette(); c.go(); } }
      else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closePalette(true); }
    };
    $('cmdl').onclick = e => { const o = e.target.closest('.cmdk-i'); if (o) { const c = palette.items[+o.dataset.i]; closePalette(); c.go(); } };
    $('cmdl').onmousemove = e => { const o = e.target.closest('.cmdk-i'); if (o && +o.dataset.i !== palette.sel) { palette.sel = +o.dataset.i; draw(); } };
    draw(); inp.focus();
  }
  function closePalette(back) {
    const b = $('cmdk'); if (!b?.classList.contains('open')) return;
    b.classList.remove('open');
    if (!['drawer', 'chat', 'modal'].some(id => $(id).classList.contains('open'))) $('ov').classList.remove('open');
    if (back) palette.back?.focus?.();
  }
  function help() {
    help.back = document.activeElement;
    paint($('modal'), `<h2 id="mt">${ico('help')} Help</h2>
      <table class="kbdt"><tbody>${SHORTCUTS.map(([k, d]) => `<tr><td>${k.split(' ').map(x => `<kbd>${esc(x)}</kbd>`).join(' ')}</td><td>${esc(d)}</td></tr>`).join('')}</tbody></table>
      <p class="small mut">DataWiz runs on your own computer. The copilot works offline, and nothing goes to Oracle until a person approves the send.</p>
      <div class="row"><button class="btn pri" data-act="tour">${ico('spark')}Take the tour</button><button class="btn" data-act="mcancel">Close</button></div>`);
    $('modal').classList.add('open'); $('ov').classList.add('open'); $('modal').querySelector('button')?.focus();
  }

  // Header buttons, handled before the page's own click handler.
  document.addEventListener('click', e => {
    const b = e.target.closest?.('[data-act]'); if (!b) return;
    const a = b.dataset.act;
    const own = { cmdk: () => palette(), needs: () => palette('needs'), theme: () => setTheme(isDark() ? 'light' : 'dark'), help: () => help(),
      more: () => { S.more = !moreOpen(); render(); }, findrun: () => { S.findOpen = !S.findOpen; if (!S.findOpen) { S.runQ = ''; S.runHits = null; } render(); $('runq')?.focus(); } }[a];
    if (own) { e.preventDefault(); e.stopImmediatePropagation(); own(); }
  }, true);
  document.addEventListener('click', e => { if (e.target.id === 'ov' && $('cmdk')?.classList.contains('open')) closePalette(true); }, true);
  document.addEventListener('keydown', e => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') { if (!S.me) return; e.preventDefault(); return $('cmdk')?.classList.contains('open') ? closePalette(true) : palette(); }
    if (e.key === 'Escape' && $('cmdk')?.classList.contains('open')) { e.preventDefault(); e.stopImmediatePropagation(); return closePalette(true); }
    const typing = e.target.closest?.('input, textarea, select, [contenteditable="true"]');
    const open = ['modal', 'drawer', 'chat', 'cmdk'].some(id => $(id)?.classList.contains('open'));
    if (typing || open || e.ctrlKey || e.metaKey || e.altKey || !S.me) return;
    const k = e.key;
    if (k === '/') { if (!$('runq')) { S.findOpen = true; render(); } const q = $('runq'); if (q) { e.preventDefault(); if (document.body.classList.contains('navopen') === false && getComputedStyle(q).display === 'none') return palette(); q.focus(); q.select(); } }
    else if (k === '?') { e.preventDefault(); help(); }
    else if (k === 'n' || k === 'N') { if (can('work')) { e.preventDefault(); location.hash = '#/migrate'; } }
    else if (k === 'c' || k === 'C') { e.preventDefault(); document.querySelector('[data-act="chat"]')?.click(); }
    else if (k === 't' || k === 'T') { e.preventDefault(); setTheme(isDark() ? 'light' : 'dark'); }
  }, true);

  // The configuration screens (cfg.js) use these helpers; they hold no state of their own beyond S.cfgState.
  window.DW = { S, api, act, esc, fmt, ico, toast, download, modal, closeModal, render, load, can, paint, $, ask };
  load();
})();
