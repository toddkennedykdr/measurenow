// MN-04 browser walk-through at 390px (headless Chromium), flag ON, throwaway LOCAL Postgres, SYNTHETIC photos only.
// Asserts what the user sees and what hits the network, and saves screenshots.
//   npm run build
//   CAPTURE_SCHEMA_PG_BIN=<dir with initdb> PHOTO_QC_VENV_PYTHON=<venv>/bin/python PLAYWRIGHT_CORE=<path to playwright-core> \
//     CAP_SCREENS=/workspace/mn-p1/screens node scripts/capture-e2e.mjs
import { spawn, execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { startLocalPg } from './capture/local-pg.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(import.meta.url);
const bcrypt = require('bcryptjs');
const { chromium } = require(process.env.PLAYWRIGHT_CORE || '/workspace/pw-tool/node_modules/playwright-core');
const PY = process.env.PHOTO_QC_VENV_PYTHON || '/workspace/mn-p1/.venv/bin/python';
const SHOTS_DIR = process.env.CAP_SCREENS || path.join(os.tmpdir(), 'mn04-screens');
const CHROME = process.env.CHROME_PATH || '/usr/bin/google-chrome';
fs.mkdirSync(SHOTS_DIR, { recursive: true });

let pass = 0, fail = 0;
const check = (name, ok, detail = '') => { if (ok) pass++; else fail++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  - ' + detail : ''}`); };

const work = fs.mkdtempSync(path.join(os.tmpdir(), 'mn04-e2e-'));
const fx = path.join(work, 'fx');
execFileSync(PY, [path.join(root, 'scripts/capture/make_fixtures.py'), fx], { stdio: 'pipe' });
const F = (n) => path.join(fx, n);
const pg = startLocalPg({ databases: ['app_dev', 'capture_dev'], migrate: ['capture_dev'] });
const storageDir = path.join(work, 'originals');
const count = (sql) => parseInt(pg.psql('capture_dev', sql).trim(), 10);
const filesUnder = (d) => { try { return fs.readdirSync(d, { recursive: true, withFileTypes: true }).filter(e => e.isFile()).length; } catch { return 0; } };

const PORT = 4311;
const base = `http://127.0.0.1:${PORT}`;
const srv = spawn(process.execPath, ['-r', path.join(root, 'scripts/fetch-stub.cjs'), path.join(root, 'dist-server/index.js')], {
  cwd: work,
  env: {
    PATH: process.env.PATH, HOME: process.env.HOME, LANG: 'en_US.UTF-8', NODE_ENV: 'production', SESSION_SECRET: 'e2e-test-only', PORT: String(PORT),
    DATABASE_URL: pg.url('app_dev'), GOOGLE_SOLAR_API_KEY: 'test-not-a-key', ANTHROPIC_API_KEY: '', RESEND_API_KEY: '', JN_API_KEY: '',
    CAPTURE_UX_ENABLED: '1', CAPTURE_DATABASE_URL: pg.url('capture_dev'), CAPTURE_PROPERTY_SALT: 'e2e-only-salt-0123456789', CAPTURE_STORAGE_DIR: storageDir, PHOTO_QC_PYTHON: PY,
    EMBED_PARENT_ORIGINS: '',
  },
});
let slog = ''; srv.stdout.on('data', d => { slog += d; }); srv.stderr.on('data', d => { slog += d; });
let browser, pageRef;
const cleanup = async () => { try { await browser?.close(); } catch { /* ignore */ } srv.kill('SIGTERM'); await new Promise(r => setTimeout(r, 500)); srv.kill('SIGKILL'); pg.stop(); };

try {
  for (let i = 0; i < 100; i++) { try { await fetch(base + '/api/auth/me'); break; } catch { await new Promise(r => setTimeout(r, 200)); } }
  pg.psql('app_dev', `INSERT INTO users (username, password_hash, name, role) VALUES ('inspector1', '${bcrypt.hashSync('fake-test-pass-1234', 10)}', 'Test Inspector', 'user') ON CONFLICT DO NOTHING`);

  browser = await chromium.launch({ executablePath: CHROME, headless: true, args: ['--no-sandbox'] });
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, serviceWorkers: 'block' });
  let ipN = 0;
  // the app allows 30 API calls a minute per client IP; give each local request its own documentation-range address
  await ctx.route('**/api/**', route => route.continue({ headers: { ...route.request().headers(), 'x-forwarded-for': `198.51.100.${(ipN++ % 250) + 1}` } }));
  // the existing index.html links Google Fonts (not part of MN-04). Keep this run fully local by refusing it, and fail on anything else.
  await ctx.route(/^https:\/\/fonts\.(googleapis|gstatic)\.com\//, route => route.abort());
  const page = await ctx.newPage();
  pageRef = page;
  const reqs = [];
  page.on('request', r => { if (r.url().includes('/api/capture')) reqs.push(`${r.method()} ${new URL(r.url()).pathname.replace(/[0-9a-f-]{36}/g, ':id')}${new URL(r.url()).search}`); });
  const outside = [];
  page.on('request', r => { const u = new URL(r.url()); if (u.hostname !== '127.0.0.1' && !/^fonts\.(googleapis|gstatic)\.com$/.test(u.hostname) && !r.url().startsWith('data:') && !r.url().startsWith('blob:')) outside.push(r.url()); });
  const consoleErrors = [];
  page.on('pageerror', e => consoleErrors.push(String(e)));
  const shot = (name) => page.screenshot({ path: path.join(SHOTS_DIR, name), fullPage: false });
  const body = () => page.locator('body').innerText();
  const cam = () => page.getByTestId('camera-input');

  // ---- log in (fake local account) and find the entry point
  const login = await ctx.request.post(base + '/api/auth/login', { data: { username: 'inspector1', password: 'fake-test-pass-1234' } });
  check('login (fake local staff account)', login.status() === 200);
  await page.goto(base + '/');
  await page.getByRole('link', { name: 'Photo guide' }).waitFor({ timeout: 10000 });
  check('flag on: the "Photo guide" entry point appears for logged-in staff', true);
  await page.getByRole('link', { name: 'Photo guide' }).click();
  await page.getByTestId('screen-start').waitFor();
  check('flag on: the page does not scroll sideways at 390px', await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));

  // ---- consent gate and decline: nothing stored
  await page.getByLabel('Property address').fill('123 Test Street, Raleigh NC');
  await page.getByRole('button', { name: 'Continue' }).click();
  await page.getByTestId('screen-consent').waitFor();
  check('consent screen shows the DRAFT, not approved marker', (await page.getByTestId('draft-marker').innerText()).includes('DRAFT, not approved'));
  // MED-1: at 320, 360 and 390 the whole notice must scroll fully clear of the Start button (page coordinates, so scroll position does not matter)
  const sizes = { 390: 844, 360: 740, 320: 568 };
  const rectsConsent = () => page.evaluate(() => {
    const y = window.scrollY, r = (el) => { const b = el.getBoundingClientRect(); return { top: b.top + y, bottom: b.bottom + y, left: b.left, right: b.right }; };
    const paras = [...document.querySelectorAll('[data-testid="screen-consent"] .cap-consent p')];
    const btn = document.querySelector('[data-testid="start-guide"]');
    return { last: r(paras[paras.length - 1]), btn: r(btn), viewH: window.innerHeight, scrollH: document.documentElement.scrollHeight, maxScroll: document.documentElement.scrollHeight - window.innerHeight, sw: document.documentElement.scrollWidth, iw: window.innerWidth };
  });
  for (const [w, hgt] of Object.entries(sizes)) {
    await page.setViewportSize({ width: Number(w), height: hgt });
    await page.evaluate(() => window.scrollTo(0, 0));
    const top = await rectsConsent();
    await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
    await page.waitForTimeout(150);
    const bottom = await page.evaluate(() => { const ps = [...document.querySelectorAll('[data-testid="screen-consent"] .cap-consent p')]; const last = ps[ps.length - 1].getBoundingClientRect(); const btn = document.querySelector('[data-testid="start-guide"]').getBoundingClientRect(); return { lastBottom: last.bottom, btnTop: btn.top, btnBottom: btn.bottom, viewH: window.innerHeight }; });
    check(`consent at ${w}px: after scrolling to the end, the last notice line (bottom ${bottom.lastBottom.toFixed(1)}) is at or above the Start button (top ${bottom.btnTop.toFixed(1)})`, bottom.lastBottom <= bottom.btnTop, JSON.stringify(bottom));
    check(`consent at ${w}px: the button is fully on screen when scrolled to the end, and the notice is not covered even before scrolling`, bottom.btnBottom <= bottom.viewH + 0.5 && top.last.bottom <= top.btn.top, JSON.stringify(top.last) + JSON.stringify(top.btn));
    check(`consent at ${w}px: no sideways scroll`, top.sw <= top.iw);
    await shot(`01-consent-bottom-v2-${w}.png`);
    await page.evaluate(() => { const ps = document.querySelectorAll('[data-testid="screen-consent"] .cap-consent p'); ps[ps.length - 1].scrollIntoView({ block: 'center' }); });
    await shot(`01-consent-lastline-v2-${w}.png`);
  }
  await page.setViewportSize({ width: 390, height: 844 });
  await page.evaluate(() => window.scrollTo(0, 0));
  await shot('01-consent-draft-v2-390.png');
  check('Start is disabled until consent and the safety acknowledgement are ticked', await page.getByTestId('start-guide').isDisabled());
  await page.getByTestId('consent-box').check();
  check('consent alone does not enable Start', await page.getByTestId('start-guide').isDisabled());
  await page.getByTestId('decline').click();
  await page.getByTestId('screen-start').waitFor();
  check('decline: no session, upload or any write request was sent', !reqs.some(r => !r.startsWith('GET ')), reqs.join(' | '));
  check('decline: no DB rows and no files', count('SELECT count(*) FROM capture.capture_sessions') === 0 && count('SELECT count(*) FROM capture.photos') === 0 && filesUnder(storageDir) === 0);
  check('decline: the screen says nothing was saved', (await body()).includes('Nothing was saved.'));

  // ---- consent, then the walk
  await page.getByLabel('Property address').fill('123 Test Street, Raleigh NC');
  await page.getByRole('button', { name: 'Continue' }).click();
  await page.getByTestId('consent-box').check();
  await page.getByTestId('ground-box').check();
  // LOW-2: at 320x568 the inspector has scrolled to Start, then to "take front". Shot 1 must reset scroll so the street-view note is in view on first paint.
  await page.setViewportSize({ width: 320, height: 568 });
  await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
  await page.waitForTimeout(100);
  await page.getByTestId('start-guide').click();
  await page.getByTestId('screen-intro').waitFor();
  check('consent: the session was created only after consent (1 row, consent recorded)', count("SELECT count(*) FROM capture.capture_sessions WHERE consent_given AND consent_at IS NOT NULL AND ground_safety_ack_at IS NOT NULL") === 1);
  check('no photo was sent before consent', !reqs.some(r => r.startsWith('PUT ')) && reqs.findIndex(r => r.startsWith('POST /api/capture/sessions')) >= 0);
  await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
  await page.waitForTimeout(100);
  await page.getByTestId('take-front').click();
  await page.getByTestId('screen-coach').waitFor();
  const noteView = await page.evaluate(() => {
    const el = document.querySelector('[data-testid="plan-note-shot"]');
    const b = el.getBoundingClientRect();
    return { top: b.top, bottom: b.bottom, viewH: window.innerHeight, scrollY: window.scrollY, text: el ? el.textContent : '' };
  });
  check('at 320x568, shot 1 first paint shows the street-view left/right note in the viewport (scroll reset after consent and intro)',
    noteView.scrollY === 0 && noteView.top >= 0 && noteView.bottom <= noteView.viewH + 0.5
    && noteView.text === 'Left and right are as you see them from the street, facing the front of the house.',
    JSON.stringify(noteView));
  await shot('02-shot-guide-1-plan-note-320x568.png');
  await page.setViewportSize({ width: 390, height: 844 });

  // HEIC and a portrait photo are stopped on the phone, before anything is sent
  const putsBefore = reqs.filter(r => r.startsWith('PUT ')).length;
  await page.getByTestId('library-input').setInputFiles(F('fake.heic'));
  await page.getByTestId('screen-heic').waitFor();
  check('HEIC: shows the "take it as JPEG" screen and sends nothing', reqs.filter(r => r.startsWith('PUT ')).length === putsBefore);
  await page.getByRole('button', { name: /JPEG|again/i }).first().click().catch(() => {});
  await page.getByTestId('screen-coach').waitFor();
  await cam().setInputFiles(F('portrait.jpg'));
  await page.getByTestId('result-fail').waitFor();
  check('portrait photo: blocked on the phone with the "turn your phone sideways" message, nothing sent', reqs.filter(r => r.startsWith('PUT ')).length === putsBefore && /sideways|landscape/i.test(await body()));
  await page.getByTestId('retake').click();
  await page.getByTestId('screen-coach').waitFor();

  const send = async (name) => { await cam().setInputFiles(F(name)); };
  // photo 1 is taken with no signal: it is kept on the phone, the walk goes on, and it is sent when the signal returns
  await ctx.setOffline(true);
  await send('walk_1.jpg');
  await page.getByText('Photo 2 of 8').first().waitFor({ timeout: 30000 });
  check('offline: the photo waits on the phone, the walk goes on, and the screen says so', /waiting to send|will send|no signal/i.test(await body()) && count('SELECT count(*) FROM capture.photos') === 0, (await body()).slice(0, 0));
  await shot('02b-offline-waiting-v2-390.png');
  await ctx.setOffline(false);
  const t0 = Date.now();
  while (count('SELECT count(*) FROM capture.photos') < 1 && Date.now() - t0 < 60000) await page.waitForTimeout(500);
  check('offline: when the signal returns the queued photo is sent and stored', count('SELECT count(*) FROM capture.photos WHERE shot_no = 1 AND is_current') === 1);
  await send('walk_2.jpg');
  await page.getByText('Photo 3 of 8').first().waitFor({ timeout: 30000 });
  await shot('02-shot-guide-3-of-8-v2-390.png');
  check('shot 3 (Right side): the current marker is on the viewer\'s right of the house, shot 7 on the left', await page.evaluate(() => {
    const cur = document.querySelector('.cap-station--current'); const all = [...document.querySelectorAll('svg.cap-progress__plan circle.cap-station')];
    return all.length === 8 && Number(cur.getAttribute('cx')) > 100 && Number(all[6].getAttribute('cx')) < 100 && Number(all[0].getAttribute('cy')) > Number(all[4].getAttribute('cy'));
  }));
  check('the shot screen shows the street-view left/right note as visible text, with Framing tips closed', await page.getByTestId('plan-note-shot').isVisible()
    && (await page.getByTestId('plan-note-shot').innerText()) === 'Left and right are as you see them from the street, facing the front of the house.'
    && !(await page.locator('details.cap-details').evaluate(d => d.open)));
  check('mid-capture: the guide shows the photo number, the tip and the safety line', /Photo 3 of 8/.test(await body()) && (await page.getByTestId('shot-tip').innerText()).length > 20 && (await body()).includes('ground'));
  // a blurry photo for shot 3: the result sheet says what to do
  await send('blurry.jpg');
  await page.getByTestId('result-fail').waitFor({ timeout: 30000 });
  check('a blurry photo shows the retake sheet with a plain reason', /blur/i.test(await page.getByTestId('result-fail').innerText()) || (await page.locator('[data-reason]').count()) > 0);
  await shot('03-retake-sheet-v2-390.png');
  await page.getByTestId('use-anyway').click();           // Tech Q10: "use anyway" exists on a fail; the shot is listed for retake at the end
  let sawOverlap = false;
  // walk_4 no longer overlaps the blurry stand-in for photo 3: the sheet says so, and we carry on ("use anyway"), as a tired inspector might
  for (const [n, name] of [[4, 'walk_4.jpg'], [5, 'walk_5.jpg'], [6, 'walk_6.jpg'], [7, 'walk_7.jpg'], [8, 'walk_8.jpg']]) {
    await page.getByTestId('screen-coach').waitFor({ timeout: 30000 });
    await page.getByText(`Photo ${n} of 8`).first().waitFor({ timeout: 30000 });
    await send(name);
    const first = await Promise.race([page.getByTestId('result-fail').waitFor({ timeout: 30000 }).then(() => 'fail'), page.getByText(`Photo ${n + 1} of 8`).first().waitFor({ timeout: 30000 }).then(() => 'next'), n === 8 ? page.getByTestId('screen-refs').waitFor({ timeout: 30000 }).then(() => 'next') : new Promise(() => {})]);
    if (first === 'fail') {
      if (/overlap/i.test(await body())) sawOverlap = true;
      if (n === 4) await shot('03b-overlap-sheet-v2-390.png');
      await page.getByTestId('use-anyway').click();
    }
  }
  check('the overlap failure (photo 4 against the blurry photo 3) is explained in plain words', sawOverlap);
  await page.getByTestId('screen-refs').waitFor({ timeout: 30000 });
  await shot('04-measured-lengths-v2-390.png');
  await page.getByTestId('refs-continue').click();
  await page.getByTestId('screen-review').waitFor({ timeout: 30000 });
  const rows = await page.getByTestId('recapture-item').evaluateAll(els => els.map(e => e.getAttribute('data-shot') + ':' + e.getAttribute('data-severity')));
  check('the recapture list names the failing shot (3) for retake', rows.some(r => r === '3:fail'), rows.join(','));
  await shot('05-recapture-list-v2-390.png');
  // LOW-2: the Finish button never overlaps a card, at any width, on first paint
  for (const [w, hgt] of Object.entries(sizes)) {
    await page.setViewportSize({ width: Number(w), height: hgt });
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.waitForTimeout(100);
    const g = await page.evaluate(() => {
      const y = window.scrollY, pr = (el) => { const b = el.getBoundingClientRect(); return { top: b.top + y, bottom: b.bottom + y }; };
      const cards = [...document.querySelectorAll('[data-testid="recapture-item"]')].map(pr); const fin = pr(document.querySelector('[data-testid="finish"]'));
      return { cards, fin, sw: document.documentElement.scrollWidth, iw: window.innerWidth };
    });
    check(`recapture at ${w}px: ${g.cards.length} cards, none overlaps Finish on first paint (last card bottom ${Math.max(...g.cards.map(c => c.bottom)).toFixed(0)} <= Finish top ${g.fin.top.toFixed(0)})`, g.cards.length >= 2 && g.cards.every(c => c.bottom <= g.fin.top) && g.sw <= g.iw, JSON.stringify(g));
    if (w !== '390') await shot(`05-recapture-list-v2-${w}.png`);
  }
  await page.setViewportSize({ width: 390, height: 844 });
  await page.evaluate(() => window.scrollTo(0, 0));
  await shot('05-recapture-list-v2-390.png');
  check('"Use anyway" photos are marked on the recapture list and recorded with who/when/which checks',
    (await page.getByTestId('overridden-note').count()) === 2
    && count('SELECT count(*) FROM capture.photo_qc_overrides WHERE overridden_by_ref ~ \'^user:[0-9]+$\' AND array_length(failed_reasons, 1) >= 1 AND overridden_at IS NOT NULL') === 2);
  check('the withdrawal text is not on the review screen', !/start deleting|Delete these photos|wants these photos deleted/i.test(await body()));

  // retake shot 3 from the list, back to review, finish
  await page.getByRole('button', { name: /Retake Right side|Retake .*3|Retake/ }).first().click();
  await page.getByTestId('screen-coach').waitFor();
  await send('walk_3.jpg');
  await page.getByTestId('screen-review').waitFor({ timeout: 30000 });
  await page.waitForFunction(() => !document.querySelector('[data-testid="recapture-item"][data-shot="3"][data-severity="fail"]'), null, { timeout: 30000 });
  const after = await page.getByTestId('recapture-item').evaluateAll(els => els.map(e => e.getAttribute('data-shot') + ':' + e.getAttribute('data-severity')));
  check('after the retake, shot 3 is off the failing list', !after.includes('3:fail'), after.join(','));
  check('exactly one current photo per shot, 8 in all (the blurry one is kept as history, not current)', count('SELECT count(*) FROM capture.photos WHERE is_current AND shot_kind = \'standard\'') === 8);
  await page.getByTestId('finish').click();
  for (let i = 0; i < 3; i++) {
    if (await page.getByTestId('screen-done').count()) break;
    const dlg = page.getByRole('dialog');
    if (await dlg.count()) await dlg.getByRole('button', { name: /anyway/i }).click();
    await page.waitForTimeout(600);
  }
  await page.getByTestId('screen-done').waitFor({ timeout: 30000 });
  check('finish after 8 shots: the session is submitted', count("SELECT count(*) FROM capture.capture_sessions WHERE status = 'submitted'") === 1);
  await shot('06-done-v2-390.png');
  check('only the app origin was contacted (no outside request)', outside.length === 0, outside.join(' '));
  check('no uncaught page errors', consoleErrors.length === 0, consoleErrors.join(' | '));
  check('the browser sent original file bytes (the stored photo hashes match the fixtures)', (() => {
    const crypto = require('node:crypto');
    const shas = pg.psql('capture_dev', "SELECT sha256 FROM capture.photos WHERE is_current ORDER BY shot_no").trim().split('\n');
    const want = ['walk_1.jpg', 'walk_2.jpg', 'walk_3.jpg', 'walk_4.jpg', 'walk_5.jpg', 'walk_6.jpg', 'walk_7.jpg', 'walk_8.jpg'].map(n => crypto.createHash('sha256').update(fs.readFileSync(F(n))).digest('hex'));
    return shas.join() === want.join();
  })());
} catch (e) {
  fail++; console.log('FAIL  e2e crashed: ' + (e && e.stack || e)); try { console.log('--- page text ---\n' + (await pageRef.locator('body').innerText()).slice(0, 800)); } catch { /* ignore */ } console.log('--- server log tail ---\n' + slog.slice(-1500));
} finally { await cleanup(); }
console.log(`\n${pass} passed, ${fail} failed. Screenshots: ${SHOTS_DIR}`);
process.exit(fail ? 1 : 0);
