// DataWiz's own read-only visit to the Oracle HCM screens (D-079): Oracle has no service that lists HDL business objects or
// generates their templates, so DataWiz signs in with the tenant's stored credentials, in a headless Microsoft Edge, and
// reads Data Exchange > View Business Objects. Runs only inside oracle-hcm-mcp (the only process that can read the
// credentials). It reads and generates templates; it never loads, changes or deletes anything in Oracle.
import { existsSync } from 'node:fs';
import { chromium } from 'playwright-core';

const EDGE = ['C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
  '/usr/bin/microsoft-edge', '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge'];

export class UiError extends Error {
  constructor(message, code) { super(message); this.code = code; }
}

export function browserPath(env = process.env) {
  const p = env.DATAWIZ_EDGE_PATH || EDGE.find(x => existsSync(x));
  if (!p) throw new UiError('Microsoft Edge was not found on this computer (set DATAWIZ_EDGE_PATH to a Chromium-based browser)', 'no_browser');
  return p;
}

/** Opens a headless browser signed in to the pod. Returns { page, close }. Credentials are typed into Oracle's own form only. */
export async function signIn({ podUrl, username, secret, env = process.env, timeoutMs = 120000, askCode = null, onState = () => {} }) {
  const pod = new URL(podUrl);
  if (pod.protocol !== 'https:') throw new UiError('the Oracle pod must be https', 'bad_pod');
  const browser = await chromium.launch({ executablePath: browserPath(env), headless: env.DATAWIZ_UI_HEADED !== 'true' });
  const close = () => browser.close().catch(() => {});
  try {
    const ctx = await browser.newContext({ acceptDownloads: true, locale: 'en-US', viewport: { width: 1440, height: 900 } });
    const page = await ctx.newPage();
    page.setDefaultTimeout(timeoutMs);
    await page.goto(new URL('/hcmUI/faces/FuseWelcome', pod).href, { waitUntil: 'domcontentloaded' });
    const user = page.locator('[id="idcs-signin-basic-signin-form-username|input"]');
    await user.waitFor({ state: 'visible' });
    await user.fill(username);
    await page.locator('[id="idcs-signin-basic-signin-form-password|input"]').fill(secret);
    await page.getByRole('button', { name: /^(next|sign in)$/i }).click();
    // Signed in when the browser is back on the pod; otherwise say why (wrong password, a second factor, a locked account).
    let back = await page.waitForURL(u => u.host === pod.host, { timeout: 60000 }).then(() => true, () => false);
    if (!back && askCode && await secondStep(page)) {
      // Oracle sent a one-time passcode (by email): the person types it in DataWiz, and it goes only into Oracle's own form.
      for (let attempt = 0; attempt < 3 && !back; attempt++) {
        onState('need_code', attempt ? 'Oracle did not accept that passcode; enter the newest one' : 'Oracle sent a passcode; enter it to continue');
        const code = await askCode();
        if (!code) throw new UiError('the sign-in was cancelled before the passcode was entered', 'cancelled');
        const box = page.locator('input[type="tel"]:visible, input[type="number"]:visible, input[type="text"]:visible, input[type="password"]:visible').first();
        await box.fill(code);
        await page.getByRole('button', { name: /^(verify|sign in|next|submit|continue)$/i }).first().click();
        onState('signing_in', 'Checking the passcode');
        back = await page.waitForURL(u => u.host === pod.host, { timeout: 45000 }).then(() => true, () => false);
      }
    }
    if (!back) {
      const shown = (await page.locator('body').innerText().catch(() => '')).replace(/\s+/g, ' ').trim();
      const text = shown.toLowerCase(), said = ` (Oracle's page: "${shown.slice(0, 300)}")`;
      if (/passcode|verification|verify|authenticator|one-time|enter the code|2-step|multi-factor|mfa/.test(text))
        throw new UiError('Oracle asks for a second sign-in step (a code or an authenticator); DataWiz cannot complete it unattended' + said, 'mfa');
      if (/invalid|incorrect|not recognized|locked|expired/.test(text))
        throw new UiError('Oracle refused the stored user name or password on its sign-in page' + said, 'refused');
      throw new UiError('the Oracle sign-in did not complete' + said, 'signin');
    }
    await page.waitForLoadState('networkidle', { timeout: 60000 }).catch(() => {});
    return { page, close };
  } catch (err) { await close(); throw err; }
}

// The second sign-in step: choose the email passcode if Oracle offers a choice, then wait for the code box.
async function secondStep(page) {
  const text = (await page.locator('body').innerText().catch(() => '')).toLowerCase();
  if (!/passcode|verification|verify|one-time|enter the code|2-step|multi-factor/.test(text)) return false;
  const email = page.getByText(/email/i).first();
  if (!(await page.locator('input[type="tel"]:visible, input[type="number"]:visible, input[type="text"]:visible').count()) && await email.count()) {
    await email.click().catch(() => {}); await page.waitForTimeout(3000);
  }
  return true;
}

/** What a page shows, without any field values: where it is, its title, headings, links and buttons (text only). */
export async function describePage(page, filter) {
  const re = filter ? new RegExp(filter, 'i') : null;
  const info = await page.evaluate(() => {
    const vis = e => !!(e.offsetWidth || e.offsetHeight || e.getClientRects().length);
    const txt = e => (e.innerText || e.getAttribute('aria-label') || e.title || '').replace(/\s+/g, ' ').trim().slice(0, 80);
    return {
      title: document.title,
      headings: [...document.querySelectorAll('h1,h2,h3,[role=heading]')].filter(vis).map(txt).filter(Boolean).slice(0, 40),
      links: [...document.querySelectorAll('a,[role=link],[role=button],button,[role=tab],[role=menuitem]')].filter(vis)
        .map(e => ({ text: txt(e), id: e.id ? e.id.slice(0, 120) : '', href: (e.getAttribute('href') || '').slice(0, 160) })).filter(x => x.text)
    };
  });
  const u = new URL(page.url());
  return { at: u.pathname + u.search.slice(0, 160), ...info, links: info.links.filter(l => !re || re.test(l.text)).slice(0, 200) };
}
