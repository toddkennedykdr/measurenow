// MN-04 capture API tests. Boots the BUILT server twice (flag OFF, then flag ON) against a throwaway LOCAL Postgres,
// with every outbound fetch stubbed. Uses SYNTHETIC photos only. Never touches DATABASE_URL or Railway.
//
//   npm run build && CAPTURE_SCHEMA_PG_BIN=<dir with initdb> PHOTO_QC_VENV_PYTHON=<venv>/bin/python node scripts/capture-ux.test.mjs
import { spawn, execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { startLocalPg } from './capture/local-pg.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(import.meta.url);
const bcrypt = require('bcryptjs');
const PY = process.env.PHOTO_QC_VENV_PYTHON || '/workspace/mn-p1/.venv/bin/python';
if (!fs.existsSync(PY)) { console.error(`Set PHOTO_QC_VENV_PYTHON to the photo-qc venv interpreter (not found: ${PY})`); process.exit(2); }

let pass = 0, fail = 0;
function check(name, ok, detail = '') {
  if (ok) pass++; else fail++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  - ' + detail : ''}`);
}

const work = fs.mkdtempSync(path.join(os.tmpdir(), 'mn04-test-'));
const fx = path.join(work, 'fx');
execFileSync(PY, [path.join(root, 'scripts/capture/make_fixtures.py'), fx], { stdio: 'pipe' });
const photo = (n) => fs.readFileSync(path.join(fx, n));
const sha = (b) => createHash('sha256').update(b).digest('hex');

const pg = startLocalPg({ databases: ['app_dev', 'capture_dev'], migrate: ['capture_dev'] });
const storageDir = path.join(work, 'originals');
const tripwire = path.join(work, 'python-started.log');
const okFile = path.join(work, 'qc-ok');
const SALT = 'test-only-salt-0123456789';
// Test double for PHOTO_QC_PYTHON (the server passes its worker a minimal environment, so the paths are baked in):
// it logs every start to the tripwire file, fails like a broken worker until okFile exists, then runs the real interpreter.
const flaky = path.join(work, 'flaky-python.sh');
fs.writeFileSync(flaky, `#!/bin/sh\necho "started $$" >> '${tripwire}'\n[ -e '${okFile}' ] || exit 1\nexec '${PY}' "$@"\n`, { mode: 0o755 });
const alwaysOk = path.join(work, 'ok-python.sh');
fs.writeFileSync(alwaysOk, `#!/bin/sh\necho "started $$" >> '${tripwire}'\nexec '${PY}' "$@"\n`, { mode: 0o755 });

const baseEnv = () => ({
  PATH: process.env.PATH, HOME: process.env.HOME, LANG: 'en_US.UTF-8',
  NODE_ENV: 'production', SESSION_SECRET: 'smoke-test-only',
  DATABASE_URL: pg.url('app_dev'),
  GOOGLE_SOLAR_API_KEY: 'test-not-a-key', ANTHROPIC_API_KEY: '', RESEND_API_KEY: '', JN_API_KEY: '',
  CAP_GEOCODE_PUBLIC: '1000', CAP_QUOTE_PUBLIC: '1000', CAP_LEAD_PUBLIC: '1000', CAP_QUOTE_GATE_PUBLIC: '1000', EMBED_PARENT_ORIGINS: '',
});

const running = new Set();
async function boot(port, extra) {
  const srv = spawn(process.execPath, ['-r', path.join(root, 'scripts/fetch-stub.cjs'), path.join(root, 'dist-server/index.js')],
    { env: { ...baseEnv(), PORT: String(port), ...extra }, cwd: work });
  running.add(srv);
  let log = '';
  srv.stdout.on('data', d => { log += d; });
  srv.stderr.on('data', d => { log += d; });
  const base = `http://127.0.0.1:${port}`;
  for (let i = 0; i < 100; i++) {
    try { await fetch(base + '/api/auth/me'); break; } catch { await new Promise(r => setTimeout(r, 200)); }
  }
  return { srv, base, log: () => log, stop: () => new Promise(r => { srv.once('exit', r); srv.kill('SIGTERM'); setTimeout(() => srv.kill('SIGKILL'), 3000); }) };
}

let ipN = 0;
function client(base) {
  let cookie = '';
  const call = async (method, p, { json, body, headers = {} } = {}) => {
    // the app rate-limits /api to 30 requests a minute per client IP; each request here gets its own documentation-range address
    const h = { ...headers, 'x-forwarded-for': `198.51.100.${(ipN++ % 250) + 1}`, ...(cookie ? { cookie } : {}) };
    if (json !== undefined) h['content-type'] = 'application/json';
    const r = await fetch(base + p, { method, headers: h, body: json !== undefined ? JSON.stringify(json) : body });
    const sc = r.headers.get('set-cookie');
    if (sc) cookie = sc.split(';')[0];
    const text = await r.text();
    let data = null; try { data = JSON.parse(text); } catch { /* not JSON */ }
    return { status: r.status, data, text, buf: Buffer.from(text, 'latin1') };
  };
  return { call, login: async (u, p) => (await call('POST', '/api/auth/login', { json: { username: u, password: p } })).status };
}

const count = (db, sql) => parseInt(pg.psql(db, sql).trim(), 10);
const filesUnder = (d) => { try { return fs.readdirSync(d, { recursive: true, withFileTypes: true }).filter(e => e.isFile()).length; } catch { return 0; } };

const CONSENT = { address: '123 Test Street, Raleigh NC', consentGiven: true, groundAck: true, consentSource: 'in_app_checkbox', consentTextVersion: 'mn-04-consent-v0.1-proposal' };

try {
  // ---- unit-level checks on the built modules (pure functions)
  const { assertLocalDatabaseUrl } = require(path.join(root, 'dist-server/capture/db.js'));
  const { validateReferences } = require(path.join(root, 'dist-server/capture/refs.js'));
  const { buildRecaptureList } = require(path.join(root, 'dist-server/capture/recapture.js'));
  const { LocalFsStorage, originalKey, StorageRefused } = require(path.join(root, 'dist-server/capture/storage.js'));
  const { propertyKey } = require(path.join(root, 'dist-server/capture/service.js'));
  const { SHOTS } = require(path.join(root, 'dist-server/capture/shots.js'));
  const { captureEnabled } = require(path.join(root, 'dist-server/capture/flag.js'));

  for (const url of ['postgresql://u@db.railway.internal/railway', 'postgresql://u:p@viaduct.proxy.rlwy.net:5432/railway', 'postgresql://u@10.0.0.5/x', 'not a url'])
    check(`capture DB guard refuses ${url.slice(0, 40)}`, (() => { try { assertLocalDatabaseUrl(url); return false; } catch { return true; } })());
  for (const url of ['postgresql://u@localhost/x', 'postgresql://u@127.0.0.1:5432/x', 'postgresql://u@/x?host=%2Ftmp%2Fsock'])
    check(`capture DB guard allows ${url}`, (() => { try { assertLocalDatabaseUrl(url); return true; } catch { return false; } })());
  check('flag is off by default', !captureEnabled({}) && !captureEnabled({ CAPTURE_UX_ENABLED: '' }) && !captureEnabled({ CAPTURE_UX_ENABLED: '0' }) && !captureEnabled({ CAPTURE_UX_ENABLED: 'yes' }));
  check('flag accepts 1 and true only', captureEnabled({ CAPTURE_UX_ENABLED: '1' }) && captureEnabled({ CAPTURE_UX_ENABLED: 'TRUE' }));
  check('property key is a salted sha256, not the address', /^[0-9a-f]{64}$/.test(propertyKey('1 A St', SALT)) && propertyKey('1 A St', SALT) === propertyKey('1  a st.', SALT) && propertyKey('1 A St', SALT) !== propertyKey('1 A St', SALT + 'x'));
  const st = new LocalFsStorage(path.join(work, 'unit-store'));
  const goodKey = originalKey('test', 2026, '11111111-1111-1111-1111-111111111111', '22222222-2222-2222-2222-222222222222');
  await st.put(goodKey, Buffer.from('abc'));
  check('storage round-trips bytes and rejects traversal keys', (await st.get(goodKey)).toString() === 'abc'
    && await st.get('captures/dev/2026/../../../etc/passwd').then(() => false, () => true)
    && await st.put('../escape.jpg', Buffer.from('x')).then(() => false, () => true));
  // ---- LocalFsStorage never follows a symlink planted under its root (review LOW-3)
  {
    const U = (n) => `${n}${'0'.repeat(8)}-0000-0000-0000-000000000000`.slice(0, 36);
    const outside = path.join(work, 'sym-outside'); fs.mkdirSync(outside, { recursive: true });
    const secret = path.join(outside, 'secret.jpg'); fs.writeFileSync(secret, 'SECRET-ORIGINAL');
    const refusedWith = async (fn, reason) => fn().then(() => false, (e) => e instanceof StorageRefused && e.reason === reason);
    const listing = () => fs.readdirSync(outside).sort().join(',');
    const mkRoot = (n) => { const r = path.join(work, n); fs.mkdirSync(r, { recursive: true }); return r; };
    const pid = '22222222-2222-2222-2222-222222222222';

    // A: the session directory is a link to a folder outside the root
    const rootA = mkRoot('sym-root-a'); const sidA = '11111111-1111-1111-1111-11111111aaaa';
    fs.mkdirSync(path.join(rootA, 'captures/test/2026'), { recursive: true }); fs.symlinkSync(outside, path.join(rootA, 'captures/test/2026', sidA));
    const sA = new LocalFsStorage(rootA); const kA = originalKey('test', 2026, sidA, pid);
    check('symlinked session dir: put is refused and nothing is written outside the root', await refusedWith(() => sA.put(kA, Buffer.from('x')), 'symlink') && listing() === 'secret.jpg');
    fs.mkdirSync(path.join(outside, 'orig'), { recursive: true }); fs.writeFileSync(path.join(outside, 'orig', `${pid}.jpg`), 'OUTSIDE-FILE');
    check('symlinked session dir: get, exists, delete and withLocalFile are refused; the outside file is untouched',
      await refusedWith(() => sA.get(kA), 'symlink') && await refusedWith(() => sA.exists(kA), 'symlink') && await refusedWith(() => sA.delete(kA), 'symlink')
      && await refusedWith(() => sA.withLocalFile(kA, async () => 1), 'symlink') && fs.readFileSync(path.join(outside, 'orig', `${pid}.jpg`), 'utf8') === 'OUTSIDE-FILE');
    fs.rmSync(path.join(outside, 'orig'), { recursive: true });

    // B: a directory higher up (the year) is a link
    const rootB = mkRoot('sym-root-b'); fs.mkdirSync(path.join(rootB, 'captures/test'), { recursive: true }); fs.symlinkSync(outside, path.join(rootB, 'captures/test/2026'));
    check('symlinked year dir: put is refused, outside folder unchanged', await refusedWith(() => new LocalFsStorage(rootB).put(originalKey('test', 2026, '11111111-1111-1111-1111-11111111bbbb', pid), Buffer.from('x')), 'symlink') && listing() === 'secret.jpg');

    // C: the top-level directory is a link
    const rootC = mkRoot('sym-root-c'); fs.symlinkSync(outside, path.join(rootC, 'captures'));
    check('symlinked top-level dir: put is refused', await refusedWith(() => new LocalFsStorage(rootC).put(originalKey('test', 2026, '11111111-1111-1111-1111-11111111cccc', pid), Buffer.from('x')), 'symlink') && listing() === 'secret.jpg');

    // D: the file itself is a link (to a file outside, and to nothing at all)
    const rootD = mkRoot('sym-root-d'); const sidD = '11111111-1111-1111-1111-11111111dddd';
    const dirD = path.join(rootD, 'captures/test/2026', sidD, 'orig'); fs.mkdirSync(dirD, { recursive: true });
    fs.symlinkSync(secret, path.join(dirD, `${pid}.jpg`));
    const sD = new LocalFsStorage(rootD); const kD = originalKey('test', 2026, sidD, pid);
    check('symlinked file: get refuses to read through it', await refusedWith(() => sD.get(kD), 'symlink') && await refusedWith(() => sD.withLocalFile(kD, async () => 1), 'symlink'));
    check('symlinked file: put does not write through it, delete does not remove its target', await refusedWith(() => sD.put(kD, Buffer.from('OVERWRITE')), 'symlink')
      && await refusedWith(() => sD.delete(kD), 'symlink') && fs.readFileSync(secret, 'utf8') === 'SECRET-ORIGINAL' && fs.lstatSync(path.join(dirD, `${pid}.jpg`)).isSymbolicLink());
    const pid2 = '33333333-3333-3333-3333-333333333333';
    fs.symlinkSync(path.join(outside, 'does-not-exist.jpg'), path.join(dirD, `${pid2}.jpg`));
    check('dangling symlink at the file name: put is refused and creates nothing outside', await refusedWith(() => sD.put(originalKey('test', 2026, sidD, pid2), Buffer.from('x')), 'symlink') && listing() === 'secret.jpg');

    // E: a regular tree still works, and the root itself may be a link chosen by the operator
    const realRoot = mkRoot('sym-real-root'); const linkRoot = path.join(work, 'sym-link-root'); fs.symlinkSync(realRoot, linkRoot);
    const sE = new LocalFsStorage(linkRoot); const kE = originalKey('test', 2026, '11111111-1111-1111-1111-11111111eeee', pid);
    await sE.put(kE, Buffer.from('plain'));
    check('a plain tree works, also when the configured root is itself a symlink', (await sE.get(kE)).toString() === 'plain' && await sE.exists(kE)
      && fs.readdirSync(path.join(realRoot, 'captures/test/2026/11111111-1111-1111-1111-11111111eeee/orig')).join() === `${pid}.jpg`);
    await sE.delete(kE);
    check('delete removes a plain file, and exists is false afterwards', !(await sE.exists(kE)));
    check('put leaves no .part file behind', (() => { const walk = (d) => fs.readdirSync(d, { withFileTypes: true }).flatMap(e => e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)]); return walk(realRoot).every(f => !f.endsWith('.part')); })());
    check('files are created with owner-only permissions (0600), directories 0700', await (async () => {
      const k2 = originalKey('test', 2026, '11111111-1111-1111-1111-11111111ffff', pid); await sE.put(k2, Buffer.from('m'));
      const f = path.join(realRoot, k2); return (fs.statSync(f).mode & 0o077) === 0 && (fs.statSync(path.dirname(f)).mode & 0o077) === 0; })());
  }
  check('shot table matches the schema (8 shots, clockwise)', SHOTS.map(s => s.code).join(',') === 'front,front_right_corner,right,rear_right_corner,rear,rear_left_corner,left,front_left_corner');
  const bad = [[{ role: 'primary_scale', value: 0, method: 'tape', edgeTag: 'front_eave' }], [{ role: 'primary_scale', value: 12001, method: 'tape', edgeTag: 'front_eave' }],
    [{ role: 'pitch_inclinometer', value: 36.5, method: 'inclinometer' }], [{ role: 'pitch_inclinometer', value: 6.3, method: 'inclinometer' }],
    [{ role: 'primary_scale', value: 100, method: 'tape', edgeTag: 'front_eave' }, { role: 'secondary_scale', value: 90, method: 'tape', edgeTag: 'front_eave' }],
    [{ role: 'primary_scale', value: 100, method: 'guess', edgeTag: 'front_eave' }]];
  check('reference validation rejects zero, too large, odd pitch, same edge, assumed method', bad.every(b => { try { validateReferences(b); return false; } catch { return true; } }));
  check('reference validation accepts a measured primary, secondary and pitch', validateReferences([
    { role: 'primary_scale', value: 390, method: 'tape', edgeTag: 'front_foundation_wall', shotNo: 1 },
    { role: 'secondary_scale', value: 216, method: 'laser', edgeTag: 'garage_door' }, { role: 'pitch_inclinometer', value: 6.5, method: 'inclinometer', shotNo: 3 }]).length === 3);
  const lp = (id, shotNo, overall, reasons, extra = {}) => ({ id, kind: 'standard', shotNo, isCurrent: true, landscape: true, qc: { overall, reasons }, ...extra });
  const list = buildRecaptureList([lp('a', 1, 'pass', []), lp('b', 2, 'warn', ['exif_missing']), lp('c', 3, 'fail', ['blur']), lp('d', 4, 'fail', ['low_overlap', 'blur']),
    lp('e', 5, 'pass', [], { isCurrent: false }), lp('x', null, 'fail', ['underexposed'], { kind: 'extra_ground', uploadedAt: '2026-01-01' }), lp('p', 6, 'pass', [], { landscape: false })]);
  check('recapture list: only current photos, fails first then warnings then extras, one row per photo',
    list.map(i => i.photoId).join(',') === 'c,d,p,b,x' && list[1].offerInBetween === true && list[4].label === 'Extra photo 1' && list.find(i => i.photoId === 'p').reasons[0] === 'portrait_orientation', JSON.stringify(list.map(i => [i.photoId, i.severity])));

  // ---- the staff account (fake, local DB only)
  const hash = bcrypt.hashSync('fake-test-pass-1234', 10);

  // ================= PART A: flag OFF =================
  console.log('\n# Part A: CAPTURE_UX_ENABLED unset');
  fs.writeFileSync(tripwire, '');
  const off = await boot(4301, { CAPTURE_DATABASE_URL: pg.url('capture_dev'), CAPTURE_PROPERTY_SALT: SALT, CAPTURE_STORAGE_DIR: storageDir, PHOTO_QC_PYTHON: flaky });
  pg.psql('app_dev', `INSERT INTO users (username, password_hash, name, role) VALUES ('inspector1', '${hash}', 'Test Inspector', 'user') ON CONFLICT DO NOTHING`);
  const a = client(off.base);
  const unknown = await a.call('GET', '/api/definitely-not-a-route');
  check('flag off: login still works', (await a.login('inspector1', 'fake-test-pass-1234')) === 200);
  const probes = [['GET', '/api/capture/config'], ['POST', '/api/capture/sessions', { json: CONSENT }], ['GET', '/api/capture/sessions/11111111-1111-1111-1111-111111111111'],
    ['PUT', '/api/capture/sessions/11111111-1111-1111-1111-111111111111/photos?shot=1', { body: photo('walk_1.jpg'), headers: { 'content-type': 'image/jpeg' } }],
    ['PUT', '/api/capture/sessions/11111111-1111-1111-1111-111111111111/references', { json: { items: [] } }], ['POST', '/api/capture/sessions/11111111-1111-1111-1111-111111111111/finish', { json: {} }],
    ['POST', '/api/capture/sessions/11111111-1111-1111-1111-111111111111/recapture'], ['POST', '/api/capture/sessions/11111111-1111-1111-1111-111111111111/photos/22222222-2222-2222-2222-222222222222/qc'],
    ['POST', '/api/capture/sessions/11111111-1111-1111-1111-111111111111/photos/22222222-2222-2222-2222-222222222222/override'],
    ['GET', '/api/capture/sessions/11111111-1111-1111-1111-111111111111/photos/22222222-2222-2222-2222-222222222222/file']];
  for (const [m, p, o] of probes) {
    const anon = await client(off.base).call(m, p, o);
    const authed = await a.call(m, p, o);
    check(`flag off: ${m} ${p.replace(/[0-9a-f-]{36}/g, ':id').slice(0, 52)} -> 404 identical to an unknown /api path (anonymous and logged in)`,
      anon.status === 404 && authed.status === 404 && anon.text === unknown.text && authed.text === unknown.text, `${anon.status}/${authed.status} ${authed.text.slice(0, 40)}`);
  }
  check('flag off: no python process was started', fs.readFileSync(tripwire, 'utf8') === '');
  check('flag off: nothing written to the storage directory', filesUnder(storageDir) === 0 && !fs.existsSync(storageDir));
  check('flag off: the app database has no capture schema (initDb did not migrate)', count('app_dev', `SELECT count(*) FROM information_schema.schemata WHERE schema_name = 'capture'`) === 0);
  check('flag off: the capture database was not touched', count('capture_dev', 'SELECT count(*) FROM capture.capture_sessions') === 0 && count('capture_dev', 'SELECT count(*) FROM capture.photos') === 0);
  check('flag off: startup log never mentions capture', !/capture/i.test(off.log()), off.log().slice(0, 100));
  const shell = await fetch(off.base + '/');
  check('flag off: the SPA shell is unchanged and served', shell.status === 200 && (await shell.text()).includes('<div id="root">'));
  const dist = path.join(root, 'dist/assets');
  const main = fs.readdirSync(dist).filter(f => /^index-.*\.js$/.test(f)).map(f => fs.readFileSync(path.join(dist, f), 'utf8')).join('\n');
  check('flag off: the main client bundle carries no capture screens or copy', !/Photos of your roof|K&D Roofing photo guide|Start photo guide/.test(main));
  await off.stop();

  // ================= PART B: flag ON =================
  console.log('\n# Part B: CAPTURE_UX_ENABLED=1');
  fs.rmSync(okFile, { force: true });
  const on = await boot(4302, { CAPTURE_UX_ENABLED: '1', CAPTURE_DATABASE_URL: pg.url('capture_dev'), CAPTURE_PROPERTY_SALT: SALT, CAPTURE_STORAGE_DIR: storageDir,
    CAPTURE_STORAGE_ENV: 'test', PHOTO_QC_PYTHON: flaky, PHOTO_QC_TIMEOUT_MS: '60000' });
  const c = client(on.base);
  check('flag on: anonymous gets 401 (staff only)', (await c.call('GET', '/api/capture/config')).status === 401 && (await c.call('POST', '/api/capture/sessions', { json: CONSENT })).status === 401);
  const lg = await c.login('inspector1', 'fake-test-pass-1234'); check('flag on: staff login', lg === 200, String(lg) + (lg === 200 ? '' : ' LOG: ' + on.log().slice(-900)));
  const cfg = await c.call('GET', '/api/capture/config');
  check('flag on: config says DRAFT consent and withdrawal not offered', cfg.status === 200 && cfg.data.enabled && cfg.data.consentDraft === true && cfg.data.withdrawalEnabled === false && cfg.data.shots.length === 8);

  // consent gate
  const sessions0 = count('capture_dev', 'SELECT count(*) FROM capture.capture_sessions');
  const noConsent = await c.call('POST', '/api/capture/sessions', { json: { ...CONSENT, consentGiven: false } });
  const noAck = await c.call('POST', '/api/capture/sessions', { json: { ...CONSENT, groundAck: false } });
  const badVer = await c.call('POST', '/api/capture/sessions', { json: { ...CONSENT, consentTextVersion: 'something-else' } });
  const noAddr = await c.call('POST', '/api/capture/sessions', { json: { ...CONSENT, address: '' } });
  check('consent gate: no consent / no ground ack / wrong text version / no address are all refused and store nothing',
    [noConsent, noAck, badVer, noAddr].map(r => r.status).join() === '409,409,409,400' && count('capture_dev', 'SELECT count(*) FROM capture.capture_sessions') === sessions0, [noConsent, noAck, badVer, noAddr].map(r => r.status).join());
  const uid = pg.psql('app_dev', `SELECT id FROM users WHERE username = 'inspector1'`).trim();
  const draftId = pg.psql('capture_dev', `INSERT INTO capture.capture_sessions (property_key, status, created_by_ref) VALUES (repeat('a', 64), 'draft', 'user:${uid}') RETURNING id`).trim().split('\n')[0];
  const upDraft = await c.call('PUT', `/api/capture/sessions/${draftId}/photos?shot=1`, { body: photo('walk_1.jpg'), headers: { 'content-type': 'image/jpeg' } });
  check('consent gate: upload to a session without consent -> 409 and no file, no photo row', upDraft.status === 409 && upDraft.data?.error === 'consent_required'
    && filesUnder(storageDir) === 0 && count('capture_dev', 'SELECT count(*) FROM capture.photos') === 0, upDraft.text.slice(0, 60));
  const upMissing = await c.call('PUT', '/api/capture/sessions/99999999-9999-9999-9999-999999999999/photos?shot=1', { body: photo('walk_1.jpg'), headers: { 'content-type': 'image/jpeg' } });
  check('consent gate: upload to an unknown session -> 404', upMissing.status === 404 && filesUnder(storageDir) === 0);
  check('decline: after every refused or declined attempt there are no files, no photos and no new session rows', filesUnder(storageDir) === 0
    && count('capture_dev', 'SELECT count(*) FROM capture.photos') === 0 && count('capture_dev', 'SELECT count(*) FROM capture.capture_sessions') === sessions0 + 1 /* only the draft I inserted by hand */);

  // happy path: 8 shots
  const mk = await c.call('POST', '/api/capture/sessions', { json: CONSENT });
  check('consent recorded: session created capturing with consent and ground ack in one step', mk.status === 201 && mk.data.session.status === 'capturing' && mk.data.session.consent.given && mk.data.session.groundAckAt && !mk.data.session.canFinish);
  const sid = mk.data.id;
  const row = pg.psql('capture_dev', `SELECT consent_source, consent_text_version, length(property_key), capture_mode FROM capture.capture_sessions WHERE id = '${sid}'`).trim();
  check('session row: consent source and text version recorded, hashed property key, no address column', row === 'in_app_checkbox|mn-04-consent-v0.1-proposal|64|phone_ground', row);
  const put = (id, n, q, headers = {}) => c.call('PUT', `/api/capture/sessions/${id}/photos?${q}`, { body: photo(n), headers: { 'content-type': 'image/jpeg', ...headers } });

  const bad1 = await put(sid, 'walk_1.jpg', 'shot=1', { 'x-capture-sha256': 'f'.repeat(64) });
  check('sha256 is verified server-side: wrong hash -> 422 and nothing stored', bad1.status === 422 && filesUnder(storageDir) === 0 && count('capture_dev', 'SELECT count(*) FROM capture.photos') === 0);
  const heic = await c.call('PUT', `/api/capture/sessions/${sid}/photos?shot=1`, { body: photo('fake.heic'), headers: { 'content-type': 'image/heic' } });
  check('HEIC is refused with the JPEG path (heic_not_supported) and never stored', heic.status === 415 && heic.data.error === 'heic_not_supported' && filesUnder(storageDir) === 0);
  const junk = await c.call('PUT', `/api/capture/sessions/${sid}/photos?shot=1`, { body: photo('not_an_image.bin'), headers: { 'content-type': 'image/jpeg' } });
  check('a non-image body is refused', junk.status === 415 && filesUnder(storageDir) === 0);

  const early = await c.call('POST', `/api/capture/sessions/${sid}/finish`, { json: { confirmProvisional: true } });
  check('finish before 8 photos -> 409 need_8_photos', early.status === 409 && early.data.error === 'need_8_photos');

  const firstBytes = photo('walk_1.jpg');
  const t0 = Date.now();
  const r1 = await put(sid, 'walk_1.jpg', 'shot=1', { 'x-capture-sha256': sha(firstBytes) });
  check('QC down (worker fails): the photo is still saved and listed as not checked (spec 12.11)', r1.status === 201 && r1.data.qcRan === false && r1.data.session.recapture.some(i => i.reasons.includes('qc_not_run')), `${r1.status} ${r1.text.slice(0, 80)}`);
  const stored = pg.psql('capture_dev', `SELECT storage_key FROM capture.photos WHERE id = '${r1.data.photoId}'`).trim();
  const onDisk = fs.readFileSync(path.join(storageDir, stored));
  check('original bytes stored untouched (identical sha256), key follows the schema layout', sha(onDisk) === sha(firstBytes) && /^captures\/test\/\d{4}\/[0-9a-f-]{36}\/orig\/[0-9a-f-]{36}\.jpg$/.test(stored));
  const rerunFail = await c.call('POST', `/api/capture/sessions/${sid}/photos/${r1.data.photoId}/qc`);
  check('try the check again while the worker is still down -> 502 qc_unavailable, photo kept', rerunFail.status === 502 && rerunFail.data.error === 'qc_unavailable' && fs.existsSync(path.join(storageDir, stored)));
  fs.writeFileSync(okFile, '');
  const rerun = await c.call('POST', `/api/capture/sessions/${sid}/photos/${r1.data.photoId}/qc`);
  const s1 = rerun.data?.shots?.[0]?.photo;
  check('try the check again once the worker is back: QC rows written, shot 1 passes (overlap skipped on the first shot)', rerun.status === 200 && s1?.qc?.overall === 'pass' && s1.landscape === true
    && count('capture_dev', `SELECT count(*) FROM capture.photo_quality_checks WHERE photo_id = '${r1.data.photoId}'`) === 1 && count('capture_dev', `SELECT count(*) FROM capture.photo_exif WHERE photo_id = '${r1.data.photoId}' AND exif_present`) === 1, JSON.stringify(s1?.qc));
  const dupe = await put(sid, 'walk_1.jpg', 'shot=1');
  check('the same file twice -> 409 duplicate_file and no extra file on disk', dupe.status === 409 && dupe.data.error === 'duplicate_file' && filesUnder(storageDir) === 1);

  for (let n = 2; n <= 8; n++) {
    const r = await put(sid, `walk_${n}.jpg`, `shot=${n}`, { 'x-capture-sha256': sha(photo(`walk_${n}.jpg`)) });
    check(`shot ${n}: stored with QC pass, overlap measured against shot ${n - 1}`, r.status === 201 && r.data.qcRan && r.data.session.shots[n - 1].photo.qc.overall === 'pass', `${r.status} ${JSON.stringify(r.data?.session?.shots?.[n - 1]?.photo?.qc)}`);
    if (n === 2) check('shot 2: QC processing time is within the 2 s photo-qc budget', r.data.session.shots[1].photo.qc.processingMs < 2000, String(r.data.session.shots[1].photo.qc.processingMs));
  }
  const s8 = (await c.call('GET', `/api/capture/sessions/${sid}`)).data;
  check('after 8 photos: canFinish, all 8 current, recapture list empty', s8.canFinish === true && s8.standardCurrent === 8 && s8.recapture.length === 0 && s8.shots.every((s, i) => s.shotNo === i + 1));
  check('overlap was measured for shots 2..8 and not for shot 1', count('capture_dev', `SELECT count(*) FROM capture.photo_quality_checks q JOIN capture.photos p ON p.id = q.photo_id WHERE p.session_id = '${sid}' AND q.overlap_prev_matches IS NOT NULL`) === 7);
  const noRef = await c.call('POST', `/api/capture/sessions/${sid}/finish`, { json: {} });
  check('finish without a measured primary length -> 409 confirm_required (missing_primary)', noRef.status === 409 && noRef.data.error === 'confirm_required' && noRef.data.reasons.includes('missing_primary'));
  const badRef = await c.call('PUT', `/api/capture/sessions/${sid}/references`, { json: { items: [{ role: 'primary_scale', value: 0, method: 'tape', edgeTag: 'front_eave' }] } });
  check('a zero-length reference is refused', badRef.status === 400);
  const okRef = await c.call('PUT', `/api/capture/sessions/${sid}/references`, { json: { items: [
    { role: 'primary_scale', value: 390, method: 'tape', edgeTag: 'front_foundation_wall', shotNo: 1 },
    { role: 'secondary_scale', value: 216, method: 'laser', edgeTag: 'garage_door', shotNo: 1 }] } });
  check('measured references saved as pending values on the session (bound to edges later in MN-06)', okRef.status === 200 && okRef.data.references.length === 2
    && count('capture_dev', `SELECT jsonb_array_length(capture_conditions->'pending_references') FROM capture.capture_sessions WHERE id = '${sid}'`) === 2);
  const fin = await c.call('POST', `/api/capture/sessions/${sid}/finish`, { json: {} });
  check('finish with 8 photos and both measured lengths -> submitted, never "verified"', fin.status === 200 && fin.data.status === 'submitted' && fin.data.reportLabel === null && fin.data.missingPitch === true
    && count('capture_dev', `SELECT count(*) FROM capture.capture_sessions WHERE id = '${sid}' AND status = 'submitted' AND submitted_at IS NOT NULL AND report_label IS NULL`) === 1, fin.text.slice(0, 120));
  const again = await c.call('POST', `/api/capture/sessions/${sid}/finish`, { json: { confirmProvisional: true } });
  const late = await put(sid, 'between.jpg', 'kind=extra');
  check('after submit: a second finish and a late upload are refused', again.status === 409 && late.status === 409);

  // recapture list: blur, retake, low overlap and in-between
  console.log('\n# recapture list');
  const mk2 = await c.call('POST', '/api/capture/sessions', { json: { ...CONSENT, address: '9 Recapture Lane, Cary NC' } });
  const sid2 = mk2.data.id;
  for (const [n, f] of [[1, 'walk_1.jpg'], [2, 'walk_2.jpg'], [3, 'walk_3.jpg']]) await put(sid2, f, `shot=${n}`);
  const blur4 = await put(sid2, 'blurry.jpg', 'shot=4');
  const li = blur4.data.session.recapture;
  check('a blurry shot is listed for retake with the exact photo-qc code', li.length === 1 && li[0].shotNo === 4 && li[0].label === 'Rear-right corner' && li[0].severity === 'fail' && li[0].reasons.includes('blur'), JSON.stringify(li));
  const retake = await put(sid2, 'walk_4.jpg', 'shot=4');
  const att = pg.psql('capture_dev', `SELECT attempt || ':' || is_current FROM capture.photos WHERE session_id = '${sid2}' AND shot_no = 4 ORDER BY attempt`).trim().split('\n');
  check('retake: attempt 2 becomes current, the blurry original is kept, the list clears', att.join() === '1:false,2:true' && retake.data.session.recapture.length === 0 && filesUnder(path.join(storageDir, 'captures/test')) >= 5, att.join());
  const portrait = await put(sid2, 'portrait.jpg', 'shot=5');
  check('a portrait photo is never silently accepted: listed for retake as portrait_orientation', portrait.data.session.recapture.some(i => i.shotNo === 5 && i.reasons.includes('portrait_orientation') && i.severity === 'fail'));
  const small = await put(sid2, 'lowres.jpg', 'shot=5');
  check('a low-resolution photo is listed as low_resolution', small.data.session.recapture.some(i => i.shotNo === 5 && i.reasons.includes('low_resolution')), JSON.stringify(small.data.session.recapture));
  const noex = await put(sid2, 'no_exif.jpg', 'shot=5');
  const warn5 = noex.data.session.recapture.find(i => i.shotNo === 5);
  check('missing EXIF is a warning (optional retake), not a fail', warn5 && warn5.severity === 'warn' && warn5.reasons.includes('exif_missing'), JSON.stringify(warn5));
  const garbage = await put(sid2, 'garbage.jpg', 'shot=6');
  check('an undecodable JPEG is stored and listed as unreadable_image', garbage.status === 201 && garbage.data.session.recapture.some(i => i.shotNo === 6 && i.reasons.includes('unreadable_image')), `${garbage.status} ${garbage.text.slice(0, 100)}`);
  await put(sid2, 'walk_6.jpg', 'shot=6');
  const gap = await put(sid2, 'gap_4.jpg', 'shot=4');
  const lo = gap.data.session.recapture.find(i => i.shotNo === 4);
  check('low overlap with the previous shot is flagged and offers an in-between photo', lo && lo.reasons.includes('low_overlap') && lo.offerInBetween, JSON.stringify(lo));
  const between = await put(sid2, 'between.jpg', 'kind=extra&forShot=4');
  const after = between.data.session;
  check('in-between extra: stored as extra_ground, shot 4 is re-checked against it and no longer flagged', between.status === 201 && after.extras.length === 1 && after.extras[0].forShot === 4
    && !after.recapture.some(i => i.shotNo === 4 && i.reasons.includes('low_overlap')) && between.data.refreshed.length === 2, JSON.stringify(after.recapture.filter(i => i.shotNo === 4)));
  const snap = await c.call('POST', `/api/capture/sessions/${sid2}/recapture`);
  const items = pg.psql('capture_dev', `SELECT jsonb_array_length(items) FROM capture.recapture_requests WHERE session_id = '${sid2}' AND resolved_at IS NULL`).trim();
  check('the consolidated list is snapshotted into recapture_requests (one open row)', snap.status === 200 && parseInt(items, 10) === snap.data.recapture.length && snap.data.recapture.length > 0, items);
  const blur7 = await put(sid2, 'blurry_2.jpg', 'shot=7');
  await put(sid2, 'walk_8.jpg', 'shot=8');
  // "Use this photo anyway": recorded with who, when and which checks had failed (migration 0006); the failure is never hidden
  console.log('\n# use anyway');
  const blur7Id = blur7.data.photoId;
  const ov = await c.call('POST', `/api/capture/sessions/${sid2}/photos/${blur7Id}/override`);
  const ovRow = pg.psql('capture_dev', `SELECT overridden_by_ref || '|' || array_to_string(failed_reasons, ',') || '|' || (overridden_at > now() - interval '1 minute') || '|' || (quality_check_id = (SELECT id FROM capture.photo_quality_checks WHERE photo_id = '${blur7Id}' ORDER BY checked_at DESC LIMIT 1)) FROM capture.photo_qc_overrides WHERE photo_id = '${blur7Id}'`).trim();
  check('use anyway on a failed photo: recorded with who (opaque user ref), when, and the failed check codes', ov.status === 200 && ovRow.startsWith(`user:${uid}|`) && ovRow.includes('blur') && ovRow.endsWith('|true|true'), `${ov.status} ${ovRow}`);
  const ovItem = ov.data.recapture.find(i => i.photoId === blur7Id);
  const ovPhoto = ov.data.shots[6].photo;
  check('the overridden photo is marked userOverridden, but is still a fail on the recapture list (Q10 stays open)', ovItem && ovItem.userOverridden === true && ovItem.severity === 'fail' && ovItem.reasons.includes('blur')
    && ovPhoto.override && ovPhoto.override.failedReasons.includes('blur') && ovPhoto.qc.overall === 'fail', JSON.stringify(ovItem));
  check('other photos are not marked overridden', ov.data.recapture.filter(i => i.photoId !== blur7Id).every(i => i.userOverridden === false));
  const ov2 = await c.call('POST', `/api/capture/sessions/${sid2}/photos/${blur7Id}/override`);
  check('choosing it twice keeps one record', ov2.status === 200 && count('capture_dev', `SELECT count(*) FROM capture.photo_qc_overrides WHERE photo_id = '${blur7Id}'`) === 1);
  const ovPass = await c.call('POST', `/api/capture/sessions/${sid2}/photos/${ov.data.shots[0].photo.id}/override`);
  check('a photo that did not fail cannot be "overridden" (409 nothing_to_override), nothing stored', ovPass.status === 409 && ovPass.data.error === 'nothing_to_override'
    && count('capture_dev', `SELECT count(*) FROM capture.photo_qc_overrides WHERE photo_id = '${ov.data.shots[0].photo.id}'`) === 0);
  check('an unknown photo id is 404', (await c.call('POST', `/api/capture/sessions/${sid2}/photos/33333333-3333-3333-3333-333333333333/override`)).status === 404
    && (await c.call('POST', `/api/capture/sessions/${sid2}/photos/not-a-uuid/override`)).status === 404);
  const refetched = (await c.call('GET', `/api/capture/sessions/${sid2}`)).data;
  check('the override survives a reload of the session', refetched.recapture.find(i => i.photoId === blur7Id)?.userOverridden === true);

  const fin2 = await c.call('POST', `/api/capture/sessions/${sid2}/finish`, { json: {} });
  check('finish with a fail left and no references -> 409 confirm_required listing both reasons', fin2.status === 409 && fin2.data.error === 'confirm_required'
    && fin2.data.reasons.includes('remaining_fails') && fin2.data.reasons.includes('missing_primary'), fin2.text.slice(0, 120));
  const fin3 = await c.call('POST', `/api/capture/sessions/${sid2}/finish`, { json: { confirmProvisional: true } });
  check('"Finish anyway" submits a provisional session: report_label stays empty, open recapture row kept', fin3.status === 200 && fin3.data.status === 'submitted' && fin3.data.reportLabel === null
    && fin3.data.provisionalReasons.includes('remaining_fails') && count('capture_dev', `SELECT count(*) FROM capture.recapture_requests WHERE session_id = '${sid2}' AND resolved_at IS NULL`) === 1);

  // withdrawn session: dead end
  const mk3 = await c.call('POST', '/api/capture/sessions', { json: { ...CONSENT, address: '5 Withdrawn Way, Apex NC' } });
  pg.psql('capture_dev', `UPDATE capture.capture_sessions SET status = 'withdrawn', consent_withdrawn_at = now() WHERE id = '${mk3.data.id}'`);
  const filesBefore = filesUnder(storageDir);
  const wd = await put(mk3.data.id, 'walk_1.jpg', 'shot=1');
  check('withdrawn session accepts no photos (409 session_withdrawn), nothing written', wd.status === 409 && wd.data.error === 'session_withdrawn' && filesUnder(storageDir) === filesBefore);

  // another user cannot read this staff member's session
  pg.psql('app_dev', `INSERT INTO users (username, password_hash, name, role) VALUES ('inspector2', '${hash}', 'Other Inspector', 'user')`);
  const other = client(on.base);
  await other.login('inspector2', 'fake-test-pass-1234');
  check('another staff member cannot open or upload to this session (404)', (await other.call('GET', `/api/capture/sessions/${sid}`)).status === 404
    && (await other.call('PUT', `/api/capture/sessions/${sid2}/photos?shot=1`, { body: photo('walk_1.jpg'), headers: { 'content-type': 'image/jpeg' } })).status === 404);

  check('another staff member cannot override a photo in this session (404), nothing stored', (await other.call('POST', `/api/capture/sessions/${sid2}/photos/${blur7Id}/override`)).status === 404);
  const fileRes = await fetch(on.base + `/api/capture/sessions/${sid}/photos/${r1.data.photoId}/file`, { headers: { 'x-forwarded-for': '198.51.100.251', cookie: (await (async () => { const r = await fetch(on.base + '/api/auth/login', { method: 'POST', headers: { 'content-type': 'application/json', 'x-forwarded-for': '198.51.100.252' }, body: JSON.stringify({ username: 'inspector1', password: 'fake-test-pass-1234' }) }); return r.headers.get('set-cookie').split(';')[0]; })()) } });
  const fileBytes = Buffer.from(await fileRes.arrayBuffer());
  check('staff can read back the original (same bytes), not cacheable', fileRes.status === 200 && sha(fileBytes) === sha(firstBytes) && /no-store/.test(fileRes.headers.get('cache-control') || ''));

  check('no new outbound network calls from the capture feature', !/fetch-stub\] blocked/.test(on.log()), on.log().slice(0, 100));
  check('the app did not log photo paths or file names', !/walk_|\.jpg|captures\//.test(on.log()));
  await on.stop();
} catch (err) {
  console.error('TEST HARNESS ERROR', err);
  fail++;
} finally {
  for (const p of running) p.kill('SIGKILL');
  pg.stop();
  fs.rmSync(work, { recursive: true, force: true });
}
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
