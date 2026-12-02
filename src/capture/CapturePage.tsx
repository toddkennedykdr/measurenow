import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { NavBar } from '../components/NavBar';
import {
  ApiError, CaptureConfig, createSession, finish as finishApi, getConfig, getSession, NetworkError, overridePhoto, PendingReference, RecaptureItem, rerunQc, saveReferences,
  SessionView, snapshotRecapture, UploadResult,
} from './api';
import { BTN, CONSENT_TEXT_VERSION, DUPLICATE_FILE, FINISH, OFFLINE, QUEUE_FULL, SHOTS } from './copy';
import { detectOs, isPortrait, jpegFacts, sniff } from './jpegInfo';
import { MAX_QUEUE_PHOTOS, QueueFullError, QueueItem, Target, UploadQueue } from './queue';
import { stationStates } from './components/ProgressPath';
import {
  Checking, CameraHelp, CoachPanel, ConfirmModal, ConsentScreen, DoneScreen, EDGE_LABELS, HeicScreen, IntroScreen, LengthCard, MessageScreen, OfflineStatus,
  PitchCard, PortraitPrompt, QcDidNotRun, RefDraft, ReferencesScreen, ResultSheet, ReviewScreen, StartScreen, UploadFailed, WithdrawnScreen,
} from './screens';
import GableEditor from './gable/GableEditor';
import './capture.css';
const UPLOAD_FAILED_BODY = 'Nothing was changed. Check your signal and try again.';

type Step = 'loading' | 'unavailable' | 'start' | 'consent' | 'intro' | 'shot' | 'refs' | 'review' | 'done' | 'withdrawn';
type Phase =
  | { k: 'coach' } | { k: 'portraitPrompt' } | { k: 'cameraHelp' } | { k: 'checking' } | { k: 'heic' } | { k: 'uploadFailed' }
  | { k: 'result'; kind: 'fail' | 'warn'; reasons: string[]; photoId: string | null; clientOnly: boolean }
  | { k: 'qcNotRun'; photoId: string }
  | { k: 'message'; title: string; body: string };

interface ShotTarget { shotNo: number | null; forShot: number | null; replaces: string | null; returnTo: 'review' | null }

const MAX_FEET_INCHES = 12_000;
const blankRef = (shotNo: number, edge: string): RefDraft => ({ feet: 0, inches: 0, method: null, shotNo, edgeTag: edge, skipped: false });
const toInches = (d: RefDraft) => d.feet * 12 + d.inches;


// MN-06: the inspector gable editor rides in this lazy capture chunk (never the main bundle), for /capture?session=<id>&view=gable.
export default function CapturePage() {
  const q = new URLSearchParams(window.location.search);
  const gableSession = q.get('view') === 'gable' ? q.get('session') : null;
  if (gableSession) return <GableEditor sessionId={gableSession} />;
  return <CaptureFlow />;
}

function CaptureFlow() {
  const [config, setConfig] = useState<CaptureConfig | null>(null);
  const [step, setStep] = useState<Step>('loading');
  const [address, setAddress] = useState('');
  const [chk, setChk] = useState({ consent: false, attested: false, ground: false });
  const [busy, setBusy] = useState(false);
  const [startNote, setStartNote] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [session, setSession] = useState<SessionView | null>(null);
  const [target, setTarget] = useState<ShotTarget>({ shotNo: 1, forShot: null, replaces: null, returnTo: null });
  const [phase, setPhase] = useState<Phase>({ k: 'coach' });
  const [queueItems, setQueueItems] = useState<QueueItem[]>([]);
  const [online, setOnline] = useState(typeof navigator === 'undefined' ? true : navigator.onLine);
  const [thumbs, setThumbs] = useState<Record<string, string>>({});
  const [live, setLive] = useState('');
  const [reviewMessage, setReviewMessage] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<null | 'fails' | 'primary' | 'secondary'>(null);
  const [finishing, setFinishing] = useState(false);
  const [doneInfo, setDoneInfo] = useState<{ provisional: boolean; missingPitch: boolean } | null>(null);
  const [refs, setRefs] = useState<{ primary: RefDraft; secondary: RefDraft | null; pitch: number | null; secondaryAsked: boolean; pitchAsked: boolean }>({
    primary: blankRef(1, 'front_foundation_wall'), secondary: null, pitch: null, secondaryAsked: false, pitchAsked: false,
  });
  const [refError, setRefError] = useState<string | null>(null);

  const cameraRef = useRef<HTMLInputElement>(null);
  const libraryRef = useRef<HTMLInputElement>(null);
  const queueRef = useRef<UploadQueue | null>(null);
  const awaiting = useRef<string | null>(null);         // queue item id the screen is waiting on
  const lastItem = useRef<QueueItem | null>(null);
  const sessionRef = useRef<SessionView | null>(null);
  const finishAfterQueue = useRef(false);
  const handlers = useRef<{ handleResult: (i: QueueItem, r: UploadResult) => void; handleRefused: (i: QueueItem, e: ApiError) => void; doFinish: (p: boolean) => Promise<void> }>(null as never);
  sessionRef.current = session;

  // ---- boot: is the feature on? (a 404/503 means off: show nothing special)
  useEffect(() => {
    let alive = true;
    getConfig().then(c => {
      if (!alive) return;
      setConfig(c);
      const sid = new URLSearchParams(window.location.search).get('session');
      if (sid) void resume(sid); else setStep('start');
    }).catch(() => { if (alive) setStep('unavailable'); });
    return () => { alive = false; queueRef.current?.dispose(); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // LOW-2: arriving from a scrolled-down consent or intro (Start / "take front" sit at the bottom at 320x568)
  // must not leave the next screen at that scroll offset. Reset on consent, intro, and each coach shot.
  useEffect(() => {
    if (step === 'consent' || step === 'intro' || (step === 'shot' && phase.k === 'coach')) {
      window.scrollTo(0, 0);
    }
  }, [step, phase.k, target.shotNo]);

  const attachQueue = useCallback((sessionId: string) => {
    queueRef.current?.dispose();
    const q = new UploadQueue(sessionId, {
      // go through handlers.current so a result that lands later sees the latest screen state, not the render that created the queue
      onChange: (items, on) => { setQueueItems(items); setOnline(on); if (items.length === 0 && finishAfterQueue.current) { finishAfterQueue.current = false; void handlers.current.doFinish(true); } },
      onResult: (item, result) => handlers.current.handleResult(item, result),
      onRefused: (item, err) => handlers.current.handleRefused(item, err),
    });
    queueRef.current = q;
    void q.restore();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function resume(sid: string) {
    try {
      const s = await getSession(sid);
      setSession(s);
      attachQueue(sid);
      if (s.status === 'withdrawn') { setStep('withdrawn'); return; }
      if (s.status === 'submitted') { setDoneInfo({ provisional: s.recapture.length > 0, missingPitch: !s.references.some(r => r.role === 'pitch_inclinometer') }); setStep('done'); return; }
      const next = s.shots.find(x => !x.photo);
      if (next) { setTarget({ shotNo: next.shotNo, forShot: null, replaces: null, returnTo: null }); setPhase({ k: 'coach' }); setStep('shot'); } else setStep('review');
    } catch { setStep('start'); setStartNote('That photo session could not be opened.'); }
  }

  // ---- upload results
  function handleResult(item: QueueItem, r: UploadResult) {
    setSession(r.session);
    setThumbs(t => ({ ...t, [r.photoId]: item.previewUrl }));
    const waited = awaiting.current === item.id;
    if (waited) awaiting.current = null;
    const cur = [...r.session.shots.map(s => s.photo), ...r.session.extras].find(p => p && p.id === r.photoId);
    const shotNo = item.target.shot ?? null;
    const label = shotNo ? SHOTS[shotNo - 1].label : 'This photo';
    if (!waited) {
      const bad = r.session.recapture.find(i => i.photoId === r.photoId);
      setLive(bad ? `${label} needs a look. Open Review photos.` : `${label} is done.`);
      if (bad && bad.severity === 'fail') setReviewMessage(`${bad.label} should be taken again.`);
      return;
    }
    if (!r.qcRan || !cur?.qc) { setPhase({ k: 'qcNotRun', photoId: r.photoId }); return; }
    const reasons = [...(cur.landscape === false ? ['portrait_orientation'] : []), ...cur.qc.reasons];
    if (cur.qc.overall === 'fail' || cur.landscape === false) { setPhase({ k: 'result', kind: 'fail', reasons, photoId: r.photoId, clientOnly: false }); return; }
    if (cur.qc.overall === 'warn') { setPhase({ k: 'result', kind: 'warn', reasons, photoId: r.photoId, clientOnly: false }); return; }
    setLive(`${label} is done.`);
    advance(r.session);
  }

  function handleRefused(item: QueueItem, err: ApiError) {
    if (awaiting.current === item.id) awaiting.current = null;
    if (err.code === 'heic_not_supported') setPhase({ k: 'heic' });
    else if (err.code === 'duplicate_file') setPhase({ k: 'message', title: 'Same file', body: DUPLICATE_FILE });
    else if (err.code === 'session_withdrawn') setStep('withdrawn');
    else if (err.code === 'file_too_large') setPhase({ k: 'result', kind: 'fail', reasons: ['file_too_large'], photoId: null, clientOnly: true });
    else setPhase({ k: 'message', title: 'We could not use this photo', body: "Take the photo again with the phone's main camera." });
  }

  const queuedShots = useMemo(() => new Set(queueItems.map(i => i.target.shot).filter((x): x is number => !!x)), [queueItems]);
  const states = useMemo(() => (session ? stationStates(session.shots, queuedShots) : Array(8).fill('todo')), [session, queuedShots]);

  function advance(s: SessionView) {
    if (target.returnTo === 'review') { void goReview(); return; }
    const next = s.shots.find(x => !x.photo && !queuedShots.has(x.shotNo));
    if (target.shotNo === null) { void goReview(); return; }
    if (next) { setTarget({ shotNo: next.shotNo, forShot: null, replaces: null, returnTo: null }); setPhase({ k: 'coach' }); setStep('shot'); return; }
    setStep('refs'); setPhase({ k: 'coach' });
  }

  async function goReview() {
    const id = sessionRef.current?.id;
    setStep('review'); setPhase({ k: 'coach' });
    if (id) { try { setSession(await snapshotRecapture(id)); } catch { /* the list is still computed on screen */ } }
  }

  // ---- consent and start
  async function startSession() {
    if (!chk.ground || !(chk.consent || chk.attested)) return;
    setBusy(true); setError(null);
    try {
      const out = await createSession({ address, consentGiven: true, groundAck: true, consentSource: chk.consent ? 'in_app_checkbox' : 'staff_attested', consentTextVersion: CONSENT_TEXT_VERSION });
      setSession(out.session);
      attachQueue(out.id);
      window.history.replaceState(null, '', `/capture?session=${out.id}`);
      setStep('intro');
    } catch (e) {
      setError(e instanceof NetworkError ? 'You are offline. Try again when you have a signal.' : e instanceof ApiError && e.status === 503 ? 'Photo capture is not set up on this server yet.' : 'We could not start the photo session. Try again.');
    } finally { setBusy(false); }
  }

  function leaveWithoutSaving() {
    // Not now / The customer does not agree: nothing was created, so there is nothing to delete.
    setChk({ consent: false, attested: false, ground: false });
    setStartNote('Nothing was saved.');
    setStep('start');
  }

  // ---- picking and sending a photo
  function chooseCamera() {
    const portrait = typeof window !== 'undefined' && window.matchMedia && window.matchMedia('(orientation: portrait)').matches;
    if (portrait) setPhase({ k: 'portraitPrompt' }); else cameraRef.current?.click();
  }
  const chooseLibrary = () => libraryRef.current?.click();

  async function onFile(file: File | undefined | null) {
    if (!file || !session || !config) return;
    setPhase({ k: 'coach' });
    if (file.size > config.maxBytes) { setPhase({ k: 'result', kind: 'fail', reasons: ['file_too_large'], photoId: null, clientOnly: true }); return; }
    const head = new Uint8Array(await file.slice(0, 262_144).arrayBuffer());
    const kind = sniff(head);
    if (kind === 'heic' || /\.(heic|heif)$/i.test(file.name)) { setPhase({ k: 'heic' }); return; }
    if (kind !== 'jpeg') { setPhase({ k: 'result', kind: 'fail', reasons: ['unreadable_image'], photoId: null, clientOnly: true }); return; }
    if (isPortrait(jpegFacts(head)) === true) { setPhase({ k: 'result', kind: 'fail', reasons: ['portrait_orientation'], photoId: null, clientOnly: true }); return; }
    const t: Target = target.shotNo ? { shot: target.shotNo } : { kind: 'extra', ...(target.forShot ? { forShot: target.forShot } : {}), ...(target.replaces ? { replaces: target.replaces } : {}) };
    let item: QueueItem;
    try { item = queueRef.current!.add(file, t); } catch (e) {
      if (e instanceof QueueFullError) {
        setPhase({ k: 'message', title: QUEUE_FULL.title, body: e.reason === 'count' ? QUEUE_FULL.count(MAX_QUEUE_PHOTOS) : QUEUE_FULL.bytes });
        return;
      }
      throw e;
    }
    lastItem.current = item;
    if (!navigator.onLine) {
      setLive(OFFLINE.waiting(queueRef.current!.pending()));
      if (target.shotNo && target.returnTo !== 'review') advanceOffline(); else { void goReview(); }
      return;
    }
    awaiting.current = item.id;
    setPhase({ k: 'checking' });
  }

  function advanceOffline() {
    const s = sessionRef.current;
    if (!s) return;
    const taken = new Set([...queuedShots, target.shotNo!]);
    const next = s.shots.find(x => !x.photo && !taken.has(x.shotNo));
    if (next) { setTarget({ shotNo: next.shotNo, forShot: null, replaces: null, returnTo: null }); setPhase({ k: 'coach' }); }
    else { setStep('refs'); }
  }

  function retakeTarget(t: ShotTarget) { setTarget(t); setPhase({ k: 'coach' }); setStep('shot'); }

  async function tryCheckAgain(photoId: string) {
    if (!session) return;
    try {
      const s = await rerunQc(session.id, photoId);
      setSession(s);
      const p = [...s.shots.map(x => x.photo), ...s.extras].find(x => x && x.id === photoId);
      if (p?.qc && (p.qc.overall !== 'pass' || p.landscape === false)) setPhase({ k: 'result', kind: p.qc.overall === 'warn' && p.landscape !== false ? 'warn' : 'fail', reasons: [...(p.landscape === false ? ['portrait_orientation'] : []), ...p.qc.reasons], photoId, clientOnly: false });
      else advance(s);
    } catch { setPhase({ k: 'qcNotRun', photoId }); }
  }

  // ---- "Use this photo anyway": recorded on the server (who, when, which checks failed), then the walk goes on. Q10 stays open.
  async function useAnyway(photoId: string | null) {
    if (!session || !photoId) return;
    setBusy(true);
    try {
      const s = await overridePhoto(session.id, photoId);
      setSession(s);
      advance(s);
    } catch {
      setPhase({ k: 'message', title: 'We could not save that choice', body: UPLOAD_FAILED_BODY });
    } finally { setBusy(false); }
  }

  // ---- references
  const readyShots = session ? session.shots.filter(s => s.photo).map(s => ({ shotNo: s.shotNo, label: s.label })) : [];
  async function saveRefsAndContinue() {
    if (!session) return;
    setRefError(null);
    const items: unknown[] = [];
    const len = (role: string, d: RefDraft | null) => {
      if (!d || d.skipped || toInches(d) <= 0) return;
      items.push({ role, shotNo: d.shotNo, edgeTag: d.edgeTag, method: d.method ?? 'tape', value: toInches(d) });
    };
    if (refs.primary.method === null && toInches(refs.primary) > 0) { setRefError('Choose Tape or Laser.'); return; }
    if (refs.secondary && refs.secondary.method === null && toInches(refs.secondary) > 0) { setRefError('Choose Tape or Laser.'); return; }
    if (toInches(refs.primary) > MAX_FEET_INCHES || (refs.secondary && toInches(refs.secondary) > MAX_FEET_INCHES)) { setRefError('That number is too large. Please check the tape and enter it again.'); return; }
    len('primary_scale', refs.primary); len('secondary_scale', refs.secondary);
    if (refs.pitch) items.push({ role: 'pitch_inclinometer', method: 'inclinometer', value: refs.pitch, shotNo: refs.pitch ? 3 : null });
    setBusy(true);
    try { setSession(await saveReferences(session.id, items)); await goReview(); }
    catch (e) { setRefError(e instanceof ApiError && e.code === 'references_same_edge' ? 'Pick a different edge for the second length.' : e instanceof ApiError && e.code === 'reference_too_large' ? 'That number is too large. Please check the tape and enter it again.' : 'We could not save the measurements. Try again.'); }
    finally { setBusy(false); }
  }

  // ---- finish
  function onFinish() {
    if (!session) return;
    if (session.recapture.some(i => i.severity === 'fail')) { setConfirm('fails'); return; }
    return afterFailsConfirm(false);
  }
  function afterFailsConfirm(provisional: boolean) {
    if (!session) return;
    if (!session.references.some(r => r.role === 'primary_scale')) { setConfirm('primary'); return; }
    if (!session.references.some(r => r.role === 'secondary_scale')) { setConfirm('secondary'); return; }
    void doFinish(provisional);
  }
  async function doFinish(provisional: boolean) {
    const s = sessionRef.current;
    if (!s) return;
    setConfirm(null);
    if ((queueRef.current?.pending() ?? 0) > 0) {
      finishAfterQueue.current = true;
      setReviewMessage(OFFLINE.finishOffline);
      queueRef.current?.retry();
      return;
    }
    setFinishing(true);
    try {
      let out;
      try { out = await finishApi(s.id, provisional); }
      catch (e) { if (e instanceof ApiError && e.code === 'confirm_required') out = await finishApi(s.id, true); else throw e; }
      setSession(out);
      setDoneInfo({ provisional: out.provisionalReasons.length > 0, missingPitch: out.missingPitch });
      setStep('done');
    } catch (e) {
      setReviewMessage(e instanceof NetworkError ? OFFLINE.finishOffline : 'We could not finish the session. Try again.');
    } finally { setFinishing(false); }
  }

  handlers.current = { handleResult, handleRefused, doFinish };

  // ---------------------------------------------------------------- render
  const waiting = queueItems.length;
  const os = detectOs(typeof navigator === 'undefined' ? '' : navigator.userAgent);
  const draft = config?.consentDraft ?? true;
  const shotNo = target.shotNo;
  const label = shotNo ? SHOTS[shotNo - 1].label : 'Extra photo';

  let body: JSX.Element | null = null;
  if (step === 'loading') body = <section className="cap-screen"><p className="cap-p" role="status">Loading…</p></section>;
  else if (step === 'unavailable') body = null;
  else if (step === 'start') body = <StartScreen address={address} onAddress={setAddress} note={startNote} onContinue={() => { setStartNote(null); setStep('consent'); }} />;
  else if (step === 'consent') body = (
    <ConsentScreen draft={draft} consent={chk.consent} attested={chk.attested} ground={chk.ground} busy={busy} error={error}
      onConsent={v => setChk(c => ({ ...c, consent: v }))} onAttested={v => setChk(c => ({ ...c, attested: v }))} onGround={v => setChk(c => ({ ...c, ground: v }))}
      onStart={startSession} onNotNow={leaveWithoutSaving} onDecline={leaveWithoutSaving} />
  );
  else if (step === 'intro') body = <IntroScreen onStart={() => { setTarget({ shotNo: 1, forShot: null, replaces: null, returnTo: null }); setPhase({ k: 'coach' }); setStep('shot'); }} />;
  else if (step === 'withdrawn') body = <WithdrawnScreen />;
  else if (step === 'done') body = <DoneScreen provisional={!!doneInfo?.provisional} missingPitch={!!doneInfo?.missingPitch} />;
  else if (step === 'shot') {
    const p = phase;
    if (p.k === 'checking') body = <section className="cap-screen"><Checking /><OfflineStatus waiting={waiting} online={online} /></section>;
    else if (p.k === 'heic') body = <HeicScreen onRetake={() => { setPhase({ k: 'coach' }); setTimeout(() => cameraRef.current?.click(), 0); }} />;
    else if (p.k === 'uploadFailed') body = <UploadFailed onTryAgain={() => { queueRef.current?.retry(); setPhase({ k: 'checking' }); }} onLater={() => { void goReview(); }} />;
    else if (p.k === 'qcNotRun') body = <QcDidNotRun onTryAgain={() => tryCheckAgain(p.photoId)} onRetake={() => setPhase({ k: 'coach' })} />;
    else if (p.k === 'message') body = <MessageScreen testid="screen-message" title={p.title} body={p.body} action={p.title === QUEUE_FULL.title ? BTN.ok : BTN.retake} onAction={() => setPhase({ k: 'coach' })} />;
    else if (p.k === 'result') {
      body = (
        <ResultSheet kind={p.kind} shotNo={shotNo} label={label} reasons={p.reasons} previewUrl={p.photoId ? thumbs[p.photoId] ?? null : lastItem.current?.previewUrl ?? null}
          canUseAnyway={!p.clientOnly && !!p.photoId} onRetake={() => setPhase({ k: 'coach' })} busy={busy}
          onContinue={() => { if (session) advance(session); }}
          onUseAnyway={() => { void useAnyway(p.photoId); }} />
      );
    } else {
      body = (
        <CoachPanel shotNo={shotNo} inBetween={!!target.forShot} states={states} hasPhotos={(session?.standardCurrent ?? 0) > 0} portraitNow={false}
          onCamera={chooseCamera} onLibrary={chooseLibrary} onCameraHelp={() => setPhase({ k: 'cameraHelp' })} onReview={() => void goReview()} waiting={waiting} online={online} />
      );
    }
  } else if (step === 'refs') {
    const edges = Object.keys(EDGE_LABELS);
    body = (
      <ReferencesScreen busy={busy} error={refError} onContinue={saveRefsAndContinue}
        onSkipAll={() => { setRefs(r => ({ ...r, primary: { ...r.primary, skipped: true } })); void goReview(); }}>
        <LengthCard title="Primary length" d={refs.primary} onChange={d => setRefs(r => ({ ...r, primary: d }))} shots={readyShots} edgeOptions={edges}
          onSkip={() => setRefs(r => ({ ...r, primary: { ...r.primary, feet: 0, inches: 0, skipped: true } }))} />
        {refs.secondary
          ? <LengthCard title="Second length" d={refs.secondary} onChange={d => setRefs(r => ({ ...r, secondary: d }))} shots={readyShots} edgeOptions={edges.filter(k => k !== refs.primary.edgeTag || k === 'other')}
              onSkip={() => setRefs(r => ({ ...r, secondary: null }))} />
          : <button type="button" className="cap-btn cap-btn--secondary" onClick={() => setRefs(r => ({ ...r, secondary: blankRef(1, r.primary.edgeTag === 'garage_door' ? 'front_eave' : 'garage_door') }))}>Add a second length</button>}
        {refs.pitch !== null
          ? <PitchCard rise={refs.pitch} onChange={v => setRefs(r => ({ ...r, pitch: v }))} onSkip={() => setRefs(r => ({ ...r, pitch: null }))} />
          : <button type="button" className="cap-btn cap-btn--secondary" onClick={() => setRefs(r => ({ ...r, pitch: 6 }))}>Add pitch (optional)</button>}
      </ReferencesScreen>
    );
  } else if (step === 'review' && session) {
    body = (
      <ReviewScreen session={session} thumbs={thumbs} waiting={waiting} online={online} finishing={finishing} message={reviewMessage}
        onRetake={(item: RecaptureItem) => retakeTarget({ shotNo: item.shotNo, forShot: null, replaces: item.shotNo ? null : item.photoId, returnTo: 'review' })}
        onInBetween={(item: RecaptureItem) => retakeTarget({ shotNo: null, forShot: item.shotNo, replaces: null, returnTo: 'review' })}
        onAddAnother={() => retakeTarget({ shotNo: null, forShot: null, replaces: null, returnTo: 'review' })}
        onAddMeasurement={() => setStep('refs')} onFinish={onFinish} />
    );
  }

  if (step === 'unavailable') return null;
  return (
    <>
      <NavBar />
      <main className="cap-page" data-testid="capture-page">
        <div className="cap-live cap-sr" aria-live="polite" role="status">{live}</div>
        {body}
        <input ref={cameraRef} type="file" accept="image/jpeg" capture="environment" className="cap-file" aria-label="Take a photo" tabIndex={-1} data-testid="camera-input"
          onChange={e => { const f = e.target.files?.[0]; e.target.value = ''; void onFile(f); }} />
        <input ref={libraryRef} type="file" accept="image/jpeg,image/heic,image/heif" className="cap-file" aria-label="Choose an original photo" tabIndex={-1} data-testid="library-input"
          onChange={e => { const f = e.target.files?.[0]; e.target.value = ''; void onFile(f); }} />
        {step === 'shot' && phase.k === 'portraitPrompt' && <PortraitPrompt onContinue={() => { setPhase({ k: 'coach' }); cameraRef.current?.click(); }} onCancel={() => setPhase({ k: 'coach' })} />}
        {step === 'shot' && phase.k === 'cameraHelp' && <CameraHelp os={os} onTryAgain={() => { setPhase({ k: 'coach' }); cameraRef.current?.click(); }} onLibrary={() => { setPhase({ k: 'coach' }); chooseLibrary(); }} onClose={() => setPhase({ k: 'coach' })} />}
        {confirm === 'fails' && <ConfirmModal testid="confirm-fails" title="Some photos still need a retake" body={FINISH.remainingFails} primary={BTN.goToRetakes} secondary={BTN.finishAnyway}
          onPrimary={() => setConfirm(null)} onSecondary={() => { setConfirm(null); afterFailsConfirm(true); }} />}
        {confirm === 'primary' && <ConfirmModal testid="confirm-primary" title="No measured length" body={FINISH.noPrimary} primary={BTN.addMeasurement} secondary={BTN.finishAnyway}
          onPrimary={() => { setConfirm(null); setStep('refs'); }} onSecondary={() => { setConfirm(null); void doFinish(true); }} />}
        {confirm === 'secondary' && <ConfirmModal testid="confirm-secondary" title="Second measured length" body={FINISH.noSecondary} primary={BTN.addMeasurement} secondary={BTN.finishAnyway}
          onPrimary={() => { setConfirm(null); setStep('refs'); }} onSecondary={() => { setConfirm(null); void doFinish(true); }} />}
        {step === 'done' && <p className="cap-p cap-center"><Link to="/" className="cap-link">Back to the dashboard</Link></p>}
      </main>
    </>
  );
}
