// D-083: "Fetch from Oracle" on Template definition. oracle-hcm-mcp signs in and reads View Business Objects (read only);
// this module follows its progress and turns each object it has read into DataWiz templates as they arrive.
// One fetch per project at a time. The passcode Oracle sends passes straight through to oracle-hcm-mcp; it is never stored.
import { createConfiguration } from './configuration.js';

const jobs = new Map(); // tenant id -> { job_id, user, next, summary, status, timer }
const POLL_MS = 3000;

export function createOracleFetch({ store, dataRoot }) {
  const summaryOf = j => ({ job_id: j.job_id, started_by: j.user.display_name, ...j.status, saved: j.summary });

  async function pump(j, oracle) {
    if (j.busy) return; j.busy = true;
    try {
      const s = await oracle.call('bo_fetch_status', { job_id: j.job_id, since: j.next });
      if (s.results.length) {
        const r = await createConfiguration({ store, user: j.user, dataRoot }).fromOracle(s.results);
        j.summary.created.push(...r.created); j.summary.updated.push(...r.updated); j.summary.skipped.push(...r.skipped);
        j.summary.objects += s.results.length;
      }
      j.next = s.next;
      j.status = { state: s.state, message: s.message, total: s.total, done: s.done, current: s.current, finished: s.finished, errors: s.errors, started: s.started };
      if (s.finished) clearInterval(j.timer);
    } catch (err) {
      j.status = { ...j.status, state: 'failed', message: String(err.message || err).slice(0, 300), finished: true };
      clearInterval(j.timer);
    } finally { j.busy = false; }
  }

  return {
    async start(ctx, user, b) {
      const cur = jobs.get(user.tenant_id);
      if (cur && !cur.status.finished) throw Object.assign(new Error('a fetch from Oracle is already running for this project'), { status: 409 });
      const objects = (Array.isArray(b.objects) ? b.objects : String(b.objects ?? '').split(/[\n,]/)).map(s => String(s).trim()).filter(Boolean).slice(0, 2000);
      const r = await ctx.oracle.call('bo_fetch_start', { ...(b.profile_id ? { profile_id: String(b.profile_id) } : {}), objects, actor: `user:${user.id}` });
      const j = { job_id: r.job_id, user, next: 0, summary: { objects: 0, created: [], updated: [], skipped: [] },
        status: { state: 'signing_in', message: 'Signing in to Oracle', total: 0, done: 0, finished: false, errors: [] } };
      j.timer = setInterval(() => pump(j, ctx.oracle), POLL_MS); j.timer.unref?.();
      jobs.set(user.tenant_id, j);
      return summaryOf(j);
    },
    async status(ctx, user) {
      const j = jobs.get(user.tenant_id);
      if (!j) return { state: 'none' };
      if (!j.status.finished) await pump(j, ctx.oracle);
      return summaryOf(j);
    },
    async code(ctx, user, b) {
      const j = jobs.get(user.tenant_id);
      if (!j || j.status.finished) throw Object.assign(new Error('no fetch from Oracle is running'), { status: 409 });
      const code = String(b.code ?? '').replace(/\s+/g, '');
      if (!/^[A-Za-z0-9]{4,12}$/.test(code)) throw Object.assign(new Error('enter the passcode exactly as Oracle sent it'), { status: 400 });
      await ctx.oracle.call('bo_fetch_code', { job_id: j.job_id, code });
      j.status = { ...j.status, state: 'signing_in', message: 'Checking the passcode' };
      return summaryOf(j);
    },
    async cancel(ctx, user) {
      const j = jobs.get(user.tenant_id);
      if (!j || j.status.finished) return { state: 'none' };
      await ctx.oracle.call('bo_fetch_cancel', { job_id: j.job_id });
      return summaryOf(j);
    }
  };
}
