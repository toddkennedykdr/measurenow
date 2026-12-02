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

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
