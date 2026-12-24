// Older HDL output is kept, not deleted: before a rewrite, the run's current .dat files and zip move from
// work/<run>/hdl/ to work/<run>/hdl/versions/<when>/, so every earlier version can still be downloaded.
// The current version always stays at the top of work/<run>/hdl/ (where the readers and the submission look).
import { readdirSync, mkdirSync, renameSync, existsSync } from 'node:fs';
import { join } from 'node:path';

/** Moves the current files into a new versions/<when>/ folder. Returns [{ from, to }] as paths relative to the sandbox. */
export function archiveHdlDir(absDir, dir, now = new Date()) {
  if (!existsSync(absDir)) return [];
  const names = readdirSync(absDir).filter(n => /\.(dat|zip)$/i.test(n));
  if (!names.length) return [];
  let stamp = now.toISOString().replace(/[:.]/g, '-'), n = 1;
  while (existsSync(join(absDir, 'versions', stamp))) stamp = `${now.toISOString().replace(/[:.]/g, '-')}_${++n}`;
  const to = join(absDir, 'versions', stamp);
  mkdirSync(to, { recursive: true });
  return names.map(name => { renameSync(join(absDir, name), join(to, name)); return { from: `${dir}/${name}`, to: `${dir}/versions/${stamp}/${name}` }; });
}

/** Points the database rows of the moved files at their new place (call inside the same transaction that records the new version). */
export async function repointHdlRows(tx, runId, moved) {
  for (const m of moved) await tx.query('update dw.hdl_file set storage_path = $3 where run_id = $1 and storage_path = $2', [runId, m.from, m.to]);
}
