// Flexfields in a template (D-111), written the way Oracle's loader guide asks: a FLEX:<flexfield code> column holds the
// context code of the row, and every segment is a column named attribute(<flexfield code>=<context code>). A row carries one
// context; global segments (context "Global Data Elements") may go with it. Nothing here knows a flexfield by itself: the
// codes, contexts and attributes come from approved metadata of the client's own Oracle instance.
export const GLOBAL_CONTEXT = 'Global Data Elements';
const CTX = /^FLEX:([A-Za-z0-9_$]{1,80})$/, SEG = /^([A-Za-z_][A-Za-z0-9_]{0,119})\(([A-Za-z0-9_$]{1,80})=([^|()\\\r\n]{1,120})\)$/;
const S = v => (v == null ? '' : String(v).trim()), U = v => S(v).toUpperCase();

/** What a flexfield column is: { type: 'context' | 'segment', code, attribute, context, global }, or null for any other field. */
export function flexOf(name) {
  const c = CTX.exec(name); if (c) return { type: 'context', code: c[1] };
  const m = SEG.exec(name); if (!m || /^(SourceSystemId|SourceSystemOwner)$/.test(m[2])) return null;
  return { type: 'segment', code: m[2], attribute: m[1], context: m[3], global: U(m[3]) === U(GLOBAL_CONTEXT) };
}
export const segmentName = (attribute, code, context) => `${attribute}(${code}=${context || GLOBAL_CONTEXT})`;

/** What is wrong with a template's flexfield columns. */
export function checkFlexTemplate(fields) {
  const F = fields.map(f => ({ f, x: flexOf(f.field_name) })).filter(q => q.x), out = [], ctx = new Set(F.filter(q => q.x.type === 'context').map(q => q.x.code));
  for (const code of new Set(F.filter(q => q.x.type === 'segment').map(q => q.x.code))) if (!ctx.has(code)) out.push(`the segments of ${code} need the FLEX:${code} column, which holds the context code`);
  return out;
}

/** The checks of one record's flexfields. add(field, check, message, severity, suggestion). */
export function checkFlexRecord(fields, valueOf, add) {
  const by = new Map();
  for (const f of fields) { const x = flexOf(f.field_name); if (!x) continue; if (!by.has(x.code)) by.set(x.code, { ctx: null, segs: [] }); x.type === 'context' ? (by.get(x.code).ctx = f) : by.get(x.code).segs.push({ f, x }); }
  for (const [code, g] of by) {
    const context = g.ctx ? S(valueOf(g.ctx)) : '', known = new Map(g.segs.filter(q => !q.x.global).map(q => [U(q.x.context), q.x.context]));
    for (const c of g.ctx?.contexts ?? []) known.set(U(c), c);
    if (context && U(context) !== U(GLOBAL_CONTEXT) && !known.has(U(context)))
      add(g.ctx.field_name, 'flex_context', `"${context}" is not a context of ${code}${known.size ? `; its contexts are ${[...known.values()].slice(0, 8).join(', ')}${known.size > 8 ? '…' : ''}` : ' (this template has no context-sensitive segments)'}`);
    else if (context && known.has(U(context)) && known.get(U(context)) !== context) add(g.ctx.field_name, 'flex_context', `Oracle writes this context "${known.get(U(context))}", not "${context}"`, 'error', known.get(U(context)));
    const mine = q => q.x.global || U(q.x.context) === U(context);
    const filled = g.segs.filter(q => S(valueOf(q.f)));
    for (const q of filled) if (!mine(q)) add(q.f.field_name, 'flex_context', context ? `${q.f.column_name || q.x.attribute} belongs to the context "${q.x.context}", but this row's context is "${context}"` : `${q.f.column_name || q.x.attribute} has a value, but the row names no context for ${code}; it belongs to "${q.x.context}"`, 'error', undefined);
    // A segment is required only in its own context (global ones: once this flexfield is used on the row).
    if (context || filled.length) for (const q of g.segs) if (q.f.context_required && mine(q) && !S(valueOf(q.f))) add(q.f.field_name, 'flex_required', `${q.f.column_name || q.x.attribute} is required ${q.x.global ? `when ${code} is used` : `in the context "${q.x.context}"`}`);
  }
}

/** When a flexfield column is needed, in words for the client. */
/** The country a legislative flexfield's context stands for ("DE", "ORA_HRX_ZA"): { code, name }, or null for any other context. */
export function flexCountry(code, context) {
  const m = /_LEG_/.test(`${code}_`) && /^(?:(?:ORA_)?HRX_)?([A-Z]{2})$/.exec(context ?? ''); if (!m) return null;
  let name; try { name = new Intl.DisplayNames(['en'], { type: 'region' }).of(m[1]); } catch { return null; }
  return name && name !== m[1] ? { code: m[1], name } : null;
}
export function flexNeed(f) {
  const x = flexOf(f.field_name); if (!x) return '';
  if (x.type === 'context') return 'Give the context code when a row uses context-sensitive fields. One context per row.';
  return x.global ? (f.context_required ? 'Needed when these additional details are used, whatever the context.' : 'May be given in any context.') : `Only when the context is "${x.context}"${f.context_required ? '; needed there' : ''}.`;
}
