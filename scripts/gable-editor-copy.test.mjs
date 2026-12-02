// MN-06 part 2 client checks (no browser): the editor copy table covers every backend code in the spec, never shows a
// raw code, follows the copy rules, and the built bundle keeps the editor out of the main chunk. Run after `npm run build`.
//   node scripts/gable-editor-copy.test.mjs
import { createRequire } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(import.meta.url);
const esbuild = require('esbuild');

let pass = 0, fail = 0;
const check = (name, ok, detail = '') => { if (ok) pass++; else fail++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail && !ok ? '  - ' + detail : ''}`); };

const outDir = path.join(root, 'node_modules', '.cache', 'mn06-editor');
fs.mkdirSync(outDir, { recursive: true });
const out = path.join(outDir, 'copy.cjs');
esbuild.buildSync({ entryPoints: [path.join(root, 'src/capture/gable/copy.ts')], bundle: true, platform: 'node', format: 'cjs', outfile: out, logLevel: 'error' });
const C = require(out);
const FALLBACK = 'The drawing could not be used. Reload and try again, or call K&D Roofing at (919) 977-4074.';

console.log('# every backend code has its spec copy');
const BUILD = ['input_kind_invalid', 'plan_invalid', 'plan_eave_side_required', 'traces_invalid', 'trace_edge_class_invalid', 'trace_points_invalid', 'trace_zero_length', 'point_invalid',
  'trace_photo_unknown', 'trace_photo_not_square_on', 'trace_rake_on_eave_photo', 'trace_eave_on_gable_photo', 'shots_invalid', 'references_invalid', 'build_invalid'];
const EDIT = ['base_version_required', 'moves_invalid', 'unknown_vertex', 'reason_invalid', 'photo_not_found', 'graph_invalid', 'graph_not_a_gable'];
const REF = ['references_invalid', 'reference_value_missing', 'reference_too_large', 'references_duplicate_role', 'references_same_edge'];
const STOP = ['gable_provisional_no_geometry', 'session_withdrawn', 'consent_required', 'session_closed', 'session_not_found'];
for (const c of BUILD) check(`build 400 ${c}`, C.BUILD_400[c] && C.errorCopy('build', 400, c) === C.BUILD_400[c] && C.BUILD_400[c].message && C.BUILD_400[c].recovery);
for (const c of EDIT) check(`edit 400 ${c}`, C.EDIT_400[c] && C.errorCopy('edit', 400, c) === C.EDIT_400[c] && C.EDIT_400[c].recovery);
for (const c of REF) check(`references 400 ${c}`, C.REF_400[c] && C.errorCopy('refs', 400, c) === C.REF_400[c]);
for (const c of STOP) check(`stop ${c}`, C.STOP_4XX[c] && C.errorCopy('edit', c === 'session_not_found' ? 404 : 409, c) === C.STOP_4XX[c]);
check('references_invalid reads per context (build table vs reference table)', C.errorCopy('build', 400, 'references_invalid').recovery.includes('feet, inches') && C.errorCopy('refs', 400, 'references_invalid').recovery.includes('the edge'));
check('plan_rakeN: 0-based index shown as rake N+1', C.errorCopy('build', 400, 'plan_rake0_does_not_reach_ridge').message === 'Rake 1: This rake does not reach the ridge.' && C.errorCopy('build', 400, 'plan_rake3_does_not_reach_ridge').message.startsWith('Rake 4:'));
check('413 traces_too_large', C.errorCopy('build', 413, 'traces_too_large').message === 'This drawing is too large to send. Remove extra points or redraw with simpler lines.');
for (const c of ['gable_input_invalid', '', 'error', 'totally_new_code', 'moves_unchanged_x']) check(`fallback for ${JSON.stringify(c)}`, C.errorCopy('build', 400, c).message === FALLBACK);
check('moves_unchanged notice', C.BODY.unchanged === 'Nothing moved. The drawing is unchanged.');
const allCodes = [...BUILD, ...EDIT, ...REF, ...STOP, 'plan_rake0_does_not_reach_ridge', 'gable_input_invalid', 'traces_too_large'];
check('no copy ever contains a raw code', allCodes.every(c => ['build', 'edit', 'refs'].every(ctx => { const m = C.errorCopy(ctx, 400, c); return !`${m.message} ${m.recovery}`.includes(c) || c === ''; })));

console.log('\n# missing / blocking / warning / pending reasons');
const MISSING = ['eave_length_reference', 'pitch_reference', 'rake_length_reference', 'front_eave_trace', 'back_eave_trace', 'ridge_trace', 'gable_photo_rake_traces'];
const REASONS = ['trace_not_straight', 'eave_references_disagree', 'plan_not_a_simple_gable', 'eaves_not_parallel', 'eaves_not_equal', 'eaves_overlap', 'eaves_not_aligned', 'ridge_not_centered',
  'ridge_not_parallel', 'ridge_length_differs_from_eave', 'rake_reference_disagrees', 'gable_photo_needs_two_rakes', 'gable_photo_rakes_degenerate', 'rakes_do_not_meet', 'rakes_not_symmetric',
  'eave_photo_too_many_traces', 'photo_pitch_disagrees', 'gable_ends_disagree', 'dimension_out_of_range', 'geometry_disagrees_with_reference', 'edge_differs_from_reference',
  'facet_pitch_differs_from_reference', 'geometry_errors', 'rake_trace_off_corner', 'rake_reference_differs', 'photo_pitch_differs', 'ridge_shorter_or_longer_than_eave_in_photo'];
check('every missing code has plain words (string form)', MISSING.every(c => C.reasonText(c) === C.MISSING[c] && !C.reasonText(c).includes(c)));
check('every blocking/warning code has plain words (object form)', REASONS.every(c => C.reasonText({ code: c }) === C.REASON[c] && !C.reasonText({ code: c }).includes(c)));
check('a shot is mentioned only when the payload has one', C.reasonText({ code: 'photo_pitch_differs', shot: 3 }).endsWith('(shot 3)') && !C.reasonText({ code: 'photo_pitch_differs' }).includes('shot'));
check('unknown reason -> fallback, never the code', C.reasonText({ code: 'brand_new' }) === FALLBACK && C.reasonText(null) === FALLBACK);
check('pending reasons', ['not_a_roof_edge', 'overhang_not_used_drip_edge_traced', 'no_photo_for_shot', 'pitch_shot_not_a_gable_end'].every(c => C.PENDING_REASON[c]) && C.BODY.pendingOther.startsWith('This measurement could not be used'));
check('unsupported shapes: plan_not_a_simple_gable, ridge_not_centered, rakes_not_symmetric', ['plan_not_a_simple_gable', 'ridge_not_centered', 'rakes_not_symmetric'].every(c => C.UNSUPPORTED_CODES.has(c)));
check('pitch warnings: photo_pitch_differs, facet_pitch_differs_from_reference', C.PITCH_WARNINGS.has('photo_pitch_differs') && C.PITCH_WARNINGS.has('facet_pitch_differs_from_reference'));

console.log('\n# copy rules');
const strings = [];
const walk = (v) => { if (typeof v === 'string') strings.push(v); else if (typeof v === 'function') { try { strings.push(String(v(7))); } catch { /* not a formatter */ } } else if (v && typeof v === 'object') { for (const x of (v instanceof Set ? [] : Object.values(v))) walk(x); } };
walk(C);
const all = strings.join('\n');
check('no UK off-centre or colour in editor copy', !/off-centre|\bcolour\b/.test(all));
check('copy collected', strings.length > 150, String(strings.length));
check('never "provisional" or "verified" on screen', !/provisional|verified/i.test(all));
check('no "Needs review" / "not verified numbers"', !/Needs review|not verified numbers/i.test(all));
check('never "no pressure", no solar, no "free", no prices', !/no pressure|solar|\bfree\b|\$\s?\d/i.test(all));
check('company name always "K&D Roofing" in full', (all.match(/K&D(?! Roofing)/g) || []).length === 0 && all.includes('K&D Roofing'));
check('help number (919) 977-4074', C.HELP === 'Call K&D Roofing at (919) 977-4074.');
check('ground-only safety line verbatim', C.BODY.safety === 'Measure from the ground only. Do not climb, and do not get on the roof.');
check('ridge_not_centered uses US spelling off-center', C.REASON.ridge_not_centered === 'The ridge is not centered. This tool cannot measure an off-center ridge (that needs a pitch for each side).');
check('references locked after submit, verbatim', C.BODY.refsLocked === 'Measured references are locked after you submit.');
check('plane names are Front plane / Back plane with no compass word', C.FACET_NAME.south === 'Front plane' && C.FACET_NAME.north === 'Back plane' && !/north|south|east|west/i.test(Object.values(C.FACET_NAME).join(' ')));
check('no "Trace on photos" in M1', !all.includes('Trace on photos'));
const NAMES = /\b(Todd|Kennedy|Michael|Tester|Designer|Coder|Scranton|Tech|Mini|QC)\b/;
check('no staff names', !NAMES.test(all), (all.match(NAMES) || [''])[0]);
const src = fs.readFileSync(path.join(root, 'src/capture/gable/GableEditor.tsx'), 'utf8') + fs.readFileSync(path.join(root, 'src/capture/gable/api.ts'), 'utf8');
check('the editor never loads sketch.svg (no reference in the source)', !/sketch\.svg|sketchUrl/.test(src));
check('visible plane labels in the editor do not append the API id (no compass words on screen)', !/FACET_NAME\[f\.id\][^\n]*\(\{f\.id\}\)/.test(src) && !/\(south\)|\(north\)/.test(src));
check('the editor posts plan mode only', /input: 'plan'/.test(src) && !/input: 'photo'/.test(src));
check('no staff names in the editor source', !NAMES.test(src.replace(/[A-Za-z]*Tech[A-Za-z]+/g, '')), (src.match(NAMES) || [''])[0]);

console.log('\n# built bundle');
const dist = path.join(root, 'dist/assets');
if (fs.existsSync(dist)) {
  const js = fs.readdirSync(dist).filter(f => f.endsWith('.js')).map(f => [f, fs.readFileSync(path.join(dist, f), 'utf8')]);
  const main = js.find(([f]) => f.startsWith('index-'));
  const cap = js.filter(([f]) => f.startsWith('CapturePage-'));
  const MARKERS = [C.BODY.unchanged, 'We could not measure this roof right now.', C.BUILD_400.plan_eave_side_required.message, 'gab-handle'];
  check('the main bundle has none of the editor (no editor strings)', !!main && MARKERS.every(m => !main[1].includes(m)));
  check('the editor ships only in the lazy capture chunk', cap.length === 1 && MARKERS.every(m => cap[0][1].includes(m)));
  check('no extra lazy chunk was added (the main bundle\'s import map is unchanged)', js.every(([f]) => /^(index|CapturePage|html2pdf)-/.test(f)), js.map(([f]) => f).join(','));
  check('the capture chunk never references sketch.svg', cap.length === 1 && !cap[0][1].includes('sketch.svg'));
} else check('dist exists (run npm run build first)', false);

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
