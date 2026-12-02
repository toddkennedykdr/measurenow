// MN-04 client tests: renders the capture screens to static HTML (no browser) and checks the copy rules, the consent gate markup,
// the recapture list, the withdrawal string, and the built bundle. Run after `npm run build`.
//   node scripts/capture-client.test.mjs
import { createRequire } from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(import.meta.url);
const esbuild = require('esbuild');
const React = require('react');
const { renderToStaticMarkup } = require('react-dom/server');

let pass = 0, fail = 0;
const check = (name, ok, detail = '') => { if (ok) pass++; else fail++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  - ' + detail : ''}`); };

const outDir = path.join(root, 'node_modules', '.cache', 'mn04-client'); // inside the repo so the bundle resolves the same react
fs.mkdirSync(outDir, { recursive: true });
const out = path.join(outDir, 'screens.cjs');
esbuild.buildSync({ entryPoints: [path.join(root, 'src/capture/screens.tsx')], bundle: true, platform: 'node', format: 'cjs', outfile: out, jsx: 'automatic',
  external: ['react', 'react/jsx-runtime', 'react-dom'], logLevel: 'error' });
const S = require(out);
const copy = (() => { const o2 = out.replace('screens.cjs', 'copy.cjs'); esbuild.buildSync({ entryPoints: [path.join(root, 'src/capture/copy.ts')], bundle: true, platform: 'node', format: 'cjs', outfile: o2, logLevel: 'error' }); return require(o2); })();
const bundle = (entry, name) => { const o2 = path.join(outDir, name); esbuild.buildSync({ entryPoints: [path.join(root, entry)], bundle: true, platform: 'node', format: 'cjs', outfile: o2, jsx: 'automatic', external: ['react', 'react/jsx-runtime', 'react-dom'], logLevel: 'error' }); return require(o2); };
const PP = bundle('src/capture/components/ProgressPath.tsx', 'progress.cjs');
const QM = bundle('src/capture/queue.ts', 'queue.cjs');
const h = (el) => renderToStaticMarkup(el);
const noop = () => {};
const text = (html) => html.replace(/<[^>]+>/g, ' ').replace(/&amp;/g, '&').replace(/&#x27;/g, "'").replace(/\s+/g, ' ');

const shot = (n, photo) => ({ shotNo: n, code: copy.SHOTS[n - 1].code, label: copy.SHOTS[n - 1].label, photo });
const mkPhoto = (id, overall, reasons) => ({ id, qc: { overall, reasons }, landscape: true });
const session = (recapture, canFinish) => ({ id: 's', status: 'capturing', shots: [1, 2, 3, 4, 5, 6, 7, 8].map(n => shot(n, mkPhoto('p' + n, 'pass', []))), extras: [], recapture, references: [], canFinish, standardCurrent: 8, provisionalReasons: [], missingPitch: true });
const reviewProps = (sess, extra = {}) => ({ session: sess, thumbs: {}, onRetake: noop, onInBetween: noop, onAddAnother: noop, onAddMeasurement: noop, onFinish: noop, waiting: 0, online: true, finishing: false, message: null, ...extra });
const consent = (o = {}) => ({ draft: true, consent: false, attested: false, ground: false, onConsent: noop, onAttested: noop, onGround: noop, onStart: noop, onNotNow: noop, onDecline: noop, ...o });
const el = (C, p) => React.createElement(C, p);

// ---- every screen and state, rendered once, for the copy rules
const all = {
  start: h(el(S.StartScreen, { address: '', onAddress: noop, onContinue: noop })),
  consent: h(el(S.ConsentScreen, consent())),
  intro: h(el(S.IntroScreen, { onStart: noop })),
  withdrawn: h(el(S.WithdrawnScreen)),
  heic: h(el(S.HeicScreen, { onRetake: noop })),
  uploadFailed: h(el(S.UploadFailed, { onTryAgain: noop, onLater: noop })),
  qcNotRun: h(el(S.QcDidNotRun, { onTryAgain: noop, onRetake: noop })),
  cameraHelp: h(el(S.CameraHelp, { os: 'unknown', onTryAgain: noop, onLibrary: noop, onClose: noop })),
  portrait: h(el(S.PortraitPrompt, { onContinue: noop, onCancel: noop })),
  done: h(el(S.DoneScreen, { provisional: true, missingPitch: true })),
  offline: h(el(S.OfflineStatus, { waiting: 2, online: false })),
  done2: h(el(S.DoneScreen, { provisional: false, missingPitch: false })),
  review: h(el(S.ReviewScreen, reviewProps(session([{ photoId: 'p3', shotNo: 3, label: 'Right side', severity: 'fail', reasons: ['blur'], offerInBetween: false }], false), { withdrawalEnabled: true, onWithdraw: noop }))),
};
const states = ['todo', 'todo', 'todo', 'todo', 'todo', 'todo', 'todo', 'todo'];
for (let n = 1; n <= 8; n++) {
  all['coach' + n] = h(el(S.CoachPanel, { shotNo: n, inBetween: false, states, hasPhotos: n > 1, portraitNow: false, onCamera: noop, onLibrary: noop, onCameraHelp: noop, onReview: noop, waiting: 0, online: true }));
  for (const kind of ['fail', 'warn'])
    all[`result${kind}${n}`] = h(el(S.ResultSheet, { kind, shotNo: n, label: copy.SHOTS[n - 1].label, reasons: ['blur', 'underexposed', 'overexposed', 'low_resolution', 'low_overlap', 'portrait_orientation', 'unreadable_image', 'file_too_large', 'exif_missing', 'exif_no_datetime', 'exif_no_focal_length', 'exif_no_orientation', 'exif_screenshot'].filter(c => copy.reasonCopy(c, n)), previewUrl: null, canUseAnyway: true, onRetake: noop, onContinue: noop }));
}
all.coachExtra = h(el(S.CoachPanel, { shotNo: null, inBetween: true, states, hasPhotos: true, portraitNow: false, onCamera: noop, onLibrary: noop, onCameraHelp: noop, onReview: noop, waiting: 0, online: true }));

const allHtml = Object.values(all).join('\n');
const allText = text(allHtml);
const strings = (v) => (typeof v === 'string' ? [v] : v && typeof v === 'object' ? Object.values(v).flatMap(strings) : []);
const copySource = strings(copy).join('\n'); // every string the copy module exports (comments excluded)

console.log('# copy rules');
check('rendered ' + Object.keys(all).length + ' screens/states', Object.keys(all).length > 30);
check('customer copy never says bare "K&D" (always "K&D Roofing")', !/K&(amp;)?D(?! Roofing)/.test(allHtml) && !/K&D(?! Roofing)/.test(copySource.replace(/K&D Roofing/g, '')), (allText.match(/.{20}K&D(?! Roofing).{10}/) || [''])[0]);
check('no "no pressure"', !/no pressure/i.test(allText) && !/no pressure/i.test(copySource));
check('no "solar", no "free" in customer copy', !/\bsolar\b/i.test(allText) && !/\bfree\b/i.test(allText));
check('the staff safety line is on the guide screens', ['intro', 'coach1', 'review', 'heic', 'qcNotRun'].every(k => all[k].includes('cap-safety')));
check('every shot has a tip and a SAMPLE-marked drawing', [1, 2, 3, 4, 5, 6, 7, 8].every(n => all['coach' + n].includes('SAMPLE') && all['coach' + n].includes('data-testid="shot-tip"')));
check('the shot order is clockwise from the front', copy.SHOTS.map(s => s.shotNo).join('') === '12345678');
check('"Open camera" and the library warning are on the shot screen', all.coach1.includes(copy.BTN.openCamera) && text(all.coach1).includes(text(copy.LIBRARY_WARNING)));
check('every QC reason has plain-language copy with a "what to do"', ['blur', 'underexposed', 'overexposed', 'low_resolution', 'low_overlap', 'portrait_orientation', 'unreadable_image'].every(c => { const r = copy.reasonCopy(c, 3); return r && r.title && r.todo; }));
check('copy does not blame the customer or promise a result', !/your fault|guarantee|accurate to/i.test(allText));

console.log('\n# consent gate');
check('consent screen shows the DRAFT, not approved marker when the server says draft', all.consent.includes('data-testid="draft-marker"') && text(all.consent).includes(copy.DRAFT_MARKER));
check('consent screen has no draft marker when the text is approved', !h(el(S.ConsentScreen, consent({ draft: false }))).includes('draft-marker'));
const startBtn = (html) => (html.match(/<button[^>]*data-testid="start-guide"[^>]*>/) || [''])[0];
check('"Start" is disabled with nothing ticked', /disabled/.test(startBtn(all.consent)));
check('"Start" is still disabled with consent but no safety acknowledgement', /disabled/.test(startBtn(h(el(S.ConsentScreen, consent({ consent: true }))))));
check('"Start" is still disabled with the safety acknowledgement but no consent', /disabled/.test(startBtn(h(el(S.ConsentScreen, consent({ ground: true }))))));
check('"Start" is enabled with consent + safety acknowledgement', !/disabled/.test(startBtn(h(el(S.ConsentScreen, consent({ consent: true, ground: true }))))));
check('"Start" is enabled with staff-attested consent + safety acknowledgement', !/disabled/.test(startBtn(h(el(S.ConsentScreen, consent({ attested: true, ground: true }))))));
check('consent screen offers "not now" and "decline" and neither is a submit', all.consent.includes('data-testid="decline"') && text(all.consent).includes(copy.BTN.notNow));
check('the consent text on screen is the proposal copy, verbatim', copy.CONSENT_BODY.every(t => text(all.consent).includes(text(t))));

console.log('\n# recapture list');
const rl = h(el(S.ReviewScreen, reviewProps(session([
  { photoId: 'p3', shotNo: 3, label: 'Right side', severity: 'fail', reasons: ['blur'], offerInBetween: false },
  { photoId: 'p5', shotNo: 5, label: 'Back', severity: 'fail', reasons: ['low_overlap'], offerInBetween: true },
  { photoId: 'p2', shotNo: 2, label: 'Front right corner', severity: 'warn', reasons: ['exif_no_datetime'], offerInBetween: false }], false))));
const rows = [...rl.matchAll(/data-testid="recapture-item" data-shot="(\w+)" data-severity="(\w+)"/g)].map(m => m[1] + ':' + m[2]);
check('failing shots are listed for retake, fails first', rows.join(',') === '3:fail,5:fail,2:warn', rows.join(','));
check('each row has a Retake button naming the shot', (rl.match(/aria-label="Retake [^"]+"/g) || []).length === 3);
check('the overlap failure offers "add a photo in between"', rl.includes(copy.BTN.addInBetween) && (rl.match(new RegExp(copy.BTN.addInBetween, 'g')) || []).length === 1);
check('the heading counts the photos to retake', text(rl).includes('3 photos should be taken again'));
check('Finish is disabled until the session can finish', /disabled/.test((h(el(S.ReviewScreen, reviewProps(session([], false)))).match(/<button[^>]*data-testid="finish"[^>]*>/) || [''])[0]));
const okReview = h(el(S.ReviewScreen, reviewProps(session([], true))));
check('Finish is enabled after 8 shots, and an empty list says so', !/disabled/.test((okReview.match(/<button[^>]*data-testid="finish"[^>]*>/) || [''])[0]) && text(okReview).includes(copy.RECAPTURE_EMPTY));

console.log('\n# withdrawal (stays off until a purge job exists)');
const W = ['We will start deleting', 'Delete these photos', 'wants these photos deleted'];
check('withdrawal text does not render, even if a caller passes withdrawalEnabled and a handler', W.every(s => !allHtml.includes(s)) && !text(all.review).includes('deleted'));
check('the hidden switch is off', /WITHDRAWAL_UI_ENABLED\s*=\s*false/.test(fs.readFileSync(path.join(root, 'src/capture/features.ts'), 'utf8')));
const dist = path.join(root, 'dist/assets');
if (fs.existsSync(dist)) {
  const js = fs.readdirSync(dist).filter(f => f.endsWith('.js')).map(f => [f, fs.readFileSync(path.join(dist, f), 'utf8')]);
  check('the built bundle does not contain the withdrawal confirm string', js.length > 0 && js.every(([, s]) => W.every(w => !s.includes(w))));
  const main = js.find(([f]) => f.startsWith('index-'));
  check('the main bundle has none of the capture screens (the flow is a lazy chunk)', main && !main[1].includes('Photo measurement') && !main[1].includes('K&D Roofing photo guide') && js.some(([f]) => f.startsWith('CapturePage-')));
} else check('dist exists (run npm run build first)', false);

console.log('\n# DRAFT marker: no names');
check('the DRAFT note says "until approved" and names nobody', /until approved\.$/.test(copy.DRAFT_NOTE) && copy.DRAFT_MARKER === 'DRAFT, not approved');
const NAMES = /\b(Todd|Kennedy|Michael|Tester|Designer|Coder|Scranton|Tech|Mini|QC)\b/;
check('no staff names in any exported capture string', !NAMES.test(copySource), (copySource.match(NAMES) || [''])[0]);
check('no staff names in any rendered screen or state', !NAMES.test(allText), (allText.match(NAMES) || [''])[0]);
check('the rendered consent screen shows the marker and the note, with no names', text(all.consent).includes('DRAFT, not approved') && text(all.consent).includes(copy.DRAFT_NOTE));
if (fs.existsSync(path.join(root, 'dist/assets'))) {
  const chunk = fs.readdirSync(path.join(root, 'dist/assets')).filter(f => /^CapturePage-.*\.js$/.test(f)).map(f => fs.readFileSync(path.join(root, 'dist/assets', f), 'utf8')).join('\n');
  check('no staff names in the built capture chunk', chunk.length > 1000 && !NAMES.test(chunk.replace(/[A-Za-z]*Tech[A-Za-z]+/g, '')), (chunk.match(/.{20}\b(Todd|Kennedy|Michael|Tester|Designer|Coder|Scranton)\b.{10}/) || [''])[0]);
}

console.log('\n# plan drawing: the viewer point of view (standing in the street, facing the front)');
const stations = (cur) => [...h(el(PP.ProgressPath, { current: cur, states })).matchAll(/<circle cx="(\d+)" cy="(\d+)"/g)].map(m => [Number(m[1]), Number(m[2])]);
const pos = stations(3);
const HOUSE_X = 100;
check('8 stations, 1 at the bottom centre (front, toward the street)', pos.length === 8 && pos[0][0] === HOUSE_X && pos[0][1] === Math.max(...pos.map(p => p[1])));
check('the right-hand shots (2 front-right corner, 3 right side, 4 rear-right corner) are on the VIEWER\'s right', [1, 2, 3].every(i => pos[i][0] > HOUSE_X));
check('the left-hand shots (6 rear-left corner, 7 left side, 8 front-left corner) are on the viewer\'s left', [5, 6, 7].every(i => pos[i][0] < HOUSE_X));
check('shot 5 (rear) is straight across the house from shot 1', pos[4][0] === HOUSE_X && pos[4][1] === Math.min(...pos.map(p => p[1])));
check('the right side (3) mirrors the left side (7) at the house\'s middle height', pos[2][1] === pos[6][1] && pos[2][0] - HOUSE_X === HOUSE_X - pos[6][0]);
check('labels and the plan agree: shot 3 is "Right side", shot 7 is "Left side"', copy.SHOTS[2].label === 'Right side' && copy.SHOTS[6].label === 'Left side' && copy.SHOTS[1].label === 'Front-right corner' && copy.SHOTS[7].label === 'Front-left corner');
check('the plan says whose left and right it is (intro screen and the plan itself)', text(all.intro).includes(copy.PLAN_NOTE) && h(el(PP.ProgressPath, { current: 3, states })).includes(copy.PLAN_NOTE));
{
  // QC note at 3ff97c4: the street-view note must be on the shot screen itself, not inside Framing tips and not screen-reader only
  const coach = all.coach3;
  const visible = coach.replace(/<details[\s\S]*?<\/details>/g, '').replace(/<p class="cap-sr">[\s\S]*?<\/p>/g, '').replace(/aria-label="[^"]*"/g, '');
  check('every standard shot screen shows the street-view left/right note outside Framing tips, as visible text, exact string',
    [1, 2, 3, 4, 5, 6, 7, 8].every(n => { const c = all['coach' + n].replace(/<details[\s\S]*?<\/details>/g, '').replace(/<p class="cap-sr">[\s\S]*?<\/p>/g, '').replace(/aria-label="[^"]*"/g, ''); return text(c).includes(copy.PLAN_NOTE); })
    && /data-testid="plan-note-shot"/.test(visible));
  check('the note is said once to screen readers (not repeated in the plan description)', (text(coach).split(copy.PLAN_NOTE).length - 1) === 1 && !/aria-label="[^"]*as you see them/.test(coach));
  check('the left/right note string is unchanged from the QC-passed copy', copy.PLAN_NOTE === 'Left and right are as you see them from the street, facing the front of the house.');
}

console.log('\n# "Use this photo anyway"');
const resultFail = h(el(S.ResultSheet, { kind: 'fail', shotNo: 3, label: 'Right side', reasons: ['blur'], previewUrl: null, canUseAnyway: true, onRetake: noop, onContinue: noop, onUseAnyway: noop }));
const resultWarn = h(el(S.ResultSheet, { kind: 'warn', shotNo: 3, label: 'Right side', reasons: ['exif_missing'], previewUrl: null, canUseAnyway: true, onRetake: noop, onContinue: noop, onUseAnyway: noop }));
check('a fail offers "Use this photo anyway"; a warning only offers Continue (nothing to override)', resultFail.includes('data-testid="use-anyway"') && !resultWarn.includes('use-anyway') && resultWarn.includes('continue-warn'));
check('a client-only fail (nothing stored yet) cannot be overridden', !h(el(S.ResultSheet, { kind: 'fail', shotNo: 3, label: 'Right side', reasons: ['portrait_orientation'], previewUrl: null, canUseAnyway: false, onRetake: noop, onContinue: noop, onUseAnyway: noop })).includes('use-anyway'));
const ovList = h(el(S.ReviewScreen, reviewProps(session([{ photoId: 'p3', shotNo: 3, label: 'Right side', severity: 'fail', reasons: ['blur'], offerInBetween: false, userOverridden: true },
  { photoId: 'p5', shotNo: 5, label: 'Rear', severity: 'fail', reasons: ['blur'], offerInBetween: false, userOverridden: false }], false))));
check('an overridden photo says so, stays on the list, and others do not say it', (ovList.match(/data-testid="overridden-note"/g) || []).length === 1 && ovList.includes('data-shot="3"') && text(ovList).includes(copy.OVERRIDDEN_NOTE));

console.log('\n# offline queue cap: 24 photos or 250 MiB, whichever comes first');
check('limits are 24 photos and 250 MiB', QM.MAX_QUEUE_PHOTOS === 24 && QM.MAX_QUEUE_BYTES === 250 * 1024 * 1024);
const MB = 1024 * 1024;
check('queueFullReason: room for the 24th photo, none for the 25th', QM.queueFullReason(Array(23).fill(MB), MB) === null && QM.queueFullReason(Array(24).fill(MB), MB) === 'count');
check('queueFullReason: bytes limit hits first with big photos (10 x 25 MiB fits, 11th does not)', QM.queueFullReason(Array(9).fill(25 * MB), 25 * MB) === null && QM.queueFullReason(Array(10).fill(25 * MB), 25 * MB) === 'bytes');
check('queueFullReason: exactly 250 MiB fits, one byte more does not', QM.queueFullReason([100 * MB, 100 * MB], 50 * MB) === null && QM.queueFullReason([100 * MB, 100 * MB], 50 * MB + 1) === 'bytes');
{
  const origCreate = URL.createObjectURL, origRevoke = URL.revokeObjectURL;
  URL.createObjectURL = () => 'blob:test'; URL.revokeObjectURL = () => undefined;
  const noEvents = { onResult: noop, onRefused: noop, onChange: noop };
  const fake = (size) => ({ size });
  const q1 = new QM.UploadQueue('s', noEvents); q1.online = false;
  let thrown = null, added = 0;
  try { for (let i = 0; i < 30; i++) { q1.add(fake(MB), { shot: 1 }); added++; } } catch (e) { thrown = e; }
  check('the real queue takes 24 photos, then refuses the 25th with QueueFullError(count); the 24 stay queued', added === 24 && thrown instanceof QM.QueueFullError && thrown.reason === 'count' && q1.pending() === 24);
  q1.dispose();
  const q2 = new QM.UploadQueue('s', noEvents); q2.online = false;
  let t2 = null, n2 = 0;
  try { for (let i = 0; i < 24; i++) { q2.add(fake(60 * MB), { shot: 1 }); n2++; } } catch (e) { t2 = e; }
  check('with 60 MiB photos the queue stops at 4 (240 MiB) and refuses the 5th with QueueFullError(bytes)', n2 === 4 && t2 instanceof QM.QueueFullError && t2.reason === 'bytes' && q2.pending() === 4);
  q2.dispose();
  URL.createObjectURL = origCreate; URL.revokeObjectURL = origRevoke;
}
const qfScreen = text(h(el(S.MessageScreen, { testid: 'screen-message', title: copy.QUEUE_FULL.title, body: copy.QUEUE_FULL.count(24), action: copy.BTN.ok, onAction: noop })));
check('the queue-full message is clear, says nothing was lost, and has an OK button', qfScreen.includes('24 photos') && qfScreen.includes('Nothing was lost') && qfScreen.includes('OK') && copy.QUEUE_FULL.bytes.includes('Nothing was lost'));

console.log('\n# layout rules in the stylesheet');
const css = fs.readFileSync(path.join(root, 'src/capture/capture.css'), 'utf8');
check('the consent notice is not an inner scroll box', !/\.cap-consent\s*\{[^}]*overflow/.test(css) && !/\.cap-consent\s*\{[^}]*max-height/.test(css));
check('no capture button bar floats over content (no sticky or fixed bar)', !/\.cap-bar\s*\{[^}]*position:\s*(sticky|fixed)/.test(css));

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
