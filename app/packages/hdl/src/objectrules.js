// Oracle's own rules for work structures (D-113), from "Guidelines for Loading Positions" and "Examples of Loading HCM
// Position Hierarchies" (docs.oracle.com, HCM Data Loader). Checked before the load; nothing is changed.
const S = v => (v == null ? '' : String(v).trim()), U = v => S(v).toUpperCase();

/** add(record, field, check, message, severity). Only fields the records carry are checked. */
export function objectChecks(object, records, add) {
  const has = new Set(records.flatMap(r => Object.keys(r)));
  if (object === 'Position') {
    const dept = ['DepartmentName', 'DepartmentId(SourceSystemId)', 'DepartmentId'].filter(f => has.has(f)), job = ['JobCode', 'JobId(SourceSystemId)', 'JobId'].filter(f => has.has(f));
    for (const r of records) {
      if (dept.length && !dept.some(f => S(r[f]))) add(r, dept[0], 'position_rule', 'Oracle needs a department on every position');
      if (job.length && !job.some(f => S(r[f]))) add(r, job[0], 'position_rule', 'Oracle needs a job on every position');
      const type = U(r.PositionType), fte = S(r.FTE), hc = S(r.HeadCount);
      if (/^SINGLE/.test(type)) {
        if (fte && +fte > 1) add(r, 'FTE', 'position_rule', `a single-incumbent position has an FTE of 1 or less, not ${fte}`);
        if (hc && +hc !== 1) add(r, 'HeadCount', 'position_rule', `a single-incumbent position has a headcount of 1, not ${hc}`);
      }
      if (/^SHARED/.test(type) && has.has('FTE') && !fte) add(r, 'FTE', 'position_rule', 'a shared position needs an FTE');
      if (/^SHARED/.test(type) && hc && +hc < 1) add(r, 'HeadCount', 'position_rule', `a shared position has a headcount of 1 or more, not ${hc}`);
    }
  }
  if (object === 'PositionHierarchy') {
    const key = (r, p) => (S(r[`${p}PositionId(SourceSystemId)`]) ? `#${U(r[`${p}PositionId(SourceSystemId)`])}` : S(r[`${p}PositionCode`]) ? `${U(r[`${p}BusinessUnitName`])}|${U(r[`${p}PositionCode`])}` : '');
    const field = p => (has.has(`${p}PositionCode`) ? `${p}PositionCode` : `${p}PositionId(SourceSystemId)`), name = (r, p) => S(r[`${p}PositionCode`]) || S(r[`${p}PositionId(SourceSystemId)`]);
    const day = r => S(r.EffectiveStartDate).replace(/-/g, '/'), up = new Map(), parents = new Map();
    for (const r of records) {
      const c = key(r, ''), p = key(r, 'Parent'); if (!c) add(r, field(''), 'position_hierarchy', 'the position is missing'); if (!p) add(r, field('Parent'), 'position_hierarchy', 'the parent position is missing');
      if (!c || !p) continue;
      if (c === p) { add(r, field('Parent'), 'position_hierarchy', `position ${name(r, '')} is its own parent`); continue; }
      const k = `${c}\u0001${day(r)}`, first = parents.get(k);
      if (first && first.p !== p) add(r, field('Parent'), 'position_hierarchy', `position ${name(r, '')} has two parents on ${day(r)} (row ${first.row} too)`); else parents.set(k, { p, row: r.__row });
      if (!up.has(c)) up.set(c, []); up.get(c).push({ p, r });
    }
    // A loop: following the parents of a position leads back to it.
    const state = new Map(), stack = [];
    for (const start of up.keys()) {
      if (state.get(start)) continue;
      stack.push([start, 0]); state.set(start, 1);
      while (stack.length) {
        const top = stack[stack.length - 1], e = up.get(top[0])?.[top[1]++];
        if (!e) { state.set(top[0], 2); stack.pop(); continue; }
        const s = state.get(e.p);
        if (s === 1) add(e.r, field('Parent'), 'position_hierarchy', `positions report to each other in a loop: ${name(e.r, '')} under ${name(e.r, 'Parent')}`);
        else if (!s) { state.set(e.p, 1); stack.push([e.p, 0]); }
      }
    }
  }
}
