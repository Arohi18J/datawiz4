// DataWiz's lively parts (D-089): page arrivals, numbers that count up, a small celebration when work is finished, and the
// guided tour. Nothing here decides anything: without this file every screen still works. Follows "reduce motion".
'use strict';
(() => {
  const { S, esc, can, $ } = window.DW;
  const calm = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
  const wait = ms => new Promise(r => setTimeout(r, ms));
  const seenKey = () => `dw.tour.${S.me?.id || 'me'}`;
  let last = null;

  function after() {
    if (!S.me) { last = null; return; }
    if (location.hash !== last) {
      last = location.hash;
      const pg = $('pg'); pg.classList.remove('enter'); void pg.offsetWidth; pg.classList.add('enter');
      clearTimeout(after.t); after.t = setTimeout(() => pg.classList.remove('enter'), 900);
      count();
    }
    // Offered once per person, on the Home page; the demo has its own guide, so it never starts by itself there.
    const home = !S.runId && !S.cfg && !S.settings && !S.page;
    if (home && !T.on && typeof DEMO === 'undefined' && !localStorage.getItem(seenKey())) { localStorage.setItem(seenKey(), '1'); setTimeout(() => { if (S.me && !T.on) start(); }, 700); }
  }
  function count() {
    if (calm()) return;
    for (const n of document.querySelectorAll('[data-count]')) {
      const to = +n.dataset.count; if (!(to > 0)) continue;
      const t0 = performance.now(), run = t => { const k = Math.min(1, Math.max(0, (t - t0) / 900)), e = 1 - (1 - k) ** 3; n.textContent = Math.round(to * e).toLocaleString(); if (k < 1 && n.isConnected) requestAnimationFrame(run); };
      requestAnimationFrame(run); setTimeout(() => { n.textContent = to.toLocaleString(); }, 1200); // always ends on the true number
    }
  }

  // ---------------------------------------------------------------- celebration
  function cheer() {
    if (calm() || document.hidden) return;
    $('confetti')?.remove();
    const c = document.createElement('canvas'), x = c.getContext('2d'), k = devicePixelRatio || 1;
    c.id = 'confetti'; c.setAttribute('aria-hidden', 'true'); document.body.append(c);
    c.width = innerWidth * k; c.height = innerHeight * k; x.scale(k, k);
    const cols = ['#4f3df5', '#b02fd0', '#ff6a55', '#ffb627', '#0fb5a6'], t0 = performance.now();
    const bits = Array.from({ length: 110 }, (_, i) => ({ x: i % 2 ? 0 : innerWidth, y: innerHeight * 0.72, vx: (i % 2 ? 1 : -1) * (4 + Math.random() * 11), vy: -(9 + Math.random() * 12), r: Math.random() * 6, w: 6 + Math.random() * 6, c: cols[i % 5], round: i % 3 === 0 }));
    const draw = t => {
      const age = t - t0;
      x.clearRect(0, 0, innerWidth, innerHeight); x.globalAlpha = Math.max(0, Math.min(1, (2400 - age) / 700));
      for (const b of bits) {
        b.x += b.vx; b.y += b.vy; b.vy += 0.38; b.vx *= 0.985; b.r += 0.12;
        x.save(); x.translate(b.x, b.y); x.rotate(b.r); x.fillStyle = b.c;
        if (b.round) { x.beginPath(); x.arc(0, 0, b.w / 2, 0, 7); x.fill(); } else x.fillRect(-b.w / 2, -b.w / 4, b.w, b.w / 2);
        x.restore();
      }
      if (age < 2400) requestAnimationFrame(draw); else c.remove();
    };
    requestAnimationFrame(draw);
  }

  // ---------------------------------------------------------------- guided tour
  const STOPS = [
    { mid: true, t: () => `Welcome${S.me?.name ? `, ${String(S.me.name).split(' ')[0]}` : ''}!`, d: 'DataWiz turns a client\'s old HR file into one Oracle can load. Want a one-minute look around?', go: 'Show me around' },
    { hash: '#/runs', sel: '.path', t: 'Three places, left to right', d: 'Set up once, migrate as often as you like, then check what went in. Each place keeps its own colour.' },
    { hash: '#/config', sel: '.cfgcards', t: 'Set up: the rules', d: 'Templates list the fields Oracle needs. Rules say what to check and what may change. DataWiz changes nothing without one.' },
    { hash: '#/migrate', sel: '.launchpad', t: 'Migrate: drop the client\'s file', d: 'Pick what you are moving, drop the file, press start. The original file is never changed.', who: 'work' },
    { hash: '#/migrate', sel: '#cfgruns', t: 'Stop any time', d: 'Every migration remembers where you were. Open it and the bar at the top tells you the next step.' },
    { hash: '#/reports', sel: '.cfg .tiles', t: 'Results: what went in', d: 'See what was written, what was left out and why, and download the reports for your client.' },
    { sel: '.cmdk-btn', t: 'Find anything', d: 'Press Ctrl and K, then type a migration number, a page or an action.' },
    { sel: '.cop', t: 'Stuck? Ask', d: 'The copilot explains Oracle fields and errors in plain words.' },
    { hash: '#/runs', sel: '[data-act="help"]', t: 'That\'s it', d: 'You can replay this tour from the question mark whenever you like.', go: 'Start using DataWiz' }];
  const T = { on: false, i: 0, dir: 1, turn: 0 };
  function start() {
    if (T.on || !S.me) return;
    Object.assign(T, { on: true, i: 0, dir: 1, back: document.activeElement });
    for (const [k, cls] of [['shade', 'tourshade'], ['hole', 'tourhole none'], ['card', 'tourcard mid']]) { T[k] = document.createElement('div'); T[k].className = cls; document.body.append(T[k]); }
    T.card.setAttribute('role', 'dialog'); T.card.setAttribute('aria-modal', 'true'); T.card.setAttribute('aria-labelledby', 'tourt');
    T.card.onclick = e => { const a = e.target.closest('[data-t]')?.dataset.t; if (a === 'skip') stop(); else if (a) move(a === 'next' ? 1 : -1); };
    show();
  }
  function stop() {
    if (!T.on) return;
    T.on = false; T.turn++; localStorage.setItem(seenKey(), '1');
    for (const k of ['shade', 'hole', 'card']) T[k].remove();
    if (T.back?.isConnected && T.back !== document.body) T.back.focus(); else $('pg').querySelector('a,button')?.focus({ preventScroll: true });
  }
  function move(d) { T.dir = d; T.i = Math.max(0, T.i + d); if (T.i >= STOPS.length) return stop(); show(); }
  const visible = n => { const r = n?.getBoundingClientRect(); return !!r && r.width > 0 && r.height > 0; };
  async function show() {
    const s = STOPS[T.i], turn = ++T.turn, gone = () => !T.on || turn !== T.turn;
    if (s.who && !can(s.who)) return move(T.dir);
    if (s.hash && (location.hash || '#/runs') !== s.hash) { location.hash = s.hash; }
    let n = null;
    if (s.sel) {
      for (let k = 0; k < 50 && !n; k++) { const x = document.querySelector(s.sel); if (visible(x)) n = x; else { await wait(80); if (gone()) return; } }
      if (!n) return move(T.dir); // not on this screen size, or not for this role
      if (s.hash) { await wait(calm() ? 0 : 450); if (gone()) return; n = document.querySelector(s.sel) || n; }
      const tall = n.offsetHeight > innerHeight * 0.6;
      if (!n.closest('.top')) { n.scrollIntoView({ block: tall ? 'start' : 'center', behavior: 'instant' }); if (tall) scrollBy({ top: -90, behavior: 'instant' }); }
    }
    const end = T.i === STOPS.length - 1;
    T.card.className = `tourcard ${s.mid ? 'mid' : ''}`;
    T.card.innerHTML = `<div class="pips" aria-hidden="true">${STOPS.map((_, i) => `<i class="${i === T.i ? 'on' : i < T.i ? 'was' : ''}"></i>`).join('')}</div>
      <h2 id="tourt">${esc(typeof s.t === 'function' ? s.t() : s.t)}</h2><p>${esc(s.d)}</p>
      <footer>${end ? '' : '<button class="btn ghost" data-t="skip">Skip tour</button>'}${T.i > 1 ? '<button class="btn" data-t="back">Back</button>' : ''}<button class="btn pri" data-t="next">${esc(s.go || 'Next')}</button></footer>`;
    place(); T.card.querySelector('[data-t="next"]').focus({ preventScroll: true });
  }
  function place() {
    if (!T.on) return;
    const s = STOPS[T.i], n = s.sel && document.querySelector(s.sel), c = T.card, w = c.offsetWidth, h = c.offsetHeight, H = T.hole.style;
    const at = (x, y) => { c.style.left = `${Math.max(12, Math.min(innerWidth - w - 12, x))}px`; c.style.top = `${Math.max(12, Math.min(innerHeight - h - 12, y))}px`; };
    T.hole.classList.toggle('none', !visible(n));
    if (!visible(n)) { Object.assign(H, { left: '50%', top: '50%', width: '0px', height: '0px' }); return at((innerWidth - w) / 2, (innerHeight - h) / 2); }
    const b = n.getBoundingClientRect(), x = Math.max(6, b.left - 8), y = Math.max(6, b.top - 8), r = Math.min(innerWidth - 6, b.right + 8), z = Math.min(innerHeight - 6, b.bottom + 8);
    Object.assign(H, { left: `${x}px`, top: `${y}px`, width: `${r - x}px`, height: `${z - y}px` });
    const mid = x + (r - x - w) / 2;
    if (z + h + 20 < innerHeight) at(mid, z + 14); else if (y - h - 20 > 0) at(mid, y - h - 14); else if (r + w + 20 < innerWidth) at(r + 14, y); else at(r - w - 16, z - h - 16);
  }
  addEventListener('resize', place); addEventListener('scroll', place, { passive: true });
  // While the tour is open the keyboard belongs to it: arrows move, Escape skips, Tab stays inside.
  window.addEventListener('keydown', e => {
    if (!T.on) return;
    const k = e.key; e.stopImmediatePropagation();
    if (k === 'Enter' || k === ' ') return;
    e.preventDefault();
    if (k === 'Escape') stop(); else if (k === 'ArrowRight') move(1); else if (k === 'ArrowLeft') move(-1);
    else if (k === 'Tab') { const f = [...T.card.querySelectorAll('button')], i = f.indexOf(document.activeElement); f[(i + (e.shiftKey ? f.length - 1 : 1)) % f.length]?.focus(); }
  }, true);
  window.addEventListener('click', e => { if (e.target.closest?.('[data-act="tour"]')) { e.preventDefault(); e.stopImmediatePropagation(); window.DW.closeModal(); start(); } }, true);

  // ---------------------------------------------------------------- drop box for one file
  document.addEventListener('change', e => {
    const d = e.target.closest?.('.filedrop'); if (!d) return;
    const f = e.target.files?.[0]; d.classList.toggle('has', !!f); d.classList.toggle('lit', !f); d.classList.remove('over');
    d.querySelector('b').textContent = f ? f.name : 'Drop the client\'s file here';
    d.querySelector('.hint').textContent = f ? 'Ready. Choose another to replace it.' : 'or click to choose it: CSV or Excel, up to 200 MB';
  });
  for (const [ev, on] of [['dragenter', true], ['dragover', true], ['dragleave', false], ['drop', false]]) document.addEventListener(ev, e => e.target.closest?.('.filedrop')?.classList.toggle('over', on));

  window.DWlive = { after, cheer, tour: start };
  after();
})();
