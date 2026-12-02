// MN-06 part 1 API tests: manual-assisted gable, end to end through the BUILT server (flag OFF, then flag ON) against a
// throwaway LOCAL Postgres, with every outbound fetch stubbed. Synthetic photos and synthetic traces only.
// Never touches DATABASE_URL or Railway.
//
//   npm run build && CAPTURE_SCHEMA_PG_BIN=<dir with initdb> PHOTO_QC_VENV_PYTHON=<venv>/bin/python node scripts/gable-manual.test.mjs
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
const PY = process.env.PHOTO_QC_VENV_PYTHON || '/workspace/mn-p1/.venv/bin/python';
if (!fs.existsSync(PY)) { console.error(`Set PHOTO_QC_VENV_PYTHON to the photo-qc venv interpreter (not found: ${PY})`); process.exit(2); }

let pass = 0, fail = 0;
function check(name, ok, detail = '') {
  if (ok) pass++; else fail++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail && !ok ? '  - ' + detail : ''}`);
}
const AREA_TOL = 0.001, PITCH_TOL = 0.01; // MN-02 gates
const rel = (a, b) => Math.abs(a - b) / Math.abs(b);

const work = fs.mkdtempSync(path.join(os.tmpdir(), 'mn06-test-'));
const fx = path.join(work, 'fx');
execFileSync(PY, [path.join(root, 'scripts/capture/make_fixtures.py'), fx], { stdio: 'pipe' });
const photo = (n) => fs.readFileSync(path.join(fx, n));
const CASES = JSON.parse(execFileSync(PY, [path.join(root, 'gable-manual/scripts/make_cases.py')]).toString());

const pg = startLocalPg({ databases: ['app_dev', 'capture_dev'], migrate: ['capture_dev'] });
const storageDir = path.join(work, 'originals');
const tripwire = path.join(work, 'python-started.log');
const wrapper = path.join(work, 'py.sh');
fs.writeFileSync(wrapper, `#!/bin/sh\necho "started $$ $1" >> '${tripwire}'\nexec '${PY}' "$@"\n`, { mode: 0o755 });
const SALT = 'test-only-salt-0123456789';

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
  return { base, log: () => log, stop: () => new Promise(r => { srv.once('exit', r); srv.kill('SIGTERM'); setTimeout(() => srv.kill('SIGKILL'), 3000); }) };
}
let ipN = 0;
function client(base) {
  let cookie = '';
  const call = async (method, p, { json, body, headers = {} } = {}) => {
    const h = { ...headers, 'x-forwarded-for': `198.51.100.${(ipN++ % 250) + 1}`, ...(cookie ? { cookie } : {}) };
    if (json !== undefined) h['content-type'] = 'application/json';
    const r = await fetch(base + p, { method, headers: h, body: json !== undefined ? JSON.stringify(json) : body });
    const sc = r.headers.get('set-cookie');
    if (sc) cookie = sc.split(';')[0];
    const text = await r.text();
    let data = null; try { data = JSON.parse(text); } catch { /* not JSON */ }
    return { status: r.status, data, text, headers: r.headers };
  };
  return { call, login: async (u, p) => (await call('POST', '/api/auth/login', { json: { username: u, password: p } })).status };
}
const sql = (s) => pg.psql('capture_dev', s).trim();
const count = (s) => parseInt(sql(s), 10);
const CONSENT = { address: '45 Synthetic Lane, Raleigh NC', consentGiven: true, groundAck: true, consentSource: 'in_app_checkbox', consentTextVersion: 'mn-04-consent-v0.1-proposal' };
const FAKE = '11111111-1111-1111-1111-111111111111';

try {
  const hash = bcrypt.hashSync('fake-test-pass-1234', 10);

  // ================= PART A: flag OFF =================
  console.log('# Part A: CAPTURE_UX_ENABLED unset');
  fs.writeFileSync(tripwire, '');
  const off = await boot(4331, { CAPTURE_DATABASE_URL: pg.url('capture_dev'), CAPTURE_PROPERTY_SALT: SALT, CAPTURE_STORAGE_DIR: storageDir, PHOTO_QC_PYTHON: wrapper });
  pg.psql('app_dev', `INSERT INTO users (username, password_hash, name, role) VALUES ('inspector1', '${hash}', 'Test Inspector', 'user'), ('inspector2', '${hash}', 'Other Inspector', 'user') ON CONFLICT DO NOTHING`);
  const a = client(off.base);
  check('flag off: login works', (await a.login('inspector1', 'fake-test-pass-1234')) === 200);
  const unknown = await a.call('GET', '/api/definitely-not-a-route');
  const probes = [['POST', `/api/capture/sessions/${FAKE}/gable`, { json: { input: 'plan', plan: { polylines: [] } } }], ['GET', `/api/capture/sessions/${FAKE}/gable`],
    ['PATCH', `/api/capture/sessions/${FAKE}/gable/vertices`, { json: { baseVersion: 1, moves: { S0: [0, 0, 0] } } }],
    ['GET', `/api/capture/sessions/${FAKE}/gable/export`], ['GET', `/api/capture/sessions/${FAKE}/gable/sketch.svg`]];
  for (const [m, p, o] of probes) {
    const anon = await client(off.base).call(m, p, o);
    const authed = await a.call(m, p, o);
    check(`flag off: ${m} ${p.replace(FAKE, ':id')} -> the same 404 as an unknown /api path`, anon.status === 404 && authed.status === 404 && anon.text === unknown.text && authed.text === unknown.text, `${anon.status}/${authed.status}`);
  }
  check('flag off: no python process started (no engine, no QC)', fs.readFileSync(tripwire, 'utf8') === '');
  check('flag off: capture database untouched', count('SELECT count(*) FROM capture.roof_trace_sets') === 0 && count('SELECT count(*) FROM capture.capture_sessions') === 0);
  await off.stop();

  // ================= PART B: flag ON =================
  console.log('\n# Part B: CAPTURE_UX_ENABLED=1');
  const on = await boot(4332, { CAPTURE_UX_ENABLED: '1', CAPTURE_DATABASE_URL: pg.url('capture_dev'), CAPTURE_PROPERTY_SALT: SALT, CAPTURE_STORAGE_DIR: storageDir,
    CAPTURE_STORAGE_ENV: 'test', PHOTO_QC_PYTHON: wrapper, PHOTO_QC_TIMEOUT_MS: '60000' });
  const c = client(on.base);
  check('flag on: anonymous gets 401', (await c.call('GET', `/api/capture/sessions/${FAKE}/gable`)).status === 401);
  check('flag on: staff login', (await c.login('inspector1', 'fake-test-pass-1234')) === 200);
  const uid = pg.psql('app_dev', `SELECT id FROM users WHERE username = 'inspector1'`).trim();

  async function newSession(shots) {
    const mk = await c.call('POST', '/api/capture/sessions', { json: CONSENT });
    const sid = mk.data.id;
    const ids = {};
    for (const n of shots) {
      const r = await c.call('PUT', `/api/capture/sessions/${sid}/photos?shot=${n}`, { body: photo(`walk_${n}.jpg`), headers: { 'content-type': 'image/jpeg' } });
      if (r.status !== 201) throw new Error(`upload ${n}: ${r.status} ${r.text.slice(0, 80)}`);
      ids[n] = r.data.photoId;
    }
    return { sid, ids };
  }
  const saveRefs = (sid, items) => c.call('PUT', `/api/capture/sessions/${sid}/references`, { json: { items } });
  const bodyFor = (cs, ids) => cs.input === 'plan' ? { input: 'plan', plan: cs.plan }
    : { input: 'photo', traces: cs.traces.map(({ shotNo, ...t }) => ({ ...t, photoId: ids[shotNo] })) };

  // ---- the ten synthetic acceptance gables
  const built = {};
  for (const cs of CASES) {
    const shots = [...new Set([1, 3, ...(cs.traces ?? []).map(t => t.shotNo)])].sort();
    const { sid, ids } = await newSession(shots);
    const sr = await saveRefs(sid, cs.references);
    const r = await c.call('POST', `/api/capture/sessions/${sid}/gable`, { json: bodyFor(cs, ids) });
    const e = cs.expected;
    const g = r.data ?? {};
    const facets = Object.fromEntries((g.facets ?? []).map(f => [f.id, f]));
    const ok = r.status === 201 && sr.status === 200 && g.status === 'complete' && g.verified === false && g.graphVersion === 1
      && rel(g.total_area_sqft, e.total_area) <= AREA_TOL && rel(g.squares, e.squares) <= AREA_TOL
      && ['eave', 'rake', 'ridge'].every(k => rel(g.lf[k], e.lf[k]) <= AREA_TOL) && ['hip', 'valley', 'flashing'].every(k => g.lf[k] === 0)
      && ['south', 'north'].every(f => rel(facets[f].area_sqft, e.facet_areas[f]) <= AREA_TOL && Math.abs(facets[f].pitch_x12 - e.facet_pitches[f]) <= PITCH_TOL);
    const worst = g.lf ? Math.max(rel(g.total_area_sqft, e.total_area), ...['eave', 'rake', 'ridge'].map(k => rel(g.lf[k], e.lf[k]))) : NaN;
    check(`${cs.id} (${cs.input}, ${cs.pitch}/12, ${cs.building.wall_length_ft}x${cs.building.wall_depth_ft} ft walls, overhang ${cs.building.eave_overhang_ft}/${cs.building.rake_overhang_ft} ft): area, squares, LF by type and per-facet area/pitch match the analytic answer within the MN-02 gates`,
      ok, `${r.status} ${g.status} worst=${worst} ${JSON.stringify(g.missing ?? g.error)} ${JSON.stringify(g.blocking ?? '')}`);
    console.log(`      ${cs.id}: area ${g.total_area_sqft?.toFixed(3)} vs ${e.total_area.toFixed(3)} sq ft, worst relative error ${worst.toExponential(2)}`);
    built[cs.id] = { sid, ids, cs, report: g };
  }

  // ---- what got stored for one plan case and one photo case
  for (const id of ['g01', 'g06']) {
    const { sid, cs } = built[id];
    const refs = sql(`SELECT string_agg(role || ':' || edge_key || ':' || edge_class || ':' || unit || ':' || coalesce(graph_version::text, '-'), ',' ORDER BY role) FROM capture.reference_measurements WHERE session_id = '${sid}' AND superseded_at IS NULL`);
    const want = cs.references.map(r => r.role === 'pitch_inclinometer' ? 'pitch_inclinometer:R1|S1:rake:x12:1' : r.edgeTag === 'front_eave' ? `${r.role}:S0|S1:eave:in:1` : `${r.role}:R1|S1:rake:in:1`).sort().join(',');
    check(`${id}: MN-04 pending references are attached to real graph edges (front eave -> S0|S1, right rake and pitch -> R1|S1) at graph version 1`, refs === want, `${refs} vs ${want}`);
    check(`${id}: attached references leave the pending list; the reference photo is the current photo of that shot`,
      sql(`SELECT jsonb_array_length(capture_conditions->'pending_references') FROM capture.capture_sessions WHERE id = '${sid}'`) === '0'
      && count(`SELECT count(*) FROM capture.reference_measurements r JOIN capture.photos p ON p.id = r.photo_id AND p.is_current WHERE r.session_id = '${sid}' AND r.role = 'primary_scale' AND p.shot_no = 1`) === 1);
    check(`${id}: one graph version (manual_inspector, opaque user ref) with the measurements snapshot, and one complete trace set`,
      sql(`SELECT version || '|' || source || '|' || created_by_ref || '|' || (measurements ? 'total_area') FROM capture.roof_graph_versions WHERE session_id = '${sid}'`) === `1|manual_inspector|user:${uid}|true`
      && sql(`SELECT status || '|' || input_kind || '|' || graph_version || '|' || cardinality(missing) FROM capture.roof_trace_sets WHERE session_id = '${sid}'`) === `complete|${cs.input}|1|0`);
    const ex = await c.call('GET', `/api/capture/sessions/${sid}/gable/export`);
    check(`${id}: JSON export has the schema tag, report, references, traces, versions and edits, as a download`, ex.status === 200 && ex.data.schema === 'measurenow.gable-export.v1'
      && /attachment; filename="gable-[0-9a-f-]{36}\.json"/.test(ex.headers.get('content-disposition') || '') && ex.data.report.total_area_sqft === built[id].report.total_area_sqft
      && ex.data.references.attached.length === cs.references.length && ex.data.traceSet.inputKind === cs.input && ex.data.graphVersions.length === 1 && Array.isArray(ex.data.edits)
      && !('svg' in ex.data.report) && !/Synthetic Lane/.test(ex.text));
    const sk = await c.call('GET', `/api/capture/sessions/${sid}/gable/sketch.svg`);
    check(`${id}: dimensioned sketch SVG: 7 classed edges, facet areas and pitch, served with a no-script CSP and nosniff`, sk.status === 200
      && /^image\/svg\+xml/.test(sk.headers.get('content-type') || '') && /default-src 'none'/.test(sk.headers.get('content-security-policy') || '') && sk.headers.get('x-content-type-options') === 'nosniff'
      && (sk.text.match(/<line [^>]*data-edge=/g) || []).length === 7 && /sq ft/.test(sk.text) && /\/12/.test(sk.text) && !/<script|href=|onload/i.test(sk.text));
    const gj = built[id].report;
    check(`${id}: GET gable returns the same numbers, a JSON sketch, per-edge lengths with their reference, and vertex provenance`,
      gj.sketch.lines.length === 7 && gj.edges.find(x => x.key === 'S0|S1').reference.role === 'primary_scale' && gj.vertices.S0.provenance.source === 'derived_from_traces_and_references'
      && gj.manuallyAdjusted === false && gj.references.pending.length === 0 && !('svg' in gj));
  }

  // ---- edits: every dependent value recalculates; each manual move is logged with provenance
  {
    const { sid, cs, report: r1 } = built.g01;
    const L = cs.expected.eave_length_ft, W = cs.expected.depth_ft;
    const nz = (W / 2) * 8 / 12;
    const before = r1.vertices.R0.xyz;
    const ed = await c.call('PATCH', `/api/capture/sessions/${sid}/gable/vertices`, { json: { baseVersion: 1, moves: { R0: [0, W / 2, nz], R1: [L, W / 2, nz] }, reason: 'ridge height from the gable photo' } });
    const g = ed.data ?? {};
    const s = Math.sqrt(1 + (8 / 12) ** 2);
    check('edit: raising the ridge makes version 2 and recalculates pitch, facet areas, rake LF and squares (analytic)', ed.status === 200 && g.graphVersion === 2
      && g.facets.every(f => Math.abs(f.pitch_x12 - 8) <= PITCH_TOL && rel(f.area_sqft, L * W / 2 * s) <= AREA_TOL)
      && rel(g.lf.rake, 2 * W * s) <= AREA_TOL && rel(g.lf.eave, 2 * L) <= AREA_TOL && rel(g.squares, L * W * s / 100) <= AREA_TOL, ed.text.slice(0, 200));
    check('edit: the verified 6/12 pitch now disagrees with the drawing, so the report is PROVISIONAL with the reason (numbers still shown)',
      g.status === 'provisional' && g.warnings.some(w => w.code === 'facet_pitch_differs_from_reference') && g.total_area_sqft > 0);
    check('edit: moved vertices carry inspector_manual provenance (who, version, reason); others stay derived', g.manuallyAdjusted === true
      && g.vertices.R0.provenance.source === 'inspector_manual' && g.vertices.R0.provenance.actorRef === `user:${uid}` && g.vertices.R0.provenance.graphVersion === 2
      && g.vertices.R0.provenance.reason === 'ridge height from the gable photo' && g.vertices.S0.provenance.source === 'derived_from_traces_and_references');
    const rows = sql(`SELECT string_agg(target_key || '|' || edit_kind || '|' || source || '|' || actor_ref || '|' || graph_version || '|' || before_value::text, ';' ORDER BY target_key) FROM capture.roof_edits WHERE session_id = '${sid}'`);
    check('edit: one append-only roof_edits row per moved vertex (vertex_move, before/after, inspector_manual, user ref)',
      rows === `R0|vertex_move|inspector_manual|user:${uid}|2|${JSON.stringify(before).replace(/,/g, ', ')};R1|vertex_move|inspector_manual|user:${uid}|2|${JSON.stringify(r1.vertices.R1.xyz).replace(/,/g, ', ')}`, rows);
    const stale = await c.call('PATCH', `/api/capture/sessions/${sid}/gable/vertices`, { json: { baseVersion: 1, moves: { S0: [0, 0, 0] } } });
    check('edit: a stale base version is refused (409 graph_version_conflict, current version given), nothing stored', stale.status === 409 && stale.data.error === 'graph_version_conflict'
      && stale.data.currentVersion === 2 && count(`SELECT count(*) FROM capture.roof_graph_versions WHERE session_id = '${sid}'`) === 2);
    for (const [moves, code] of [[{ Z9: [0, 0, 0] }, 'unknown_vertex'], [{ S0: [0, 0] }, 'moves_invalid'], [{ S0: [0, 0, 5000] }, 'moves_invalid'], [{}, 'moves_invalid']]) {
      const bad = await c.call('PATCH', `/api/capture/sessions/${sid}/gable/vertices`, { json: { baseVersion: 2, moves } });
      check(`edit: ${JSON.stringify(moves)} is refused (${code}) and stores nothing`, bad.status === 400 && bad.data.error === code && count(`SELECT count(*) FROM capture.roof_edits WHERE session_id = '${sid}'`) === 2, bad.text);
    }
    const cur = (await c.call('GET', `/api/capture/sessions/${sid}/gable`)).data;
    const noopOnly = await c.call('PATCH', `/api/capture/sessions/${sid}/gable/vertices`, { json: { baseVersion: 2, moves: { S0: cur.vertices.S0.xyz, S1: cur.vertices.S1.xyz } } });
    check('edit: moves that do not change any vertex are refused (400 moves_unchanged), no new version or roof_edits row',
      noopOnly.status === 400 && noopOnly.data.error === 'moves_unchanged'
      && count(`SELECT count(*) FROM capture.roof_graph_versions WHERE session_id = '${sid}'`) === 2
      && count(`SELECT count(*) FROM capture.roof_edits WHERE session_id = '${sid}'`) === 2, noopOnly.text);
    const mixed = await c.call('PATCH', `/api/capture/sessions/${sid}/gable/vertices`, { json: { baseVersion: 2, moves: { R0: before, R1: r1.vertices.R1.xyz, S0: cur.vertices.S0.xyz } } });
    check('edit: a no-op key mixed with a real move writes no roof_edits row for the unchanged vertex',
      mixed.status === 200 && mixed.data.graphVersion === 3 && mixed.data.status === 'complete'
      && rel(mixed.data.total_area_sqft, cs.expected.total_area) <= AREA_TOL
      && count(`SELECT count(*) FROM capture.roof_edits WHERE session_id = '${sid}'`) === 4
      && sql(`SELECT string_agg(target_key, ',' ORDER BY target_key) FROM capture.roof_edits WHERE session_id = '${sid}' AND graph_version = 3`) === 'R0,R1', mixed.text.slice(0, 200));
    const back = mixed; // the mixed PATCH already restored R0/R1 (version 3, COMPLETE)
    check('edit: moving back gives version 3, COMPLETE again and the original analytic numbers', back.status === 200 && back.data.graphVersion === 3 && back.data.status === 'complete'
      && rel(back.data.total_area_sqft, cs.expected.total_area) <= AREA_TOL && count(`SELECT count(*) FROM capture.roof_edits WHERE session_id = '${sid}'`) === 4);
    const ex = await c.call('GET', `/api/capture/sessions/${sid}/gable/export`);
    check('export lists every graph version and every manual edit with provenance', ex.data.graphVersions.map(v => v.version).join() === '1,2,3' && ex.data.edits.length === 4
      && ex.data.edits.every(e => e.source === 'inspector_manual' && e.actorRef === `user:${uid}` && e.kind === 'vertex_move'));
  }

  // ---- missing inputs: PROVISIONAL with the list, never a guessed dimension
  {
    const cs = CASES[0];
    const { sid } = await newSession([1]);
    await saveRefs(sid, cs.references.filter(r => r.role === 'primary_scale'));
    const r = await c.call('POST', `/api/capture/sessions/${sid}/gable`, { json: bodyFor(cs, {}) });
    check('no pitch: 201 PROVISIONAL, missing lists pitch_reference, no sloped numbers, no graph stored', r.status === 201 && r.data.status === 'provisional'
      && r.data.missing.includes('pitch_reference') && r.data.total_area_sqft === undefined && r.data.squares === null && r.data.facets.length === 0
      && count(`SELECT count(*) FROM capture.roof_graph_versions WHERE session_id = '${sid}'`) === 0, r.text.slice(0, 200));
    check('no pitch: only numbers fully fixed by present inputs are given (eave and ridge LF, plan area), marked partial',
      rel(r.data.partial.lf_eave, 2 * cs.expected.eave_length_ft) <= AREA_TOL && rel(r.data.partial.plan_area_sqft, cs.expected.eave_length_ft * cs.expected.depth_ft) <= AREA_TOL && r.data.partial.lf_rake === undefined);
    check('no pitch: the trace set is stored PROVISIONAL with no graph version; the eave reference is attached with no graph version',
      sql(`SELECT status || '|' || coalesce(graph_version::text, '-') || '|' || array_to_string(missing, ',') FROM capture.roof_trace_sets WHERE session_id = '${sid}'`) === 'provisional|-|pitch_reference'
      && sql(`SELECT edge_key || '|' || coalesce(graph_version::text, '-') FROM capture.reference_measurements WHERE session_id = '${sid}'`) === 'S0|S1|-');
    const sk = await c.call('GET', `/api/capture/sessions/${sid}/gable/sketch.svg`);
    check('no pitch: the sketch says PROVISIONAL and what is missing, with no areas', sk.status === 200 && /PROVISIONAL/.test(sk.text) && /pitch_reference/.test(sk.text) && !/sq ft/.test(sk.text));
    const ed = await c.call('PATCH', `/api/capture/sessions/${sid}/gable/vertices`, { json: { baseVersion: 1, moves: { S0: [0, 0, 0] } } });
    check('no pitch: there is no geometry to edit (409 gable_provisional_no_geometry)', ed.status === 409 && ed.data.error === 'gable_provisional_no_geometry');
    // the inspector adds the pitch (and re-enters the eave length): the next build completes and the old eave row is superseded
    const up = await c.call('PUT', `/api/capture/sessions/${sid}/photos?shot=3`, { body: photo('walk_3.jpg'), headers: { 'content-type': 'image/jpeg' } });
    await saveRefs(sid, cs.references);
    const r2 = await c.call('POST', `/api/capture/sessions/${sid}/gable`, { json: bodyFor(cs, {}) });
    check('pitch added: the rebuild is COMPLETE at version 1 and matches the analytic answer', up.status === 201 && r2.status === 201 && r2.data.status === 'complete' && r2.data.graphVersion === 1
      && rel(r2.data.total_area_sqft, cs.expected.total_area) <= AREA_TOL);
    check('pitch added: the earlier eave reference is superseded (history kept), one live row per role',
      count(`SELECT count(*) FROM capture.reference_measurements WHERE session_id = '${sid}' AND role = 'primary_scale'`) === 2
      && count(`SELECT count(*) FROM capture.reference_measurements WHERE session_id = '${sid}' AND role = 'primary_scale' AND superseded_at IS NULL`) === 1
      && count(`SELECT count(*) FROM capture.roof_trace_sets WHERE session_id = '${sid}'`) === 2);
  }
  {
    // wall-line references are not roof edges; a pitch whose photo does not exist cannot be attached
    const { sid } = await newSession([1]);
    await saveRefs(sid, [{ role: 'primary_scale', shotNo: 1, edgeTag: 'front_foundation_wall', method: 'tape', value: 480 },
      { role: 'secondary_scale', shotNo: 1, edgeTag: 'garage_door', method: 'tape', value: 192 }, { role: 'pitch_inclinometer', shotNo: 3, method: 'inclinometer', value: 6 }]);
    const r = await c.call('POST', `/api/capture/sessions/${sid}/gable`, { json: bodyFor(CASES[0], {}) });
    const pend = Object.fromEntries((r.data.references?.pending ?? []).map(p => [p.edgeTag ?? p.role, p.reason]));
    check('wall-line lengths are never used for roof numbers: eave length and pitch listed missing, refs stay pending with the reason',
      r.status === 201 && r.data.status === 'provisional' && r.data.missing.includes('eave_length_reference') && r.data.missing.includes('pitch_reference')
      && pend.front_foundation_wall === 'not_a_roof_edge' && pend.garage_door === 'not_a_roof_edge' && pend.pitch_inclinometer === 'no_photo_for_shot'
      && count(`SELECT count(*) FROM capture.reference_measurements WHERE session_id = '${sid}'`) === 0 && JSON.stringify(r.data.partial) === '{}', r.text.slice(0, 300));
  }
  {
    // photo mode without a rake length: no depth can be scaled
    const cs = CASES[5];
    const { sid, ids } = await newSession([1, 3]);
    await saveRefs(sid, cs.references.filter(x => x.role !== 'secondary_scale'));
    const r = await c.call('POST', `/api/capture/sessions/${sid}/gable`, { json: bodyFor(cs, ids) });
    check('photo mode without a rake length: PROVISIONAL, rake_length_reference missing, no depth', r.status === 201 && r.data.status === 'provisional'
      && r.data.missing.includes('rake_length_reference') && r.data.partial.depth_ft === undefined);
  }

  // ---- bad requests store nothing
  {
    const { sid, ids } = built.g06;
    const n0 = count('SELECT count(*) FROM capture.roof_trace_sets');
    const corner = await newSession([2]);
    const probes = [
      [{ input: 'sfm' }, 'input_kind_invalid'],
      [{ input: 'plan', plan: 'x' }, 'plan_invalid'],
      [{ input: 'photo', traces: [{ photoId: corner.ids[2], edgeClass: 'rake', points: [[0, 0], [1, 1]] }] }, 'trace_photo_unknown'],
      [{ input: 'photo', traces: [{ photoId: ids[1], edgeClass: 'hip', points: [[0, 0], [1, 1]] }] }, 'trace_edge_class_invalid'],
      [{ input: 'photo', traces: [{ photoId: 'not-a-uuid', edgeClass: 'rake', points: [[0, 0], [1, 1]] }] }, 'trace_photo_unknown'],
      [{ input: 'photo', traces: [{ photoId: ids[3], edgeClass: 'rake', points: [[0, 0], [1e9, 1]] }] }, 'point_invalid'],
    ];
    for (const [body, code] of probes) {
      const r = await c.call('POST', `/api/capture/sessions/${sid}/gable`, { json: body });
      check(`bad build request -> 400 ${code}, nothing stored`, r.status === 400 && r.data.error === code && count('SELECT count(*) FROM capture.roof_trace_sets') === n0, r.text);
    }
    const r = await c.call('POST', `/api/capture/sessions/${corner.sid}/gable`, { json: { input: 'photo', traces: [{ photoId: corner.ids[2], edgeClass: 'rake', points: [[0, 0], [1, 1]] }] } });
    check('traces on a corner photo are refused (square-on photos only) -> 400 trace_photo_not_square_on', r.status === 400 && r.data.error === 'trace_photo_not_square_on', r.text);
    // INFO-2: a plan rake with one end on a corner that does not reach the ridge is refused (400), not ignored
    {
      const cs = JSON.parse(JSON.stringify(CASES[0]));
      const rake = cs.plan.polylines.find(p => p.edgeClass === 'rake');
      const a = rake.points[0], b = rake.points[rake.points.length - 1];
      rake.points = [a, [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2]];
      const { sid: sidShort } = await newSession([1, 3]);
      await saveRefs(sidShort, cs.references);
      const nTrace = count('SELECT count(*) FROM capture.roof_trace_sets');
      const short = await c.call('POST', `/api/capture/sessions/${sidShort}/gable`, { json: bodyFor(cs, {}) });
      check('a plan rake that stops short of the ridge is refused (400, names the rake), nothing stored',
        short.status === 400 && /plan_rake[0-9]_does_not_reach_ridge/.test(short.data.error)
        && count('SELECT count(*) FROM capture.roof_trace_sets') === nTrace
        && count(`SELECT count(*) FROM capture.roof_graph_versions WHERE session_id = '${sidShort}'`) === 0, short.text);
    }
    const nt = await c.call('GET', `/api/capture/sessions/${corner.sid}/gable`);
    check('GET before any build -> 404 gable_not_built', nt.status === 404 && nt.data.error === 'gable_not_built');
  }

  // ---- access: owner only; withdrawn sessions refused; submitted sessions allowed
  {
    const { sid } = built.g02;
    const other = client(on.base);
    await other.login('inspector2', 'fake-test-pass-1234');
    const res = await Promise.all([other.call('GET', `/api/capture/sessions/${sid}/gable`), other.call('GET', `/api/capture/sessions/${sid}/gable/export`),
      other.call('GET', `/api/capture/sessions/${sid}/gable/sketch.svg`), other.call('POST', `/api/capture/sessions/${sid}/gable`, { json: bodyFor(CASES[1], {}) }),
      other.call('PATCH', `/api/capture/sessions/${sid}/gable/vertices`, { json: { baseVersion: 1, moves: { S0: [0, 0, 0] } } })]);
    check('another staff member gets 404 on every gable route of this session, nothing stored', res.every(x => x.status === 404)
      && count(`SELECT count(*) FROM capture.roof_trace_sets WHERE session_id = '${sid}'`) === 1, res.map(x => x.status).join());
    pg.psql('capture_dev', `UPDATE capture.capture_sessions SET status = 'submitted', submitted_at = now() WHERE id = '${built.g03.sid}'`);
    const sub = await c.call('POST', `/api/capture/sessions/${built.g03.sid}/gable`, { json: bodyFor(CASES[2], {}) });
    check('a submitted session can still be traced in the office (201, version 2)', sub.status === 201 && sub.data.graphVersion === 2 && sub.data.status === 'complete', sub.text.slice(0, 120));
    pg.psql('capture_dev', `UPDATE capture.capture_sessions SET status = 'withdrawn', consent_withdrawn_at = now() WHERE id = '${built.g04.sid}'`);
    const wd = await Promise.all([c.call('POST', `/api/capture/sessions/${built.g04.sid}/gable`, { json: bodyFor(CASES[3], {}) }), c.call('GET', `/api/capture/sessions/${built.g04.sid}/gable`),
      c.call('PATCH', `/api/capture/sessions/${built.g04.sid}/gable/vertices`, { json: { baseVersion: 1, moves: { S0: [0, 0, 0] } } })]);
    check('a withdrawn session refuses gable build, read and edit (409 session_withdrawn)', wd.every(x => x.status === 409 && x.data.error === 'session_withdrawn'), wd.map(x => x.status).join());
  }

  check('the engine ran in the Python child (gable_worker.py), no other process', /gable_worker\.py/.test(fs.readFileSync(tripwire, 'utf8')));
  check('no outbound network calls (fetch stub never hit)', !/fetch-stub\] blocked/.test(on.log()), on.log().slice(0, 200));
  check('the app did not log traces, paths or stack traces', !/gable_worker|Traceback|walk_|\.jpg/.test(on.log()), on.log().slice(0, 200));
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
