// The web API the DataWiz screens call. JSON over HTTP; every request carries a signed session (Authorization: Bearer).
// The tenant and the person come from the verified session only.
import { createServer } from 'node:http';
import { readFileSync, existsSync, mkdirSync, createWriteStream, createReadStream, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dataSheets } from '@datawiz/files-mcp/src/readers.js';
import { toCsv, unzip } from '@datawiz/hdl';
import { createGuided } from './guided.js';
import { createBip } from './bip.js';
import { createFlexfields } from './flexfields.js';
import { createConfiguration } from './configuration.js';
import { createConfigured } from './configured.js';
import { createRecon } from './recon.js';
import { createVersions } from './versions.js';
import { createOracleFetch } from './oraclefetch.js';
import { createHelpers } from './helpers.js';
import { exportConfig, importConfig, cloneToProject } from './portable.js';
import { dirname, join } from 'node:path';
import { createHash, randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { Sandbox, audit } from '@datawiz/core';
import { listTemplates, addTemplates, removeTemplate } from './templates.js';
import { AccessError, allow, verifyToken, loadUser, decideGate, endSession, revokeUser, listUsers, issueFor, addUser, createSession, listProjects, switchProject, createProject, projectInfo } from './access.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_BODY = 1 << 20;
// Uploaded legacy files: the formats the file reader understands, up to 200 MB each, into a folder of the project's data root.
const UPLOAD_MAX = 200 * 1024 * 1024;
const FOLDER_RX = /^[A-Za-z0-9][A-Za-z0-9 _-]{0,59}$/;
const FILE_RX = /^[^\\/:*?"<>|\x00-\x1f]{1,120}$/;
// The web app (apps/web): static files only. Strict policy: own scripts and styles, no inline code, no other hosts.
const WEB = fileURLToPath(new URL('../../../apps/web/', import.meta.url));
const STATIC = { '/': ['index.html', 'text/html'], '/app.js': ['app.js', 'text/javascript'], '/app.css': ['app.css', 'text/css'], '/cfg.js': ['cfg.js', 'text/javascript'],
  '/refs.js': ['refs.js', 'text/javascript'], '/theme.css': ['theme.css', 'text/css'], '/live.js': ['live.js', 'text/javascript'] };
const CSP = "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

async function body(req, max = MAX_BODY) {
  let n = 0; const parts = [];
  for await (const c of req) { n += c.length; if (n > max) throw new AccessError('request too large', 413); parts.push(c); }
  if (!n) return {};
  let v; try { v = JSON.parse(Buffer.concat(parts).toString('utf8')); } catch { throw new AccessError('body must be JSON', 400); }
  if (!v || typeof v !== 'object' || Array.isArray(v)) throw new AccessError('body must be a JSON object', 400);
  return v;
}

/**
 * deps: { store (TenantStore, app role), sessionKey, contextFor(user) → Promise<{ pipeline, copilot, oracle, storeTools }> }
 */
// localSignIn: { tenant_id, user_id } lets the person running DataWiz on their own computer sign in with one click
// (DATAWIZ_LOCAL_SIGNIN in .env.local; off when unset). Only for requests from this machine to its loopback address.
const LOOPBACK = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);
export function createApi({ store, sessionKey, contextFor, log = () => {}, localSignIn = null, localSignInHours = 12, dataRoot = undefined }) {
  const C = user => createConfiguration({ store, user, dataRoot });
  const FX = user => createFlexfields({ store, user, dataRoot });
  const OF = createOracleFetch({ store, dataRoot });
  const M = user => createConfigured({ store, user, dataRoot });
  // Every version of a migration's files and reports (D-102).
  const V = user => createVersions({ store, user, dataRoot });
  const REPORT_LABEL = { validation: 'Validation report', transformations: 'Transformations report', reconciliation: 'Reconciliation report', errors: 'Error report for the client' };
  // Saves the configured reports as they are at this moment (a new version only when their content changed). Never throws.
  // At each HDL generation and each finished load (D-105): the transformed output of every part, the reports and the audit
  // log are saved as versions (only when they changed), so each stage can be downloaded later as it was.
  const snapshotStage = async (user, runId, ctx, hdl = null) => {
    await snapshotReports(user, runId, ctx, hdl ? ['validation', 'transformations', 'errors'] : ['errors', 'reconciliation']);
    // After a load: that load's own error report, kept as it was (Oracle's refusals in this load).
    if (!hdl) { try { const l = (await M(user).loads(runId)).at(-1); if (l) { const r = await M(user).report(runId, 'errors', ctx, { load: l.id }); await V(user).saveReport(runId, `report:errors:load:${l.id}`, `Errors from load ${l.load}`, { buffer: r.buf, name: r.name }); } } catch { /* nothing to keep */ } }
    for (const c of hdl?.components ?? []) {
      try { const r = await M(user).outputCsv(runId, new URLSearchParams({ component: c.id })); await V(user).saveReport(runId, `output:${String(c.id).slice(0, 36)}`, `Transformed file: ${c.name}`, { buffer: Buffer.from(r.text, 'utf8'), name: r.name }); } catch { /* not transformed: nothing to keep */ }
    }
    await V(user).snapshotAudit(runId);
  };
  const snapshotReports = async (user, runId, ctx, kinds) => { for (const k of kinds) { try { const r = await M(user).report(runId, k, ctx); await V(user).saveReport(runId, `report:${k}`, REPORT_LABEL[k] ?? k, { buffer: r.buf, name: r.name }); } catch { /* a report that cannot be made now is skipped */ } } };
  const qid = q => q.get('id');
  const HP = user => createHelpers({ store, user, dataRoot });
  const routes = [
    ['POST', /^\/api\/help\/rule$/, 'work', async ({ user, b }) => HP(user).rule(b.kind, b)],
    ['POST', /^\/api\/help\/errors$/, 'work', async ({ user, b }) => HP(user).errors(b)],
    ['POST', /^\/api\/help\/summary$/, 'work', async ({ user, b }) => HP(user).summary(b)],
    ['POST', /^\/api\/help\/recon$/, 'work', async ({ user, b }) => HP(user).recon(b)],
    // Configuration management (D-081). Roles are checked again inside each function (approvals need an approver).
    ['GET', /^\/api\/config\/overview$/, 'read', async ({ user }) => C(user).overview()],
    ['GET', /^\/api\/config\/templates$/, 'read', async ({ user }) => C(user).listTemplates()],
    ['GET', /^\/api\/config\/template$/, 'read', async ({ user, q }) => C(user).getTemplate(qid(q))],
    ['POST', /^\/api\/config\/template$/, 'work', async ({ user, b }) => C(user).saveTemplate(b)],
    ['POST', /^\/api\/config\/template\/copy$/, 'work', async ({ user, b }) => C(user).copyTemplate(b)],
    ['DELETE', /^\/api\/config\/template$/, 'approve', async ({ user, q }) => C(user).deleteTemplate(qid(q))],
    ['POST', /^\/api\/config\/templates\/import$/, 'work', async ({ user, b }) => C(user).importTemplates(b)],
    ['POST', /^\/api\/config\/templates\/from-catalog$/, 'work', async ({ user, b }) => C(user).fromCatalog(b)],
    // D-085: the built-in template library (public sources; no Oracle sign-in).
    ['GET', /^\/api\/config\/library$/, 'read', async ({ user, q }) => (q.get('object') ? C(user).libraryFields(q.get('object')) : C(user).library())],
    ['POST', /^\/api\/config\/library$/, 'work', async ({ user, b }) => C(user).fromLibrary(b)],
    ['POST', /^\/api\/config\/learning-templates$/, 'work', async ({ user }) => C(user).learningTemplates()],
    // D-083: read Oracle's own definitions from View Business Objects (read only). Admins start it: it signs in with a saved connection.
    ['GET', /^\/api\/config\/guide$/, 'read', async ({ user, q }) => C(user).guide({ template_id: q.get('id'), library: q.get('library') })],
    ['GET', /^\/api\/config\/oracle-fetch$/, 'read', async ({ ctx, user }) => OF.status(ctx, user)],
    ['POST', /^\/api\/config\/oracle-fetch$/, 'admin', async ({ ctx, user, b }) => OF.start(ctx, user, b)],
    ['POST', /^\/api\/config\/oracle-fetch\/code$/, 'admin', async ({ ctx, user, b }) => OF.code(ctx, user, b)],
    ['POST', /^\/api\/config\/oracle-fetch\/cancel$/, 'admin', async ({ ctx, user }) => OF.cancel(ctx, user)],
    ['GET', /^\/api\/config\/xrefs$/, 'read', async ({ user, q }) => C(user).listXrefs({ xlookup: q.get('xlookup') })],
    ['POST', /^\/api\/config\/xref$/, 'work', async ({ user, b }) => C(user).saveXref(b.kind === 'action' ? 'action' : 'generic', b)],
    ['POST', /^\/api\/config\/xrefs\/approve$/, 'approve', async ({ user, b }) => C(user).approveXrefs(b.kind === 'action' ? 'action' : 'generic', b)],
    ['POST', /^\/api\/config\/xrefs\/withdraw$/, 'approve', async ({ user, b }) => C(user).withdrawXrefs(b.kind === 'action' ? 'action' : 'generic', b)],
    ['DELETE', /^\/api\/config\/xref$/, 'work', async ({ user, q }) => C(user).deleteXref(q.get('kind') === 'action' ? 'action' : 'generic', qid(q))],
    ['POST', /^\/api\/config\/xrefs\/import$/, 'work', async ({ user, b }) => C(user).importXrefs(b.kind === 'action' ? 'action' : 'generic', b)],
    // Flexfields and value sets of the client's own Oracle instance (D-111): read only from Oracle, drafts until approved.
    ['GET', /^\/api\/config\/flexfields$/, 'read', async ({ user, q }) => FX(user).list(Object.fromEntries(q))],
    ['POST', /^\/api\/config\/flexfields\/fetch$/, 'work', async ({ user, b, ctx }) => FX(user).fetch(b, ctx)],
    ['POST', /^\/api\/config\/flexfields\/import$/, 'work', async ({ user, b }) => FX(user).importFile(b)],
    ['POST', /^\/api\/config\/flexfields\/approve$/, 'approve', async ({ user, b }) => FX(user).approve(b)],
    ['POST', /^\/api\/config\/flexfields\/apply$/, 'work', async ({ user, b }) => FX(user).apply(b)],
    ['POST', /^\/api\/config\/flexfields\/delete$/, 'work', async ({ user, b }) => FX(user).remove(b)],
    // Supported operations (D-114): from Oracle's guide, or confirmed by the project; a DELETE template only where supported.
    ['GET', /^\/api\/config\/operations$/, 'read', async ({ user, q }) => C(user).listOperations(Object.fromEntries(q))],
    ['POST', /^\/api\/config\/operation$/, 'work', async ({ user, b }) => C(user).saveOperation(b)],
    ['POST', /^\/api\/config\/operation\/approve$/, 'approve', async ({ user, b }) => C(user).approveOperation(b)],
    ['POST', /^\/api\/config\/template\/delete-version$/, 'work', async ({ user, b }) => C(user).deleteTemplateOf(b)],
    ['GET', /^\/api\/config\/value-sets$/, 'read', async ({ user }) => FX(user).sets()],
    ['POST', /^\/api\/config\/value-sets\/fetch$/, 'work', async ({ user, b, ctx }) => FX(user).fetchSets(b, ctx, M(user).lookup(ctx))],
    ['GET', /^\/api\/config\/oracle-values$/, 'read', async ({ user, q }) => C(user).listOracleValues(Object.fromEntries(q))],
    ['POST', /^\/api\/config\/oracle-values\/import$/, 'work', async ({ user, b }) => C(user).importOracleValues(b)],
    ['POST', /^\/api\/config\/oracle-values\/approve$/, 'approve', async ({ user, b }) => C(user).approveOracleValues(b)],
    ['POST', /^\/api\/config\/oracle-values\/delete$/, 'work', async ({ user, b }) => C(user).deleteOracleValues(b)],
    ['GET', /^\/api\/config\/header-maps$/, 'read', async ({ user, q }) => C(user).headerMaps(q.get('template_id'))],
    ['POST', /^\/api\/config\/header-maps\/match$/, 'work', async ({ user, b }) => C(user).matchColumns(b)],
    ['POST', /^\/api\/config\/header-maps$/, 'work', async ({ user, b }) => C(user).saveHeaderMap(b)],
    ['POST', /^\/api\/config\/header-maps\/approve$/, 'approve', async ({ user, b }) => C(user).approveHeaderMap(b.id)],
    ['DELETE', /^\/api\/config\/header-maps$/, 'work', async ({ user, q }) => C(user).deleteHeaderMap(qid(q))],
    ['GET', /^\/api\/config\/csv-template$/, 'read', async ({ user, q }) => C(user).csvFor({ template_id: q.get('template_id'), names: q.get('names') })],
    ['GET', /^\/api\/config\/rules$/, 'read', async ({ user, q }) => C(user).listRules(q.get('kind') === 'transform' ? 'transform' : 'validation', { template_id: q.get('template_id') || null })],
    ['POST', /^\/api\/config\/rules$/, 'work', async ({ user, b }) => C(user).saveRule(b.kind === 'transform' ? 'transform' : 'validation', b)],
    ['POST', /^\/api\/config\/rules\/active$/, 'work', async ({ user, b }) => C(user).setRuleActive(b.kind === 'transform' ? 'transform' : 'validation', b.id, b.active === true)],
    ['POST', /^\/api\/config\/rules\/interpret$/, 'work', async ({ user, b }) => C(user).interpret(b.kind === 'transform' ? 'transform' : 'validation', b)],
    ['POST', /^\/api\/config\/rules\/test$/, 'work', async ({ user, b }) => C(user).testRule(b.kind === 'transform' ? 'transform' : 'validation', b)],
    // Versions, reusable configuration, reconciliation against Oracle's results (D-082).
    ['GET', /^\/api\/config\/versions$/, 'read', async ({ user, q }) => C(user).listVersions(q.get('kind'), qid(q))],
    ['POST', /^\/api\/config\/versions\/restore$/, 'work', async ({ user, b }) => C(user).restoreVersion(b)],
    ['POST', /^\/api\/config\/export$/, 'work', async ({ user, b }) => exportConfig(store, user, dataRoot, b)],
    ['POST', /^\/api\/config\/import$/, 'work', async ({ user, b }) => importConfig(store, user, dataRoot, b.configuration, { mode: b.mode })],
    ['POST', /^\/api\/config\/clone$/, 'work', async ({ user, b }) => cloneToProject(store, user, dataRoot, b)],
    ['GET', /^\/api\/reconciliations$/, 'work', async ({ user }) => createRecon({ store, user, dataRoot }).history()],
    ['POST', /^\/api\/reconciliations$/, 'work', async ({ user, b }) => createRecon({ store, user, dataRoot }).reconcile(b)],
    ['GET', /^\/api\/reconciliations\/([^/]+)$/, 'work', async ({ user, id, q }) => createRecon({ store, user, dataRoot }).get(id, q)],
    ['DELETE', /^\/api\/config\/rules$/, 'work', async ({ user, q }) => C(user).deleteRule(q.get('kind') === 'transform' ? 'transform' : 'validation', qid(q))],
    // Configured migrations: one source file through its template and the approved configuration.
    ['GET', /^\/api\/configured$/, 'read', async ({ user }) => M(user).list()],
    ['POST', /^\/api\/configured$/, 'work', async ({ user, b }) => M(user).start(b)],
    ['GET', /^\/api\/configured\/([^/]+)$/, 'read', async ({ user, ctx, id }) => M(user).view(id, ctx)],
    ['GET', /^\/api\/configured\/([^/]+)\/suggest$/, 'work', async ({ user, id, q }) => M(user).suggest(id, q.get('component'))],
    ['POST', /^\/api\/configured\/([^/]+)\/source$/, 'work', async ({ user, id, b }) => M(user).setSource(id, b)],
    ['POST', /^\/api\/configured\/([^/]+)\/all$/, 'work', async ({ user, id, b }) => M(user).allParts(id, b)],
    ['POST', /^\/api\/configured\/([^/]+)\/records\/edit$/, 'work', async ({ user, id, b }) => M(user).editRecord(id, b)],
    ['POST', /^\/api\/configured\/([^/]+)\/component\/remove$/, 'work', async ({ user, id, b }) => M(user).removeComponent(id, b)],
    ['GET', /^\/api\/configured\/([^/]+)\/preview$/, 'work', async ({ user, id, q }) => M(user).preview(id, q)],
    ['PUT', /^\/api\/configured\/([^/]+)\/mapping$/, 'work', async ({ user, id, b }) => M(user).setMapping(id, b)],
    ['POST', /^\/api\/configured\/([^/]+)\/mapping\/approve$/, 'approve', async ({ user, id, b }) => M(user).approveMapping(id, b)],
    ['POST', /^\/api\/configured\/([^/]+)\/prevalidate$/, 'work', async ({ user, id, b }) => M(user).prevalidate(id, b)],
    ['POST', /^\/api\/configured\/([^/]+)\/transform$/, 'work', async ({ user, id, b }) => M(user).applyTransformations(id, b)],
    ['POST', /^\/api\/configured\/([^/]+)\/hdl$/, 'work', async ({ user, ctx, id, b }) => { const r = await M(user).generateHdl(id, b, ctx); await snapshotStage(user, id, ctx, r); return r; }],
    // Every version of the migration's HDL zips, .dat files and reports.
    ['GET', /^\/api\/runs\/([^/]+)\/versions$/, 'work', async ({ user, id }) => V(user).list(id)],
    // Check against Oracle (read only), quick fixes, and fixing what Oracle refused in the same migration (D-096).
    ['POST', /^\/api\/configured\/([^/]+)\/oracle-check$/, 'work', async ({ user, ctx, id }) => M(user).oracleCheck(id, ctx)],
    ['POST', /^\/api\/configured\/([^/]+)\/fixes$/, 'work', async ({ user, id, b }) => M(user).applyFixes(id, b)],
    ['GET', /^\/api\/configured\/([^/]+)\/load-fixes$/, 'work', async ({ user, ctx, id }) => M(user).loadFixes(id, ctx)],
    // Proof from Oracle (D-107): read the loaded records back (read only) and keep it; GET gives the last one kept.
    ['POST', /^\/api\/configured\/([^/]+)\/proof$/, 'work', async ({ user, ctx, id }) => M(user).proof(id, ctx)],
    ['GET', /^\/api\/configured\/([^/]+)\/proof$/, 'work', async ({ user, id }) => (await M(user).proofOf(id)) ?? { rows: [], summary: null }],
    ['GET', /^\/api\/configured\/([^/]+)\/dashboard$/, 'work', async ({ user, ctx, id }) => M(user).dashboard(id, ctx)],
    ['POST', /^\/api\/configured\/([^/]+)\/reopen$/, 'work', async ({ user, ctx, id }) => M(user).reopenForFixes(id, ctx)],
    ['POST', /^\/api\/configured\/([^/]+)\/learning-load2$/, 'work', async ({ user, id }) => M(user).startLearningLoad2(id)],
    ['POST', /^\/api\/configured\/([^/]+)\/create-first$/, 'work', async ({ user, id, b }) => M(user).createFirst(id, b)],
    // Prerequisites in the same migration (D-105): stage a missing value, write its HDL file (same submit gate), then go on.
    ['POST', /^\/api\/configured\/([^/]+)\/prereq\/form$/, 'work', async ({ user, ctx, id, b }) => M(user).prereqForm(id, b, ctx)],
    ['POST', /^\/api\/configured\/([^/]+)\/prereq$/, 'work', async ({ user, ctx, id, b }) => M(user).stagePrereq(id, b, ctx)],
    ['POST', /^\/api\/configured\/([^/]+)\/prereq\/remove$/, 'work', async ({ user, id, b }) => M(user).unstagePrereq(id, b)],
    ['POST', /^\/api\/configured\/([^/]+)\/prereq\/hdl$/, 'work', async ({ user, ctx, id }) => { const r = await M(user).prereqHdl(id); await V(user).snapshotAudit(id); return r; }],
    ['POST', /^\/api\/configured\/([^/]+)\/prereq\/resume$/, 'work', async ({ user, ctx, id }) => { const r = await M(user).resumeAfterPrereq(id, ctx); if (r.generated) await snapshotStage(user, id, ctx, r.hdl); else await V(user).snapshotAudit(id); return r; }],
    ['POST', /^\/api\/configured\/([^/]+)\/cancel-round$/, 'work', async ({ user, id }) => M(user).cancelRound(id)],
    ['GET', /^\/api\/configured\/([^/]+)\/fix-log$/, 'read', async ({ user, id }) => M(user).fixLog(id)],
    ['GET', /^\/api\/configured\/([^/]+)\/hdl-view$/, 'read', async ({ user, id, q }) => M(user).hdlView(id, q)],
    ['GET', /^\/api\/configured\/([^/]+)\/details$/, 'work', async ({ user, id, q }) => M(user).details(id, q)],
    // Field-level reconciliation (D-112): read only from Oracle, each run kept as a version.
    ['POST', /^\/api\/configured\/([^/]+)\/field-recon$/, 'work', async ({ user, ctx, id, b }) => M(user).recon.start(id, ctx, { wait: b.wait === true })],
    ['GET', /^\/api\/configured\/([^/]+)\/field-recon$/, 'work', async ({ user, id, q }) => M(user).recon.view(id, q)],
    ['GET', /^\/api\/configured\/([^/]+)\/assignments$/, 'read', async ({ user, id }) => M(user).assignments(id)],
    ['GET', /^\/api\/config\/equivalences$/, 'read', async ({ user }) => M(user).recon.listEquivalences()],
    ['POST', /^\/api\/config\/equivalence$/, 'approve', async ({ user, b }) => M(user).recon.saveEquivalence(b)],
    ['GET', /^\/api\/configured\/([^/]+)\/reconciliation$/, 'work', async ({ user, ctx, id }) => M(user).reconciliation(id, ctx)],
    ['GET', /^\/api\/me$/, 'read', async ({ user }) => ({ id: user.id, name: user.display_name, role: user.role, project: await projectInfo(store, user.tenant_id) })],
    // Projects: each its own Oracle instance, files and runs. Switching gives a session in the other project, for the same person.
    ['GET', /^\/api\/projects$/, 'read', async ({ user }) => listProjects(store, user)],
    ['POST', /^\/api\/projects$/, 'admin', async ({ user, b }) => createProject(store, user, { name: b.name }, sessionKey)],
    ['POST', /^\/api\/projects\/switch$/, 'read', async ({ user, b }) => switchProject(store, user, String(b.project_id ?? ''), sessionKey)],
    ['POST', /^\/api\/session\/end$/, 'read', async ({ user }) => endSession(store, user)],
    // Administration (admins only). The Oracle password passes through to oracle-hcm-mcp, which encrypts and stores it; it is never returned or logged.
    ['GET', /^\/api\/settings\/oracle$/, 'admin', async ({ ctx }) => ctx.oracle.call('connection_info', {})],
    ['PUT', /^\/api\/settings\/oracle$/, 'admin', async ({ ctx, user, b }) => ctx.oracle.call('save_connection', { pod_url: String(b.pod_url ?? '').trim(), environment: b.environment,
      username: String(b.username ?? ''), ...(b.password ? { secret: String(b.password) } : {}), actor: `user:${user.id}` })],
    ['POST', /^\/api\/settings\/oracle\/test$/, 'admin', async ({ ctx }) => ctx.oracle.call('test_connection', {})],
    // Saved Oracle connections (D-082): everyone sees them without secrets; only admins add, change, test, activate or remove.
    ['GET', /^\/api\/connections$/, 'read', async ({ ctx }) => ctx.oracle.call('list_connections', {})],
    ['POST', /^\/api\/connections$/, 'admin', async ({ ctx, user, b }) => ctx.oracle.call('save_connection_profile', { ...(b.id ? { id: String(b.id) } : {}), name: String(b.name ?? ''),
      environment_name: String(b.environment_name ?? ''), environment: b.environment, pod_url: String(b.pod_url ?? '').trim(), connection_type: b.connection_type || 'rest_soap',
      username: String(b.username ?? ''), ...(b.password ? { secret: String(b.password) } : {}), actor: `user:${user.id}` })],
    ['POST', /^\/api\/connections\/test$/, 'admin', async ({ ctx, user, b }) => ctx.oracle.call('test_connection_profile', { id: String(b.id ?? ''), actor: `user:${user.id}` })],
    ['POST', /^\/api\/connections\/activate$/, 'admin', async ({ ctx, user, b }) => ctx.oracle.call('activate_connection_profile', { id: String(b.id ?? ''), actor: `user:${user.id}` })],
    ['POST', /^\/api\/connections\/adopt$/, 'admin', async ({ ctx, user, b }) => ctx.oracle.call('adopt_current_connection', { name: String(b.name ?? ''), environment_name: String(b.environment_name ?? ''), actor: `user:${user.id}` })],
    ['POST', /^\/api\/connections\/remove$/, 'admin', async ({ ctx, user, b }) => ctx.oracle.call('remove_connection_profile', { id: String(b.id ?? ''), actor: `user:${user.id}` })],
    ['GET', /^\/api\/settings\/hdl$/, 'admin', async ({ user }) => { const st = await store.getSettings(user.tenant_id); return { source_system_owner: st.source_system_owner, require_four_eyes: st.require_four_eyes }; }],
    ['PUT', /^\/api\/settings\/hdl$/, 'admin', async ({ user, b }) => {
      const owner = String(b.source_system_owner ?? '').trim().toUpperCase();
      if (!/^[A-Z0-9_]{1,30}$/.test(owner)) throw new AccessError('the source system owner is a lookup code: capitals, digits and _ only, up to 30', 400);
      return store.withTenant(user.tenant_id, async tx => {
        await tx.query('update dw.tenant_settings set source_system_owner = $1, updated_by = $2, updated_at = now()', [owner, `user:${user.id}`]);
        await audit(tx, `user:${user.id}`, 'settings.source_system_owner', user.tenant_id, { source_system_owner: owner });
        return { source_system_owner: owner };
      });
    }],
    // Business objects from Oracle HDL templates: everyone sees which objects the project can load; admins add and remove them.
    ['GET', /^\/api\/guide\/fields$/, 'read', async ({ user, q }) => createGuided({ store, user }).fields(String(q.get('object') ?? '').slice(0, 80), q.get('operation') === 'update' ? 'update' : 'create')],
    ['GET', /^\/api\/settings\/objects$/, 'read', async ({ user }) => listTemplates(store, user)],
    ['POST', /^\/api\/settings\/objects$/, 'admin', async ({ user, b }) => addTemplates(store, user, b)],
    ['DELETE', /^\/api\/settings\/objects$/, 'admin', async ({ user, q }) => removeTemplate(store, user, String(q.get('name') ?? ''))],
    ['GET', /^\/api\/users$/, 'admin', async ({ user }) => listUsers(store, user)],
    ['POST', /^\/api\/users$/, 'admin', async ({ user, b }) => {
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(b.email ?? '')) || !String(b.display_name ?? '').trim()) throw new AccessError('a name and a valid email are needed', 400);
      try { return await addUser(store, user.tenant_id, { email: String(b.email), display_name: String(b.display_name).trim().slice(0, 120), role: b.role }); }
      catch (err) { if (err.code === '23505') throw new AccessError('someone with that email already exists', 409); if (/role must be/.test(err.message)) throw new AccessError(err.message, 400); throw err; }
    }],
    ['POST', /^\/api\/users\/([^/]+)\/token$/, 'admin', async ({ user, id }) => issueFor(store, user, id, sessionKey)],
    ['POST', /^\/api\/users\/([^/]+)\/revoke$/, 'admin', async ({ user, id, b }) => revokeUser(store, user, id, { disable: b.disable === true })],
    ['GET', /^\/api\/runs$/, 'read', async ({ ctx, q }) => { const s = (q.get('q') || '').trim().slice(0, 80); return ctx.storeTools.call('list_runs', s ? { limit: 100, q: s } : { limit: 50 }); }],
    ['POST', /^\/api\/runs$/, 'work', async ({ ctx, user, b }) => {
      // Guided migrations name the business object and whether records are created or updated (and the run they replace).
      const g = b.object_name ? { object_name: String(b.object_name), operation: b.operation, previous_run_id: b.previous_run_id } : {};
      if (g.object_name) {
        const list = await createGuided({ store, user }).objects();
        const o = list.find(x => x.name === g.object_name);
        if (!o?.selectable) throw new AccessError(`${o?.label ?? g.object_name} cannot be loaded with DataWiz yet`, 409);
        if (!o.operations.includes(g.operation)) throw new AccessError(`${o.label} records can be ${o.operations.map(x => (x === 'create' ? 'created' : 'updated')).join(' or ')} with DataWiz`, 409);
      }
      if (!b.defer) return ctx.pipeline.start({ name: b.name, source_folder: b.source_folder, ...g });
      const r = await ctx.pipeline.create({ name: b.name, source_folder: b.source_folder, ...g });
      ctx.pipeline.note(r.run_id, `${user.display_name} started the migration from folder ${String(b.source_folder ?? '').slice(0, 60)}`);
      return r;
    }],
    // Guided migrations (D-077).
    ['GET', /^\/api\/guide\/objects$/, 'read', async ({ user }) => createGuided({ store, user }).objects()],
    ['GET', /^\/api\/runs\/([^/]+)\/columns$/, 'read', async ({ ctx, id }) => ctx.pipeline.columns(id)],
    ['POST', /^\/api\/runs\/([^/]+)\/columns\/confirm$/, 'work', async ({ ctx, user, id, b }) => {
      const acknowledged = Array.isArray(b.acknowledged) ? b.acknowledged.map(String).slice(0, 200) : [];
      const r = await ctx.pipeline.confirmColumns(id, `user:${user.id}`, { acknowledged, can_approve: ['approver', 'admin'].includes(user.role) });
      ctx.pipeline.note(id, `${user.display_name} confirmed the column mapping`);
      // The person chose this one business object; an approver confirming its columns also approves that scope (the
      // server's gate rules apply: role, stage, four-eyes). Otherwise the scope waits for an approver as usual.
      let scope = null;
      if (r.can_approve) scope = await ctx.pipeline.withLease(id, () => decideGate(store, user, { run_id: id, gate: 'scope', decision: 'approved', comment: 'Business object chosen and its columns confirmed' })).catch(e => ({ error: e.message }));
      return { confirmed: r, scope, steps: await ctx.pipeline.step(id) };
    }],
    ['GET', /^\/api\/runs\/([^/]+)\/validation$/, 'work', async ({ ctx, user, id }) => { const f = await createGuided({ store, user }).findings(ctx, id); return { summary: f.summary, files: f.files.map(x => ({ ...x, error_records: x.error_records.length })), round: f.round }; }],
    ['POST', /^\/api\/runs\/([^/]+)\/valid-only$/, 'work', async ({ ctx, user, id, b }) => {
      const r = await createGuided({ store, user }).validOnly(ctx, id, { confirm: b.confirm === true, expected_round: b.expected_round });
      if (r.applied) ctx.pipeline.note(id, `${user.display_name} chose to load only the ${r.included} valid records (${r.excluded} left out)`);
      return r;
    }],
    ['POST', /^\/api\/runs\/([^/]+)\/pause$/, 'work', async ({ ctx, user, id, b }) => {
      const r = b.resume === true ? await ctx.pipeline.pause(id, null, true) : await createGuided({ store, user }).reprepare(ctx, id, b.note ? String(b.note).slice(0, 500) : '');
      ctx.pipeline.note(id, `${user.display_name} ${b.resume === true ? 'resumed the migration' : 'paused the migration to reprepare the file'}`);
      return r;
    }],
    ['GET', /^\/api\/runs\/([^/]+)\/hdl\/lines$/, 'work', async ({ ctx, user, id, q }) => {
      // A page of the HDL lines (large files are shown a page at a time), exactly as in the zip under review.
      const sha = await store.withTenant(user.tenant_id, async tx => (await tx.query("select sha256 from dw.hdl_file where run_id = $1 and object_name = '(zip)' and superseded_at is null order by created_at desc limit 1", [id])).rows[0]?.sha256);
      if (!sha) throw new AccessError('no HDL file has been built for this migration yet', 404);
      return ctx.files.call('preview_hdl', { run_id: id, sha256: sha, offset: Math.max(0, Number(q.get('offset')) || 0), max_lines: Math.min(200, Math.max(1, Number(q.get('n')) || 100)), ...(q.get('file') ? { file: String(q.get('file')).slice(0, 120) } : {}) });
    }],
    // BIP reconciliation (D-080): settings, saved queries, and per migration the query DataWiz writes, the table check and runs.
    ['GET', /^\/api\/settings\/bip$/, 'read', async ({ user }) => createBip({ store, user }).settings()],
    ['PUT', /^\/api\/settings\/bip$/, 'admin', async ({ user, b }) => createBip({ store, user }).saveSettings(b)],
    ['GET', /^\/api\/settings\/bip-queries$/, 'read', async ({ user }) => createBip({ store, user }).queries(null)],
    ['POST', /^\/api\/settings\/bip-queries$/, 'approve', async ({ user, b }) => createBip({ store, user }).saveQuery(b)],
    ['DELETE', /^\/api\/settings\/bip-queries$/, 'approve', async ({ user, q }) => createBip({ store, user }).deleteQuery(String(q.get('id') ?? ''))],
    ['GET', /^\/api\/runs\/([^/]+)\/bip$/, 'read', async ({ ctx, user, id }) => createBip({ store, user }).view(ctx, id)],
    ['POST', /^\/api\/runs\/([^/]+)\/bip\/check$/, 'work', async ({ ctx, user, id }) => createBip({ store, user }).checkTables(ctx, id)],
    ['POST', /^\/api\/runs\/([^/]+)\/bip\/run$/, 'work', async ({ ctx, user, id, b }) => createBip({ store, user }).run(ctx, id, b)],
    ['GET', /^\/api\/runs\/([^/]+)\/reconciliation$/, 'read', async ({ ctx, user, id }) => createGuided({ store, user }).reconciliation(ctx, id)],
    // Live feed of the run's steps; waits up to 25 seconds for something new (long poll).
    ['GET', /^\/api\/runs\/([^/]+)\/live$/, 'read', async ({ ctx, id, q }) => ctx.live.since(id, Math.max(0, Number(q.get('since')) || 0), q.get('wait') ? 25000 : 0)],
    ['GET', /^\/api\/runs\/([^/]+)$/, 'read', async ({ ctx, id }) => ctx.storeTools.call('get_run_state', { run_id: id })],
    ['GET', /^\/api\/runs\/([^/]+)\/view$/, 'read', async ({ ctx, id }) => ctx.pipeline.view(id)],
    ['GET', /^\/api\/runs\/([^/]+)\/activity$/, 'read', async ({ ctx, id }) => ctx.pipeline.activity(id)],
    ['GET', /^\/api\/runs\/([^/]+)\/rows$/, 'work', async ({ ctx, id, q }) => {
      const path = q.get('path') ?? '';
      if (!(await ctx.pipeline.runPath(id, path))) throw Object.assign(new Error('not found: that file is not part of this run'), { status: 404 });
      const records = String(q.get('records') ?? '').split(',').map(Number).filter(n => Number.isInteger(n) && n > 0).slice(0, 100);
      return ctx.files.call('sample_rows', { path, offset: Math.max(0, Number(q.get('offset') ?? 0) || 0), n: Math.min(100, Math.max(1, Number(q.get('n') ?? 25) || 25)), ...(records.length ? { records } : {}) });
    }],
    // Where legacy files go on this machine, and the folders there (files under work/ are DataWiz's own copies).
    ['GET', /^\/api\/workspace$/, 'work', async ({ ctx, user }) => {
      const files = await ctx.files.call('list_folder', {});
      const folders = {};
      for (const f of files) {
        const top = f.path.includes('/') ? f.path.split('/')[0] : '.';
        if (top === 'work' || top === '.') continue;
        const fo = (folders[top] ||= { folder: top, files: 0, supported: 0, items: [] });
        fo.files++;
        if (f.supported) fo.supported++;
        if (fo.items.length < 200) fo.items.push({ name: f.path.slice(top.length + 1), size_bytes: f.size_bytes, supported: f.supported });
      }
      return { path: new Sandbox(user.tenant_id, dataRoot).root, folders: Object.values(folders) };
    }],
    ['GET', /^\/api\/catalog$/, 'read', async ({ ctx, q }) => ctx.files.call('hdl_catalog', q.get('object') ? { object: q.get('object') } : {})],
    ['POST', /^\/api\/runs\/([^/]+)\/continue$/, 'work', async ({ user, ctx, id }) => {
      const before = await store.withTenant(user.tenant_id, async tx => (await tx.query('select mode, current_stage from dw.migration_run where id = $1', [id])).rows[0]).catch(() => null);
      const r = await ctx.pipeline.step(id);
      // A configured migration whose load finished in this step: keep its error report, reconciliation and audit log as they are now.
      if (r?.done && before?.mode === 'configured' && before.current_stage !== 'closed') {
        await snapshotStage(user, id, ctx);
        // Prerequisites loaded: the same migration goes on with its own load (checked again, generated, waiting for approval).
        const v = await M(user).view(id, ctx).catch(() => null);
        if (v?.steps?.hdl?.prereq) { try { r.resumed = await M(user).resumeAfterPrereq(id, ctx); if (r.resumed.generated) await snapshotStage(user, id, ctx, r.resumed.hdl); else await V(user).snapshotAudit(id); } catch (e) { r.resumed = { resumed: false, error: e.message }; } }
      }
      return r;
    }],
    ['POST', /^\/api\/runs\/([^/]+)\/fixes$/, 'work', async ({ ctx, user, id, b }) => { const r = await ctx.pipeline.chooseFixes(id, b); ctx.pipeline.note(id, `${user.display_name} applied a fix round`); return r; }],
    ['POST', /^\/api\/runs\/([^/]+)\/recheck$/, 'work', async ({ ctx, user, id }) => { const r = await ctx.pipeline.recheck(id); ctx.pipeline.note(id, `${user.display_name} had the files checked again`); return r; }],
    ['PUT', /^\/api\/runs\/([^/]+)\/scope$/, 'work', async ({ ctx, user, id, b }) => { const r = await ctx.pipeline.setScope(id, b.objects); ctx.pipeline.note(id, `${user.display_name} changed the scope`); return r; }],
    ['POST', /^\/api\/runs\/([^/]+)\/cancel$/, 'approve', async ({ ctx, user, id, b }) => {
      const reason = String(b.reason ?? '').trim();
      if (reason.length < 3) throw new AccessError('say why the migration is stopped', 400);
      const r = await ctx.pipeline.withLease(id, () => ctx.storeTools.call('cancel_run', { run_id: id, reason: reason.slice(0, 300) }));
      ctx.pipeline.note(id, `${user.display_name} stopped this migration: ${reason.slice(0, 120)}`);
      return r;
    }],
    ['POST', /^\/api\/runs\/([^/]+)\/rewind$/, 'approve', async ({ ctx, user, id, b }) => { const r = await ctx.pipeline.rewind(id, b.to, b.reason); ctx.pipeline.note(id, `${user.display_name} sent the run back to ${r.to}`); return r; }],
    ['PUT', /^\/api\/runs\/([^/]+)\/mappings$/, 'work', async ({ ctx, user, id, b }) => { const r = await ctx.pipeline.saveMappings(id, b); ctx.pipeline.note(id, `${user.display_name} edited the ${String(b.object_name ?? '').slice(0, 40)} mapping`); return r; }],
    ['POST', /^\/api\/runs\/([^/]+)\/approvals$/, 'approve', async ({ ctx, user, id, b }) => {
      const r = await ctx.pipeline.withLease(id, () => decideGate(store, user, { run_id: id, gate: b.gate, decision: b.decision, comment: b.comment, expected_sha256: b.expected_sha256 }));
      ctx.pipeline.note(id, `${user.display_name} ${b.decision === 'approved' ? 'approved' : 'rejected'} the ${String(b.gate ?? '').slice(0, 20)}`);
      return r;
    }],
    // Load errors: proposed corrections (looked up read-only in Oracle), and a correction run with the values a person chose.
    ['GET', /^\/api\/runs\/([^/]+)\/resolution$/, 'work', async ({ ctx, id }) => ctx.pipeline.resolution(id)],
    ['POST', /^\/api\/runs\/([^/]+)\/corrections$/, 'work', async ({ ctx, user, id, b }) => {
      const changes = Array.isArray(b.changes) ? b.changes.map(c => ({ object: String(c.object ?? ''), attribute: String(c.attribute ?? ''), value: String(c.value ?? '').trim(),
        keys: Array.isArray(c.keys) ? c.keys.map(String) : [] })).filter(c => c.value && c.keys.length) : [];
      const drop_fields = Array.isArray(b.drop_fields) ? b.drop_fields.map(d => ({ object: String(d.object ?? ''), fields: Array.isArray(d.fields) ? d.fields.map(String).slice(0, 50) : [] })).filter(d => d.object && d.fields.length).slice(0, 20) : [];
      if (!changes.length && !drop_fields.length) throw new AccessError('choose at least one correction with a value', 400);
      return ctx.pipeline.correct(id, changes, user.display_name, { drop_fields });
    }],
    ['GET', /^\/api\/runs\/([^/]+)\/progress$/, 'read', async ({ ctx, id }) => ctx.oracle.call('get_status', { run_id: id })],
    ['GET', /^\/api\/runs\/([^/]+)\/results$/, 'read', async ({ ctx, id, q }) => ctx.oracle.call('get_results', { run_id: id,
      ...(q.get('object_name') ? { object_name: q.get('object_name') } : {}), ...(q.get('status') ? { status: q.get('status') } : {}),
      limit: Number(q.get('limit') ?? 100), offset: Number(q.get('offset') ?? 0) })],
    ['POST', /^\/api\/copilot$/, 'read', async ({ ctx, user, b }) => ctx.copilot.chat(user, { conversation_id: b.conversation_id, run_id: b.run_id, message: String(b.message ?? '').slice(0, 8000) })]
  ];

  return async function handle(req, res) {
    const send = (status, data) => {
      res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' });
      res.end(JSON.stringify(data));
    };
    try {
      const url = new URL(req.url, 'http://local');
      if (req.method === 'GET' && STATIC[url.pathname] && existsSync(WEB + STATIC[url.pathname][0])) {
        res.writeHead(200, { 'content-type': `${STATIC[url.pathname][1]}; charset=utf-8`, 'content-security-policy': CSP, 'x-content-type-options': 'nosniff',
          'referrer-policy': 'no-referrer', 'cache-control': 'no-cache' });
        return res.end(readFileSync(WEB + STATIC[url.pathname][0]));
      }
      if (url.pathname === '/api/session/local') {
        // Same machine only: a loopback peer, a loopback Host (no DNS rebinding) and, to sign in, a custom header that a
        // page on another site cannot send without a CORS preflight, which this server never grants.
        const port = req.socket.localPort, hosts = [`127.0.0.1:${port}`, `localhost:${port}`];
        const local = localSignIn && LOOPBACK.has(req.socket.remoteAddress) && hosts.includes(req.headers.host)
          && (!req.headers.origin || hosts.some(h => req.headers.origin === `http://${h}`));
        const person = local ? await store.withTenant(localSignIn.tenant_id, async tx => (await tx.query(
          'select id, display_name from dw.app_user where id = $1 and disabled_at is null', [localSignIn.user_id])).rows[0]) : null;
        if (req.method === 'GET') return send(200, person ? { available: true, name: person.display_name } : { available: false });
        if (req.method !== 'POST' || !person || req.headers['x-datawiz-local'] !== '1') throw new AccessError('one-click sign-in works only on the computer running DataWiz', 403);
        const token = await createSession(store, localSignIn.tenant_id, person.id, sessionKey, localSignInHours * 3600);
        await store.withTenant(localSignIn.tenant_id, tx => audit(tx, `user:${person.id}`, 'session.local_signin', person.id, { hours: localSignInHours }));
        return send(200, { token, name: person.display_name, expires_in_hours: localSignInHours });
      }
      // Excel downloads: the template of a business object, a run's validation report and its reconciliation; a run's .dat file.
      const xl = req.method === 'GET' && (/^\/api\/templates\/([A-Za-z][A-Za-z0-9]{0,60})$/.exec(url.pathname) || /^\/api\/runs\/([0-9a-f-]{36})\/(validation|reconciliation|bip)\.xlsx$/i.exec(url.pathname) || /^\/api\/runs\/([0-9a-f-]{36})\/hdl\/(.+\.(?:dat|json))$/i.exec(url.pathname));
      if (xl) {
        const user = await loadUser(store, verifyToken((req.headers.authorization || '').replace(/^Bearer\s+/i, ''), sessionKey));
        const g = createGuided({ store, user });
        let out;
        if (url.pathname.startsWith('/api/templates/')) { allow(user, 'read'); out = await g.template(xl[1], url.searchParams.get('operation') === 'update' ? 'update' : 'create'); }
        else {
          allow(user, 'work');
          const ctx = await contextFor(user);
          if (/\.(dat|json)$/i.test(xl[2])) { // a .dat, or the REST requests of self-paced learning (D-104)
            const row = await store.withTenant(user.tenant_id, async tx => (await tx.query("select storage_path, sha256 from dw.hdl_file where run_id = $1 and object_name = '(zip)' and superseded_at is null order by created_at desc limit 1", [xl[1]])).rows[0]);
            if (!row) throw new AccessError('no HDL file has been built for this migration yet', 404);
            const f = unzip(readFileSync(new Sandbox(user.tenant_id, dataRoot).resolve(row.storage_path))).find(x => x.name === decodeURIComponent(xl[2]));
            if (!f) throw new AccessError('that file is not in this migration\'s HDL zip', 404);
            await store.withTenant(user.tenant_id, tx => audit(tx, `user:${user.id}`, 'hdl.downloaded', xl[1], { file: f.name, sha256: row.sha256 }));
            out = { buffer: f.data, file_name: f.name, type: /\.json$/i.test(f.name) ? 'application/json; charset=utf-8' : 'text/plain; charset=utf-8' };
          } else if (xl[2].toLowerCase() === 'bip') out = await createBip({ store, user }).report(ctx, xl[1], /^[0-9a-f-]{36}$/i.test(url.searchParams.get('result') || '') ? url.searchParams.get('result') : null);
          else out = xl[2].toLowerCase() === 'validation' ? await g.validationReport(ctx, xl[1]) : await g.reconciliationReport(ctx, xl[1]);
          if (!/\.(dat|json)$/i.test(xl[2])) { const k = xl[2].toLowerCase(); await V(user).saveReport(xl[1], `guided:${k}`, k === 'bip' ? 'BIP reconciliation report' : `${k[0].toUpperCase()}${k.slice(1)} report`, { buffer: out.buffer, name: out.file_name }); }
        }
        res.writeHead(200, { 'content-type': out.type ?? 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'content-disposition': `attachment; filename="${out.file_name.replace(/[^A-Za-z0-9._-]/g, '_')}"`, 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' });
        return res.end(out.buffer);
      }
      const rdl = req.method === 'GET' && (/^\/api\/configured\/([0-9a-f-]{36})\/(?:records|output|comparison)\.csv$/i.exec(url.pathname) || /^\/api\/reconciliations\/([0-9a-f-]{36})\/download$/i.exec(url.pathname));
      if (rdl) {
        // The record-level error report (CSV) and reconciliation downloads.
        const user = await loadUser(store, verifyToken((req.headers.authorization || '').replace(/^Bearer\s+/i, ''), sessionKey));
        allow(user, 'work');
        let out;
        if (/records\.csv$/i.test(url.pathname)) { const r = await M(user).recordsCsv(rdl[1], url.searchParams); out = { buffer: Buffer.from(r.text, 'utf8'), name: r.name, type: 'text/csv; charset=utf-8' }; await V(user).saveReport(rdl[1], `records:${(url.searchParams.get('component') || 'all').slice(0, 40).toLowerCase().replace(/[^a-z0-9_.:-]/g, '-')}`, 'Records (CSV)', out); }
        else if (/comparison\.csv$/i.test(url.pathname)) { const r = await M(user).recon.csv(rdl[1], url.searchParams.get('version')); out = { buffer: Buffer.from(r.text, 'utf8'), name: `field comparison version ${r.version}.csv`, type: 'text/csv; charset=utf-8' }; }
        else if (/output\.csv$/i.test(url.pathname)) { const r = await M(user).outputCsv(rdl[1], url.searchParams); out = { buffer: Buffer.from(r.text, 'utf8'), name: r.name, type: 'text/csv; charset=utf-8' }; await V(user).saveReport(rdl[1], `output:${(url.searchParams.get('component') || 'main').slice(0, 40).toLowerCase().replace(/[^a-z0-9_.:-]/g, '-')}`, 'Output after transformation (CSV)', out); }
        else out = await createRecon({ store, user, dataRoot }).download(rdl[1], url.searchParams.get('kind') === 'missing' ? 'missing' : 'results');
        res.writeHead(200, { 'content-type': out.type, 'content-disposition': `attachment; filename="${out.name.replace(/[^A-Za-z0-9._ -]/g, '_')}"`, 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' });
        return res.end(out.buffer);
      }
      const cdl = req.method === 'GET' && (url.pathname === '/api/config/download' || /^\/api\/configured\/([0-9a-f-]{36})\/report\.xlsx$/i.exec(url.pathname));
      if (cdl) {
        // Configuration exports (CSV/ZIP) and configured-migration reports (Excel).
        const user = await loadUser(store, verifyToken((req.headers.authorization || '').replace(/^Bearer\s+/i, ''), sessionKey));
        allow(user, 'read');
        const k = url.searchParams.get('kind'), c = C(user);
        let out;
        if (Array.isArray(cdl)) { const ctx = await contextFor(user); const ld = url.searchParams.get('load'); if (ld && !/^[0-9a-f-]{36}$/i.test(ld)) throw new AccessError('unknown load', 400);
          const r = await M(user).report(cdl[1], url.searchParams.get('kind'), ctx, { load: ld || null }); out = { buffer: r.buf, file_name: r.name, type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }; const rk = String(url.searchParams.get('kind') || 'validation').toLowerCase().replace(/[^a-z0-9_-]/g, '');
          // A load's own error report is kept per load (D-105); the others as the report of their kind.
          if (r.load) await V(user).saveReport(cdl[1], `report:errors:load:${r.load.id}`, `Errors from load ${r.load.load}`, { buffer: r.buf, name: r.name });
          else await V(user).saveReport(cdl[1], `report:${rk}`, REPORT_LABEL[rk] ?? `${rk} report`, { buffer: r.buf, name: r.name }); }
        else if (k === 'template') { const r = await c.exportTemplate(url.searchParams.get('id')); out = { buffer: Buffer.from(r.text, 'utf8'), file_name: r.name, type: 'text/csv; charset=utf-8' }; }
        else if (k === 'templates') out = { buffer: await c.exportAll(), file_name: 'DataWiz templates.zip', type: 'application/zip' };
        else if (k === 'flexfields') out = { buffer: Buffer.from(await FX(user).exportCsv(), 'utf8'), file_name: 'flexfields.csv', type: 'text/csv; charset=utf-8' };
        else if (k === 'xref') out = { buffer: Buffer.from(await c.exportXrefs(url.searchParams.get('type') === 'action' ? 'action' : 'generic'), 'utf8'), file_name: `cross references ${url.searchParams.get('type') === 'action' ? 'action-reason' : 'generic'}.csv`, type: 'text/csv; charset=utf-8' };
        else if (k === 'client') { const p = url.searchParams; out = await c.clientFile({ template_id: p.get('id'), library: p.get('library'), format: p.get('format'), names: p.get('names'), every: p.get('every') === '1', operation: p.get('operation') }); }
        else if (k === 'csv') { const r = await c.csvFor({ template_id: url.searchParams.get('id'), names: url.searchParams.get('names') }); out = { buffer: Buffer.from(r.text, 'utf8'), file_name: r.name, type: 'text/csv; charset=utf-8' }; }
        else throw new AccessError('unknown download', 404);
        await store.withTenant(user.tenant_id, tx => audit(tx, `user:${user.id}`, 'config.downloaded', k ?? 'report', { file: out.file_name }));
        res.writeHead(200, { 'content-type': out.type, 'content-disposition': `attachment; filename="${out.file_name.replace(/[^A-Za-z0-9._ -]/g, '_')}"`, 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' });
        return res.end(out.buffer);
      }
      const verm = req.method === 'GET' && /^\/api\/runs\/([0-9a-f-]{36})\/(?:versions\/([0-9a-f-]{36}|input(?:%3A|:)[A-Za-z0-9%:_-]{1,120})|(audit\.csv))$/i.exec(url.pathname);
      if (verm) {
        // One saved version: an input file, an earlier (or the current) HDL zip or .dat file, or a saved copy of a report;
        // or the migration's audit log as it is now (saved as a version when it changed).
        const user = await loadUser(store, verifyToken((req.headers.authorization || '').replace(/^Bearer\s+/i, ''), sessionKey));
        let out;
        if (verm[3]) { const a = await V(user).auditCsv(verm[1]); await V(user).saveReport(verm[1], 'audit', 'Audit log', a); out = { buffer: a.buffer, name: a.name, type: 'text/csv; charset=utf-8' }; }
        else out = await V(user).file(verm[1], decodeURIComponent(verm[2]));
        res.writeHead(200, { 'content-type': out.type, 'content-disposition': `attachment; filename="${out.name.replace(/[^A-Za-z0-9._ -]/g, '_')}"`, 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' });
        return res.end(out.buffer);
      }
      const zipm = /^\/api\/runs\/([0-9a-f-]{36})\/hdl\.zip$/i.exec(url.pathname);
      if (zipm && req.method === 'GET') {
        // The run's current HDL zip, exactly as approved or sent (it holds the migrated records, so only people who work on runs).
        const user = await loadUser(store, verifyToken((req.headers.authorization || '').replace(/^Bearer\s+/i, ''), sessionKey));
        allow(user, 'work');
        const row = await store.withTenant(user.tenant_id, async tx => (await tx.query("select storage_path, file_name, sha256 from dw.hdl_file where run_id = $1 and object_name = '(zip)' and superseded_at is null order by created_at desc limit 1", [zipm[1]])).rows[0]);
        if (!row) throw new AccessError('no HDL file has been built for this migration yet', 404);
        const abs = new Sandbox(user.tenant_id, dataRoot).resolve(row.storage_path);
        await store.withTenant(user.tenant_id, tx => audit(tx, `user:${user.id}`, 'hdl.downloaded', zipm[1], { file: row.file_name, sha256: row.sha256 }));
        // The same name as in All versions (DW-0056_HDL_v10_...zip), so the current file is told apart from earlier ones.
        const named = (await V(user).list(zipm[1]).catch(() => null))?.hdl?.find(h => h.current && h.zip.stored_name === row.file_name)?.zip?.name ?? row.file_name;
        res.writeHead(200, { 'content-type': 'application/zip', 'content-disposition': `attachment; filename="${named.replace(/[^A-Za-z0-9._-]/g, '_')}"`, 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' });
        return res.end(readFileSync(abs));
      }
      if (url.pathname === '/api/files' && req.method === 'DELETE') {
        // Take a file back out of an upload set, while no migration has used that set yet.
        const user = await loadUser(store, verifyToken((req.headers.authorization || '').replace(/^Bearer\s+/i, ''), sessionKey));
        allow(user, 'work');
        const folder = String(url.searchParams.get('folder') ?? '').trim(), name = String(url.searchParams.get('name') ?? '').trim();
        if (!FOLDER_RX.test(folder) || /^work$/i.test(folder) || !FILE_RX.test(name) || name.startsWith('.')) throw new AccessError('that file cannot be removed', 400);
        const used = await store.withTenant(user.tenant_id, async tx => (await tx.query('select 1 from dw.migration_run where source_folder = $1 limit 1', [folder])).rowCount);
        if (used) throw new AccessError('a migration already used these files, so they are kept for its record; start a new set instead', 409);
        const box = new Sandbox(user.tenant_id, dataRoot);
        const dest = box.resolve(`${folder}/${name}`, { mustExist: false });
        if (!existsSync(dest)) return send(200, { removed: false });
        try { rmSync(dest); } catch (err) {
          if (['EPERM', 'EBUSY', 'EACCES'].includes(err.code)) throw new AccessError(`${name} is open in another program (for example Excel); close it and try again`, 423);
          throw err;
        }
        await store.withTenant(user.tenant_id, tx => audit(tx, `user:${user.id}`, 'file.removed', `${folder}/${name}`, {}));
        return send(200, { removed: true });
      }
      if (url.pathname === '/api/files' && req.method === 'POST') {
        // Upload one legacy file (raw body) into a folder of the project's data root. The original is kept as sent.
        const user = await loadUser(store, verifyToken((req.headers.authorization || '').replace(/^Bearer\s+/i, ''), sessionKey));
        allow(user, 'work');
        const folder = String(url.searchParams.get('folder') ?? '').trim(), name = String(url.searchParams.get('name') ?? '').trim();
        if (!FOLDER_RX.test(folder) || /^work$/i.test(folder)) throw new AccessError('folder names use letters, digits, spaces, - and _ (up to 60), and "work" is reserved', 400);
        if (!FILE_RX.test(name) || name.startsWith('.') || name.startsWith('~$')) throw new AccessError('that file name cannot be used', 400);
        // Any file is accepted; files the reader cannot use are kept and shown as skipped, with the reason.
        const declared = Number(req.headers['content-length'] || 0);
        if (declared > UPLOAD_MAX) throw new AccessError('files can be up to 200 MB each', 413);
        const box = new Sandbox(user.tenant_id, dataRoot);
        mkdirSync(box.resolve(folder, { mustExist: false }), { recursive: true });
        const dest = box.resolve(`${folder}/${name}`, { mustExist: false });
        // Written under a hidden temporary name first (folder listings skip dot files), then moved into place.
        const part = join(dirname(dest), `.${name}.${randomBytes(4).toString('hex')}.part`);
        const hash = createHash('sha256');
        let n = 0;
        const out = createWriteStream(part);
        try {
          for await (const c of req) {
            n += c.length;
            if (n > UPLOAD_MAX) throw new AccessError('files can be up to 200 MB each', 413);
            hash.update(c);
            if (!out.write(c)) await new Promise((resolve, reject) => { out.once('drain', resolve); out.once('error', reject); });
          }
          // Wait until the file is closed, not just flushed: Windows will not move a file that is still open.
          await new Promise((resolve, reject) => { out.once('close', resolve); out.once('error', reject); out.end(); });
        } catch (err) {
          out.destroy(); rmSync(part, { force: true });
          if (err.status === 413) req.destroy();
          if (err instanceof AccessError) throw err;
          log(err);
          throw new AccessError('the upload was interrupted before the whole file arrived; try again', 400);
        }
        if (!n) { rmSync(part, { force: true }); throw new AccessError('the file is empty', 400); }
        const sha256 = hash.digest('hex');
        const existing = existsSync(dest) ? await new Promise(resolve => {
          const h = createHash('sha256');
          createReadStream(dest).on('data', c => h.update(c)).on('end', () => resolve(h.digest('hex'))).on('error', () => resolve(null));
        }) : null;
        if (existing && existing !== sha256) {
          // A configured migration's source file is never replaced (Rule 1): a corrected file goes in under another name.
          const used = await store.withTenant(user.tenant_id, async tx => (await tx.query("select r.run_no from dw.cfg_run_step s join dw.migration_run r on r.id = s.run_id where s.step like 'source%' and (s.summary->>'file' = $1 or s.summary->'history' @> $2::jsonb) limit 1",
            [`${folder}/${name}`, JSON.stringify([{ file: `${folder}/${name}` }])])).rows[0]);
          if (used) { rmSync(part, { force: true }); throw new AccessError(`${name} is the source file of migration DW-${String(used.run_no).padStart(4, '0')} and is kept as it was; upload the corrected file under another name or folder`, 409); }
        }
        let replaced = false;
        if (existing === sha256) rmSync(part, { force: true }); // the same file is already there: nothing to replace
        else {
          // Antivirus or a sync tool may hold a new file for a moment, so try a few times before giving up.
          for (let i = 0; ; i++) {
            try { renameSync(part, dest); replaced = existing !== null; break; } catch (err) {
              if (['EPERM', 'EBUSY', 'EACCES'].includes(err.code) && i < 5) { await new Promise(r => setTimeout(r, 120 * 2 ** i)); continue; }
              rmSync(part, { force: true });
              if (existsSync(dest)) throw new AccessError(`${name} is already in ${folder} and is open in another program (for example Excel), so it cannot be replaced. Close it there and upload again, or rename your file and upload it under the new name.`, 423);
              log(err);
              throw new AccessError(`${name} could not be saved; try again`, 500);
            }
          }
        }
        // A workbook with several data sheets: each sheet is also saved as its own CSV next to it, so each is recognised
        // as its own business object. The workbook itself is kept as sent.
        const split = [];
        if (/\.(xlsx|xlsm)$/i.test(name)) {
          try {
            for (const sh of await dataSheets(dest)) {
              const out = `${name.replace(/\.(xlsx|xlsm)$/i, '')} - ${sh.name.replace(/[^A-Za-z0-9 _-]/g, '_').slice(0, 60)}.csv`;
              writeFileSync(join(dirname(dest), out), toCsv({ columns: sh.columns, rows: sh.rows }), 'utf8');
              split.push({ name: out, rows: sh.rows.length });
            }
            // Even one data sheet is kept as its own file when the workbook has other sheets (guidance, HDL output), so those are never read.
          } catch (err) { log(err); split.length = 0; }
        }
        await store.withTenant(user.tenant_id, tx => audit(tx, `user:${user.id}`, 'file.uploaded', `${folder}/${name}`, { bytes: n, sha256, replaced, unchanged: existing === sha256, sheets: split.map(x => x.name) }));
        return send(200, { folder, name, size_bytes: n, sha256, replaced, unchanged: existing === sha256, ...(split.length ? { split } : {}) });
      }
      const route = routes.find(([m, rx]) => m === req.method && rx.test(url.pathname));
      if (!route) return send(404, { error: 'not found' });
      const [, rx, need, fn] = route;
      const id = url.pathname.match(rx)[1];
      if (id !== undefined && !UUID.test(id)) throw new AccessError('run id must be a UUID', 400);
      const claims = verifyToken((req.headers.authorization || '').replace(/^Bearer\s+/i, ''), sessionKey);
      const user = await loadUser(store, claims);
      allow(user, need);
      const b = ['POST', 'PUT'].includes(req.method) ? await body(req, url.pathname === '/api/settings/objects' || /^\/api\/config\/(.*(import|match)|import)$/.test(url.pathname) ? 12 << 20 : MAX_BODY) : {}; // a zip of all of Oracle's templates
      const ctx = await contextFor(user);
      send(200, await fn({ user, ctx, id, b, q: url.searchParams }));
    } catch (err) {
      // Database errors: rule violations (triggers, constraints) are shown; anything else is logged and kept internal.
      const db = typeof err.code === 'string' && /^[0-9A-Z]{5}$/.test(err.code) && err.severity;
      const rule = db && (/^23/.test(err.code) || err.code === 'P0001');
      const fsErr = !err.status && typeof err.syscall === 'string';
      const status = err.status ?? (err.issues ? 400 : rule ? 409 : db || fsErr ? 500 : /not found/i.test(err.message) ? 404 : 422);
      if (status >= 500) log(err);
      const more = err instanceof AccessError ? { ...(typeof err.code === 'string' ? { code: err.code } : {}), ...(err.extra ? { extra: err.extra } : {}), ...(Array.isArray(err.problems) ? { problems: err.problems.slice(0, 50) } : {}) } : {};
      send(status, { error: status === 500 && !(err instanceof AccessError) ? (fsErr ? 'a file could not be read or written; try again' : 'internal error') : err.issues ? `invalid input: ${err.issues.map(i => `${i.path.join('.')} ${i.message}`).join('; ')}` : err.message, ...more });
    }
  };
}

export const listen = (handler, port = 0, host = '127.0.0.1') => new Promise(r => { const s = createServer(handler).listen(port, host, () => r(s)); });
