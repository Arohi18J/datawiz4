// Plain-words help with a migration, worked out by DataWiz's own fixed logic: no AI service, no key, nothing leaves the computer.
//   rule    – a sentence becomes one of DataWiz's rule types (the built-in reader)
//   errors  – validation problems grouped by cause, with what to do about each
//   summary – the results of a check in a few sentences
//   recon   – the facts of a reconciliation and what to check next
// Nothing here saves, approves, activates, applies or loads anything.
import { engine } from '@datawiz/hdl';
import { AccessError } from './access.js';
import { createConfiguration } from './configuration.js';
import { createConfigured, resolutionOf } from './configured.js';
import { createRecon } from './recon.js';

const { normalizeFields } = engine;
const bad = (m, s = 400) => new AccessError(m, s);

export function createHelpers({ store, user, dataRoot }) {
  const cfg = createConfiguration({ store, user, dataRoot });
  const runs = createConfigured({ store, user, dataRoot });

  const rule = (kind, b) => cfg.interpret(kind === 'transform' ? 'transform' : 'validation', b);

  const CHECK_WORDS = { mandatory: 'required value missing', max_length: 'too long', data_type: 'wrong type or date format', lookup: 'not an Oracle code', xref: 'no cross-reference mapping', duplicate: 'duplicate record',
    date_compare: 'dates in the wrong order', date_continuity: 'gap or overlap in dates', cross_record: 'too many rows per record', conditional: 'required in this case', pattern: 'wrong pattern', allowed_values: 'not an allowed value',
    parent: 'parent record missing', sheet_missing: 'missing on a sheet', sheet_link: 'not on the other sheet', sheet_twice: 'on a sheet twice' };
  /** Issues grouped by cause (field + check + rule), most records first: errors before warnings. All counts are DataWiz's. */
  function groupIssues(issues, template, mappings) {
    const F = new Map(normalizeFields(template.fields).map(f => [f.field_name, f])), src = new Map(mappings.filter(m => m.source).map(m => [m.field, m.source]));
    const by = new Map();
    for (const i of issues) {
      if (!['error', 'warning'].includes(i.severity)) continue;
      const k = `${i.field || ''}\u0001${i.check || ''}\u0001${i.rule || ''}\u0001${i.severity}`;
      if (!by.has(k)) by.set(k, { field: i.field || '', check: i.check || '', rule: i.rule || '', severity: i.severity, issues: [] });
      by.get(k).issues.push(i);
    }
    return [...by.values()].map(g => {
      const rows = new Set(g.issues.map(i => i.row).filter(r => r != null)), f = F.get(g.field);
      return { ...g, records: rows.size || g.issues.length, count: g.issues.length, f, source: src.get(g.field) || null, builtin: resolutionOf(g.issues[0], f, src.get(g.field)) };
    }).sort((a, b) => (a.severity === b.severity ? 0 : a.severity === 'error' ? -1 : 1) || b.records - a.records || a.field.localeCompare(b.field))
      .map((g, n) => ({ ...g, id: `G${n + 1}` }));
  }

  /** Validation problems, one line per cause, with DataWiz's own advice. */
  async function errors(b) {
    const iss = await runs.issuesFor(b.run_id, b.component, b.stage);
    const groups = groupIssues(iss.issues, iss.template, iss.mappings).slice(0, 40);
    return { run: iss.run, component: iss.component, stage: iss.stage, template_id: iss.template.id,
      groups: groups.map(g => ({ id: g.id, field: g.field, client_column: g.source, check: g.check, check_words: CHECK_WORDS[g.check] || g.check, rule: g.rule, severity: g.severity, records: g.records, issues: g.count,
        cross_reference: g.f?.xlookup || (g.check === 'xref' ? g.rule : null) || null, examples: g.issues.filter(i => i.value).slice(0, 3).map(i => i.value), builtin: g.builtin })) };
  }

  /** After validation: records checked, ready, with errors, main causes and what to fix first. Every number is DataWiz's own count. */
  async function summary(b) {
    const iss = await runs.issuesFor(b.run_id, b.component, b.stage), s = iss.summary;
    const groups = groupIssues(iss.issues, iss.template, iss.mappings);
    const facts = { checked: s.records, ready: s.valid, with_errors: s.with_errors, with_warnings: s.with_warnings, duplicates_left_out: s.removed || 0, errors: s.errors, warnings: s.warnings,
      ready_percent: s.records ? Math.round((s.valid / s.records) * 1000) / 10 : 0,
      main_causes: groups.slice(0, 5).map(g => ({ id: g.id, field: g.field, problem: CHECK_WORDS[g.check] || g.check, severity: g.severity, records: g.records })),
      fix_first: groups.find(g => g.severity === 'error') ? { id: groups.find(g => g.severity === 'error').id, field: groups.find(g => g.severity === 'error').field, problem: CHECK_WORDS[groups.find(g => g.severity === 'error').check] || '', advice: groups.find(g => g.severity === 'error').builtin } : null };
    const words = {
      headline: `${facts.ready} of ${facts.checked} records are ready${facts.with_errors ? `; ${facts.with_errors} have errors` : ''}.`,
      text: facts.main_causes.length ? `Main causes: ${facts.main_causes.map(c => `${c.field || 'record'} (${c.problem}, ${c.records} records)`).join('; ')}.` : 'No problems were found.',
      fix_first: facts.fix_first ? `Fix first: ${facts.fix_first.field} – ${facts.fix_first.advice}` : 'Nothing blocks these records.' };
    return { run: iss.run, component: iss.component, stage: iss.stage, facts, words };
  }

  /**
   * Why records are missing or differ in Oracle, and what to check next, based only on an existing reconciliation result.
   * The facts (every count, and DataWiz's own reading of each difference) are DataWiz's own.
   */
  async function recon(b) {
    let facts;
    if (b.reconciliation_id) {
      const r = await createRecon({ store, user, dataRoot }).get(String(b.reconciliation_id), new URLSearchParams({ size: '10' })), s = r.summary;
      facts = { kind: 'file comparison', template: r.template, key_fields: r.keys?.fields ?? [],
        counts: { source_records: s.source_records, oracle_records: s.target_records, matched: s.matched, missing_in_oracle: s.missing, values_differ: s.values_differ ?? 0, extra_in_oracle: s.extra_in_target, no_key: s.no_key, duplicates_in_source: s.duplicates_in_source, keys_changed_by_rules: s.keys_transformed, success_percent: s.success_percent },
        fields_compared: s.fields_compared || [], differences: (r.findings || []).map(f => ({ field: f.field, records: f.count, datawiz_reading: f.why })) };
    } else if (b.run_id) {
      const r = await runs.reconciliation(String(b.run_id), null), s = r.summary, by = new Map();
      for (const x of r.missing) { const k = `${x.status}\u0001${String(x.reason || '').split(':')[0].slice(0, 60)}`; by.set(k, (by.get(k) || 0) + 1); }
      facts = { kind: 'migration', counts: { source_rows: s.source_rows, written_to_hdl: s.written, left_out_with_errors: s.left_out, loaded: s.loaded, failed_in_oracle: s.failed_in_oracle, load_finished: s.load_finished },
        not_loaded: [...by].map(([k, n]) => { const [status, field] = k.split('\u0001'); return { status, field: status === 'Left out (errors)' ? field : '', records: n }; }).sort((a, z2) => z2.records - a.records).slice(0, 12) };
    } else throw bad('choose a reconciliation or a migration');
    const c = facts.counts, checks = [];
    if (c.missing_in_oracle) checks.push('Download the missing records and check whether each was in the HDL file and whether Oracle refused it (load results).');
    if (c.values_differ) checks.push('Open "Matched, values differ" and compare the fields listed under Facts; DataWiz\'s reading of each is beside it.');
    if (c.extra_in_oracle) checks.push('Records in Oracle but not in the file: they may have been loaded earlier or by someone else; check before reloading.');
    if (c.duplicates_in_source) checks.push('The source file has the same key more than once; decide which row is right.');
    if (c.left_out_with_errors) checks.push('Records were left out of the HDL because of errors: correct them in the source file and run the steps again.');
    if (c.failed_in_oracle) checks.push('Oracle refused some records: open the load results for Oracle\'s message on each.');
    return { facts, next_checks: checks.length ? checks : ['Nothing is missing or different.'] };
  }

  return { rule, errors, summary, recon };
}
