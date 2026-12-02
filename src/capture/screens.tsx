import { ReactNode, useState } from 'react';
import {
  BTN, CAMERA_DENIED, CHECKING, CONSENT_ATTESTED, CONSENT_BODY, CONSENT_CHECKBOX, CONSENT_TITLE, DRAFT_MARKER, DRAFT_NOTE, EXTRA_TIP, FINISH,
  GROUND_ACK, HEIC, HELP_LINE, HELP_PHONE_HREF, HELP_PHONE_TEXT, INTRO_BODY, INTRO_SETTINGS, INTRO_TITLE, IN_BETWEEN_TIP, LIBRARY_WARNING, OFFLINE,
  PLAN_NOTE, OVERRIDDEN_NOTE, PORTRAIT_PROMPT, QC_DID_NOT_RUN, RECAPTURE_EMPTY, REFS, RETAKE_SHEET_TITLE, SAFETY_LINE, SHARED_FRAMING, SHOTS, UPLOAD_FAILED, WARN_SHEET_TITLE, WITHDRAWN,
  reasonCopy,
} from './copy';
import { OsFamily } from './jpegInfo';
import { PendingReference, RecaptureItem, SessionView } from './api';
import { Ghost } from './components/Ghost';
import { ProgressPath, StationState } from './components/ProgressPath';
import { WITHDRAWAL_UI_ENABLED } from './features';

export function SafetyLine() {
  return <p className="cap-safety" role="note">{SAFETY_LINE}</p>;
}

export function DraftBanner({ show }: { show: boolean }) {
  if (!show) return null;
  return (
    <div className="cap-draft" role="note" data-testid="draft-marker">
      <strong>{DRAFT_MARKER}</strong>
      <span> {DRAFT_NOTE}</span>
    </div>
  );
}

export function HelpLink() {
  return <p className="cap-help">{HELP_LINE.replace(HELP_PHONE_TEXT + '.', '')}<a href={HELP_PHONE_HREF} className="cap-link">{HELP_PHONE_TEXT}</a>.</p>;
}

function Bar({ children }: { children: ReactNode }) {
  return <div className="cap-bar">{children}</div>;
}

// ------------------------------------------------------------------ start, consent, intro

export function StartScreen({ address, onAddress, onContinue, note }: { address: string; onAddress: (v: string) => void; onContinue: () => void; note?: string | null }) {
  const ok = address.trim().length >= 5;
  return (
    <section className="cap-screen" data-testid="screen-start">
      <h1 className="cap-h1">Photo measurement</h1>
      <p className="cap-p">K&amp;D Roofing photo guide for the property you are at.</p>
      {note && <p className="cap-p cap-note" role="status">{note}</p>}
      <label className="cap-label" htmlFor="cap-address">Property address</label>
      <input id="cap-address" className="cap-input" value={address} autoComplete="street-address" onChange={e => onAddress(e.target.value)} />
      <p className="cap-p cap-muted">The address is only used to make an anonymous property ID. It is not stored.</p>
      <Bar><button type="button" className="cap-btn cap-btn--primary" disabled={!ok} onClick={onContinue}>Continue</button></Bar>
    </section>
  );
}

export interface ConsentProps {
  draft: boolean;
  consent: boolean; attested: boolean; ground: boolean;
  onConsent: (v: boolean) => void; onAttested: (v: boolean) => void; onGround: (v: boolean) => void;
  onStart: () => void; onNotNow: () => void; onDecline: () => void;
  busy?: boolean; error?: string | null;
}

export function ConsentScreen(p: ConsentProps) {
  const ready = (p.consent || p.attested) && p.ground && !p.busy;
  return (
    <section className="cap-screen" data-testid="screen-consent">
      <p className="cap-brand">K&amp;D Roofing</p>
      <DraftBanner show={p.draft} />
      <h1 className="cap-h1">{CONSENT_TITLE}</h1>
      <div className="cap-consent" role="region" aria-label="Photo notice">
        {CONSENT_BODY.map((t, i) => <p key={i} className="cap-p">{t}</p>)}
      </div>
      <label className="cap-check"><input type="checkbox" checked={p.consent} onChange={e => p.onConsent(e.target.checked)} data-testid="consent-box" /><span>{CONSENT_CHECKBOX}</span></label>
      <label className="cap-check"><input type="checkbox" checked={p.attested} onChange={e => p.onAttested(e.target.checked)} data-testid="attested-box" /><span>{CONSENT_ATTESTED}</span></label>
      <hr className="cap-hr" />
      <label className="cap-check"><input type="checkbox" checked={p.ground} onChange={e => p.onGround(e.target.checked)} data-testid="ground-box" /><span>{GROUND_ACK}</span></label>
      {p.error && <p className="cap-error" role="alert">{p.error}</p>}
      <Bar>
        <button type="button" className="cap-btn cap-btn--primary" disabled={!ready} onClick={p.onStart} data-testid="start-guide">{BTN.start}</button>
        <button type="button" className="cap-btn cap-btn--text" onClick={p.onNotNow}>{BTN.notNow}</button>
        <button type="button" className="cap-btn cap-btn--text" onClick={p.onDecline} data-testid="decline">{BTN.decline}</button>
      </Bar>
    </section>
  );
}

export function IntroScreen({ onStart }: { onStart: () => void }) {
  return (
    <section className="cap-screen" data-testid="screen-intro">
      <SafetyLine />
      <h1 className="cap-h1">{INTRO_TITLE}</h1>
      <p className="cap-p">{INTRO_BODY}</p>
      <p className="cap-p" data-testid="plan-note">{PLAN_NOTE}</p>
      <ul className="cap-list">{INTRO_SETTINGS.map((t, i) => <li key={i}>{t}</li>)}</ul>
      <Bar><button type="button" className="cap-btn cap-btn--primary" onClick={onStart} data-testid="take-front">{BTN.takeFront}</button></Bar>
    </section>
  );
}

export function WithdrawnScreen() {
  return (
    <section className="cap-screen" data-testid="screen-withdrawn">
      <h1 className="cap-h1">Photo session</h1>
      <p className="cap-p">{WITHDRAWN}</p>
      <HelpLink />
    </section>
  );
}

// ------------------------------------------------------------------ a shot

export interface CoachProps {
  shotNo: number | null;               // null for an extra photo
  inBetween: boolean;
  states: StationState[];
  hasPhotos: boolean;
  portraitNow: boolean;
  onCamera: () => void; onLibrary: () => void; onCameraHelp: () => void; onReview: () => void;
  waiting: number; online: boolean;
}

export function CoachPanel(p: CoachProps) {
  const shot = p.shotNo ? SHOTS[p.shotNo - 1] : null;
  const tip = p.inBetween ? IN_BETWEEN_TIP : shot ? shot.tip : EXTRA_TIP;
  return (
    <section className="cap-screen cap-screen--shot" data-testid="screen-coach">
      <SafetyLine />
      {shot ? <ProgressPath current={shot.shotNo} states={p.states} /> : <h1 className="cap-h1">{p.inBetween ? 'Photo in between' : 'Extra photo'}</h1>}
      <p className="cap-tip" data-testid="shot-tip">{tip}</p>
      {shot && <Ghost shot={shot} caption={tip} />}
      <details className="cap-details">
        <summary>Framing tips</summary>
        <ul className="cap-list">{SHARED_FRAMING.map((t, i) => <li key={i}>{t}</li>)}</ul>
      </details>
      <OfflineStatus waiting={p.waiting} online={p.online} />
      <Bar>
        <button type="button" className="cap-btn cap-btn--primary" onClick={p.onCamera} data-testid="open-camera">{BTN.openCamera}</button>
        <button type="button" className="cap-btn cap-btn--secondary" onClick={p.onLibrary} data-testid="use-library">{BTN.library}</button>
        <p className="cap-p cap-small-ok">{LIBRARY_WARNING}</p>
        <button type="button" className="cap-btn cap-btn--text" onClick={p.onCameraHelp}>The camera will not open</button>
        {p.hasPhotos && <button type="button" className="cap-btn cap-btn--text" onClick={p.onReview}>Review photos</button>}
      </Bar>
    </section>
  );
}

export function OfflineStatus({ waiting, online }: { waiting: number; online: boolean }) {
  if (online && waiting === 0) return null;
  return (
    <div className="cap-status" role="status" data-testid="offline-status">
      {!online && <><strong>{OFFLINE.title}</strong><p className="cap-p">{OFFLINE.body}</p></>}
      {waiting > 0 && <p className="cap-p"><strong>{OFFLINE.waiting(waiting)}</strong></p>}
    </div>
  );
}

export function PortraitPrompt({ onContinue, onCancel }: { onContinue: () => void; onCancel: () => void }) {
  return (
    <Modal title="Turn your phone sideways" testid="portrait-prompt">
      <p className="cap-p">{PORTRAIT_PROMPT}</p>
      <button type="button" className="cap-btn cap-btn--primary" onClick={onContinue}>{BTN.openCamera}</button>
      <button type="button" className="cap-btn cap-btn--text" onClick={onCancel}>{BTN.cancel}</button>
    </Modal>
  );
}

export function Checking() {
  return <p className="cap-checking" role="status" data-testid="checking">{CHECKING}</p>;
}

export interface ResultProps {
  kind: 'fail' | 'warn';
  shotNo: number | null;
  label: string;
  reasons: string[];
  previewUrl: string | null;
  canUseAnyway: boolean;
  onRetake: () => void; onContinue: () => void; onUseAnyway: () => void;
  busy?: boolean;
}

export function ResultSheet(p: ResultProps) {
  return (
    <section className="cap-screen" data-testid={`result-${p.kind}`}>
      <SafetyLine />
      <p className="cap-progress__text"><strong>{p.shotNo ? `Photo ${p.shotNo} of 8 · ${p.label}` : p.label}</strong></p>
      {p.previewUrl && <img className="cap-preview" src={p.previewUrl} alt={`${p.label} photo, ${p.kind === 'fail' ? 'needs a retake' : 'has a warning'}`} />}
      <h1 className="cap-h1">{p.kind === 'fail' ? RETAKE_SHEET_TITLE : WARN_SHEET_TITLE}</h1>
      <ReasonList reasons={p.reasons} shotNo={p.shotNo} />
      <Bar>
        <button type="button" className="cap-btn cap-btn--primary" onClick={p.onRetake} data-testid="retake">{BTN.retake}</button>
        {p.kind === 'warn' && <button type="button" className="cap-btn cap-btn--secondary" onClick={p.onContinue} data-testid="continue-warn">Continue</button>}
        {p.kind === 'fail' && p.canUseAnyway && <button type="button" className="cap-btn cap-btn--text" onClick={p.onUseAnyway} disabled={p.busy} data-testid="use-anyway">{BTN.useAnyway}</button>}
      </Bar>
    </section>
  );
}

export function ReasonList({ reasons, shotNo }: { reasons: string[]; shotNo: number | null }) {
  return (
    <ul className="cap-reasons">
      {reasons.map(code => {
        const c = reasonCopy(code, shotNo);
        if (!c) return null;
        const warn = code.startsWith('exif_');
        return (
          <li key={code} className={`cap-reason cap-reason--${warn ? 'warn' : 'fail'}`} data-reason={code}>
            <span className="cap-reason__icon" aria-hidden="true">{warn ? '!' : '✕'}</span>
            <div><strong>{c.title}</strong><p className="cap-p">{c.todo}</p></div>
          </li>
        );
      })}
    </ul>
  );
}

export function QcDidNotRun({ onTryAgain, onRetake }: { onTryAgain: () => void; onRetake: () => void }) {
  return (
    <section className="cap-screen" data-testid="result-qc-not-run">
      <SafetyLine />
      <h1 className="cap-h1">{QC_DID_NOT_RUN.title}</h1>
      <p className="cap-p">{QC_DID_NOT_RUN.body}</p>
      <Bar>
        <button type="button" className="cap-btn cap-btn--primary" onClick={onTryAgain}>{BTN.tryCheckAgain}</button>
        <button type="button" className="cap-btn cap-btn--secondary" onClick={onRetake}>{BTN.retake}</button>
        <a className="cap-btn cap-btn--text" href={HELP_PHONE_HREF}>{BTN.getHelp}</a>
      </Bar>
    </section>
  );
}

export function UploadFailed({ onTryAgain, onLater }: { onTryAgain: () => void; onLater: () => void }) {
  return (
    <section className="cap-screen" data-testid="upload-failed">
      <h1 className="cap-h1">{UPLOAD_FAILED.title}</h1>
      <p className="cap-p">{UPLOAD_FAILED.body}</p>
      <Bar>
        <button type="button" className="cap-btn cap-btn--primary" onClick={onTryAgain}>{BTN.tryAgain}</button>
        <button type="button" className="cap-btn cap-btn--text" onClick={onLater}>{BTN.tryAgainLater}</button>
      </Bar>
    </section>
  );
}

export function HeicScreen({ onRetake }: { onRetake: () => void }) {
  return (
    <section className="cap-screen" data-testid="screen-heic">
      <SafetyLine />
      <h1 className="cap-h1">{HEIC.title}</h1>
      <p className="cap-p">{HEIC.body}</p>
      <Bar>
        <button type="button" className="cap-btn cap-btn--primary" onClick={onRetake}>{BTN.retakeAsJpeg}</button>
        <a className="cap-btn cap-btn--text" href={HELP_PHONE_HREF}>{BTN.getHelp}</a>
      </Bar>
    </section>
  );
}

export function MessageScreen({ title, body, action, onAction, testid }: { title: string; body: string; action: string; onAction: () => void; testid: string }) {
  return (
    <section className="cap-screen" data-testid={testid}>
      <SafetyLine />
      <h1 className="cap-h1">{title}</h1>
      <p className="cap-p">{body}</p>
      <Bar><button type="button" className="cap-btn cap-btn--primary" onClick={onAction}>{action}</button></Bar>
    </section>
  );
}

export function CameraHelp({ os, onTryAgain, onLibrary, onClose }: { os: OsFamily; onTryAgain: () => void; onLibrary: () => void; onClose: () => void }) {
  const hints = os === 'ios_safari' ? [CAMERA_DENIED.ios] : os === 'ios_other' ? [CAMERA_DENIED.iosOther] : os === 'android' ? [CAMERA_DENIED.android]
    : [CAMERA_DENIED.ios, CAMERA_DENIED.iosOther, CAMERA_DENIED.android];
  return (
    <Modal title={CAMERA_DENIED.title} testid="camera-help">
      <p className="cap-p">{CAMERA_DENIED.body}</p>
      {hints.map((h, i) => <p key={i} className="cap-p">{h}</p>)}
      <button type="button" className="cap-btn cap-btn--primary" onClick={onTryAgain}>{BTN.tryCameraAgain}</button>
      <button type="button" className="cap-btn cap-btn--secondary" onClick={onLibrary}>{BTN.library}</button>
      <a className="cap-btn cap-btn--text" href={HELP_PHONE_HREF}>{BTN.getHelp}</a>
      <button type="button" className="cap-btn cap-btn--text" onClick={onClose}>{BTN.cancel}</button>
    </Modal>
  );
}

export function Modal({ title, children, testid }: { title: string; children: ReactNode; testid?: string }) {
  return (
    <div className="cap-modal" role="dialog" aria-modal="true" aria-label={title} data-testid={testid}>
      <div className="cap-modal__card"><h2 className="cap-h2">{title}</h2>{children}</div>
    </div>
  );
}

// ------------------------------------------------------------------ references

type Method = 'tape' | 'laser';
export interface RefDraft { feet: number; inches: number; method: Method | null; shotNo: number; edgeTag: string; skipped: boolean }
export const EDGE_LABELS: Record<string, string> = {
  front_foundation_wall: 'Front foundation wall', front_eave: 'Front eave', right_foundation_wall: 'Right foundation wall',
  right_rake: 'Right rake', garage_door: 'Garage door', other: 'Other',
};

function Stepper({ label, value, min, max, onChange, step = 1 }: { label: string; value: number; min: number; max: number; onChange: (v: number) => void; step?: number }) {
  return (
    <div className="cap-stepper">
      <span className="cap-stepper__label">{label}</span>
      <button type="button" className="cap-step" aria-label={`Less ${label}`} onClick={() => onChange(Math.max(min, value - step))}>−</button>
      <input className="cap-stepper__input" inputMode="decimal" aria-label={label} value={String(value)} onChange={e => { const v = Number(e.target.value); if (Number.isFinite(v)) onChange(Math.min(max, Math.max(min, v))); }} />
      <button type="button" className="cap-step" aria-label={`More ${label}`} onClick={() => onChange(Math.min(max, value + step))}>+</button>
    </div>
  );
}

export function LengthCard({ title, d, onChange, shots, edgeOptions, onSkip, error }: {
  title: string; d: RefDraft; onChange: (d: RefDraft) => void; shots: { shotNo: number; label: string }[]; edgeOptions: string[]; onSkip: () => void; error?: string | null;
}) {
  return (
    <fieldset className="cap-card" data-testid={`ref-${title}`}>
      <legend className="cap-h2">{title}</legend>
      <label className="cap-label">Photo
        <select className="cap-input" value={d.shotNo} onChange={e => onChange({ ...d, shotNo: Number(e.target.value) })}>
          {shots.map(s => <option key={s.shotNo} value={s.shotNo}>{s.label}</option>)}
        </select></label>
      <label className="cap-label">Edge
        <select className="cap-input" value={d.edgeTag} onChange={e => onChange({ ...d, edgeTag: e.target.value })}>
          {edgeOptions.map(k => <option key={k} value={k}>{EDGE_LABELS[k]}</option>)}
        </select></label>
      <Stepper label="Feet" value={d.feet} min={0} max={1000} onChange={feet => onChange({ ...d, feet })} />
      <Stepper label="Inches" value={d.inches} min={0} max={11} onChange={inches => onChange({ ...d, inches })} />
      <div className="cap-methods" role="group" aria-label="Method">
        {(['tape', 'laser'] as Method[]).map(m => (
          <button key={m} type="button" aria-pressed={d.method === m} className={`cap-btn cap-btn--toggle${d.method === m ? ' is-on' : ''}`} onClick={() => onChange({ ...d, method: m })}>{m === 'tape' ? 'Tape' : 'Laser'}</button>
        ))}
      </div>
      {error && <p className="cap-error" role="alert">{error}</p>}
      <button type="button" className="cap-btn cap-btn--text" onClick={onSkip}>{BTN.dontKnow}</button>
    </fieldset>
  );
}

export function PitchCard({ rise, onChange, onSkip }: { rise: number; onChange: (v: number) => void; onSkip: () => void }) {
  const step = rise < 18 ? 0.5 : 1;
  return (
    <fieldset className="cap-card" data-testid="ref-pitch">
      <legend className="cap-h2">Pitch</legend>
      <div className="cap-stepper">
        <span className="cap-stepper__label">Rise per 12</span>
        <button type="button" className="cap-step" aria-label="Lower pitch" onClick={() => onChange(Math.max(0.5, rise - (rise <= 18 ? 0.5 : 1)))}>−</button>
        <output className="cap-stepper__value" aria-live="polite">{rise}/12</output>
        <button type="button" className="cap-step" aria-label="Higher pitch" onClick={() => onChange(Math.min(36, rise + step))}>+</button>
      </div>
      <button type="button" className="cap-btn cap-btn--text" onClick={onSkip}>{BTN.dontKnow}</button>
    </fieldset>
  );
}

export function ReferencesScreen(p: { children: ReactNode; onContinue: () => void; onSkipAll: () => void; busy: boolean; error: string | null }) {
  return (
    <section className="cap-screen" data-testid="screen-refs">
      <p className="cap-safety" role="note">{REFS.safety}</p>
      <h1 className="cap-h1">Measured lengths</h1>
      {p.children}
      {p.error && <p className="cap-error" role="alert">{p.error}</p>}
      <p className="cap-p cap-muted">{FINISH.noPitch}</p>
      <Bar>
        <button type="button" className="cap-btn cap-btn--primary" onClick={p.onContinue} disabled={p.busy} data-testid="refs-continue">{BTN.continueToReview}</button>
        <button type="button" className="cap-btn cap-btn--text" onClick={p.onSkipAll}>{BTN.skip}</button>
      </Bar>
    </section>
  );
}

// ------------------------------------------------------------------ review + finish

export interface ReviewProps {
  session: SessionView;
  thumbs: Record<string, string>;
  onRetake: (item: RecaptureItem) => void;
  onInBetween: (item: RecaptureItem) => void;
  onAddAnother: () => void;
  onAddMeasurement: () => void;
  onFinish: () => void;
  waiting: number; online: boolean;
  finishing: boolean;
  message: string | null;
  withdrawalEnabled?: boolean;
  onWithdraw?: () => void;
}

export function ReviewScreen(p: ReviewProps) {
  const list = p.session.recapture;
  const fails = list.filter(i => i.severity === 'fail').length;
  const heading = list.length === 0 ? RECAPTURE_EMPTY : `${list.length} ${list.length === 1 ? 'photo should' : 'photos should'} be taken again`;
  return (
    <section className="cap-screen" data-testid="screen-review">
      <SafetyLine />
      <h1 className="cap-h1">Review photos</h1>
      <p className="cap-p" role="status" data-testid="recapture-heading" data-fails={fails}>{heading}</p>
      <OfflineStatus waiting={p.waiting} online={p.online} />
      <ul className="cap-recap">
        {list.map(item => (
          <li key={item.photoId} className="cap-recap__row" data-testid="recapture-item" data-shot={item.shotNo ?? 'extra'} data-severity={item.severity}>
            {p.thumbs[item.photoId] && <img className="cap-thumb" src={p.thumbs[item.photoId]} alt={`${item.label} photo, ${item.severity === 'fail' ? 'needs a retake' : 'optional retake'}`} />}
            <div className="cap-recap__body">
              <strong>{item.label}</strong>
              {item.userOverridden && <p className="cap-p cap-note" data-testid="overridden-note">{OVERRIDDEN_NOTE}</p>}
              {item.reasons.includes('qc_not_run')
                ? <p className="cap-p">{OFFLINE.notChecked}</p>
                : <ReasonList reasons={item.reasons} shotNo={item.shotNo} />}
              <button type="button" className="cap-btn cap-btn--secondary" onClick={() => p.onRetake(item)} aria-label={`Retake ${item.label}`}>{BTN.retake}</button>
              {item.offerInBetween && <button type="button" className="cap-btn cap-btn--text" onClick={() => p.onInBetween(item)}>{BTN.addInBetween}</button>}
            </div>
          </li>
        ))}
      </ul>
      {p.message && <p className="cap-p cap-note" role="status">{p.message}</p>}
      <button type="button" className="cap-btn cap-btn--secondary" onClick={p.onAddAnother} data-testid="add-another">{BTN.addAnother}</button>
      <button type="button" className="cap-btn cap-btn--text" onClick={p.onAddMeasurement}>{BTN.addMeasurement}</button>
      {WITHDRAWAL_UI_ENABLED && p.withdrawalEnabled && p.onWithdraw && <WithdrawalEntry onWithdraw={p.onWithdraw} />}
      <Bar>
        <button type="button" className="cap-btn cap-btn--primary" disabled={!p.session.canFinish || p.finishing} onClick={p.onFinish} data-testid="finish">
          {p.session.canFinish ? BTN.finish : BTN.finishDisabled}
        </button>
      </Bar>
    </section>
  );
}

export function ConfirmModal({ title, body, primary, secondary, onPrimary, onSecondary, testid }: { title: string; body: string; primary: string; secondary: string; onPrimary: () => void; onSecondary: () => void; testid: string }) {
  return (
    <Modal title={title} testid={testid}>
      <p className="cap-p">{body}</p>
      <button type="button" className="cap-btn cap-btn--primary" onClick={onPrimary}>{primary}</button>
      <button type="button" className="cap-btn cap-btn--text" onClick={onSecondary}>{secondary}</button>
    </Modal>
  );
}

export function DoneScreen({ provisional, missingPitch }: { provisional: boolean; missingPitch: boolean }) {
  return (
    <section className="cap-screen" data-testid="screen-done">
      <h1 className="cap-h1">{FINISH.done}</h1>
      {provisional && <p className="cap-p">The report will be provisional.</p>}
      {missingPitch && <p className="cap-p">{FINISH.noPitch}</p>}
      <HelpLink />
    </section>
  );
}

// ------------------------------------------------------------------ withdrawal (OFF until a purge job exists)

/** Rendered only when WITHDRAWAL_UI_ENABLED is true. It is false, so neither this nor its text reaches the screen or the bundle. */
function WithdrawalEntry({ onWithdraw }: { onWithdraw: () => void }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" className="cap-btn cap-btn--text" onClick={() => setOpen(true)}>The customer wants these photos deleted</button>
      {open && (
        <Modal title="Delete these photos?" testid="withdraw-confirm">
          <p className="cap-p">The customer asked us to delete the photos. If you continue, this session will be withdrawn. No new photos can be added. We will start deleting the photo files. This cannot be undone in this session. Call K&amp;D Roofing at (919) 977-4074 if you need help.</p>
          <button type="button" className="cap-btn cap-btn--primary" onClick={onWithdraw}>Delete the photos</button>
          <button type="button" className="cap-btn cap-btn--text" onClick={() => setOpen(false)}>{BTN.cancel}</button>
        </Modal>
      )}
    </>
  );
}
