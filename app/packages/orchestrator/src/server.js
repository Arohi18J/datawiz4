#!/usr/bin/env node
// DataWiz web API: stage engine, human approvals and the copilot. Listens on 127.0.0.1 (put a TLS proxy in front).
import { TenantStore } from '@datawiz/core';
import { createApi, listen } from './http.js';
import { contextFactory } from './context.js';

const sessionKey = process.env.DATAWIZ_SESSION_KEY;
if (!sessionKey || sessionKey.length < 32) { console.error('DATAWIZ_SESSION_KEY must be set (32+ characters)'); process.exit(2); }
const store = new TenantStore();
const ctx = contextFactory({ store, dataRoot: process.env.DATAWIZ_DATA_ROOT });
// DATAWIZ_LOCAL_SIGNIN=<tenant-uuid>:<user-uuid> turns on one-click sign-in for that person on this computer. Never set it on a shared server.
const UUIDX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const [lt, lu] = String(process.env.DATAWIZ_LOCAL_SIGNIN || '').split(':');
let localSignIn = UUIDX.test(lt || '') && UUIDX.test(lu || '') ? { tenant_id: lt, user_id: lu } : null;
const lsOff = /^(off|false|no|0)$/i.test(String(process.env.DATAWIZ_LOCAL_SIGNIN || '').trim());
if (process.env.DATAWIZ_LOCAL_SIGNIN && !localSignIn && !lsOff) console.error('DATAWIZ_LOCAL_SIGNIN must be <tenant-uuid>:<user-uuid>; one-click sign-in is off');
// Not set: sign in this computer's own admin with one click (and create a first organisation if there is none).
if (!process.env.DATAWIZ_LOCAL_SIGNIN) {
  try {
    const { ensureLocalPerson } = await import('./localperson.js');
    localSignIn = await ensureLocalPerson(store);
    if (localSignIn?.created) console.error('Created your organisation "My organisation" with you as its admin (rename it and add colleagues in Settings).');
    if (localSignIn) console.error('One-click sign-in is on for this computer (set DATAWIZ_LOCAL_SIGNIN=off in .env.local to turn it off).');
  } catch (e) { console.error(`one-click sign-in could not be set up: ${e.message}`); localSignIn = null; }
}
const server = await listen(createApi({ store, sessionKey, contextFor: ctx.contextFor, log: e => console.error(e), localSignIn }), Number(process.env.DATAWIZ_API_PORT || 8787));
console.error(`DataWiz API on http://127.0.0.1:${server.address().port}`);
const stop = async () => { server.close(); await ctx.close(); await store.close(); process.exit(0); };
process.on('SIGINT', stop); process.on('SIGTERM', stop);
