// The tools DataWiz's offline copilot may use (localcopilot.js): reading for everyone, draft mapping changes only for people who
// work on runs. It has no tool that approves, applies fixes, writes HDL or submits: those stay with people and the stage engine.
import { z } from 'zod';

const READ = ['get_run_state', 'list_issues', 'get_mappings', 'check_gate', 'search_similar_mappings', 'recall_memory',
  'list_folder', 'hdl_catalog', 'get_status', 'get_results'];
// Row-level reading (sample values, row lookups, column profiles) and draft mapping edits: people who work on runs only.
const WORK = ['profile_file', 'sample_rows', 'find_rows', 'save_mappings']; // approved mappings are frozen by the database
export const NEVER = ['cancel_run', 'pause_run', 'learn_layout', 'apply_fixes', 'write_hdl', 'submit_hdl', 'advance_stage', 'save_issues', 'resolve_issue', 'remember_approved_mappings', 'create_run', 'save_memory', 'append_audit', 'save_connection', 'test_connection', 'connection_info', 'describe_load', 'write_correction', 'lookup_reference', 'describe_flexfields', 'record_shape', 'read_records', 'value_set', 'load_messages', 'ui_probe', 'rest_catalog', 'fetch_business_objects', 'run_bip_query', 'list_connections', 'save_connection_profile', 'test_connection_profile', 'activate_connection_profile', 'adopt_current_connection', 'remove_connection_profile', 'bo_fetch_start', 'bo_fetch_code', 'bo_fetch_status', 'bo_fetch_cancel'];

export function copilotTools(toolsets, role) {
  const allowed = new Set([...READ, ...(['consultant', 'approver', 'admin'].includes(role) ? WORK : [])]);
  const out = new Map();
  for (const ts of toolsets) for (const t of ts.list()) {
    if (!allowed.has(t.name) || NEVER.includes(t.name)) continue;
    if (out.has(t.name)) throw new Error(`two servers offer ${t.name}`);
    const schema = t.jsonSchema ?? z.toJSONSchema(z.object(t.input), { unrepresentable: 'any', io: 'input' });
    const { $schema, ...input_schema } = schema;
    out.set(t.name, { def: { name: t.name, description: t.description, input_schema }, call: a => ts.call(t.name, a) });
  }
  return out;
}
