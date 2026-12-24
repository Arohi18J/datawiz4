// The offline copilot: answers questions about a migration with DataWiz's own tools and its built-in Oracle HDL knowledge
// (the catalog of objects and fields, the code lists, the explained Oracle error messages). No language model, no API
// key, nothing leaves the computer. Its permissions (copilotTools):
// reading for everyone, draft mapping changes only for people who work on runs, never approvals, fixes, writes or loads.
import { randomUUID } from 'node:crypto';
import { Catalog, classify, normName, wordsFor } from '@datawiz/hdl';
import { copilotTools } from './copilot.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_CONVERSATIONS = 500, MAX_MESSAGES = 200;
const STAGE_WORDS = { ingest: 'reading your files', discover: 'working out what the files hold', scope: 'agreeing what to move', verify: 'checking for problems',
  fix: 'fixing problems', map: 'matching columns to Oracle fields', transform: 'building the HDL file', upload: 'sending to Oracle', results: 'collecting Oracle\'s results', closed: 'finished' };
const GATE_WORDS = { scope: 'what to move (scope)', fixes: 'the fixes', mapping: 'the column matching', submit: 'sending to Oracle' };
const words = wordsFor;
const list = xs => xs.map(x => `- ${x}`).join('\n');
const arr = x => (Array.isArray(x) ? x : x?.items ?? x?.issues ?? x?.mappings ?? x?.records ?? []);

const HELP = `I work offline, with DataWiz's own checks and its Oracle HDL knowledge. Ask me, for example:
- "where is this migration?" or "what do you need from me?"
- "what's wrong?" or "list the errors"
- "why did records fail?" (after loading)
- "how are the columns matched?" or "which matches are unsure?"
- "map EMP_NO to PersonNumber" (draft matching, before it is approved)
- "what columns does the Worker file have?"
- "what is LegalEmployerName?" or "which fields does Position need?"
- "what does this Oracle error mean: <paste the message>"
- "what codes does WORKER_TYPE allow?"`;

export function createLocalCopilot({ toolsets, conversations = new Map(), ttlMs = 2 * 3600 * 1000, catalog = new Catalog() }) {
  return {
    async chat(user, { conversation_id, run_id, message }) {
      const now = Date.now();
      for (const [k, c] of conversations) if (now - c.at > ttlMs && !c.busy) conversations.delete(k);
      if (run_id != null && !UUID.test(String(run_id))) throw Object.assign(new Error('run_id must be a UUID'), { status: 400 });
      let conv = conversation_id ? conversations.get(conversation_id) : null;
      if (conversation_id && (!conv || conv.owner !== `${user.tenant_id}/${user.id}`)) throw Object.assign(new Error('conversation not found'), { status: 404 });
      if (!conv) {
        if (conversations.size >= MAX_CONVERSATIONS) throw Object.assign(new Error('too many open conversations; try again later'), { status: 429 });
        conv = { owner: `${user.tenant_id}/${user.id}`, run_id: run_id ?? null, messages: [], started: now };
        conversation_id = randomUUID(); conversations.set(conversation_id, conv);
      }
      if (conv.busy) throw Object.assign(new Error('the copilot is still answering in this conversation'), { status: 409 });
      if (conv.messages.length >= MAX_MESSAGES || now - conv.started > ttlMs) throw Object.assign(new Error('this conversation is full or too old; start a new one'), { status: 409 });
      conv.at = now; conv.busy = true;
      try {
        const tools = copilotTools(toolsets, user.role), used = [];
        const call = async (name, args) => { const t = tools.get(name); if (!t) throw new Error(`not allowed: ${name}`); used.push(name); return t.call(args); };
        const reply = await answer(String(message ?? '').slice(0, 4000), { run: conv.run_id, call, can: n => tools.has(n), catalog });
        conv.messages.push({ q: message, a: reply });
        return { conversation_id, reply, tool_calls: used, stop: 'end_turn' };
      } finally { conv.busy = false; }
    }
  };
}

// ---------------------------------------------------------------- understanding the question
async function answer(q, cx) {
  const t = q.toLowerCase().trim();
  if (!t || /^(help|\?|what can you do|hi|hello|hey)\b/.test(t)) return HELP;

  // An Oracle message pasted in: explain it from the knowledge base.
  const k = q.length > 30 ? classify(q) : null;
  if (k && /(mean|explain|error|oracle said|what is this|why)/i.test(t) || k && q.length > 80) return explainMessage(k, q);

  // "map X to Y": a draft mapping change.
  const mp = q.match(/\bmap\s+["'`]?(.+?)["'`]?\s+(?:to|→|->|as|onto)\s+["'`]?([A-Za-z][\w.()]*)["'`]?\s*$/i);
  if (mp) return remap(mp[1].trim(), mp[2].trim(), cx);

  // Codes a lookup allows.
  const lk = Object.keys(cx.catalog.lookups).find(n => t.includes(n.toLowerCase()) || t.includes(n.toLowerCase().replace(/_/g, ' ')));
  if (lk && /(code|value|allow|option|lookup|valid)/.test(t)) return lookupCodes(lk, cx.catalog);

  // A field or object of Oracle's.
  if (/(what is|what's|what does|explain|meaning of|tell me about|which fields|required fields|mandatory|needs?)\b/.test(t)) {
    const hit = findAttribute(q, cx.catalog) ?? findObject(q, cx.catalog);
    if (hit) return hit;
  }

  if (!cx.run) return `Open a migration first, then ask about it here.\n\n${HELP}`;
  if (/(fail|refus|reject|didn.?t (go|load)|not (go|load)|went wrong|load result|oracle result)/.test(t)) return failures(cx);
  if (/(match|mapping|mapped|map\b|unsure|low confidence|column.*(go|to))/.test(t)) return mappings(t, cx);
  if (/(problem|issue|error|wrong|warning|finding|fix)/.test(t)) return problems(t, cx);
  if (/(column|file|sheet|header)/.test(t)) return files(q, cx);
  if (/(where|status|stage|progress|need from me|waiting|next|approv|what now|happen)/.test(t)) return status(cx);
  const fld = findAttribute(q, cx.catalog) ?? findObject(q, cx.catalog);
  if (fld) return fld;
  return `I didn't understand that. ${HELP}`;
}

// ---------------------------------------------------------------- answers
async function status(cx) {
  const s = await cx.call('get_run_state', { run_id: cx.run });
  const r = s.run, gates = s.gates || [];
  const open = gates.filter(g => !g.approved).map(g => GATE_WORDS[g.gate] ?? g.gate);
  const done = gates.filter(g => g.approved).map(g => GATE_WORDS[g.gate] ?? g.gate);
  const errs = s.issues?.open_errors ?? s.issues?.errors ?? null;
  const lines = [`This migration is at: ${STAGE_WORDS[r.current_stage] ?? r.current_stage}${r.status === 'cancelled' ? ' (stopped)' : r.status === 'waiting_approval' ? ', waiting for you' : ''}.`];
  if (done.length) lines.push(`Approved so far: ${done.join(', ')}.`);
  if (r.status === 'waiting_approval' && open.length) lines.push(`Next approval: ${open[0]}.`);
  if (errs) lines.push(`${errs} problem${errs === 1 ? '' : 's'} must be fixed before it can go on. Ask "what's wrong?" to see them.`);
  if (r.current_stage === 'results' || r.current_stage === 'closed') lines.push('Ask "why did records fail?" for Oracle\'s results.');
  return lines.join('\n');
}

async function problems(t, cx) {
  const res = await cx.call('list_issues', { run_id: cx.run, status: 'open', ...(/(error)/.test(t) && !/warning/.test(t) ? { severity: 'error' } : {}) });
  const is = arr(res).filter(i => i.severity !== 'info');
  if (!is.length) return 'No open problems. Ask "where is this migration?" for what happens next.';
  const e = is.filter(i => i.severity === 'error'), w = is.filter(i => i.severity === 'warning');
  const show = i => `${i.title}${i.recommendation ? `\n  How to fix: ${i.recommendation}` : ''}`;
  return [`${e.length} error${e.length === 1 ? '' : 's'} and ${w.length} warning${w.length === 1 ? '' : 's'} are open. Errors must be fixed; warnings you may accept.`,
    e.length ? `Errors:\n${list(e.slice(0, 8).map(show))}` : '', w.length ? `Warnings:\n${list(w.slice(0, 5).map(show))}` : '',
    'Fix them on the Fix problems screen: each card has the choices.'].filter(Boolean).join('\n\n');
}

async function failures(cx) {
  const st = await cx.call('get_status', { run_id: cx.run }).catch(() => null);
  const objs = st?.objects ?? [];
  if (!objs.length) return 'Nothing has been sent to Oracle yet, so there are no load results.';
  const res = await cx.call('get_results', { run_id: cx.run, status: 'failed', limit: 200 }).catch(() => ({ records: [] }));
  const recs = arr(res);
  const sum = objs.map(o => `${o.object}: ${o.loaded ?? 0} of ${o.total ?? '?'} went in${o.failed ? `, ${o.failed} failed` : ''}`);
  if (!recs.length) {
    const notIn = objs.some(o => (o.loaded ?? 0) < (o.total ?? 0));
    return `${list(sum)}\n\n${notIn ? 'Oracle gave no message per record. Open the results under the migration: DataWiz reads Oracle\'s file messages there and explains each one with a fix.' : 'Everything went in.'}`;
  }
  // The same message on many records is one reason: explain each reason once.
  const by = new Map();
  for (const r of recs) for (const m of String(r.message ?? '').split(' | ').filter(Boolean)) {
    const key = `${r.object}\u0001${m}`; if (!by.has(key)) by.set(key, { object: r.object, message: m, n: 0 }); by.get(key).n++;
  }
  const reasons = [...by.values()].sort((a, b) => b.n - a.n).slice(0, 6).map(x => {
    const k = classify(x.message);
    return `${x.object}, ${x.n} record${x.n === 1 ? '' : 's'}: ${k ? `${k.title}. ${k.explain ?? ''}${k.steps?.length ? ` What to do: ${k.steps[0]}` : ''}` : `Oracle said: ${x.message.slice(0, 300)}`}`;
  });
  return `${list(sum)}\n\nWhy:\n${list(reasons)}\n\nUnder the results, "Fix it" proposes the corrections and starts a correction migration.`;
}

async function mappings(t, cx) {
  const ms = arr(await cx.call('get_mappings', { run_id: cx.run }));
  if (!ms.length) return 'No columns are matched yet; DataWiz proposes them at the Match columns step.';
  const unsure = ms.filter(m => Number(m.confidence) < 80);
  if (/(unsure|low|doubt|check|confiden)/.test(t)) return unsure.length
    ? `I'm least sure about these:\n${list(unsure.slice(0, 15).map(m => `${m.source_field} → ${m.target_attribute} (${Math.round(m.confidence)}%)`))}\n\nChange any of them on the Match columns screen, or say "map <column> to <field>".`
    : 'Every match is 80% sure or more.';
  const by = {}; for (const m of ms) (by[m.object_name] ||= []).push(m);
  return Object.entries(by).map(([o, xs]) => `${o} (${xs.length} columns):\n${list(xs.slice(0, 20).map(m => `${m.source_field} → ${m.target_attribute}${Number(m.confidence) < 80 ? ` (${Math.round(m.confidence)}%, check)` : ''}`))}${xs.length > 20 ? `\n- …and ${xs.length - 20} more` : ''}`).join('\n\n');
}

async function remap(column, target, cx) {
  if (!cx.run) return 'Open a migration first.';
  if (!cx.can('save_mappings')) return 'Your role can look at the matching but not change it.';
  const ms = arr(await cx.call('get_mappings', { run_id: cx.run }));
  const row = ms.find(m => normName(m.source_field) === normName(column));
  const objName = row?.object_name ?? ms[0]?.object_name;
  if (!objName) return 'There is no column matching to change yet.';
  const obj = cx.catalog.objects[objName];
  const attr = obj?.attributes.find(a => a.path === target) ?? obj?.attributes.find(a => normName(a.path.split('.').pop()) === normName(target)) ?? obj?.attributes.find(a => a.aliasSet?.has(normName(target)));
  if (!attr) return `${objName} has no field called ${target}. Ask "which fields does ${objName} need?" to see them.`;
  const path = row?.source_path ?? ms.find(m => m.object_name === objName)?.source_path ?? '';
  const mine = ms.filter(m => m.object_name === objName && m.source_path === path && normName(m.source_field) !== normName(column) && m.target_attribute !== attr.path);
  const next = [...mine, { source_field: row?.source_field ?? column, target_attribute: attr.path, transform: 'as is', transform_spec: { type: 'trim' }, confidence: 100, origin: 'user' }]
    .map(m => ({ source_field: m.source_field, target_attribute: m.target_attribute, transform: m.transform ?? 'as is', transform_spec: m.transform_spec ?? { type: 'trim' }, confidence: Number(m.confidence) || 0, origin: m.origin ?? 'auto' }));
  try { await cx.call('save_mappings', { run_id: cx.run, object_name: objName, source_path: path, replace: true, mappings: next }); }
  catch (err) { return `I couldn't change it: ${err.message}`; }
  return `Done: ${row?.source_field ?? column} now goes to ${attr.path} (${words(attr.path)}) in ${objName}. It is a draft until someone approves the column matching.`;
}

async function files(q, cx) {
  const s = await cx.call('get_run_state', { run_id: cx.run });
  const ms = arr(await cx.call('get_mappings', { run_id: cx.run }).catch(() => []));
  const paths = [...new Set([...(s.files || []).map(f => f.path ?? f.source_path), ...ms.map(m => m.source_path)].filter(Boolean))];
  if (!paths.length) return 'I can\'t see this migration\'s files yet.';
  const want = paths.find(p => q.toLowerCase().includes(String(p).split('/').pop().replace(/\.[^.]+$/, '').toLowerCase())) ?? (paths.length === 1 ? paths[0] : null);
  if (!want) return `This migration has ${paths.length} files:\n${list(paths.map(p => String(p).split('/').pop()))}\n\nName one to see its columns.`;
  if (!cx.can('profile_file')) return `Files:\n${list(paths.map(p => String(p).split('/').pop()))}`;
  const p = await cx.call('profile_file', { path: want });
  const cols = (p.columns || []).map(c => `${c.name}${c.inferred_type ? ` (${c.inferred_type}${c.null_pct ? `, ${Math.round(c.null_pct)}% empty` : ''})` : ''}`);
  return `${String(want).split('/').pop()}: ${p.row_count ?? '?'} records, ${cols.length} columns:\n${list(cols.slice(0, 40))}`;
}

// ---------------------------------------------------------------- built-in Oracle knowledge
function explainMessage(k, q) {
  return [`${k.title}.`, k.explain, k.steps?.length ? `What to do:\n${list(k.steps)}` : '', k.attribute ? `The field it is about: ${k.attribute}.` : '',
    'DataWiz shows this with a ready fix under the results of a load.'].filter(Boolean).join('\n\n') || `I don't know this message yet: ${q.slice(0, 200)}`;
}

function findAttribute(q, catalog) {
  const tokens = q.match(/[A-Za-z][A-Za-z0-9_.()]{2,}/g) || [];
  for (const tok of tokens.sort((a, b) => b.length - a.length)) {
    const n = normName(tok.split('.').pop());
    if (n.length < 4) continue;
    for (const [on, o] of Object.entries(catalog.objects)) {
      const a = o.attributes.find(x => x.path === tok || normName(x.path.split('.').pop()) === n);
      if (!a) continue;
      const bits = [`${a.path} is the ${words(a.path)} of ${an(on)} (${o.file}).`, a.required ? 'Oracle requires it.' : 'It is optional.',
        a.type === 'lookup' && a.lookup ? `It takes one of Oracle's codes (${a.lookup}${catalog.lookups[a.lookup]?.codes ? `: ${catalog.lookups[a.lookup].codes.slice(0, 12).join(', ')}` : ''}).` : '',
        a.ref ? `It must name ${an(a.ref.object.toLowerCase())} that exists in Oracle or in the same load (${a.ref.attribute}).` : '',
        a.type === 'date' ? 'It is a date; DataWiz writes it as YYYY/MM/DD.' : '', a.max ? `At most ${a.max} characters.` : '',
        a.default !== undefined ? `If empty, DataWiz uses ${a.default}.` : '', a.derive ? `If you don't have it, DataWiz takes ${a.derive}.` : '',
        a.aliases?.length ? `Columns DataWiz recognises for it: ${a.aliases.slice(0, 6).join(', ')}.` : ''];
      return bits.filter(Boolean).join(' ');
    }
  }
  return null;
}
const an = w => (/^[aeiou]/i.test(w) ? `an ${w}` : `a ${w}`);

function findObject(q, catalog) {
  const n = normName(q);
  const name = Object.keys(catalog.objects).sort((a, b) => b.length - a.length).find(o => n.includes(normName(o)));
  if (!name) return null;
  const o = catalog.objects[name], req = o.attributes.filter(a => a.required);
  return [`${name} is loaded with ${o.file}${o.parent ? `, after its ${o.parent.object}` : ''}.`,
    `Fields Oracle requires:\n${list(req.map(a => `${a.path} (${words(a.path)})${a.derive ? `, or DataWiz takes ${a.derive}` : a.default !== undefined ? `, default ${a.default}` : ''}`))}`,
    `Optional fields: ${o.attributes.filter(a => !a.required).slice(0, 15).map(a => a.path.split('.').pop()).join(', ')}${o.attributes.length - req.length > 15 ? '…' : ''}.`].join('\n\n');
}

function lookupCodes(name, catalog) {
  const l = catalog.lookups[name], m = l.meanings || {};
  return `${name} allows ${l.codes.length} codes:\n${list(l.codes.slice(0, 40).map(c => (m[c] ? `${c} = ${m[c]}` : c)))}${l.codes.length > 40 ? `\n- …and ${l.codes.length - 40} more` : ''}${l.synonyms ? `\n\nDataWiz turns common words into these codes for you (for example ${Object.entries(l.synonyms).filter(([, v]) => v).slice(0, 3).map(([k, v]) => `"${k}" → ${v}`).join(', ')}).` : ''}`;
}
