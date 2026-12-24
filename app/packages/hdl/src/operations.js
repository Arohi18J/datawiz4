// What Oracle lets a file do with each component (D-114): from Oracle's public loader guide (catalog/operations.json), or
// from what a person confirmed in the instance and an approver approved. Everything else is "not confirmed", never assumed.
import { readFileSync } from 'node:fs';
import { librarySummary } from './library.js';

const OPS = JSON.parse(readFileSync(new URL('../catalog/operations.json', import.meta.url), 'utf8'));
const SRC = new Map(librarySummary().objects.flatMap(o => o.components.map(c => [c.name, c.source])));
export const OPERATION_WORDS = { yes: 'Supported', no: 'Not supported', unknown: 'Not confirmed' };

/** confirmed = an approved row of the project ({ can_create, can_update, can_delete, note, source }), when there is one. */
export function operationsOf(component, confirmed = null) {
  const o = OPS.components[component], shown = SRC.get(component);
  // The guides' MERGE examples show that a component is loaded; whether they also update it is not said for every one.
  const base = o ? { create: o.create, update: o.update, delete: o.delete, restrictions: o.restrictions ?? [], source: OPS.sources[o.source], basis: "Oracle's loader guide" }
    : { create: shown ? 'yes' : 'unknown', update: 'unknown', delete: 'unknown', restrictions: [], source: '', basis: shown === 'oracle' ? "Oracle's loader guide shows it loaded with MERGE" : shown ? 'A public worked example loads it with MERGE; confirm in your Oracle' : 'Not in the public guide' };
  if (!confirmed) return { component, ...base, confirmed: false };
  // What Oracle's guide rules out stays ruled out: a project note does not overturn it.
  const pick = (k, was) => (was === 'no' ? 'no' : confirmed[k] && confirmed[k] !== 'unknown' ? confirmed[k] : was);
  return { component, create: pick('can_create', base.create), update: pick('can_update', base.update), delete: pick('can_delete', base.delete), restrictions: [...base.restrictions, ...(confirmed.note ? [confirmed.note] : [])],
    source: confirmed.source || base.source, basis: 'Confirmed for this project', confirmed: true };
}
/** Why a component cannot be deleted by a file, in words; null when it can. */
export function deleteRefusal(component, confirmed = null) {
  const o = operationsOf(component, confirmed);
  if (o.delete === 'yes') return null;
  return o.delete === 'no' ? `${component} cannot be deleted with a file. ${o.restrictions[0] ?? ''}`.trim()
    : `Oracle's guide does not say that ${component} can be deleted with a file. Check it in Oracle (Data Exchange > View Business Objects > ${component} > Supported Actions), then record it under Set up > Supported operations for an approver.`;
}
