// Files named .xls (D-092). Oracle's reports produce several kinds: real Excel 97-2003 workbooks (BIFF8), and web pages
// (HTML or MHTML) or XML spreadsheets that Excel opens because of the name. Each is read in memory into plain rows; no
// macro, formula, script or link in the file is ever run or followed. Formulas give their stored result.
const MAX_CELLS = 20_000_000;
const u16 = (b, o) => b.readUInt16LE(o), u32 = (b, o) => b.readUInt32LE(o), i32 = (b, o) => b.readInt32LE(o);

/** The Workbook stream of an OLE compound file. */
function workbookStream(b) {
  const ss = 1 << u16(b, 30), ms = 1 << u16(b, 32), cutoff = u32(b, 56), at = s => (s + 1) * ss, perFat = ss / 4;
  if (![512, 4096].includes(ss) || ms !== 64) throw new Error('not a valid Excel 97-2003 file');
  const max = Math.ceil(b.length / ss) + 1, sector = s => { if (s < 0 || at(s) >= b.length) throw new Error('the file is cut short'); return b.subarray(at(s), at(s) + ss); };
  const difat = []; for (let i = 0; i < 109; i++) difat.push(i32(b, 76 + i * 4));
  for (let s = i32(b, 68), n = 0; s >= 0 && n < max; n++) { const x = sector(s); for (let i = 0; i < perFat - 1; i++) difat.push(i32(x, i * 4)); s = i32(x, ss - 4); }
  const fat = []; for (const s of difat) if (s >= 0) { const x = sector(s); for (let i = 0; i + 4 <= x.length; i += 4) fat.push(i32(x, i)); }
  const chain = start => { const out = []; for (let s = start, n = 0; s >= 0; s = fat[s] ?? -2) { if (n++ > max) throw new Error('the file is damaged'); out.push(sector(s)); } return Buffer.concat(out); };
  const dir = chain(i32(b, 48)), entries = [];
  for (let o = 0; o + 128 <= dir.length; o += 128) { const len = u16(dir, o + 64); if (len > 2 && len <= 64) entries.push({ name: dir.toString('utf16le', o, o + len - 2), type: dir[o + 66], start: i32(dir, o + 116), size: u32(dir, o + 120) }); }
  const e = entries.find(x => /^(workbook|book)$/i.test(x.name) && x.type === 2), root = entries.find(x => x.type === 5);
  if (!e) throw new Error('there is no workbook inside this file');
  if (e.size >= cutoff || !root) return chain(e.start).subarray(0, e.size);
  const mini = chain(root.start), mf = chain(i32(b, 60)), parts = [];
  for (let s = e.start, n = 0; s >= 0 && n <= mini.length / 64; n++) { parts.push(mini.subarray(s * 64, s * 64 + 64)); s = i32(mf, s * 4); }
  return Buffer.concat(parts).subarray(0, e.size);
}

/** Reads text that may run over from one record into its CONTINUE records (each one restates how it is encoded). */
function reader(chunks) {
  let c = 0, p = 0;
  const next = () => { while (c < chunks.length && p >= chunks[c].length) { c++; p = 0; } if (c >= chunks.length) throw new Error('the text table is cut short'); };
  const byte = () => { next(); return chunks[c][p++]; }, word = () => byte() | (byte() << 8), long = () => (word() | (word() << 16)) >>> 0;
  const skip = n => { while (n > 0) { next(); const k = Math.min(n, chunks[c].length - p); p += k; n -= k; } };
  return { word, long, string(n = word()) {
    const fl = byte(); let wide = fl & 1; const runs = fl & 8 ? word() : 0, ext = fl & 4 ? long() : 0; let s = '';
    while (n > 0) {
      if (p >= chunks[c].length) { next(); wide = byte() & 1; }
      const k = Math.min(n, Math.floor((chunks[c].length - p) / (wide ? 2 : 1))); if (!k) throw new Error('the text table is damaged');
      s += wide ? chunks[c].toString('utf16le', p, p + k * 2) : chunks[c].toString('latin1', p, p + k); p += k * (wide ? 2 : 1); n -= k;
    }
    skip(runs * 4 + ext); return s;
  } };
}
const isDateFormat = f => { const s = f.replace(/"[^"]*"|\\.|\[[^\]]*\]|_./g, ''); return /[dy]/i.test(s) && !/[0#?]/.test(s); };

function readBiff(buf) {
  const b = workbookStream(buf), recs = [], starts = new Map();
  for (let o = 0; o + 4 <= b.length;) { const t = u16(b, o), n = u16(b, o + 2); starts.set(o, recs.length); recs.push([t, b.subarray(o + 4, o + 4 + n)]); o += 4 + n; }
  if (recs[0]?.[0] !== 0x809 || u16(recs[0][1], 0) !== 0x600) throw new Error('only Excel 97-2003 files are read; older ones need saving again in Excel');
  let sst = [], d1904 = false; const formats = new Map(), xfs = [], bounds = [];
  for (let i = 0; i < recs.length; i++) {
    const [t, d] = recs[i];
    if (t === 0x2f) throw new Error('the workbook has a password; save it without one');
    if (t === 0x22) d1904 = u16(d, 0) === 1;
    else if (t === 0x41e) formats.set(u16(d, 0), reader([d.subarray(2)]).string());
    else if (t === 0xe0) xfs.push(u16(d, 2));
    else if (t === 0x85) bounds.push({ pos: u32(d, 0), hidden: d[4] & 3, kind: d[5], name: reader([d.subarray(7)]).string(d[6]) });
    else if (t === 0xfc) { const ch = [d.subarray(8)]; while (recs[i + 1]?.[0] === 0x3c) ch.push(recs[++i][1]); const r = reader(ch), n = u32(d, 4); sst = []; for (let k = 0; k < n; k++) sst.push(r.string()); }
    else if (t === 0x0a) break;
  }
  const dates = xfs.map(f => (f >= 14 && f <= 17) || f === 22 || (formats.has(f) && isDateFormat(formats.get(f))));
  const num = (v, xf) => { if (!dates[xf] || !(v > 0 && v < 2958466)) return v; const days = Math.floor(v) + (d1904 ? 1462 : 0); return new Date(Date.UTC(1899, 11, days < 60 ? 31 : 30) + days * 86400000).toISOString().slice(0, 10); };
  const rk = n => { const v = n & 2 ? n >> 2 : (() => { const x = Buffer.alloc(8); x.writeInt32LE(n & ~3, 4); return x.readDoubleLE(0); })(); return n & 1 ? v / 100 : v; };
  let cells = 0;
  return bounds.filter(s => s.kind === 0).map(s => {
    const all = [], set = (r, c, v) => { if (++cells > MAX_CELLS) throw new Error('the workbook is too large; save it as CSV'); if (v !== '' && v != null) (all[r] ||= [])[c] = v; };
    for (let i = (starts.get(s.pos) ?? recs.length - 1) + 1, pend = null; i < recs.length; i++) {
      const [t, d] = recs[i];
      if (t === 0x0a) break;
      if (t === 0x809) { while (++i < recs.length && recs[i][0] !== 0x0a); continue; } // an embedded chart
      if (t === 0x207) { if (pend) set(...pend, reader([d]).string()); pend = null; continue; }
      if (![0xfd, 0x203, 0x27e, 0xbd, 0x204, 0x06, 0x205].includes(t)) continue;
      const r = u16(d, 0), c = u16(d, 2), xf = u16(d, 4);
      if (t === 0xfd) set(r, c, sst[u32(d, 6)]);
      else if (t === 0x203) set(r, c, num(d.readDoubleLE(6), xf));
      else if (t === 0x27e) set(r, c, num(rk(i32(d, 6)), xf));
      else if (t === 0xbd) for (let k = 0, o = 4; o + 6 <= d.length - 2; k++, o += 6) set(r, c + k, num(rk(i32(d, o + 2)), u16(d, o)));
      else if (t === 0x204) set(r, c, reader([d.subarray(6)]).string());
      else if (t === 0x205) { if (!d[7]) set(r, c, d[6] ? 'TRUE' : 'FALSE'); }
      else if (u16(d, 12) !== 0xffff) set(r, c, num(d.readDoubleLE(6), xf));
      else if (d[6] === 0) pend = [r, c]; else if (d[6] === 1) set(r, c, d[8] ? 'TRUE' : 'FALSE');
    }
    return { name: s.name, all: Array.from(all, x => Array.from(x || [], v => v ?? null)).filter(x => x.length) };
  });
}

const ENT = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
const unent = s => s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e) => { if (e[0] !== '#') return ENT[e.toLowerCase()] ?? m; const n = /^#x/i.test(e) ? parseInt(e.slice(2), 16) : +e.slice(1); return n > 0 && n < 0x110000 ? String.fromCodePoint(n) : ''; });
const text = h => unent(h.replace(/<!--[\s\S]*?-->/g, '').replace(/<br\s*\/?>/gi, ' ').replace(/<[^>]*>/g, '')).replace(/\s+/g, ' ').trim();
/** A report saved as a web page: the table with the most rows. */
function readHtml(src) {
  const s = src.replace(/<(script|style)\b[\s\S]*?<\/\1>/gi, '');
  const tables = s.split(/<table\b/i).slice(1).map(t => t.split(/<\/table>/i)[0]).map(t => t.split(/<tr\b/i).slice(1).map(r => {
    const out = []; for (const m of r.matchAll(/<t([dh])\b([^>]*)>([\s\S]*?)(?=<t[dh]\b|<\/t[dh]>|<\/tr>|$)/gi)) { out.push(text(m[3]) || null); const span = Math.min(200, +(/colspan\s*=\s*["']?(\d+)/i.exec(m[2])?.[1] ?? 1)); for (let k = 1; k < span; k++) out.push(null); } return out;
  }).filter(r => r.some(Boolean)));
  const all = tables.sort((a, b) => b.length - a.length)[0];
  if (!all?.length) throw new Error('there is no table in this report');
  return [{ name: 'Report', all }];
}
/** Excel's own XML spreadsheet format (2003). */
function readXmlSheet(s) {
  return [...s.matchAll(/<(?:\w+:)?Worksheet\b([^>]*)>([\s\S]*?)<\/(?:\w+:)?Worksheet>/g)].map(w => ({ name: unent(/Name="([^"]*)"/.exec(w[1])?.[1] ?? 'Sheet'), all: [...w[2].matchAll(/<(?:\w+:)?Row\b[^>]*?(?:\/>|>([\s\S]*?)<\/(?:\w+:)?Row>)/g)].map(r => {
    const out = []; for (const c of (r[1] || '').matchAll(/<(?:\w+:)?Cell\b([^>]*?)(?:\/>|>([\s\S]*?)<\/(?:\w+:)?Cell>)/g)) { const ix = /Index="(\d+)"/.exec(c[1]); if (ix) while (out.length < Math.min(16384, +ix[1] - 1)) out.push(null); const d = /<(?:\w+:)?Data\b([^>]*)>([\s\S]*?)<\/(?:\w+:)?Data>/.exec(c[2] || ''), v = d ? text(d[2]) : ''; out.push(v ? (/DateTime/.test(d[1]) ? v.slice(0, 10) : v) : null); } return out;
  }).filter(r => r.some(Boolean)) }));
}
const unquote = s => Buffer.from(s.replace(/=\r?\n/g, '').replace(/=([0-9A-F]{2})/gi, (_, h) => String.fromCharCode(parseInt(h, 16))), 'latin1').toString('utf8');

/** The sheets of a .xls file as [{ name, all: rows }], or null when it is ordinary delimited text. */
export function xlsSheets(buf) {
  if (buf.length > 512 && buf.readUInt32BE(0) === 0xd0cf11e0) return readBiff(buf);
  let s = buf[0] === 0xff && buf[1] === 0xfe ? buf.toString('utf16le', 2) : buf.toString('utf8').replace(/^\ufeff/, '');
  if (/^\s*(MIME-Version|From:|Content-Type:)/i.test(s.slice(0, 500))) { const i = s.search(/<html\b|<table\b/i); if (i >= 0) s = /quoted-printable/i.test(s.slice(0, i)) ? unquote(s.slice(i)) : s.slice(i); }
  if (/<(?:\w+:)?Workbook\b/.test(s.slice(0, 4000)) && /office:spreadsheet/.test(s.slice(0, 4000))) return readXmlSheet(s);
  if (/<(html|table)\b/i.test(s.slice(0, 20000))) return readHtml(s);
  return null;
}
