// One-click sign-in on the computer that runs DataWiz, with no token to paste.
// When DATAWIZ_LOCAL_SIGNIN is not set, DataWiz signs in the first admin of the newest organisation on this computer.
// (Organisations are found by their folders in DATAWIZ_DATA_ROOT, since the database only shows one organisation at a time.)
// With no organisation yet, it creates one ("My organisation") with you as its admin, so a new computer just starts.
// Set DATAWIZ_LOCAL_SIGNIN=off to turn this off (always do so on a shared server). Requests still must come from this machine.
import { readdirSync, statSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { Sandbox } from '@datawiz/core';
import { addUser } from './access.js';

const UUIDX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function findLocalPerson(store, dataRoot = process.env.DATAWIZ_DATA_ROOT) {
  if (!dataRoot) return null;
  let dirs = [];
  try { mkdirSync(dataRoot, { recursive: true }); dirs = readdirSync(dataRoot).filter(d => UUIDX.test(d)); } catch { return null; }
  dirs.sort((a, b) => statSync(join(dataRoot, b)).mtimeMs - statSync(join(dataRoot, a)).mtimeMs);
  for (const t of dirs) {
    try {
      const p = await store.withTenant(t, async tx => (await tx.query(
        "select u.id from dw.app_user u join dw.tenant t on t.id = u.tenant_id where u.role = 'admin' and u.disabled_at is null and t.status = 'active' order by u.created_at limit 1")).rows[0]);
      if (p) return { tenant_id: t, user_id: p.id };
    } catch { /* not an organisation of this database */ }
  }
  return null;
}

export async function ensureLocalPerson(store, dataRoot = process.env.DATAWIZ_DATA_ROOT) {
  const found = await findLocalPerson(store, dataRoot);
  if (found || !dataRoot) return found;
  const tenant = await store.provisionTenant(`my-organisation-${Date.now().toString(36).slice(-4)}`, 'My organisation');
  const me = await addUser(store, tenant, { email: 'consultant@datawiz.local', display_name: 'Consultant', role: 'admin' });
  mkdirSync(join(new Sandbox(tenant, dataRoot).root, 'legacy'), { recursive: true });
  return { tenant_id: tenant, user_id: me.id, created: true };
}
