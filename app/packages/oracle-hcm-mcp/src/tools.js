// oracle-hcm-mcp tools. The only component that decrypts Oracle credentials (DB role datawiz_oracle).
// Submission is refused unless a person approved the submit gate for exactly the zip on disk, and that zip is
// the run's current HDL output (checked here and again by a database trigger).
import { READBACK, readRecords } from './readback.js';
import { FLEX_RESOURCES, readFlexfields, recordShape } from './flex.js';
import { z } from 'zod';
import { readFileSync } from 'node:fs';
import crypto, { createHash } from 'node:crypto';
import { Sandbox, audit } from '@datawiz/core';
import { unzip, readDat } from '@datawiz/hdl';
import { OracleClient, OracleError, maskMessage, resolveBase } from './client.js';
import { lookupReference, employerUse, REFERENCE_KINDS } from './reference.js';
import { checkReadOnlySql } from './sqlguard.js';

export { maskMessage };
const TERMINAL = new Set(['completed', 'completed_with_errors', 'failed', 'stopped']);
const RANK = { uploading: 0, submitted: 1, importing: 2, loading: 3, completed: 4, completed_with_errors: 4, failed: 4, stopped: 4 };
const STUCK_MS = 15 * 60 * 1000; // an 'uploading' row older than this is a crashed attempt, not one in flight
const uuid = z.uuid();
// Redwood self-paced learning (D-104): a zip holding this file is sent as REST requests, one per item, not as HDL.
const REST_ITEMS = 'learningSelfPacedItems.json', REST_OBJECT = 'LearningSelfPacedItem', REST_MARK = 'learning-items:';

/**
 * deps: { store (TenantStore on the oracle role), tenantId, dataRoot?, clientFactory?(conn) → OracleClient-like, pollWaitMs? }
 */
const fetchJobs = new Map(); // fetches from View Business Objects running in this process

export function createOracleTools(deps) {
  const { store, tenantId } = deps;
  const sandbox = new Sandbox(tenantId, deps.dataRoot);
  const tx = fn => store.withTenant(tenantId, fn);
  const makeClient = deps.clientFactory || (c => new OracleClient(c));

  async function connection() {
    return tx(async t => {
      const r = (await t.query('select pod_url, environment, auth_type, username_enc, secret_enc, connection_type from dw.oracle_connection')).rows[0];
      if (!r) throw new OracleError('no Oracle pod is configured for this tenant; a person must set it up');
      if (r.auth_type !== 'basic') throw new OracleError(`auth type ${r.auth_type} is not supported yet`);
      return { podUrl: r.pod_url, environment: r.environment, connectionType: r.connection_type || 'rest_soap',
        username: r.username_enc && await t.dec('oracle_connection.username', r.username_enc), secret: r.secret_enc && await t.dec('oracle_connection.secret', r.secret_enc) };
    });
  }
  const transportOf = (client, name) => (name === 'soap' ? client.soap : client.rest);
  const allowRawPii = async () => (await store.getSettings(tenantId))?.allow_raw_pii_to_llm === true;

  // The active saved connection becomes the project's connection (same encryption contexts, so the ciphertext is copied).
  async function copyActive(t, id) {
    const p = (await t.query('select pod_url, environment, username_enc, secret_enc, connection_type from dw.oracle_connection_profile where id = $1', [id])).rows[0];
    await t.query('select dw.set_oracle_connection($1,$2,$3,$4,$5)', [p.pod_url, p.environment, 'basic', p.username_enc, p.secret_enc]);
    await t.query('update dw.oracle_connection set connection_type = $1, profile_id = $2', [p.connection_type, id]);
  }

  async function latestSubmission(t, runId) {
    const s = (await t.query('select * from dw.data_set_submission where run_id = $1 order by submitted_at desc, id desc limit 1', [runId])).rows[0];
    if (!s) throw new Error('nothing has been submitted for this run');
    return s;
  }
  // What was sent, per Oracle object: the record keys and which key each line belongs to.
  function readZip(storagePath, sha) {
    const buf = readFileSync(sandbox.resolve(storagePath));
    if (createHash('sha256').update(buf).digest('hex') !== sha) throw new Error('the HDL zip on disk does not match the approved file; it may have been changed');
    const entries = unzip(buf), json = entries.find(e => e.name === REST_ITEMS);
    return { buf, rest: json ? JSON.parse(json.data.toString('utf8')) : null,
      dats: entries.filter(e => /\.dat$/i.test(e.name)).map(e => ({ file: e.name, ...readDat(e.data.toString('utf8')) })).filter(d => d.object) };
  }
  async function currentZipFor(t, runId, sha) {
    const z = (await t.query("select storage_path, sha256 from dw.hdl_file where run_id = $1 and object_name = '(zip)' and sha256 = $2 order by created_at desc limit 1", [runId, sha])).rows[0];
    if (!z) throw new Error('the submitted HDL zip is no longer recorded for this run, so record results cannot be matched');
    return z;
  }
  // Oracle may name an object differently from our first METADATA component; fall back to the file name.
  const matchName = (o, names) => (names.includes(o.name) ? o.name : o.file && names.includes(o.file.replace(/\.dat$/i, '')) ? o.file.replace(/\.dat$/i, '') : o.name);

  async function poll(runId) {
    const s = await tx(t => latestSubmission(t, runId));
    if (!s.request_id || s.request_id.startsWith(REST_MARK)) return s;
    let refresh = false;
    if (TERMINAL.has(s.status)) {
      // A finished load whose counts do not add up (saved before this pod's field names were known, or rejected lines counted as records) is re-read once.
      const c = await tx(async t => ({
        ...(await t.query('select coalesce(sum(total),0)::int tot, coalesce(sum(loaded + failed),0)::int done from dw.bo_status where submission_id = $1', [s.id])).rows[0],
        again: (await t.query("select 1 from dw.audit_log where action = 'oracle.counts_refreshed' and target = $1", [s.id])).rowCount > 0 }));
      if (!(c.tot > 0 && c.done !== c.tot && !c.again)) return s;
      refresh = true;
    }
    let st;
    try { st = await transportOf(makeClient(await connection()), s.transport).status(s.request_id); }
    catch (err) {
      // A live pod can answer 404 for a few seconds after createFileDataSet, before the data set is visible: still queued.
      if (err.status === 404 && Date.now() - new Date(s.submitted_at).getTime() < 5 * 60 * 1000) return s;
      throw err;
    }
    return tx(async t => {
      const names = (await t.query('select object_name from dw.bo_status where submission_id = $1', [s.id])).rows.map(r => r.object_name);
      const next = st.state && RANK[st.state] >= RANK[s.status] ? st.state : s.status; // never move backwards; unknown codes keep the state
      for (const o of st.objects) {
        const phase = TERMINAL.has(next) ? 'done' : o.loaded + o.failed > 0 ? 'loading' : o.imported > 0 ? 'importing' : 'queued';
        // total stays what we sent (counted at submit); Oracle's own unit of count can differ.
        await t.query(`insert into dw.bo_status (submission_id, tenant_id, object_name, total, imported, loaded, failed, phase) values ($1,$2,$3,$4,$5,$6,$7,$8)
          on conflict (submission_id, object_name) do update set imported = excluded.imported, loaded = excluded.loaded,
          failed = excluded.failed, phase = excluded.phase, updated_at = now()`, [s.id, tenantId, matchName(o, names), o.total, o.imported, o.loaded, o.failed, phase]);
      }
      if (refresh) await audit(t, 'oracle-hcm-mcp', 'oracle.counts_refreshed', s.id, { request_id: s.request_id });
      if (next !== s.status) {
        await t.query(`update dw.data_set_submission set status = $2, finished_at = case when $3 then now() else finished_at end where id = $1`, [s.id, next, TERMINAL.has(next)]);
        if (TERMINAL.has(next)) await audit(t, 'oracle-hcm-mcp', `oracle.${next}`, s.id, { request_id: s.request_id });
      }
      return { ...s, status: next, oracle_status: st.oracle_status };
    });
  }

  async function progress(runId) {
    return tx(async t => {
      const s = await latestSubmission(t, runId);
      const bos = (await t.query('select object_name, total, imported, loaded, failed, phase from dw.bo_status where submission_id = $1', [s.id])).rows
        .map(b => ({ object: b.object_name, total: +b.total, loaded: +b.loaded, failed: +b.failed, remaining: Math.max(0, +b.total - +b.loaded - +b.failed),
          percent: +b.total ? Math.round(((+b.loaded + +b.failed) / +b.total) * 100) : 100, phase: b.phase }));
      const tot = bos.reduce((a, b) => ({ total: a.total + b.total, done: a.done + b.loaded + b.failed }), { total: 0, done: 0 });
      return { submission_id: s.id, transport: s.transport, request_id: s.request_id, status: s.status, finished: TERMINAL.has(s.status),
        percent: tot.total ? Math.round((tot.done / tot.total) * 100) : 0, objects: bos };
    });
  }

  return {
    connection_info: {
      description: 'Describe the tenant\'s Oracle connection: pod URL, environment, user name, when it was last verified. The password is never returned.',
      input: {},
      run: async () => tx(async t => {
        const r = (await t.query('select pod_url, environment, username_enc, verified_at, release, updated_at from dw.oracle_connection')).rows[0];
        if (!r) return { configured: false };
        return { configured: true, pod_url: r.pod_url, environment: r.environment, username: r.username_enc ? await t.dec('oracle_connection.username', r.username_enc) : null,
          password_set: true, verified_at: r.verified_at, release: r.release, updated_at: r.updated_at };
      })
    },

    save_connection: {
      description: 'Store the tenant\'s Oracle pod URL and integration user, encrypted with the tenant key. Called only from the admin settings screen, never by an agent. Leave secret out to keep the stored password.',
      input: { pod_url: z.string().url().max(300), environment: z.enum(['test', 'production']), username: z.string().trim().min(1).max(200), secret: z.string().min(1).max(500).optional(), actor: z.string().max(120) },
      run: async a => {
        resolveBase(a.pod_url, process.env, a.environment); // https on an Oracle Cloud host (or the local mock), before anything is stored
        return tx(async t => {
          let secretEnc;
          if (a.secret) secretEnc = await t.enc('oracle_connection.secret', a.secret);
          else {
            const cur = (await t.query('select pod_url, secret_enc from dw.oracle_connection')).rows[0];
            if (!cur?.secret_enc) throw new OracleError('enter the password: none is stored yet');
            // A stored password is never sent to a different pod than the one it was entered for.
            if (new URL(cur.pod_url).hostname.toLowerCase() !== new URL(a.pod_url).hostname.toLowerCase()) throw new OracleError('the pod address changed: enter the password again');
            secretEnc = cur.secret_enc;
          }
          await t.query('select dw.set_oracle_connection($1,$2,$3,$4,$5)', [a.pod_url, a.environment, 'basic', await t.enc('oracle_connection.username', a.username), secretEnc]);
          // Set directly (old Settings form): no saved connection is the active one any more.
          await t.query("update dw.oracle_connection set profile_id = null, connection_type = 'rest_soap'");
          await t.query('update dw.oracle_connection_profile set active = false where active');
          await audit(t, a.actor, 'oracle.connection_set', new URL(a.pod_url).hostname, { environment: a.environment, password_changed: !!a.secret });
          return { saved: true, pod_url: a.pod_url, environment: a.environment };
        });
      }
    },

    test_connection: {
      description: 'Check that the tenant\'s Oracle pod answers with the stored integration user (REST). Returns the pod URL and environment; credentials are never returned.',
      input: {},
      run: async () => {
        const c = await connection();
        await makeClient(c).ping();
        await tx(t => t.query('update dw.oracle_connection set verified_at = now()'));
        return { ok: true, pod_url: c.podUrl, environment: c.environment };
      }
    },

    // ---------------------------------------------------------------- saved connections (several environments, one active)
    list_connections: {
      description: 'List the saved Oracle connections of the project (name, environment, URL, user, type, status). Passwords are never returned.',
      input: {},
      run: async () => tx(async t => {
        const rows = (await t.query('select id, name, environment_name, environment, pod_url, auth_type, connection_type, username_enc, status, status_message, tested_at, active, created_by, created_at, updated_by, updated_at from dw.oracle_connection_profile order by active desc, name')).rows;
        const cur = (await t.query('select pod_url, environment, profile_id, verified_at from dw.oracle_connection')).rows[0] ?? null;
        const out = [];
        for (const r of rows) { const { username_enc, ...rest } = r; out.push({ ...rest, username: await t.dec('oracle_connection.username', username_enc), password_set: true }); }
        return { connections: out, legacy: cur && !cur.profile_id ? { pod_url: cur.pod_url, environment: cur.environment, verified_at: cur.verified_at } : null };
      })
    },
    save_connection_profile: {
      description: 'Add or change a saved Oracle connection. Admin settings screen only. Leave secret out to keep the stored password (only for the same host). Saving the active connection updates the one loads use.',
      input: { id: uuid.optional(), name: z.string().trim().min(2).max(80), environment_name: z.string().trim().min(1).max(60), environment: z.enum(['test', 'dev', 'production']),
        pod_url: z.string().url().max(300), connection_type: z.enum(['rest_soap', 'soap']).default('rest_soap'), username: z.string().trim().min(1).max(200), secret: z.string().min(1).max(500).optional(), actor: z.string().max(120) },
      run: async a => {
        resolveBase(a.pod_url, process.env, a.environment === 'dev' ? 'test' : a.environment);
        return tx(async t => {
          let secretEnc, cur = null;
          if (a.id) { cur = (await t.query('select id, pod_url, secret_enc, active from dw.oracle_connection_profile where id = $1', [a.id])).rows[0]; if (!cur) throw new OracleError('that connection does not exist'); }
          if (a.secret) secretEnc = await t.enc('oracle_connection.secret', a.secret);
          else {
            if (!cur) throw new OracleError('enter the password for a new connection');
            if (new URL(cur.pod_url).hostname.toLowerCase() !== new URL(a.pod_url).hostname.toLowerCase()) throw new OracleError('the instance address changed: enter the password again');
            secretEnc = cur.secret_enc;
          }
          const userEnc = await t.enc('oracle_connection.username', a.username);
          let id;
          try {
            id = a.id ? (await t.query(`update dw.oracle_connection_profile set name = $2, environment_name = $3, environment = $4, pod_url = $5, connection_type = $6, username_enc = $7, secret_enc = $8,
                status = 'not_tested', status_message = null, tested_at = null, updated_by = $9, updated_at = now() where id = $1 returning id`, [a.id, a.name, a.environment_name, a.environment, a.pod_url, a.connection_type, userEnc, secretEnc, a.actor])).rows[0].id
              : (await t.query(`insert into dw.oracle_connection_profile (tenant_id, name, environment_name, environment, pod_url, connection_type, username_enc, secret_enc, created_by, updated_by)
                values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$9) returning id`, [tenantId, a.name, a.environment_name, a.environment, a.pod_url, a.connection_type, userEnc, secretEnc, a.actor])).rows[0].id;
          } catch (err) { if (err.code === '23505') throw new OracleError(`a connection named ${a.name} already exists`); throw err; }
          if (cur?.active) await copyActive(t, id);
          await audit(t, a.actor, a.id ? 'oracle.connection_changed' : 'oracle.connection_added', id, { name: a.name, environment: a.environment, host: new URL(a.pod_url).hostname, password_changed: !!a.secret });
          return { saved: true, id, active: !!cur?.active };
        });
      }
    },
    test_connection_profile: {
      description: 'Check that a saved Oracle connection answers (REST, read-only) and record the result as its status. Credentials are never returned.',
      input: { id: uuid, actor: z.string().max(120) },
      run: async a => {
        const c = await tx(async t => {
          const r = (await t.query('select pod_url, environment, username_enc, secret_enc, connection_type, active from dw.oracle_connection_profile where id = $1', [a.id])).rows[0];
          if (!r) throw new OracleError('that connection does not exist');
          return { podUrl: r.pod_url, environment: r.environment === 'dev' ? 'test' : r.environment, connectionType: r.connection_type, active: r.active,
            username: await t.dec('oracle_connection.username', r.username_enc), secret: await t.dec('oracle_connection.secret', r.secret_enc) };
        });
        let ok = true, message = 'The instance answered with this user.';
        try { await makeClient(c).ping(); } catch (err) { ok = false; message = maskMessage(String(err.message || err)).slice(0, 300); }
        await tx(async t => {
          await t.query("update dw.oracle_connection_profile set status = $2, status_message = $3, tested_at = now() where id = $1", [a.id, ok ? 'verified' : 'failed', message]);
          if (ok && c.active) await t.query('update dw.oracle_connection set verified_at = now()');
          await audit(t, a.actor, 'oracle.connection_tested', a.id, { ok });
        });
        return { ok, status: ok ? 'verified' : 'failed', message };
      }
    },
    activate_connection_profile: {
      description: 'Make a saved connection the one this project loads into (every later Oracle call uses it). Admin settings screen only.',
      input: { id: uuid, actor: z.string().max(120) },
      run: async a => tx(async t => {
        const r = (await t.query('select name, environment from dw.oracle_connection_profile where id = $1', [a.id])).rows[0];
        if (!r) throw new OracleError('that connection does not exist');
        await t.query('update dw.oracle_connection_profile set active = false where active and id <> $1', [a.id]);
        await t.query('update dw.oracle_connection_profile set active = true where id = $1', [a.id]);
        await copyActive(t, a.id);
        await audit(t, a.actor, 'oracle.connection_activated', a.id, { name: r.name, environment: r.environment });
        return { active: true, name: r.name, environment: r.environment };
      })
    },
    adopt_current_connection: {
      description: 'Keep the connection set earlier in Settings as a saved connection (its stored user and password are copied, never shown) and make it the active one.',
      input: { name: z.string().trim().min(2).max(80), environment_name: z.string().trim().min(1).max(60), actor: z.string().max(120) },
      run: async a => tx(async t => {
        const c = (await t.query('select pod_url, environment, username_enc, secret_enc, connection_type, profile_id from dw.oracle_connection')).rows[0];
        if (!c?.secret_enc) throw new OracleError('no connection is set yet');
        if (c.profile_id) throw new OracleError('the current connection is already a saved connection');
        let id;
        try {
          id = (await t.query(`insert into dw.oracle_connection_profile (tenant_id, name, environment_name, environment, pod_url, connection_type, username_enc, secret_enc, created_by, updated_by, active)
            values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$9,true) returning id`, [tenantId, a.name, a.environment_name, c.environment, c.pod_url, c.connection_type || 'rest_soap', c.username_enc, c.secret_enc, a.actor])).rows[0].id;
        } catch (err) { if (err.code === '23505') throw new OracleError(`a connection named ${a.name} already exists`); throw err; }
        await t.query('update dw.oracle_connection set profile_id = $1', [id]);
        await audit(t, a.actor, 'oracle.connection_added', id, { name: a.name, environment: c.environment, adopted: true });
        return { saved: true, id, active: true };
      })
    },
    remove_connection_profile: {
      description: 'Delete a saved connection that is not the active one. Admin settings screen only.',
      input: { id: uuid, actor: z.string().max(120) },
      run: async a => tx(async t => {
        const r = (await t.query('select name, active from dw.oracle_connection_profile where id = $1', [a.id])).rows[0];
        if (!r) throw new OracleError('that connection does not exist');
        if (r.active) throw new OracleError('this is the connection loads use; make another connection active first');
        await t.query('delete from dw.oracle_connection_profile where id = $1', [a.id]);
        await audit(t, a.actor, 'oracle.connection_removed', a.id, { name: r.name });
        return { removed: true };
      })
    },

    ui_probe: {
      description: 'Read-only, for setting up the screen reader: sign in to the pod\'s screens with the stored user, optionally open a page and follow links by their text, and return what the page shows (title, headings, link texts; never field values or credentials).',
      input: { path: z.string().regex(/^\/(hcmUI|fscmUI)\/[A-Za-z0-9/_.?=&%;:-]{0,400}$/).optional(), clicks: z.array(z.string().max(80)).max(6).default([]), filter: z.string().max(80).optional(), wait_ms: z.number().int().min(0).max(60000).default(4000) },
      run: async a => {
        const { signIn, describePage } = await import('./ui.js');
        const c = await connection();
        const s = await signIn({ podUrl: c.podUrl, username: c.username, secret: c.secret });
        try {
          const steps = [];
          if (a.path) { await s.page.goto(new URL(a.path, c.podUrl).href, { waitUntil: 'domcontentloaded' }); await s.page.waitForTimeout(a.wait_ms); }
          for (const t of a.clicks) {
            await s.page.getByText(t, { exact: true }).first().click({ timeout: 30000 });
            await s.page.waitForLoadState('networkidle', { timeout: 30000 }).catch(() => {}); await s.page.waitForTimeout(a.wait_ms);
            steps.push(t);
          }
          return { steps, ...(await describePage(s.page, a.filter)) };
        } finally { await s.close(); }
      }
    },

    run_bip_query: {
      description: 'Read only: run a SELECT on the tenant\'s Oracle pod through the project\'s BI Publisher query runner report and return the rows (capped). The query is checked by DataWiz before it is sent.',
      input: { report_path: z.string().regex(/^\/[A-Za-z0-9 _./-]{1,300}\.xdo$/), sql: z.string().min(1).max(20000), max_rows: z.number().int().min(1).max(20000).default(5000) },
      run: async a => {
        const why = checkReadOnlySql(a.sql); if (why) throw new OracleError(`query refused: ${why}`);
        const r = await makeClient(await connection()).runBipQuery(a.report_path, a.sql);
        return { columns: r.columns, rows: r.rows.slice(0, a.max_rows), row_count: r.rows.length, truncated: r.rows.length > a.max_rows };
      }
    },

    // ---- D-083: read Oracle's own business-object definitions from View Business Objects (read only, in this process).
    bo_fetch_start: {
      description: 'Read only: sign in to the pod\'s screens with a saved connection and read Data Exchange > View Business Objects (the list, every component and its attributes). Runs in the background; a passcode Oracle sends is entered with bo_fetch_code.',
      input: { profile_id: uuid.optional(), objects: z.array(z.string().min(1).max(120)).max(2000).default([]), actor: z.string().max(120) },
      run: async a => {
        if ([...fetchJobs.values()].some(j => !j.finished)) throw new OracleError('a fetch from Oracle is already running; wait for it or cancel it');
        const c = await tx(async t => {
          const r = a.profile_id ? (await t.query('select pod_url, username_enc, secret_enc from dw.oracle_connection_profile where id = $1', [a.profile_id])).rows[0]
            : (await t.query('select pod_url, username_enc, secret_enc from dw.oracle_connection')).rows[0];
          if (!r) throw new OracleError(a.profile_id ? 'that connection does not exist' : 'no Oracle connection is configured');
          await audit(t, a.actor, 'oracle.bo_fetch_started', a.profile_id || 'active', { objects: a.objects.length || 'all' });
          return { podUrl: r.pod_url, username: await t.dec('oracle_connection.username', r.username_enc), secret: await t.dec('oracle_connection.secret', r.secret_enc) };
        });
        const job = { id: crypto.randomUUID(), state: 'signing_in', message: 'Signing in to Oracle', total: 0, done: 0, current: '', results: [], errors: [], finished: false, cancelled: false, codeWaiter: null, started: new Date().toISOString() };
        fetchJobs.set(job.id, job);
        const set = (state, message) => { if (!job.finished) { job.state = state; job.message = message; } };
        (async () => {
          const { signIn } = await import('./ui.js');
          const bvo = await import('./bvo.js');
          let s;
          try {
            s = await signIn({ podUrl: c.podUrl, username: c.username, secret: c.secret, timeoutMs: 90000, onState: set,
              askCode: () => new Promise(res => { job.codeWaiter = res; }) });
            if (job.cancelled) return;
            set('reading', 'Opening View Business Objects');
            await bvo.openViewBusinessObjects(s.page, c.podUrl);
            const list = await bvo.readList(s.page);
            const want = a.objects.length ? list.filter(o => a.objects.some(n => n.toLowerCase() === o.name.toLowerCase())) : list;
            job.total = want.length;
            for (const o of want) {
              if (job.cancelled) break;
              job.current = o.name; set('reading', `Reading ${o.name}`);
              try { job.results.push({ ...o, components: await bvo.readObject(s.page, c.podUrl, o.name) }); }
              catch (err) { job.errors.push({ name: o.name, reason: String(err.message || err).split('\n')[0].slice(0, 200) }); await bvo.openViewBusinessObjects(s.page, c.podUrl).catch(() => {}); }
              job.done++;
            }
            set(job.cancelled ? 'cancelled' : 'done', job.cancelled ? 'Stopped' : `Read ${job.results.length} business objects`);
          } catch (err) {
            set(err.code === 'cancelled' || job.cancelled ? 'cancelled' : 'failed', maskMessage(String(err.message || err)).slice(0, 400));
          } finally { job.finished = true; job.codeWaiter = null; await s?.close(); }
        })();
        return { job_id: job.id };
      }
    },
    bo_fetch_code: {
      description: 'Pass the one-time passcode Oracle sent to the running fetch. The code is typed into Oracle\'s form only; it is not stored or logged.',
      input: { job_id: uuid, code: z.string().regex(/^[A-Za-z0-9]{4,12}$/) },
      run: async a => {
        const j = fetchJobs.get(a.job_id);
        if (!j || j.finished) throw new OracleError('that fetch is not running');
        if (!j.codeWaiter) throw new OracleError('Oracle is not asking for a passcode right now');
        const w = j.codeWaiter; j.codeWaiter = null; j.state = 'signing_in'; j.message = 'Checking the passcode'; w(a.code);
        return { accepted: true };
      }
    },
    bo_fetch_status: {
      description: 'Progress of a fetch from View Business Objects, and the objects read since `since` (by position).',
      input: { job_id: uuid, since: z.number().int().min(0).default(0) },
      run: async a => {
        const j = fetchJobs.get(a.job_id); if (!j) throw new OracleError('that fetch is not known (the Oracle process may have restarted)');
        return { state: j.state, message: j.message, total: j.total, done: j.done, current: j.current, finished: j.finished, started: j.started,
          errors: j.errors, results: j.results.slice(a.since), next: j.results.length };
      }
    },
    bo_fetch_cancel: {
      description: 'Stop a running fetch from View Business Objects.',
      input: { job_id: uuid },
      run: async a => {
        const j = fetchJobs.get(a.job_id); if (!j) throw new OracleError('that fetch is not known');
        j.cancelled = true; if (j.codeWaiter) { const w = j.codeWaiter; j.codeWaiter = null; w(null); }
        return { cancelling: !j.finished };
      }
    },

    rest_catalog: {
      description: 'Read-only: the names of the REST resources the tenant\'s Oracle pod offers, optionally filtered. Credentials are never returned.',
      input: { filter: z.string().max(80).optional() },
      run: async a => {
        const names = await makeClient(await connection()).restCatalog();
        const re = a.filter ? new RegExp(a.filter.replace(/[^A-Za-z0-9|]/g, ''), 'i') : null;
        return { total: names.length, names: re ? names.filter(n => re.test(n)) : names };
      }
    },

    describe_flexfields: {
      description: 'Read-only: the flexfields (DFF and EFF) this Oracle instance has for one HDL component, from the REST resource\'s own description: segment names, labels, types and lengths. Never reads a record.',
      input: { component: z.string().regex(/^[A-Za-z0-9]{1,80}$/) },
      run: async a => {
        const path = FLEX_RESOURCES[a.component];
        if (!path) return { component: a.component, unavailable: true, message: `Oracle has no REST resource DataWiz can read ${a.component} flexfields from; import them from the file Oracle generates` };
        try {
          const c = makeClient(await connection()), r = await readFlexfields((name, type) => c.describeResource(name, type), a.component);
          return r ? { component: a.component, ...r } : { component: a.component, unavailable: true, message: `this instance's description of ${path[0]} does not show ${path.slice(1).join('/')}` };
        } catch (err) {
          if ([401, 403, 404].includes(err.status)) return { component: a.component, unavailable: true, message: err.status === 404 ? `this instance does not offer the ${path[0]} resource` : `the integration user may not read ${path[0]} (${err.status})` };
          throw err;
        }
      }
    },
    read_records: {
      description: 'Read-only: records of one business object by their own keys, as they stand on a date, for the field-level reconciliation. Holds client data: never logged.',
      input: { object: z.enum(Object.keys(READBACK)), keys: z.array(z.string().min(1).max(240)).min(1).max(20), date: z.string().regex(/^\d{4}-\d\d-\d\d$/) },
      run: async a => {
        try { const c = makeClient(await connection()); return await readRecords(p => c.readRecords(p), a.object, a.keys, a.date); }
        catch (err) { if ([401, 403, 404].includes(err.status)) return { object: a.object, items: [], unreadable: [], unavailable: true, message: err.status === 404 ? `this instance does not offer the ${READBACK[a.object].path} resource` : `the integration user may not read ${a.object} records (${err.status})` }; throw err; }
      }
    },
    record_shape: {
      description: 'Read-only: the attribute names Oracle\'s REST resource shows for one HDL component (names only, never a value): what a reconciliation can compare.',
      input: { component: z.string().regex(/^[A-Za-z0-9]{1,80}$/) },
      run: async a => {
        if (!FLEX_RESOURCES[a.component]) return { component: a.component, unavailable: true, message: `Oracle has no REST resource DataWiz reads ${a.component} from` };
        try { const c = makeClient(await connection()), r = await recordShape(n => c.describeResource(n), a.component); return r ? { component: a.component, ...r } : { component: a.component, unavailable: true, message: 'the resource does not show this component' }; }
        catch (err) { if ([401, 403, 404].includes(err.status)) return { component: a.component, unavailable: true, message: `the resource can not be read (${err.status})` }; throw err; }
      }
    },
    value_set: {
      description: 'Read-only: one Oracle value set (its validation type) and its values, by value set code.',
      input: { code: z.string().min(1).max(60), offset: z.number().int().min(0).max(20000).default(0) },
      run: async a => {
        try {
          const r = await makeClient(await connection()).valueSet(a.code, { offset: a.offset });
          if (!r) return { code: a.code, unavailable: true, message: `this instance has no value set ${a.code} the integration user can see` };
          const s = r.set, day = v => (v ? String(v).slice(0, 10) : '');
          return { code: s.ValueSetCode, description: s.Description ?? '', validation_type: s.ValidationType ?? '', data_type: s.ValueDataType ?? '', max_length: s.MaximumLength ?? null, parent_set: s.IndependentValueSetCode ?? null, has_more: r.has_more,
            table: r.table ? { from: r.table.FromClause ?? '', where: r.table.WhereClause ?? '', id: r.table.IdColumnName ?? '', value: r.table.ValueColumnName ?? '', description: r.table.DescriptionColumnName ?? '', fields_seen: Object.keys(r.table) } : null,
            fields_seen: [...new Set(r.values.flatMap(v => Object.keys(v)))],
            values: r.values.map(v => ({ code: String(v.Value ?? ''), name: v.TranslatedValue ?? '', description: v.Description ?? '', enabled: v.EnabledFlag !== 'N' && v.EnabledFlag !== false, start: day(v.StartDateActive), end: day(v.EndDateActive), parent: v.IndependentValue ?? '' })).filter(v => v.code) };
        } catch (err) {
          if ([401, 403, 404].includes(err.status)) return { code: a.code, unavailable: true, message: err.status === 404 ? 'this instance does not offer the valueSets resource' : `the integration user may not read value sets (${err.status})` };
          throw err;
        }
      }
    },

    lookup_reference: {
      description: 'Read-only: look up reference values on the tenant\'s Oracle pod (locations, jobs, grades, departments, positions, business units, legal employers, reference data sets), by code or as a list. Used to resolve load errors. Never writes to Oracle.',
      input: { kind: z.enum(REFERENCE_KINDS), value: z.string().max(240).optional(), set: z.string().max(80).optional(), limit: z.number().int().min(1).max(200).default(25), offset: z.number().int().min(0).max(5000).default(0) },
      run: async a => {
        const client = makeClient(await connection());
        try {
          if (a.kind === 'employer_use') return await employerUse(p => client.readRecords(p), a.value);
          const r = await lookupReference(p => client.getReference(p), a.kind, a.value, a.limit, a.set ?? null, a.offset ?? 0);
          if (a.kind !== 'lookup' || a.value == null || r.items.length) return r;
          const own = await client.lookupCodes(a.value, { limit: a.limit, offset: a.offset ?? 0 }).catch(e => { if ([400, 401, 403, 404].includes(e.status)) return { items: [] }; throw e; });
          return own.items.length ? { ...r, has_more: own.has_more, items: own.items.map(i => ({ LookupType: a.value, ...Object.fromEntries(['LookupCode', 'Meaning', 'Description', 'Tag', 'EnabledFlag', 'StartDateActive', 'EndDateActive'].filter(f => i[f] !== undefined).map(f => [f, i[f]])) })) } : r;
        }
        catch (err) {
          if (err.status === 404) return { kind: a.kind, items: [], unavailable: true, message: a.kind === 'lookup' ? 'this pod does not show its lookups through REST' : `this pod does not offer the ${a.kind} lookup` };
          if (err.status === 401 || err.status === 403) return { kind: a.kind, items: [], unavailable: true, message: `the integration user may not read ${a.kind} values (${err.status})` };
          throw err;
        }
      }
    },

    submit_hdl: {
      description: 'Upload the run\'s approved HDL zip to Oracle and start Import and Load (REST; falls back to SOAP/UCM if the REST resource is not available). Refused unless a person approved the submit gate for exactly this zip. Calling it again for the same approval returns the existing submission.',
      input: { run_id: uuid },
      run: async a => {
        const prep = await tx(async t => {
          const zipRow = (await t.query("select file_name, sha256, storage_path from dw.hdl_file where run_id = $1 and object_name = '(zip)' and superseded_at is null order by created_at desc limit 1", [a.run_id])).rows[0];
          if (!zipRow) throw new Error('no HDL zip has been written for this run');
          const ap = (await t.query("select id, decision, artifact_sha256 from dw.approval where run_id = $1 and gate = 'submit' order by created_at desc, id desc limit 1", [a.run_id])).rows[0];
          if (!ap || ap.decision !== 'approved') throw new Error('the submit gate is not approved; a person must approve the submission');
          if (ap.artifact_sha256 !== zipRow.sha256) throw new Error('the submit approval is for a different zip; a person must approve the current one');
          const prev = (await t.query("select id, status, request_id, transport, submitted_at from dw.data_set_submission where approval_id = $1 and status <> 'failed' order by submitted_at desc limit 1", [ap.id])).rows[0];
          const unanswered = (await t.query(`select s.id, s.transport, s.content_id from dw.data_set_submission s where s.approval_id = $1 and s.status = 'failed' and s.request_id is null and s.content_id is not null
            and exists (select 1 from dw.audit_log l where l.target = s.id::text and l.action = 'oracle.submit_failed' and (l.detail->>'unanswered')::boolean) order by s.submitted_at desc limit 1`, [ap.id])).rows[0];
          return { zipRow, ap, prev, unanswered };
        });
        const conn = await connection();
        const client = makeClient(conn);
        if (prep.prev) {
          // A row stuck in 'uploading' long after its start is a crashed attempt: retire it and submit again.
          if (prep.prev.status === 'uploading' && Date.now() - new Date(prep.prev.submitted_at).getTime() > STUCK_MS)
            await tx(async t => { await t.query("update dw.data_set_submission set status = 'failed', finished_at = now() where id = $1", [prep.prev.id]);
              await audit(t, 'oracle-hcm-mcp', 'oracle.abandoned', prep.prev.id, {}); });
          else return { already_submitted: true, submission_id: prep.prev.id, request_id: prep.prev.request_id, transport: prep.prev.transport, status: prep.prev.status };
        }
        // An earlier attempt whose createFileDataSet got no answer may have started a load after all: resume it, never load twice.
        if (prep.unanswered) {
          const found = await transportOf(client, prep.unanswered.transport).findByContent(prep.unanswered.content_id);
          if (found) {
            await tx(async t => { await t.query("update dw.data_set_submission set status = 'submitted', request_id = $2, finished_at = null where id = $1", [prep.unanswered.id, found]);
              await audit(t, 'oracle-hcm-mcp', 'oracle.resumed', prep.unanswered.id, { request_id: found }); });
            return { resumed: true, submission_id: prep.unanswered.id, request_id: found, transport: prep.unanswered.transport, status: 'submitted' };
          }
        }
        const { buf, dats, rest } = readZip(prep.zipRow.storage_path, prep.zipRow.sha256);
        if (rest) return sendItems(a.run_id, prep, conn, client, rest);
        // The row goes in first: the database trigger checks approval, zip and production flag before anything is sent,
        // and the unique index lets only one concurrent call through.
        let sub;
        try {
          sub = await tx(async t => {
            const id = (await t.query("insert into dw.data_set_submission (tenant_id, run_id, approval_id, transport, zip_sha256) values ($1,$2,$3,'rest',$4) returning id",
              [tenantId, a.run_id, prep.ap.id, prep.zipRow.sha256])).rows[0].id;
            for (const d of dats) await t.query('insert into dw.bo_status (submission_id, tenant_id, object_name, total) values ($1,$2,$3,$4) on conflict do nothing', [id, tenantId, d.object, d.roots.length]);
            await audit(t, 'oracle-hcm-mcp', 'oracle.submitting', id, { run_id: a.run_id, zip_sha256: prep.zipRow.sha256, pod: conn.podUrl, environment: conn.environment });
            return id;
          });
        } catch (err) {
          if (err.code !== '23505') throw err;
          return { already_submitted: true, message: 'another submission for this approval is in progress' };
        }
        let transport = 'rest', contentId, requestId, stage = 'upload';
        const viaSoap = async restErr => {
          transport = 'soap'; stage = 'upload';
          try { contentId = await client.soap.upload(buf, prep.zipRow.file_name); stage = 'create'; requestId = await client.soap.createDataSet(contentId); }
          catch (err) { throw new OracleError(`REST: ${restErr.message}; SOAP: ${err.message}`, { ambiguous: err.ambiguous && stage === 'create' }); }
        };
        try {
          if (conn.connectionType === 'soap') await viaSoap(new OracleError('this connection is set to send by SOAP (UCM)'));
          else try {
            contentId = await client.rest.upload(buf, prep.zipRow.file_name);
            stage = 'create';
            requestId = await client.rest.createDataSet(contentId);
          } catch (err) {
            if (!(err instanceof OracleError && err.fallback)) throw err;
            await viaSoap(err); // REST resource missing or not permitted (e.g. the 25A REST privilege): use UCM + HCMDataLoader
          }
        } catch (err) {
          const unanswered = err.ambiguous && stage === 'create';
          await tx(async t => { await t.query("update dw.data_set_submission set status = 'failed', transport = $2, content_id = $3, finished_at = now() where id = $1", [sub, transport, contentId ?? null]);
            await audit(t, 'oracle-hcm-mcp', 'oracle.submit_failed', sub, { error: err.message, unanswered }); });
          if (unanswered) throw new OracleError(`${err.message}. Oracle did not answer whether the load started; calling submit_hdl again checks that before sending anything.`);
          throw err;
        }
        await tx(async t => { await t.query("update dw.data_set_submission set status = 'submitted', transport = $2, content_id = $3, request_id = $4 where id = $1", [sub, transport, contentId, requestId]);
          await audit(t, 'oracle-hcm-mcp', 'oracle.submitted', sub, { transport, content_id: contentId, request_id: requestId }); });
        return { submission_id: sub, transport, content_id: contentId, request_id: requestId, status: 'submitted', objects: dats.map(d => ({ object: d.object, records: d.roots.length })) };
      }
    },

    load_messages: {
      description: 'Read-only: the error messages Oracle gave for the run\'s latest load (or the load submission_id names), per file, with the file line when Oracle names one. Personal values in the text are masked. Used to explain failures Oracle does not tie to records.',
      input: { run_id: uuid, submission_id: uuid.optional(), limit: z.number().int().min(1).max(1000).default(300) },
      run: async a => {
        // An earlier load of the run when submission_id names one (D-105); else the latest.
        const s = a.submission_id ? await tx(async t => (await t.query('select * from dw.data_set_submission where id = $1 and run_id = $2', [a.submission_id, a.run_id])).rows[0]) : await tx(t => latestSubmission(t, a.run_id));
        if (!s) throw new Error('that load is not part of this run');
        if (!s?.request_id || s.request_id.startsWith(REST_MARK)) return { messages: [] }; // REST items: messages are on each record
        const client = makeClient(await connection()), tp = transportOf(client, s.transport);
        const st = await tp.status(s.request_id), out = [];
        for (const o of st.objects || []) {
          if (!o.id) continue;
          for (const m of await tp.messages(s.request_id, o.id, a.limit)) {
            if (m.type && !/ERROR/i.test(m.type)) continue;
            out.push({ object: String(o.file || o.name || '').replace(/\.dat$/i, ''), line: m.line ?? null, source_system_id: m.source_system_id ?? null, text: maskMessage(m.text) });
            if (out.length >= a.limit) break;
          }
        }
        return { messages: out };
      }
    },

    describe_load: {
      description: 'Read-only diagnostic: field names, status codes, counts and child links of the latest data set for a run, as this pod returns them. No record values.',
      input: { run_id: uuid },
      run: async a => {
        const sub = await tx(t => latestSubmission(t, a.run_id));
        if (String(sub.request_id).startsWith(REST_MARK)) return { rest: true, message: 'sent as REST requests; each item\'s result is in get_results' };
        const client = makeClient(await connection());
        return client.rest.describe(sub.request_id);
      }
    },

    describe_learning_items: {
      description: 'Read-only diagnostic for Redwood self-paced learning (D-104): the codes this pod uses on existing self-paced items (item type, provider type, visibility, content type and rules) and the attributes the resource marks as lists of values. Codes only: no titles, descriptions or people.',
      input: {},
      run: async () => {
        const client = makeClient(await connection()), CODE = /^(learningItem(Type|ProviderType|Visibility|Status|Publisher|BusinessDriver|LearningLevel|Provider|AttributionType|AuthorType)|type|status|displayMode|completionRule|storageProviderNumber|deliveryProviderNumber|scoreViewRule|learningItemPublishStartDate|learningItemPublishEndDate|learningItemExpectedEffortInSeconds|learningItemAuthorType)$/;
        const pick = o => Object.fromEntries(Object.entries(o || {}).filter(([k, v]) => CODE.test(k) && v != null && typeof v !== 'object'));
        const out = { items: [], lists: {} };
        let first = null;
        try { const j = await client.learning.sample(10); out.count = j.items?.length ?? 0; first = j.items?.[0] ?? null; out.items = (j.items || []).map(it => ({ ...pick(it), content: (it.content?.items ?? it.content ?? []).map(pick) })); }
        catch (e) { out.items_error = e.message; }
        try {
          const d = await client.learning.describe(), res = Object.values(d.Resources || {})[0] || {}, attrs = res.attributes || [];
          for (const a of attrs) if (/LOV|lov/.test(JSON.stringify(a.properties || {})) || a.lov) out.lists[a.name] = { lov: a.lov ?? null, properties: a.properties ?? null };
          out.attributes = attrs.length;
          const contentRes = (res.children && (res.children.content || Object.values(res.children).find(c => c.discrColumnType || /content/i.test(c.title || ''))))?.attributes || [];
          for (const a of contentRes) if (a.lov || /LOV|lov/.test(JSON.stringify(a.properties || {}))) out.lists[`content.${a.name}`] = { lov: a.lov ?? null };
        } catch (e) { out.describe_error = e.message; }
        return out;
      }
    },

    learning_content_providers: {
      description: 'Read-only (D-104): for each content type the pod\'s existing self-paced items use (for example ORA_WEBLINK), the storage and delivery provider numbers, status and display mode they carry, so new items are sent the same way.',
      input: {},
      run: async () => {
        const client = makeClient(await connection()), by = {};
        const j = await client.learning.sample(25);
        for (const it of j.items || []) for (const c of it.content?.items ?? it.content ?? []) {
          if (!c?.type || by[c.type] || !c.storageProviderNumber) continue;
          by[c.type] = { storageProviderNumber: c.storageProviderNumber, deliveryProviderNumber: c.deliveryProviderNumber ?? null, status: c.status ?? null, displayMode: c.displayMode ?? null };
        }
        return { providers: by, item_types: [...new Set((j.items || []).map(x => x.learningItemType).filter(Boolean))] };
      }
    },

    get_status: {
      description: 'Ask Oracle how the run\'s latest submission is going and return progress per business object: total, loaded, failed, remaining and percent. Call it again until finished is true.',
      input: { run_id: uuid },
      run: async a => { const p = await poll(a.run_id); return { ...(await progress(a.run_id)), oracle_status: p.oracle_status ?? null }; }
    },

    get_results: {
      description: 'After the load finishes: success and error counts per business object, and records with their Oracle messages (personal values in messages are hidden unless the tenant allows raw PII). Filter by object and status (failed or loaded).',
      input: { run_id: uuid, submission_id: uuid.optional(), object_name: z.string().optional(), status: z.enum(['failed', 'loaded']).optional(), limit: z.number().int().min(1).max(500).default(100), offset: z.number().int().min(0).default(0) },
      run: async a => {
        // An earlier load of the same run (D-105): its results as Oracle gave them then, read from what DataWiz collected.
        const latest = await tx(t => latestSubmission(t, a.run_id));
        const s = a.submission_id && a.submission_id !== latest.id
          ? await tx(async t => (await t.query('select * from dw.data_set_submission where id = $1 and run_id = $2', [a.submission_id, a.run_id])).rows[0])
          : await poll(a.run_id);
        if (!s) throw new Error('that load is not part of this run');
        if (!TERMINAL.has(s.status)) return { finished: false, status: s.status, message: 'the load is still running; check get_status' };
        if (!a.submission_id || a.submission_id === latest.id) await collect(s);
        const raw = await allowRawPii();
        return tx(async t => {
          const summary = (await t.query(`select b.object_name, b.total, b.loaded, b.failed,
              (select count(*)::int from dw.record_result r where r.submission_id = b.submission_id and r.object_name = b.object_name) detailed
            from dw.bo_status b where b.submission_id = $1 order by b.object_name`, [s.id])).rows
            .map(b => ({ object: b.object_name, total: +b.total, loaded: +b.loaded, failed: +b.failed, record_detail: b.detailed > 0 }));
          const rows = (await t.query(`select object_name, source_key, status, message_enc from dw.record_result where submission_id = $1
              and ($2::text is null or object_name = $2) and ($3::text is null or status = $3) order by status, object_name, source_key limit $4 offset $5`,
            [s.id, a.object_name ?? null, a.status ?? null, a.limit, a.offset])).rows;
          const records = [];
          for (const r of rows) {
            const msg = r.message_enc ? await t.dec(`record_result.message:${s.id}`, r.message_enc) : null;
            records.push({ object: r.object_name, key: r.source_key, status: r.status, message: msg == null ? null : raw ? msg : maskMessage(msg) });
          }
          return { finished: true, status: s.status, submission_id: s.id, transport: s.transport, objects: summary, records };
        });
      }
    }
  };

  /**
   * Self-paced learning items (D-104): each approved request is sent once. The item number is looked up first, so a
   * second attempt (after a crash, a timeout or in a fix round) never creates an item twice; an item already in Oracle
   * only gets its audience. Results are recorded per item as the load goes, like HDL record results.
   */
  async function sendItems(runId, prep, conn, client, rest) {
    const items = Array.isArray(rest.items) ? rest.items : [];
    if (!items.length) throw new Error('the approved file holds no learning items');
    let sub;
    try {
      sub = await tx(async t => {
        const id = (await t.query("insert into dw.data_set_submission (tenant_id, run_id, approval_id, transport, zip_sha256) values ($1,$2,$3,'rest',$4) returning id",
          [tenantId, runId, prep.ap.id, prep.zipRow.sha256])).rows[0].id;
        await t.query('insert into dw.bo_status (submission_id, tenant_id, object_name, total, phase) values ($1,$2,$3,$4,$5) on conflict do nothing', [id, tenantId, REST_OBJECT, items.length, 'loading']);
        await audit(t, 'oracle-hcm-mcp', 'oracle.submitting', id, { run_id: runId, zip_sha256: prep.zipRow.sha256, pod: conn.podUrl, environment: conn.environment, rest: rest.resource, items: items.length });
        return id;
      });
    } catch (err) {
      if (err.code !== '23505') throw err;
      return { already_submitted: true, message: 'another submission for this approval is in progress' };
    }
    const results = []; let stopAll = null;
    const audienceOf = async (it, created) => {
      if (!it.audience) return null;
      const sourceTypeId = it.audience.sourceTypeId ?? (await client.learning.personId(it.audience.person_number));
      if (!sourceTypeId) throw new OracleError(`person ${it.audience.person_number} is not in Oracle, so the audience was not added`);
      await client.learning.addAudience({ learningItemId: created.learningItemId, learningItemType: created.learningItemType ?? it.body.learningItemType, sourceType: it.audience.sourceType, sourceTypeId: Number(sourceTypeId) });
      return null;
    };
    for (const it of items) {
      if (stopAll) { results.push({ key: it.key, status: 'failed', message: stopAll }); continue; }
      let created = null;
      try {
        const there = await client.learning.find(it.key);
        created = there ?? await client.learning.create(it.body);
        try { await audienceOf(it, created).catch(e => { if (there && /already|exists|duplicate/i.test(e.message)) return null; throw e; }); } // a repeat load: the audience is there
        catch (e) { results.push({ key: it.key, status: 'failed', message: `${there ? 'Already in Oracle' : 'Created in Oracle'} as ${it.key}, but the audience was not added: ${e.message}` }); continue; }
        results.push({ key: it.key, status: 'loaded', message: null, learning_item_id: created.learningItemId ?? null, existed: !!there });
      } catch (err) {
        const msg = err.status === 404 ? `Oracle has no ${rest.resource} service on this pod (Redwood Learning catalog administration may not be enabled): ${err.message}` : err.message;
        results.push({ key: it.key, status: 'failed', message: msg });
        if ([401, 403, 404].includes(err.status)) stopAll = msg; // the same answer for every item: nothing more is sent
      }
    }
    const loaded = results.filter(x => x.status === 'loaded').length, failed = results.length - loaded;
    const status = !failed ? 'completed' : loaded ? 'completed_with_errors' : 'failed';
    await tx(async t => {
      for (const x of results)
        await t.query('insert into dw.record_result (tenant_id, submission_id, object_name, source_key, status, message_enc) values ($1,$2,$3,$4,$5,$6) on conflict do nothing',
          [tenantId, sub, REST_OBJECT, x.key, x.status, x.message == null ? null : await t.enc(`record_result.message:${sub}`, x.message)]);
      await t.query("update dw.bo_status set loaded = $2, failed = $3, imported = $4, phase = 'done', updated_at = now() where submission_id = $1", [sub, loaded, failed, results.length]);
      await t.query('update dw.data_set_submission set status = $2, request_id = $3, finished_at = now() where id = $1', [sub, status, `${REST_MARK}${sub}`]);
      await audit(t, 'oracle-hcm-mcp', 'oracle.results_collected', sub, { records: results.length });
      await audit(t, 'oracle-hcm-mcp', `oracle.${status}`, sub, { rest: rest.resource, loaded, failed, already_in_oracle: results.filter(x => x.existed).length, after_load: rest.after_load ?? [] });
    });
    return { submission_id: sub, transport: 'rest', request_id: `${REST_MARK}${sub}`, status, objects: [{ object: REST_OBJECT, records: items.length, loaded, failed }], after_load: rest.after_load ?? [] };
  }

  // Record-level results, once per submission: failed records from Oracle's messages (tied to the top-level
  // record of the line), loaded = every other record of an object whose counts add up.
  async function collect(s) {
    // Collected once per submission, and again after a counts refresh (the earlier collection may have had nothing to match).
    const collectedSince = `select 1 from dw.audit_log where action = 'oracle.results_collected' and target = $1
      and at > coalesce((select max(at) from dw.audit_log where action = 'oracle.counts_refreshed' and target = $1), '-infinity'::timestamptz)`;
    const done = await tx(async t => (await t.query(collectedSince, [s.id])).rowCount > 0);
    if (done) return;
    const zipRow = await tx(t => currentZipFor(t, s.run_id, s.zip_sha256));
    const { dats } = readZip(zipRow.storage_path, zipRow.sha256);
    const client = makeClient(await connection()), tp = transportOf(client, s.transport);
    const st = await tp.status(s.request_id);
    const names = dats.map(d => d.object), rows = [];
    for (const d of dats) {
      const o = st.objects.find(x => matchName(x, names) === d.object);
      if (!o) continue; // Oracle reported nothing for this object: counts only, records are not guessed
      const failed = new Map(), general = [];
      // Oracle names a record by its source system ID, or only by the file line (lines written with user keys, or a line
      // it could not identify): both lead back to the record the line belongs to.
      const lineRoot = new Map(d.lines.map(l => [l.line, d.rootOf.get(l.ssid) ?? l.ssid]));
      if (o.id) for (const m of await tp.messages(s.request_id, o.id)) {
        if (m.type && !/ERROR/i.test(m.type)) continue;
        const key = (m.source_system_id ? d.rootOf.get(m.source_system_id) ?? m.source_system_id : null) ?? (m.line != null ? lineRoot.get(Number(m.line)) ?? null : null);
        if (key) failed.set(key, [failed.get(key), m.text].filter(Boolean).join(' | ')); else if (m.text) general.push(m.text);
      }
      if (o.loaded + o.failed === d.roots.length && failed.size === o.failed) {
        for (const k of d.roots) rows.push({ object: d.object, key: k, status: failed.has(k) ? 'failed' : 'loaded', message: failed.get(k) ?? null });
      } else if (failed.size) {
        for (const [k, msg] of failed) rows.push({ object: d.object, key: k, status: 'failed', message: msg }); // what Oracle named; the rest stay counts only
      } else if (o.unprocessed && !o.loaded && /ERROR/i.test(String(st.oracle_status ?? st.state ?? ''))) {
        // Imported fine, but Oracle loaded nothing because the load stopped on errors elsewhere in the same file set.
        // When Oracle stopped this file itself (its header, say), its own messages are the reason: every one of them, not a sample.
        const own = [...new Set(general)];
        const msg = own.length ? own.join(' | ').slice(0, 4000) : "These records weren't processed because of errors in another file of the same load; they go in once those are fixed.";
        for (const k of d.roots) rows.push({ object: d.object, key: k, status: 'failed', message: msg });
      } else if (general.length && o.failed) {
        for (const k of d.roots) rows.push({ object: d.object, key: k, status: 'failed', message: general.join(' | ') }); // Oracle named the file, not the lines
      }
    }
    await tx(async t => {
      await t.query('select 1 from dw.data_set_submission where id = $1 for update', [s.id]); // one collector at a time
      if ((await t.query(collectedSince, [s.id])).rowCount) return;
      for (const r of rows)
        await t.query('insert into dw.record_result (tenant_id, submission_id, object_name, source_key, status, message_enc) values ($1,$2,$3,$4,$5,$6) on conflict do nothing',
          [tenantId, s.id, r.object, r.key, r.status, r.message == null ? null : await t.enc(`record_result.message:${s.id}`, r.message)]);
      await audit(t, 'oracle-hcm-mcp', 'oracle.results_collected', s.id, { records: rows.length });
    });
  }
}

export async function callOracleTool(tools, name, args) {
  const t = tools[name];
  if (!t) throw new Error(`unknown tool ${name}`);
  return t.run(z.object(t.input).parse(args ?? {}));
}
