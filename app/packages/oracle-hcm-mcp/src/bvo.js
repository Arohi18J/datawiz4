// Reads Oracle's own HDL business-object definitions from Data Exchange > View Business Objects (D-083).
// Read only: it opens the list, each object's details and each component's Attributes tab, and reads what the
// screens show. It never presses Refresh, Generate, Save, Submit or any other button that starts work in Oracle,
// and it downloads nothing. Runs only inside oracle-hcm-mcp, which holds the sign-in.

// ------------------------------------------------------------------ pure helpers (unit-tested)
const norm = s => String(s ?? '').replace(/\s+/g, ' ').trim();
const yes = s => /^(y|yes|true|required|✓)$/i.test(norm(s));

/** Rows of one screen table → { header: value } objects, by the visible column headers. */
export function rowsByHeader(headers, rows) {
  const h = headers.map(norm);
  return rows.map(r => Object.fromEntries(h.map((k, i) => [k, norm(r[i])]).filter(([k]) => k)));
}

/** The business-object list (one row per object, as View Business Objects shows it). */
export function listFromRows(headers, rows) {
  const out = [], seen = new Set();
  for (const r of rowsByHeader(headers, rows)) {
    const name = r['Business Object'];
    if (!name || seen.has(name)) continue;
    seen.add(name);
    out.push({ name, product_area: r['Product Area'] || '', description: r.Description || '', file_name: r['File Name'] || '',
      load_order: Number.isFinite(+r['Load Order']) && r['Load Order'] !== '' ? +r['Load Order'] : null,
      spreadsheet: r['Spreadsheet Loading Support'] || '', rollback: yes(r['Roll Back Supported']) });
  }
  return out;
}

/** One component's Attributes table → DataWiz template fields. `icons` holds, per row, the titles of the icons in it. */
export function fieldsFromAttributes(headers, rows, icons = []) {
  const out = [], skipped = [], seen = new Set();
  rowsByHeader(headers, rows).forEach((r, i) => {
    const name = r.Name, ic = (icons[i] || []).join(' ').toLowerCase();
    if (!name) return;
    if (!/^[A-Za-z][A-Za-z0-9_.()]{0,119}$/.test(name)) { skipped.push(name); return; }
    if (seen.has(name.toLowerCase())) return;
    seen.add(name.toLowerCase());
    const keyType = r['Key Type'] || '';
    const type = /date/.test(ic) || /Date$/.test(name) ? 'date' : /number|numeric/.test(ic) ? 'number' : 'text';
    out.push({ field_name: name, column_name: r.Label || name, description: r.Description || '', length: +r.Length > 0 ? +r.Length : null,
      required: yes(r.Required) || /required/.test(ic), key: /user/i.test(keyType), data_type: type, date_format: type === 'date' ? 'YYYY/MM/DD' : '',
      oracle_lookup: r.Lookup || '', key_type: keyType, user_key: r['User Key'] || '' });
  });
  return { fields: out, skipped };
}

// ------------------------------------------------------------------ the screens
const DATA_EXCHANGE = '/hcmUI/faces/FndOverview?fndGlobalItemNodeId=itemNode_workforce_management_data_exchange';
const SETTLE = 2500;

async function settle(page, ms = SETTLE) {
  await page.waitForLoadState('networkidle', { timeout: 30000 }).catch(() => {});
  await page.waitForTimeout(ms);
}

/** The visible table whose column headers include all of `want`: headers, rows (cell texts) and icon titles per row. */
async function readTable(page, want) {
  return page.evaluate(want => {
    const vis = e => !!(e.offsetWidth || e.offsetHeight);
    const t = s => (s || '').replace(/\s+/g, ' ').trim();
    // ADF draws the header row and the body as separate tables inside one table component.
    for (const comp of document.querySelectorAll('div[id$="::hdr"]')) {
      const root = comp.parentElement?.closest('div[id]') || comp.parentElement;
      if (!vis(root)) continue;
      const ths = [...comp.querySelectorAll('th')].filter(vis);
      const headers = ths.map(th => t(th.innerText));
      if (!want.every(w => headers.includes(w))) continue;
      const body = root.querySelector('div[id$="::db"] table') || root.querySelector('table:not([id$="::hdr"])');
      const rows = [], icons = [];
      for (const tr of body ? body.querySelectorAll('tr') : []) {
        const tds = [...tr.children].filter(c => c.tagName === 'TD');
        if (tds.length < Math.min(3, headers.length)) continue;
        rows.push(tds.map(td => t(td.innerText)));
        icons.push([...tr.querySelectorAll('[title],img[alt]')].map(e => e.title || e.alt).filter(Boolean));
      }
      return { headers, rows, icons };
    }
    return null;
  }, want);
}

/** Scrolls a virtualized table to the end, collecting its rows (keyed by the `key` column). */
async function readAllRows(page, want, key) {
  const seen = new Map(); let headers = null, still = 0;
  for (let i = 0; i < 400 && still < 3; i++) {
    const t = await readTable(page, want);
    if (!t) break;
    headers = t.headers;
    const k = headers.indexOf(key), before = seen.size;
    t.rows.forEach((r, j) => { if (r[k] && !seen.has(r[k])) seen.set(r[k], { row: r, icons: t.icons[j] }); });
    still = seen.size === before ? still + 1 : 0;
    const moved = await page.evaluate(want => {
      for (const comp of document.querySelectorAll('div[id$="::hdr"]')) {
        const heads = [...comp.querySelectorAll('th')].map(th => th.innerText.replace(/\s+/g, ' ').trim());
        if (!want.every(w => heads.includes(w))) continue;
        const db = comp.parentElement.querySelector('div[id$="::db"]') || comp.parentElement.parentElement.querySelector('div[id$="::db"]');
        if (!db) return false;
        const top = db.scrollTop; db.scrollTop = top + db.clientHeight * 0.8; return db.scrollTop > top;
      }
      return false;
    }, want);
    await page.waitForTimeout(moved ? 1200 : 400);
    if (!moved && still) break;
  }
  const list = [...seen.values()];
  return { headers: headers || [], rows: list.map(x => x.row), icons: list.map(x => x.icons) };
}

export async function openViewBusinessObjects(page, podUrl) {
  await page.goto(new URL(DATA_EXCHANGE, podUrl).href, { waitUntil: 'domcontentloaded' });
  await settle(page);
  await page.getByText('View Business Objects', { exact: true }).first().click();
  await page.getByText('Business Object', { exact: true }).first().waitFor({ timeout: 60000 });
  await settle(page);
}

const LIST_COLS = ['Business Object', 'File Name'];
const ATTR_COLS = ['Label', 'Name', 'Length'];

export async function readList(page) {
  const t = await readAllRows(page, LIST_COLS, 'Business Object');
  return listFromRows(t.headers, t.rows);
}

/** Opens one object's details from the list (using the list's own filter box), reads every component, and returns to the list. */
export async function readObject(page, podUrl, name) {
  // The filter box above the Business Object column only narrows what the list shows.
  const filter = await page.evaluate(() => {
    const th = [...document.querySelectorAll('th')].find(x => x.innerText.trim() === 'Business Object');
    return th ? th.cellIndex : -1;
  });
  const boxes = page.locator('div[id$="::hdr"] input[type="text"]:visible, div[id$="::hdr"] input:not([type]):visible');
  if (filter >= 0 && await boxes.count() > 1) {
    const box = boxes.nth(Math.min(filter, (await boxes.count()) - 1));
    await box.fill(name); await box.press('Enter'); await settle(page);
  }
  await page.locator('div[id$="::db"]').getByText(name, { exact: true }).first().click();
  await page.getByText(`Business Object Details: ${name}`, { exact: false }).first().waitFor({ timeout: 60000 });
  await settle(page);

  // The component tree: the main component first, then its children (in the order Oracle shows them).
  const comps = await page.evaluate(() => {
    const vis = e => !!(e.offsetWidth || e.offsetHeight);
    const head = [...document.querySelectorAll('*')].find(e => e.childElementCount === 0 && e.textContent.trim() === 'Components' && vis(e));
    let box = head; for (let i = 0; box && i < 8 && !(box.querySelectorAll('a').length > 0 && box !== head); i++) box = box.parentElement;
    const nodes = box ? [...box.querySelectorAll('[role=treeitem], a')].filter(vis) : [];
    const out = [];
    for (const n of nodes) {
      const text = n.innerText.replace(/\s+/g, ' ').trim();
      if (!text || text === 'Components' || out.some(o => o.name === text)) continue;
      const level = +(n.closest('[aria-level]')?.getAttribute('aria-level') || 0);
      out.push({ name: text, level });
    }
    return out;
  });
  const components = [];
  for (const [i, c] of comps.entries()) {
    await page.getByText(c.name, { exact: true }).first().click(); await settle(page, 1500);
    const details = await page.evaluate(() => {
      const pick = label => {
        const l = [...document.querySelectorAll('label, td, span')].find(e => e.childElementCount === 0 && e.textContent.trim() === label && e.offsetWidth);
        const row = l?.closest('tr'); const cells = row ? [...row.querySelectorAll('td')] : [];
        return cells.length ? cells[cells.length - 1].innerText.replace(/\s+/g, ' ').trim() : '';
      };
      return { integration_name: pick('Integration Object Name'), parent: pick('Parent Component'), file_discriminator: pick('File Discriminator'),
        supported_actions: pick('Supported Actions'), required: pick('Required') };
    });
    await page.getByText('Attributes', { exact: true }).first().click();
    await page.getByText('Label', { exact: true }).first().waitFor({ timeout: 60000 }); await settle(page, 1500);
    const t = await readAllRows(page, ATTR_COLS, 'Name');
    const { fields, skipped } = fieldsFromAttributes(t.headers, t.rows, t.icons);
    components.push({ name: details.file_discriminator || details.integration_name || c.name.replace(/[^A-Za-z0-9]/g, ''), label: c.name, level: c.level, index: i,
      parent: details.parent || '', supported_actions: details.supported_actions, fields, skipped });
    await page.getByText('Component Details', { exact: true }).first().click().catch(() => {}); await settle(page, 800);
  }
  // Back to the list: Oracle's back arrow, or open the page again.
  const back = page.locator('a[title="Back"], a[title="Done"], [aria-label="Back"]').first();
  if (await back.count()) { await back.click().catch(() => {}); await settle(page); }
  if (!(await page.getByText('Business Object', { exact: true }).first().isVisible().catch(() => false))) await openViewBusinessObjects(page, podUrl);
  return components;
}
