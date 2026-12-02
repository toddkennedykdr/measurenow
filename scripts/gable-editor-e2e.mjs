// MN-06 part 2: inspector gable editor, browser end to end (headless Chromium) against the BUILT app and server,
// a throwaway LOCAL Postgres, synthetic photos and synthetic traces only. Every outbound fetch is stubbed.
// A few states the real engine cannot reach in plan mode (each 400 code, a stuffed provisional payload, a pitch
// warning) are served by intercepting the app's own /api/capture responses in the browser; everything else is real.
//   npm run build
//   CAPTURE_SCHEMA_PG_BIN=<dir with initdb> PHOTO_QC_VENV_PYTHON=<venv>/bin/python PLAYWRIGHT_CORE=<path to playwright-core> \
//     GABLE_SCREENS=/workspace/mn-p1/screens/mn06-editor node scripts/gable-editor-e2e.mjs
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
const SHOTS_DIR = process.env.GABLE_SCREENS || path.join(os.tmpdir(), 'mn06-editor-screens');
const CHROME = process.env.CHROME_PATH || '/usr/bin/google-chrome';
fs.mkdirSync(SHOTS_DIR, { recursive: true });

let pass = 0, fail = 0;
const check = (name, ok, detail = '') => { if (ok) pass++; else fail++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail && !ok ? '  - ' + detail : ''}`); };

const work = fs.mkdtempSync(path.join(os.tmpdir(), 'mn06-e2e-'));
const fx = path.join(work, 'fx');
execFileSync(PY, [path.join(root, 'scripts/capture/make_fixtures.py'), fx], { stdio: 'pipe' });
const photo = (n) => fs.readFileSync(path.join(fx, n));
const pg = startLocalPg({ databases: ['app_dev', 'capture_dev'], migrate: ['capture_dev'] });
const storageDir = path.join(work, 'originals');
// the engine worker fails (-> 503) while this file exists; the photo checks keep working
const BREAK = path.join(work, 'break-gable');
const wrapper = path.join(work, 'py.sh');
fs.writeFileSync(wrapper, `#!/bin/sh\ncase "$1" in *gable_worker.py) [ -f '${BREAK}' ] && exit 1 ;; esac\nexec '${PY}' "$@"\n`, { mode: 0o755 });

const env = (port, extra) => ({
  PATH: process.env.PATH, HOME: process.env.HOME, LANG: 'en_US.UTF-8', NODE_ENV: 'production', SESSION_SECRET: 'e2e-test-only', PORT: String(port),
  DATABASE_URL: pg.url('app_dev'), GOOGLE_SOLAR_API_KEY: 'test-not-a-key', ANTHROPIC_API_KEY: '', RESEND_API_KEY: '', JN_API_KEY: '',
  CAPTURE_DATABASE_URL: pg.url('capture_dev'), CAPTURE_PROPERTY_SALT: 'e2e-only-salt-0123456789', CAPTURE_STORAGE_DIR: storageDir, PHOTO_QC_PYTHON: wrapper,
  PHOTO_QC_TIMEOUT_MS: '60000', EMBED_PARENT_ORIGINS: '', ...extra,
});
const servers = [];
async function boot(port, extra) {
  const srv = spawn(process.execPath, ['-r', path.join(root, 'scripts/fetch-stub.cjs'), path.join(root, 'dist-server/index.js')], { cwd: work, env: env(port, extra) });
  let log = ''; srv.stdout.on('data', d => { log += d; }); srv.stderr.on('data', d => { log += d; });
  servers.push(srv);
  const base = `http://127.0.0.1:${port}`;
  for (let i = 0; i < 100; i++) { try { await fetch(base + '/api/auth/me'); break; } catch { await new Promise(r => setTimeout(r, 200)); } }
  return { base, log: () => log };
}
let ipN = 0, ipB = 0;
function client(base) {
  let cookie = '';
  const call = async (method, p, { json, body, headers = {} } = {}) => {
    const h = { ...headers, 'x-forwarded-for': `198.51.100.${(ipN++ % 250) + 1}`, ...(cookie ? { cookie } : {}) };
    if (json !== undefined) h['content-type'] = 'application/json';
    const r = await fetch(base + p, { method, headers: h, body: json !== undefined ? JSON.stringify(json) : body });
    const sc = r.headers.get('set-cookie'); if (sc) cookie = sc.split(';')[0];
    const text = await r.text(); let data = null; try { data = JSON.parse(text); } catch { /* not JSON */ }
    return { status: r.status, data, text };
  };
  return { call, login: async (u) => (await call('POST', '/api/auth/login', { json: { username: u, password: 'fake-test-pass-1234' } })).status };
}
const CONSENT = { address: '45 Synthetic Lane, Raleigh NC', consentGiven: true, groundAck: true, consentSource: 'in_app_checkbox', consentTextVersion: 'mn-04-consent-v0.1-proposal' };
const REFS = [{ role: 'primary_scale', shotNo: 1, edgeTag: 'front_eave', method: 'tape', value: 480 }, { role: 'pitch_inclinometer', shotNo: 3, method: 'inclinometer', value: 6 }];
// a 40 ft x 30 ft (drip edge) symmetric gable in plan units
const PLAN = (extra = [], ridgeY = 45) => ({ polylines: [
  { edgeClass: 'eave', side: 'front', points: [[10, 30], [90, 30]] },
  { edgeClass: 'eave', side: 'back', points: [[90, 90], [10, 90]] },
  { edgeClass: 'ridge', points: [[10, ridgeY + 15], [90, ridgeY + 15]] }, ...extra] });
const fmt1 = (n) => n.toLocaleString('en-US', { minimumFractionDigits: 1, maximumFractionDigits: 1 });

let browser, dbgPage;
const cleanup = async () => { try { await browser?.close(); } catch { /* ignore */ } for (const s of servers) { s.kill('SIGTERM'); } await new Promise(r => setTimeout(r, 500)); for (const s of servers) s.kill('SIGKILL'); pg.stop(); };

try {
  const hash = bcrypt.hashSync('fake-test-pass-1234', 10);
  pg.psql('app_dev', `SELECT 1`);
  const on = await boot(4341, { CAPTURE_UX_ENABLED: '1', CAPTURE_STORAGE_ENV: 'test' });
  pg.psql('app_dev', `INSERT INTO users (username, password_hash, name, role) VALUES ('inspector1', '${hash}', 'Test Inspector', 'user'), ('inspector2', '${hash}', 'Other Inspector', 'user'), ('office1', '${hash}', 'Test Office', 'admin') ON CONFLICT DO NOTHING`);
  const api = client(on.base);
  check('api: inspector1 login', (await api.login('inspector1')) === 200);
  async function newSession({ refs = REFS, plan = null, shots = [1, 3] } = {}) {
    const mk = await api.call('POST', '/api/capture/sessions', { json: CONSENT });
    const sid = mk.data.id;
    for (const n of shots) {
      const r = await api.call('PUT', `/api/capture/sessions/${sid}/photos?shot=${n}`, { body: photo(`walk_${n}.jpg`), headers: { 'content-type': 'image/jpeg' } });
      if (r.status !== 201) throw new Error(`upload ${n}: ${r.status}`);
    }
    if (refs) await api.call('PUT', `/api/capture/sessions/${sid}/references`, { json: { items: refs } });
    let built = null;
    if (plan) built = await api.call('POST', `/api/capture/sessions/${sid}/gable`, { json: { input: 'plan', plan } });
    return { sid, built };
  }

  browser = await chromium.launch({ executablePath: CHROME, headless: true, args: ['--no-sandbox'] });
  async function newCtx(user, width = 390) {
    const heights = { 390: 844, 360: 740, 320: 568 };
    const ctx = await browser.newContext({ viewport: { width, height: heights[width] }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, serviceWorkers: 'block' });
    await ctx.route('**/api/**', route => route.continue({ headers: { ...route.request().headers(), 'x-forwarded-for': `203.0.113.${(ipB++ % 250) + 1}` } }));
    await ctx.route(/^https:\/\/fonts\.(googleapis|gstatic)\.com\//, route => route.abort());
    const lr = await ctx.request.post(on.base + '/api/auth/login', { data: { username: user, password: 'fake-test-pass-1234' }, headers: { 'x-forwarded-for': `192.0.2.${(ipB++ % 250) + 1}` } });
    const page = await ctx.newPage();
    const reqs = [], outside = [], errors = [];
    page.on('request', r => {
      const u = new URL(r.url());
      if (u.hostname !== '127.0.0.1' && !/^fonts\.(googleapis|gstatic)\.com$/.test(u.hostname) && !r.url().startsWith('data:') && !r.url().startsWith('blob:')) outside.push(r.url());
      if (u.pathname.startsWith('/api/capture')) reqs.push({ method: r.method(), path: u.pathname.replace(/[0-9a-f-]{36}/g, ':id'), body: r.postData() });
    });
    page.on('pageerror', e => errors.push(String(e)));
    return { ctx, page, reqs, outside, errors, loginStatus: lr.status() };
  }
  const open = async (page, sid) => { await page.goto(`${on.base}/capture?session=${sid}&view=gable`); await page.getByTestId('gable-editor').waitFor({ timeout: 15000 }); await page.getByTestId('screen-loading').waitFor({ state: 'detached', timeout: 15000 }).catch(() => {}); };
  const text = (page) => page.getByTestId('gable-editor').innerText();
  const shot = (page, name) => page.screenshot({ path: path.join(SHOTS_DIR, name), fullPage: true });
  const settle = async (page) => { await page.waitForTimeout(150); await page.getByTestId('loading').waitFor({ state: 'detached', timeout: 20000 }).catch(() => {}); };
  const BANNED = /provisional|verified|Needs review|not verified numbers|no pressure/i;
  const noScroll = (page) => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);

  // ======================================================= A. empty -> trace on a plan -> complete (all through the UI)
  console.log('# A. empty state, plan tracing, complete result');
  const A = await newSession({ refs: null });
  const I = await newCtx('inspector1');
  check('browser login (fake local staff account)', I.loginStatus === 200);
  let page = I.page;
  dbgPage = page;
  for (const w of [320, 360, 390]) {
    await page.setViewportSize({ width: w, height: { 390: 844, 360: 740, 320: 568 }[w] });
    await open(page, A.sid);
    await page.getByTestId('screen-empty').waitFor();
    if (w === 320) {
      const t = await text(page);
      check('404 gable_not_built -> empty state with the spec copy', t.includes('No gable drawing yet') && t.includes('Trace the roof edges and enter a measured eave length and pitch to measure this gable.'));
      check('empty state: one primary action "Trace on a plan", no photo tracing', (await page.getByRole('button', { name: 'Trace on a plan' }).count()) === 1 && !/Trace on photos/.test(t));
      check('empty state: no numbers', !/\d/.test(t.replace('(919) 977-4074', '')));
    }
    check(`empty at ${w}: no sideways scroll`, await noScroll(page));
    await shot(page, `01-empty-${w}.png`);
  }
  await page.getByTestId('trace-plan').click();
  await page.getByTestId('screen-trace').waitFor();
  let t = await text(page);
  check('trace view: only Eave, Rake, Ridge line types', (await page.getByTestId(/^type-/).count()) === 3 && !/\bHip\b|\bValley\b/.test(t));
  check('trace view: full ground-only safety line', t.includes('Measure from the ground only. Do not climb, and do not get on the roof.'));
  check('trace view: no "Trace on photos" control', !t.includes('Trace on photos'));
  // measure the canvas on every tap: clicking a chip can scroll the page
  const tap = async (px, py) => { const tc = await page.getByTestId('trace-canvas').boundingBox(); await page.mouse.click(tc.x + tc.width * px / 100, tc.y + tc.height * (1 - py / 75)); };
  await page.getByTestId('type-eave').click(); await page.getByTestId('side-front').click();
  await tap(10, 15); await tap(90, 15);
  await page.getByTestId('side-back').click();
  await tap(10, 60); await tap(90, 60);
  await page.getByTestId('type-ridge').click();
  await tap(10, 37.5); await tap(90, 37.5);
  check('three traces drawn, each labelled with its type', (await page.getByTestId('trace-line').count()) === 3 && (await page.getByTestId('trace-list').innerText()).includes('Eave (Front)') && (await page.getByTestId('trace-list').innerText()).includes('Ridge'));
  check('trace patterns differ by type (not colour only)', (await page.locator('[data-testid="trace-line"][data-class="ridge"] polyline').getAttribute('stroke-dasharray')) === '14 6'
    && (await page.locator('[data-testid="trace-line"][data-class="eave"] polyline').first().getAttribute('stroke-dasharray')) === null);
  // local undo/redo of a trace: no API call
  const before = I.reqs.length;
  await page.getByTestId('type-rake').click(); await tap(30, 20); await tap(30, 30);
  check('a fourth (rake) trace drawn', (await page.getByTestId('trace-line').count()) === 4);
  await page.getByTestId('undo').click();
  check('undo removes the last trace locally', (await page.getByTestId('trace-line').count()) === 3);
  await page.getByTestId('redo').click();
  check('redo puts it back', (await page.getByTestId('trace-line').count()) === 4);
  const del4 = page.getByRole('button', { name: 'Delete line 4' });
  check('Delete aria-label is "Delete line N" (1-based, matching the visible line numbers)', (await del4.getAttribute('aria-label')) === 'Delete line 4' && (await page.getByRole('button', { name: 'Delete line 1' }).count()) === 1);
  await del4.click();
  check('delete one polyline', (await page.getByTestId('trace-line').count()) === 3);
  check('trace undo/redo/delete made no API call', I.reqs.length === before);
  await page.getByLabel('Feet', { exact: true }).fill('40');
  await page.getByLabel('Rise per 12', { exact: true }).fill('6');
  for (const w of [320, 360, 390]) { await page.setViewportSize({ width: w, height: { 390: 844, 360: 740, 320: 568 }[w] }); await page.waitForTimeout(100); check(`trace at ${w}: no sideways scroll`, await noScroll(page)); await shot(page, `02-trace-${w}.png`); }
  // the canvas moved with the viewport; the traces are already drawn
  await page.getByTestId('measure').click();
  await page.getByTestId('screen-results').waitFor({ timeout: 30000 });
  await settle(page);
  const put = I.reqs.find(r => r.method === 'PUT' && r.path.endsWith('/references'));
  const post = I.reqs.find(r => r.method === 'POST' && r.path.endsWith('/gable'));
  const pb = JSON.parse(post?.body || '{}');
  check('Measure this roof: PUT references (eave 480 in tape on front_eave, pitch 6) then POST', !!put && JSON.parse(put.body).items.some(i => i.role === 'primary_scale' && i.value === 480 && i.edgeTag === 'front_eave') && JSON.parse(put.body).items.some(i => i.role === 'pitch_inclinometer' && i.value === 6));
  check('POST body is plan mode only: {input:"plan", plan:{polylines}}', pb.input === 'plan' && Array.isArray(pb.plan?.polylines) && pb.plan.polylines.length === 3 && !('traces' in pb) && pb.plan.polylines.filter(l => l.edgeClass === 'eave').every(l => l.side));
  let rep = (await api.call('GET', `/api/capture/sessions/${A.sid}/gable`)).data;
  t = await text(page);
  check('complete: title "Gable measurement"', rep.status === 'complete' && t.includes('Gable measurement') && !t.includes('Incomplete'));
  check('complete: total area and squares exactly as the API returned them', t.includes(`${fmt1(rep.total_area_sqft)} sq ft`) && t.includes(`${rep.squares.toFixed(2)} squares`), `${rep.total_area_sqft} ${rep.squares}`);
  check('complete: per-plane area and pitch from the API', rep.facets.every(f => t.includes(`${fmt1(f.area_sqft)} sq ft`)) && t.includes('Front plane') && t.includes('Back plane') && t.includes('6/12'));
  check('complete: plane labels have no compass words', !t.includes('(south)') && !t.includes('(north)') && !/Front plane \(|Back plane \(/.test(t));
  check('while capturing: Change is available on the references panel', (await page.getByTestId('refs-change').count()) === 1);
  check('complete: edge labels from the API, measured eave marked', rep.edges.every(e => t.includes(e.label)) && (await page.getByTestId('edges').innerText()).includes('Measured'));
  check('complete: no warning banner', (await page.getByTestId('warning-banner').count()) === 0);
  check('complete: sketch drawn from JSON (7 lines), labelled', (await page.getByTestId('sketch-line').count()) === 7 && (await page.getByTestId('sketch').innerText()).includes(rep.edges[0].label));
  check('no "provisional"/"verified"/"Needs review" on screen', !BANNED.test(t));
  check('Export JSON is a staff download of the export route', (await page.getByTestId('export').getAttribute('href')).endsWith('/gable/export'));
  for (const w of [320, 360, 390]) {
    await page.setViewportSize({ width: w, height: { 390: 844, 360: 740, 320: 568 }[w] }); await page.waitForTimeout(150);
    const boxes = await page.locator('[data-vertex]').evaluateAll(els => els.map(e => { const b = e.getBoundingClientRect(); return [b.width, b.height]; }));
    const sk = await page.getByTestId('sketch').boundingBox();
    const inside = await page.locator('[data-vertex]').evaluateAll((els, s) => els.every(e => { const b = e.getBoundingClientRect(); return b.left >= s.x - 0.5 && b.right <= s.x + s.width + 0.5 && b.top >= s.y - 0.5 && b.bottom <= s.y + s.height + 0.5; }), sk);
    check(`hit targets at ${w}: 6 vertices, each >= 48x48 px and inside the drawing`, boxes.length === 6 && boxes.every(([bw, bh]) => bw >= 48 && bh >= 48) && inside, JSON.stringify(boxes));
    check(`results at ${w}: no sideways scroll`, await noScroll(page));
    await shot(page, `03-complete-${w}.png`);
  }
  check('vertex screen-reader name', (await page.getByTestId('vertex-S0').getAttribute('aria-label')) === 'Front left eave point, S0.');
  check('zoom controls present', (await page.getByRole('button', { name: 'Zoom in' }).count()) === 1 && (await page.getByRole('button', { name: 'Fit' }).count()) === 1);
  await page.getByRole('button', { name: 'Zoom in' }).click(); await page.getByRole('button', { name: 'Fit' }).click();

  // ---- arrow-key nudge (non-drag), local undo/redo, save, saved undo
  console.log('# arrow nudge, undo, redo, save');
  const v1 = rep.graphVersion;
  const s1 = rep.vertices.S1.xyz;
  await page.getByTestId('vertex-S1').focus();
  await page.keyboard.press('ArrowRight'); await page.keyboard.press('ArrowRight');
  check('arrow keys select the point and show the nudge panel with the step size', (await page.getByTestId('nudge-panel').innerText()).includes('Selected: S1') && (await page.getByTestId('nudge-step').innerText()).includes('0.5 ft'));
  check('nudging made no API call yet', !I.reqs.some(r => r.method === 'PATCH'));
  check('an unsaved move hides the API length labels on the edges it touches (no stale numbers), others keep theirs',
    !/\d/.test(await page.locator('[data-edge="S0|S1"]').textContent()) && !/\d/.test(await page.locator('[data-edge="R1|S1"]').textContent()) && /\d/.test(await page.locator('[data-edge="N0|N1"]').textContent()));
  await page.getByTestId('undo').click();
  await page.getByTestId('redo').click();
  await page.getByTestId('undo').click();
  await page.getByTestId('undo').click();
  check('local undo back to the saved point disables Save moves', await page.getByTestId('save-moves').isDisabled());
  await page.getByTestId('redo').click(); await page.getByTestId('redo').click();
  check('redo twice re-enables Save moves', await page.getByTestId('save-moves').isEnabled());
  await page.getByTestId('save-moves').click();
  await page.waitForResponse(r => r.request().method() === 'PATCH'); await settle(page);
  const patch1 = I.reqs.filter(r => r.method === 'PATCH').at(-1);
  const p1 = JSON.parse(patch1.body);
  check('PATCH: baseVersion + only the changed point, feet [x,y,z], no photoId', p1.baseVersion === v1 && Object.keys(p1.moves).join() === 'S1'
    && Math.abs(p1.moves.S1[0] - (s1[0] + 1)) < 1e-9 && p1.moves.S1[1] === s1[1] && p1.moves.S1[2] === s1[2] && !('photoId' in p1), patch1.body);
  rep = (await api.call('GET', `/api/capture/sessions/${A.sid}/gable`)).data;
  t = await text(page);
  check('after a move that disagrees with the measured eave: API is provisional AND still carries numbers', rep.status === 'provisional' && typeof rep.squares === 'number' && rep.facets.length === 2);
  check('... screen is Incomplete with the reason and NO computed numbers', t.includes('Incomplete — this roof is not measured yet') && t.includes('The drawing no longer agrees with a measured length or pitch.')
    && !t.includes('sq ft') && !/squares/i.test(t) && !t.includes(fmt1(rep.total_area_sqft)) && !t.includes(rep.squares.toFixed(2)) && (await page.getByTestId('numbers').count()) === 0
    && !rep.edges.some(e => (t.includes(e.label))), t.slice(0, 300));
  check('... the outline is still drawn from JSON, unlabelled, and editable', (await page.getByTestId('sketch-line').count()) === 7 && (await page.locator('[data-vertex]').count()) === 6 && !/\d'/.test(await page.getByTestId('sketch').innerText()));
  check('... the moved point shows a "Moved" mark', (await page.getByTestId('moved-S1').count()) === 1);
  check('... typed references still show', (await page.getByTestId('refs-typed').innerText()).includes('40 ft 0 in'));
  check('no "provisional" label on the Incomplete screen', !BANNED.test(t));
  for (const w of [320, 360, 390]) { await page.setViewportSize({ width: w, height: { 390: 844, 360: 740, 320: 568 }[w] }); await page.waitForTimeout(150); await shot(page, `04-incomplete-after-edit-${w}.png`); }
  // saved undo: a new PATCH with provenance.previous
  await page.getByTestId('undo').click();
  await page.waitForResponse(r => r.request().method() === 'PATCH'); await settle(page);
  const p2 = JSON.parse(I.reqs.filter(r => r.method === 'PATCH').at(-1).body);
  check('saved undo: PATCH with baseVersion = current version and moves = provenance.previous', p2.baseVersion === v1 + 1 && JSON.stringify(p2.moves.S1) === JSON.stringify(s1), JSON.stringify(p2));
  rep = (await api.call('GET', `/api/capture/sessions/${A.sid}/gable`)).data;
  await page.getByTestId('screen-results').waitFor();
  check('after saved undo the result is complete again and numbers return', rep.status === 'complete' && (await text(page)).includes(`${rep.squares.toFixed(2)} squares`));

  // ---- loupe while dragging; release saves
  console.log('# drag + loupe');
  await page.setViewportSize({ width: 390, height: 844 }); await page.waitForTimeout(150);
  const h0 = await page.getByTestId('vertex-S0').boundingBox();
  const cx0 = h0.x + h0.width / 2, cy0 = h0.y + h0.height / 2;
  await page.mouse.move(cx0, cy0); await page.mouse.down();
  await page.mouse.move(cx0 - 6, cy0 + 4, { steps: 3 });
  await page.mouse.move(cx0 - 12, cy0 + 8, { steps: 3 });
  const loupe = page.getByTestId('loupe');
  const lb = await loupe.boundingBox().catch(() => null);
  check('loupe appears while dragging, announced as "Magnified view of the selected point."', !!lb && (await loupe.getAttribute('aria-label')) === 'Magnified view of the selected point.');
  check('loupe sits near the thumb, not under it', !!lb && !(cx0 - 12 >= lb.x && cx0 - 12 <= lb.x + lb.width && cy0 + 8 >= lb.y && cy0 + 8 <= lb.y + lb.height));
  await shot(page, '05-drag-loupe-390.png');
  const patchesBefore = I.reqs.filter(r => r.method === 'PATCH').length;
  await page.mouse.up();
  await page.waitForResponse(r => r.request().method() === 'PATCH'); await settle(page);
  check('loupe goes away on release', (await page.getByTestId('loupe').count()) === 0);
  const p3 = JSON.parse(I.reqs.filter(r => r.method === 'PATCH').at(-1).body);
  check('release saves exactly the dragged point (no snapping to a grid)', I.reqs.filter(r => r.method === 'PATCH').length === patchesBefore + 1 && Object.keys(p3.moves).join() === 'S0'
    && p3.moves.S0[0] < rep.vertices.S0.xyz[0] && p3.moves.S0[1] < rep.vertices.S0.xyz[1] && p3.moves.S0[2] === rep.vertices.S0.xyz[2], JSON.stringify(p3));
  await page.getByTestId('undo').click(); await page.waitForResponse(r => r.request().method() === 'PATCH'); await settle(page);
  rep = (await api.call('GET', `/api/capture/sessions/${A.sid}/gable`)).data;
  check('saved undo after the drag restores the complete result', rep.status === 'complete');

  // ======================================================= B. 409 stale version: reload, re-apply, discard
  console.log('# B. 409 graph_version_conflict');
  await open(page, A.sid); await page.getByTestId('screen-results').waitFor();
  rep = (await api.call('GET', `/api/capture/sessions/${A.sid}/gable`)).data;
  const vB = rep.graphVersion;
  const other = await api.call('PATCH', `/api/capture/sessions/${A.sid}/gable/vertices`, { json: { baseVersion: vB, moves: { N1: [rep.vertices.N1.xyz[0] + 0.5, rep.vertices.N1.xyz[1], rep.vertices.N1.xyz[2]] }, reason: 'office check' } });
  check('setup: a newer version saved elsewhere', other.status === 200 && other.data.graphVersion === vB + 1);
  await page.getByTestId('vertex-S1').focus(); await page.keyboard.press('ArrowUp');
  await page.getByTestId('save-moves').click();
  await page.getByTestId('conflict').waitFor();
  t = await text(page);
  check('409: "This drawing was updated" with currentVersion', t.includes('This drawing was updated') && t.includes(`Someone saved a newer version of this drawing (version ${vB + 1}). Your unsaved moves were not applied.`));
  check('409: reload, re-apply and discard offered; no numbers shown', ['Reload the latest', 'Re-apply my moves', 'Discard my moves'].every(b => t.includes(b)) && (await page.getByTestId('numbers').count()) === 0 && !t.includes('sq ft'));
  for (const w of [320, 360, 390]) { await page.setViewportSize({ width: w, height: { 390: 844, 360: 740, 320: 568 }[w] }); await page.waitForTimeout(150); await shot(page, `06-conflict-${w}.png`); }
  await page.getByTestId('conflict-reload').click();
  await page.getByTestId('conflict-changes').waitFor();
  check('reload lists what changed (point and reason)', (await page.getByTestId('conflict-changes').innerText()).includes('Back right eave point, N1.') && (await page.getByTestId('conflict-changes').innerText()).includes('office check'));
  await page.getByTestId('conflict-reapply').click();
  await page.waitForResponse(r => r.request().method() === 'PATCH' && r.status() === 200); await settle(page);
  const pr = JSON.parse(I.reqs.filter(r => r.method === 'PATCH').at(-1).body);
  check('re-apply: PATCH with the new baseVersion and my move only', pr.baseVersion === vB + 1 && Object.keys(pr.moves).join() === 'S1', JSON.stringify(pr));
  check('conflict panel closed after re-apply', (await page.getByTestId('conflict').count()) === 0);
  rep = (await api.call('GET', `/api/capture/sessions/${A.sid}/gable`)).data;
  const other2 = await api.call('PATCH', `/api/capture/sessions/${A.sid}/gable/vertices`, { json: { baseVersion: rep.graphVersion, moves: { N0: [rep.vertices.N0.xyz[0] - 0.5, rep.vertices.N0.xyz[1], rep.vertices.N0.xyz[2]] } } });
  await page.getByTestId('vertex-S0').focus(); await page.keyboard.press('ArrowLeft');
  await page.getByTestId('save-moves').click();
  await page.getByTestId('conflict').waitFor();
  const nPatch = I.reqs.filter(r => r.method === 'PATCH').length;
  await page.getByTestId('conflict-discard').click();
  await page.getByTestId('conflict').waitFor({ state: 'detached' }); await settle(page);
  rep = (await api.call('GET', `/api/capture/sessions/${A.sid}/gable`)).data;
  check('discard: no PATCH, latest drawing kept, local move dropped', other2.status === 200 && I.reqs.filter(r => r.method === 'PATCH').length === nPatch
    && rep.graphVersion === other2.data.graphVersion && (await page.locator('[data-vertex]').count()) === 6 && ((await page.getByTestId('save-moves').count()) === 0 || await page.getByTestId('save-moves').isDisabled()),
    `${other2.status} ${rep.graphVersion} ${other2.data?.graphVersion} ${I.reqs.filter(r => r.method === 'PATCH').length - nPatch}`);

  // ======================================================= C. complete + warning (real) and pitch warning (mocked payload)
  console.log('# C. complete with a warning');
  const C = await newSession({ plan: PLAN([{ edgeClass: 'rake', points: [[40, 40], [40, 50]] }]) });
  check('setup: real build is complete with a rake_trace_off_corner warning', C.built.status === 201 && C.built.data.status === 'complete' && C.built.data.warnings.some(w => w.code === 'rake_trace_off_corner'), JSON.stringify(C.built.data?.warnings));
  await open(page, C.sid); await page.getByTestId('screen-results').waitFor();
  t = await text(page);
  check('complete + warning: numbers stay AND the "Check this result" banner shows', t.includes('Check this result') && t.includes('A warning came back with this measurement. Read the reason below. The numbers below are from the server. This is not a final signed-off measurement.')
    && t.includes('This rake does not start at an eave corner.') && t.includes(`${C.built.data.squares.toFixed(2)} squares`));
  for (const w of [320, 360, 390]) { await page.setViewportSize({ width: w, height: { 390: 844, 360: 740, 320: 568 }[w] }); await page.waitForTimeout(150); await shot(page, `07-complete-warning-${w}.png`); }
  const pitchWarn = { ...C.built.data, warnings: [{ code: 'photo_pitch_differs', shot: 3 }] };
  await page.route('**/gable', r => (r.request().method() === 'GET' ? r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(pitchWarn) }) : r.fallback()));
  await open(page, C.sid); await page.getByTestId('screen-results').waitFor();
  t = await text(page);
  check('complete + pitch warning: pitch banner text, reason with the shot, numbers visible', t.includes('The measured pitch and the drawing may not agree.') && t.includes('The photo-implied pitch differs slightly from the measured pitch. (shot 3)') && t.includes('squares'));
  await page.unroute('**/gable');

  // ======================================================= D. provisional (Incomplete) with partial numbers; unsupported shape
  console.log('# D. Incomplete states');
  const D = await newSession({ refs: [REFS[0]], plan: PLAN() });
  const dr = D.built.data;
  check('setup: no pitch -> provisional with partial numbers in the payload', dr.status === 'provisional' && dr.missing.includes('pitch_reference') && Object.keys(dr.partial || {}).length > 0, JSON.stringify(dr.partial));
  await open(page, D.sid); await page.getByTestId('screen-incomplete').waitFor();
  t = await text(page);
  // outside the typed-references panel (raw typed values may show) and the help line, the Incomplete screen has no digits at all
  const bare = t.replace(await page.getByTestId('refs-panel').innerText(), '').replace('(919) 977-4074', '');
  const partialNums = Object.values(dr.partial).filter(v => typeof v === 'number').flatMap(v => [fmt1(v), v.toFixed(2)]);
  check('provisional: title, missing-pitch reason in plain words', t.includes('Incomplete — this roof is not measured yet') && t.includes('A measured pitch is needed. Sight it from the ground on a gable end (the right or left side photo).'));
  check('provisional: none of the partial numbers, no digits outside typed refs, no sq ft / squares / pitch result, no raw code', !/\d/.test(bare) && partialNums.every(n => !bare.includes(n)) && !t.includes('sq ft') && !/squares/i.test(t) && !t.includes('pitch_reference') && (await page.getByTestId('numbers').count()) === 0, partialNums.join(','));
  check('provisional: typed eave still shows', (await page.getByTestId('refs-typed').innerText()).includes('40 ft 0 in'));
  check('provisional: the sketch is never loaded from sketch.svg', !I.reqs.some(r => r.path.endsWith('sketch.svg')) && (await page.getByTestId('gable-editor').locator('img, object, iframe, embed').count()) === 0);
  for (const w of [320, 360, 390]) { await page.setViewportSize({ width: w, height: { 390: 844, 360: 740, 320: 568 }[w] }); await page.waitForTimeout(150); await shot(page, `08-incomplete-partial-${w}.png`); }
  // stuffed provisional payload: every numeric field present, still nothing shown
  const stuffed = { ...C.built.data, status: 'provisional', blocking: [{ code: 'eaves_not_equal' }], warnings: [], squares: 77.77, total_area_sqft: 7777.7, lf_total: 4444.4,
    facets: [{ id: 'south', area_sqft: 3333.3, plan_area_sqft: 2222.2, pitch_x12: 9.99, pitch_degrees: 39.9 }], partial: { eave_length_ft: 55.55, plan_area_sqft: 6666.6 },
    edges: C.built.data.edges.map(e => ({ ...e, length_ft: 88.8, label: "88' 8\"" })), sketch: { ...C.built.data.sketch, lines: C.built.data.sketch.lines.map(l => ({ ...l, label: "88' 8\"" })), notes: ['Eave length 55\' 6" (measured)'] } };
  await page.route('**/gable', r => (r.request().method() === 'GET' ? r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(stuffed) }) : r.fallback()));
  await open(page, C.sid); await page.getByTestId('screen-incomplete').waitFor();
  t = await text(page);
  check('provisional payload stuffed with numbers: none of them render', !['77.77', '7,777.7', '4,444.4', '3,333.3', '2,222.2', '9.99', '55.55', '6,666.6', "88' 8", "55' 6"].some(n => t.includes(n)) && t.includes('The front and back eaves are not the same length in the drawing. Adjust the traces.'), t.slice(0, 400));
  await page.unroute('**/gable');
  const U = await newSession({ plan: PLAN([], 40) });
  check('setup: off-centre ridge -> provisional ridge_not_centered', U.built.data.status === 'provisional' && U.built.data.blocking.some(b => b.code === 'ridge_not_centered'));
  await open(page, U.sid); await page.getByTestId('screen-incomplete').waitFor();
  t = await text(page);
  check('unsupported shape: "This tool measures a simple gable only" + body, no numbers', t.includes('This tool measures a simple gable only') && t.includes('This screen cannot measure a hip roof, an L-shaped roof, or a roof with more than one pitch.') && !t.includes('sq ft'));
  await page.setViewportSize({ width: 390, height: 844 }); await shot(page, '09-unsupported-390.png');

  // ======================================================= E. every 400 code gets its copy (mocked responses), plus the fallback
  console.log('# E. 400 copy table');
  await open(page, C.sid); await page.getByTestId('screen-results').waitFor();
  const BUILD = {
    input_kind_invalid: 'The request did not say this is a plan trace.', plan_invalid: 'The plan drawing is not in a form we can use.', plan_eave_side_required: 'Each eave on the plan must be marked Front or Back.',
    traces_invalid: 'The traces are not in a form we can use.', trace_edge_class_invalid: 'That line type is not used on this gable tool. Use Eave, Rake, or Ridge only.',
    trace_points_invalid: 'This line needs at least two points.', trace_zero_length: 'This line has no length.', point_invalid: 'A point on this line is not valid.',
    trace_photo_unknown: 'This line is not tied to a photo in this session.', trace_photo_not_square_on: 'Photo traces must be on a front, back, or side photo taken straight on.',
    trace_rake_on_eave_photo: 'A rake cannot be traced on the front or back photo.', trace_eave_on_gable_photo: 'An eave or ridge cannot be traced on a gable-end photo.',
    plan_rake2_does_not_reach_ridge: 'Rake 3: This rake does not reach the ridge.', shots_invalid: 'The photo-to-shot list is not valid.',
    references_invalid: 'The measured length or pitch is not in a form we can use.', build_invalid: 'The saved drawing record is not in a form we can use.',
    gable_input_invalid: 'The drawing could not be used. Reload and try again, or call K&D Roofing at (919) 977-4074.', '': 'The drawing could not be used. Reload and try again, or call K&D Roofing at (919) 977-4074.',
    some_future_code: 'The drawing could not be used. Reload and try again, or call K&D Roofing at (919) 977-4074.',
  };
  for (const [code, want] of Object.entries(BUILD)) {
    await page.route('**/gable', r => (r.request().method() === 'POST' ? r.fulfill({ status: 400, contentType: 'application/json', body: JSON.stringify(code ? { error: code } : {}) }) : r.fallback()));
    await page.getByTestId('measure').click();
    await page.getByTestId('error-build').waitFor();
    const et = await page.getByTestId('error-build').innerText();
    const all = await text(page);
    check(`POST 400 ${code || '(empty)'} -> spec copy, no raw code`, et.includes(want) && (!code || !all.includes(code)), et);
    await page.unroute('**/gable');
  }
  await page.route('**/gable', r => (r.request().method() === 'POST' ? r.fulfill({ status: 413, contentType: 'application/json', body: '{"error":"traces_too_large"}' }) : r.fallback()));
  await page.getByTestId('measure').click(); await page.getByTestId('error-build').waitFor();
  check('POST 413 traces_too_large -> spec copy', (await page.getByTestId('error-build').innerText()).includes('This drawing is too large to send. Remove extra points or redraw with simpler lines.'));
  await page.unroute('**/gable');
  await shot(page, '10-error-400-390.png');
  const EDIT = {
    base_version_required: 'We could not tell which version of the drawing you were editing.', moves_invalid: 'Stay within the outline of the roof on the plan.',
    unknown_vertex: 'That point is not on this gable.', reason_invalid: 'The note is too long or is not valid text.', photo_not_found: 'That photo is not in this session.',
    graph_invalid: 'The stored drawing is not in a form we can use.', graph_not_a_gable: 'The stored drawing is not a simple gable, so it cannot be edited here.',
    mystery: 'The drawing could not be used. Reload and try again, or call K&D Roofing at (919) 977-4074.',
  };
  for (const [code, want] of Object.entries(EDIT)) {
    await page.route('**/gable/vertices', r => r.fulfill({ status: 400, contentType: 'application/json', body: JSON.stringify({ error: code }) }));
    await page.getByTestId('vertex-R1').focus(); await page.keyboard.press('ArrowRight');
    await page.getByTestId('save-moves').click();
    await page.getByTestId('error-edit').waitFor();
    const et = await page.getByTestId('error-edit').innerText();
    check(`PATCH ${code} -> spec copy, no raw code`, et.includes(want) && !(await text(page)).includes(code), et);
    await page.unroute('**/gable/vertices');
    await page.getByTestId('undo').click();
  }
  await page.route('**/gable/vertices', r => r.fulfill({ status: 400, contentType: 'application/json', body: '{"error":"moves_unchanged"}' }));
  await page.getByTestId('vertex-R1').focus(); await page.keyboard.press('ArrowRight'); await page.getByTestId('save-moves').click();
  await page.getByTestId('notice').waitFor();
  check('400 moves_unchanged -> quiet notice (status, not an alert), no error banner', (await page.getByTestId('notice').innerText()) === 'Nothing moved. The drawing is unchanged.' && (await page.getByTestId('notice').getAttribute('role')) === 'status' && (await page.getByTestId('error-edit').count()) === 0);
  await page.unroute('**/gable/vertices'); await page.getByTestId('undo').click();

  // real 409 gable_provisional_no_geometry (Tester MED-1): another tab rebuilds to provisional, then nudge S1 and Save
  const NG = await newSession({ plan: PLAN() });
  check('setup: complete 40x30 6/12 gable', NG.built.status === 201 && NG.built.data.status === 'complete' && Number(NG.built.data.squares.toFixed(2)) === 13.42, `${NG.built.status} ${NG.built.data?.status} ${NG.built.data?.squares}`);
  await open(page, NG.sid); await page.getByTestId('screen-results').waitFor(); await settle(page);
  check('before the rebuild the complete numbers are on screen', (await text(page)).includes('13.42 squares') && (await page.getByTestId('export').count()) === 1);
  const rebuilt = await api.call('POST', `/api/capture/sessions/${NG.sid}/gable`, { json: { input: 'plan', plan: PLAN([], 40) } });
  check('other tab: off-centre ridge rebuild is 201 provisional with no stored graph', rebuilt.status === 201 && rebuilt.data.status === 'provisional' && rebuilt.data.graphVersion == null, `${rebuilt.status} ${rebuilt.data?.status} v=${rebuilt.data?.graphVersion}`);
  await page.getByTestId('vertex-S1').focus(); await page.keyboard.press('ArrowRight');
  await page.getByTestId('save-moves').click();
  await page.getByTestId('screen-incomplete').waitFor(); await settle(page);
  const noComputed = async () => {
    const panel = (await page.getByTestId('refs-panel').count()) ? await page.getByTestId('refs-panel').innerText() : '';
    const bare = (await text(page)).replace(panel, '').replace('(919) 977-4074', '');
    const leaked = /sq\s*ft/i.test(bare) || /squares/i.test(bare) || /Linear feet/i.test(bare) || /\d+'\s*\d+"/.test(bare) || /\d[\d,.]*\s+ft\b/.test(bare)
      || bare.includes('13.42') || bare.includes('670.8') || bare.includes('1,341.6') || bare.includes('1341.6');
    return { bare, leaked, numbers: await page.getByTestId('numbers').count(), planes: await page.getByTestId('plane-south').count() + await page.getByTestId('plane-north').count(), exp: await page.getByTestId('export').count() };
  };
  for (const w of [320, 360, 390]) {
    await page.setViewportSize({ width: w, height: { 390: 844, 360: 740, 320: 568 }[w] }); await page.waitForTimeout(150);
    const g = await noComputed();
    check(`real 409 gable_provisional_no_geometry at ${w}: Incomplete with the reason, no area/squares/LF/edge labels, Export hidden`,
      (await text(page)).includes('Incomplete — this roof is not measured yet')
      && ((await text(page)).includes('The ridge is not centered') || (await text(page)).includes('This tool measures a simple gable only'))
      && !g.leaked && g.numbers === 0 && g.planes === 0 && g.exp === 0, `leaked=${g.leaked} numbers=${g.numbers} planes=${g.planes} export=${g.exp} :: ${g.bare.slice(0, 280)}`);
    await shot(page, `15-409-no-geometry-cleared-${w}.png`);
  }

  const REF = {
    references_invalid: 'Check the number, the method, and the edge, then save again.', reference_value_missing: 'Enter a measured length or pitch greater than zero.',
    reference_too_large: 'That number is too large.', references_duplicate_role: 'That kind of measurement was already entered.', references_same_edge: 'The second measured length must be a different edge than the first.',
  };
  await page.getByTestId('add-measurement').click();
  for (const [code, want] of Object.entries(REF)) {
    await page.route('**/references', r => r.fulfill({ status: 400, contentType: 'application/json', body: JSON.stringify({ error: code }) }));
    await page.getByRole('button', { name: 'More Feet' }).click();
    await page.getByTestId('measure').click();
    await page.getByTestId('error-refs').waitFor();
    const et = await page.getByTestId('error-refs').innerText();
    check(`PUT references ${code} -> spec copy, no raw code`, et.includes(want) && !(await text(page)).includes(code), et);
    await page.unroute('**/references');
  }
  // real 400 through the UI: a rake from a corner that stops short of the ridge
  const R = await newSession();
  await open(page, R.sid); await page.getByTestId('trace-plan').click();
  const tap2 = tap;
  await page.getByTestId('side-front').click(); await tap2(10, 15); await tap2(90, 15);
  await page.getByTestId('side-back').click(); await tap2(10, 60); await tap2(90, 60);
  await page.getByTestId('type-ridge').click(); await tap2(10, 37.5); await tap2(90, 37.5);
  await page.getByTestId('type-rake').click(); await tap2(10, 15); await tap2(10, 22);
  await page.getByTestId('measure').click(); await page.getByTestId('error-build').waitFor();
  check('real 400 plan_rake0_does_not_reach_ridge -> "Rake 1: This rake does not reach the ridge." + recovery', (await page.getByTestId('error-build').innerText()).includes('Rake 1: This rake does not reach the ridge.') && (await page.getByTestId('error-build').innerText()).includes('Extend that rake to the ridge'));
  check('the local traces are kept after a 400', (await page.getByTestId('trace-line').count()) === 4);

  // ======================================================= F. 404s, owner/admin access, other stops
  console.log('# F. 404s and access');
  await open(page, '11111111-1111-1111-1111-111111111111');
  await page.getByTestId('stop-session_not_found').waitFor();
  t = await text(page);
  check('404 session_not_found -> "This session is not available." + "Return to the session list.", no numbers', t.includes('This session is not available.') && t.includes('Return to the session list.') && !/\d/.test(t.replace('(919) 977-4074', '')));
  for (const w of [320, 360, 390]) { await page.setViewportSize({ width: w, height: { 390: 844, 360: 740, 320: 568 }[w] }); await shot(page, `11-not-available-${w}.png`); }
  const I2 = await newCtx('inspector2', 360);
  check('second inspector login', I2.loginStatus === 200, String(I2.loginStatus));
  await open(I2.page, A.sid);
  await I2.page.getByTestId('stop-session_not_found').waitFor();
  check('non-owner (another inspector) is refused: session-not-available, no drawing, no numbers', (await text(I2.page)).includes('This session is not available.') && (await I2.page.getByTestId('sketch').count()) === 0);
  await I2.ctx.close();
  const AD = await newCtx('office1', 320);
  dbgPage = AD.page;
  check('admin login (fake local admin account)', AD.loginStatus === 200, String(AD.loginStatus));
  await open(AD.page, C.sid); await AD.page.getByTestId('screen-results').waitFor();
  check('admin may open another inspector\'s session and sees the results', (await text(AD.page)).includes('Gable measurement') && (await AD.page.locator('[data-vertex]').count()) === 6);
  await AD.page.getByTestId('vertex-N1').focus(); await AD.page.keyboard.press('ArrowLeft'); await AD.page.getByTestId('save-moves').click();
  const adm = await AD.page.waitForResponse(r => r.request().method() === 'PATCH');
  check('admin may save a move (200)', adm.status() === 200);
  await settle(AD.page);
  await shot(AD.page, '12-admin-320.png');
  await AD.page.getByTestId('undo').click();
  check('admin saved undo (200) puts the drawing back', (await AD.page.waitForResponse(r => r.request().method() === 'PATCH')).status() === 200);
  await settle(AD.page);
  await AD.ctx.close();
  await page.route('**/gable', r => r.fulfill({ status: 409, contentType: 'application/json', body: '{"error":"session_withdrawn"}' }));
  await open(page, A.sid); await page.getByTestId('stop-session_withdrawn').waitFor();
  check('409 session_withdrawn -> stop, spec copy, no numbers', (await text(page)).includes('This session was withdrawn. You cannot edit it.') && !(await text(page)).includes('sq ft'));
  await page.unroute('**/gable');

  // ======================================================= F2. references locked after submit; session_closed only when the whole session cannot be edited
  console.log('# F2. references locked after submit');
  const S = await newSession({ shots: [1, 2, 3, 4, 5, 6, 7, 8], plan: PLAN() });
  const fin = await api.call('POST', `/api/capture/sessions/${S.sid}/finish`, { json: { confirmProvisional: true } });
  check('setup: session submitted after 8 shots', fin.status === 200 && fin.data.status === 'submitted', `${fin.status} ${fin.data?.status || fin.text?.slice(0, 80)}`);
  await open(page, S.sid); await page.getByTestId('screen-results').waitFor(); await settle(page);
  t = await text(page);
  const panel = await page.getByTestId('refs-panel').innerText();
  check('after submit: Change and Add a measurement are hidden', (await page.getByTestId('refs-change').count()) === 0 && (await page.getByTestId('add-measurement').count()) === 0 && (await page.getByTestId('refs-edit').count()) === 0);
  check('after submit: the panel shows the lock line and not "This session cannot be edited"', panel.includes('Measured references are locked after you submit.') && !panel.includes('This session cannot be edited') && !t.includes('This session cannot be edited'));
  check('after submit: typed references still show', (await page.getByTestId('refs-typed').innerText()).includes('40 ft 0 in'));
  check('after submit: plane labels have no compass words', t.includes('Front plane') && t.includes('Back plane') && !t.includes('(south)') && !t.includes('(north)'));
  for (const w of [320, 360, 390]) { await page.setViewportSize({ width: w, height: { 390: 844, 360: 740, 320: 568 }[w] }); await page.waitForTimeout(150); await shot(page, `14-refs-locked-${w}.png`); }
  // vertex edits still work on a submitted session
  await page.setViewportSize({ width: 390, height: 844 }); await page.waitForTimeout(150);
  await page.getByTestId('vertex-N1').focus(); await page.keyboard.press('ArrowRight');
  await page.getByTestId('save-moves').click();
  const afterSub = await page.waitForResponse(r => r.request().method() === 'PATCH');
  check('after submit: a vertex PATCH is still accepted (200)', afterSub.status() === 200);
  await settle(page);
  await page.getByTestId('undo').click();
  check('after submit: saved undo still works', (await page.waitForResponse(r => r.request().method() === 'PATCH')).status() === 200);
  await settle(page);
  // session status `complete`: open read-only (INFO-2). Results stay; Save, Measure and vertex editing are hidden.
  const Closed = await newSession({ plan: PLAN() });
  const closedSql = pg.psql('capture_dev', `UPDATE capture.capture_sessions SET status = 'complete' WHERE id = '${Closed.sid}' RETURNING status`);
  check('setup: session status set to complete (not capturing/submitted/manual_review)', closedSql.trim() === 'complete', closedSql);
  await open(page, Closed.sid); await page.getByTestId('screen-results').waitFor(); await settle(page);
  t = await text(page);
  check('status complete: results stay on screen, not a stop screen', (await page.getByTestId('stop-session_closed').count()) === 0 && (await page.getByTestId('screen-results').count()) === 1 && t.includes('Gable measurement') && t.includes('squares'));
  check('status complete: "This session cannot be edited." is a calm inline note', (await page.getByTestId('session-readonly').innerText()) === 'This session cannot be edited.' && (await page.getByTestId('session-readonly').getAttribute('role')) === 'status');
  check('status complete: Save, Measure and vertex editing are hidden (no drag, nudge, or loupe handles)',
    (await page.getByTestId('save-moves').count()) === 0 && (await page.getByTestId('measure').count()) === 0
    && (await page.getByTestId('nudge-panel').count()) === 0 && (await page.locator('[data-vertex]').count()) === 0
    && (await page.getByTestId('undo').count()) === 0);
  for (const w of [320, 360, 390]) { await page.setViewportSize({ width: w, height: { 390: 844, 360: 740, 320: 568 }[w] }); await page.waitForTimeout(150); await shot(page, `16-complete-readonly-${w}.png`); }

  // Tester INFO-1: session_closed mid-edit clears unsaved local moves
  const Mid = await newSession({ plan: PLAN() });
  await open(page, Mid.sid); await page.getByTestId('screen-results').waitFor(); await settle(page);
  const circleXY = () => page.locator('[data-testid="sketch"] svg circle').evaluateAll(els => els.map(e => [Number(e.getAttribute('cx')), Number(e.getAttribute('cy'))]));
  const xy0 = await circleXY();
  await page.getByTestId('vertex-S1').focus(); await page.keyboard.press('ArrowRight');
  const xy1 = await circleXY();
  check('mid-edit setup: S1 moved locally before save', JSON.stringify(xy0) !== JSON.stringify(xy1));
  await page.route('**/gable/vertices', r => r.fulfill({ status: 409, contentType: 'application/json', body: '{"error":"session_closed"}' }));
  await page.getByTestId('save-moves').click();
  await page.getByTestId('session-readonly').waitFor();
  await page.unroute('**/gable/vertices');
  const xy2 = await circleXY();
  check('session_closed mid-edit: unsaved moves are cleared and the screen is read-only',
    JSON.stringify(xy2) === JSON.stringify(xy0)
    && (await page.getByTestId('session-readonly').innerText()) === 'This session cannot be edited.'
    && (await page.getByTestId('save-moves').count()) === 0
    && (await page.locator('[data-vertex]').count()) === 0,
    JSON.stringify({ xy0, xy1, xy2 }));

  // ======================================================= G. worker 503 (real) and network failure
  console.log('# G. 503 and offline');
  await page.setViewportSize({ width: 390, height: 844 });
  await open(page, C.sid); await page.getByTestId('screen-results').waitFor();
  fs.writeFileSync(BREAK, '1');
  await page.getByTestId('measure').click();
  await page.getByTestId('fault-unavailable').waitFor({ timeout: 30000 });
  t = await text(page);
  check('503 on build: title + body, Try again, and NO numbers (previous totals hidden)', t.includes('The measurement service is unavailable') && t.includes('We could not measure this roof right now. Nothing new was calculated. Try again. If it continues, call K&D Roofing at (919) 977-4074.')
    && (await page.getByTestId('numbers').count()) === 0 && !t.includes('sq ft') && !/squares/i.test(t));
  for (const w of [320, 360, 390]) { await page.setViewportSize({ width: w, height: { 390: 844, 360: 740, 320: 568 }[w] }); await page.waitForTimeout(100); await shot(page, `13-unavailable-${w}.png`); }
  await page.reload(); await page.getByTestId('fault-unavailable').waitFor({ timeout: 30000 });
  check('503 on load: same panel, no numbers, no drawing', (await page.getByTestId('numbers').count()) === 0 && !(await text(page)).includes('sq ft'));
  fs.unlinkSync(BREAK);
  await page.getByRole('button', { name: 'Try again' }).click();
  await page.getByTestId('screen-results').waitFor({ timeout: 30000 }); await settle(page);
  check('Try again after the service is back: results return', (await text(page)).includes('squares') && (await page.getByTestId('fault-unavailable').count()) === 0);
  await I.ctx.setOffline(true);
  await page.getByTestId('vertex-R0').focus(); await page.keyboard.press('ArrowRight'); await page.getByTestId('save-moves').click();
  await page.getByTestId('fault-network').waitFor();
  check('network failure on save: spec copy, local move kept, no numbers', (await text(page)).includes('We could not reach the server. Your unsaved traces are still on this phone.') && (await page.getByTestId('save-moves').isEnabled()) && (await page.getByTestId('numbers').count()) === 0);
  await I.ctx.setOffline(false);

  // ======================================================= H. whole-run checks
  console.log('# H. whole run');
  check('sketch.svg was never requested by the UI', !I.reqs.some(r => r.path.endsWith('/sketch.svg')));
  check('only the app origin was contacted (no outside request)', I.outside.length === 0, I.outside.join(' '));
  check('no uncaught page errors', I.errors.length === 0, I.errors.join(' | '));
  check('every POST was plan mode (photo tracing never sent)', I.reqs.filter(r => r.method === 'POST' && r.path.endsWith('/gable')).every(r => JSON.parse(r.body).input === 'plan'));
  await I.ctx.close();

  // ======================================================= I. flag OFF: nothing at all
  console.log('# I. flag off');
  const off = await boot(4342, {});
  const ctxOff = await browser.newContext({ viewport: { width: 390, height: 844 } });
  await ctxOff.route(/^https:\/\/fonts\.(googleapis|gstatic)\.com\//, route => route.abort());
  await ctxOff.request.post(off.base + '/api/auth/login', { data: { username: 'inspector1', password: 'fake-test-pass-1234' } });
  const po = await ctxOff.newPage();
  const offReqs = [];
  po.on('request', r => offReqs.push(new URL(r.url()).pathname));
  await po.goto(`${off.base}/capture?session=${A.sid}&view=gable`);
  await po.waitForTimeout(1500);
  check('flag off: the editor URL renders nothing and never loads the capture chunk', (await po.getByTestId('gable-editor').count()) === 0 && !offReqs.some(p => /CapturePage-/.test(p)) && !offReqs.some(p => p.includes('/gable')));
  await ctxOff.close();
} catch (e) {
  fail++; console.log('FAIL  e2e crashed: ' + (e && e.stack || e)); try { console.log('--- page text ---\n' + (await dbgPage.locator('body').innerText()).slice(0, 1500)); } catch { /* ignore */ }
} finally { await cleanup(); }
console.log(`\n${pass} passed, ${fail} failed. Screenshots: ${SHOTS_DIR}`);
process.exit(fail ? 1 : 0);
