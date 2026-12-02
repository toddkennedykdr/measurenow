/**
 * MN-06 part 2: the inspector-only manual gable editor (plan mode only in M1).
 * Lazy chunk, opened from the capture route as /capture?session=<id>&view=gable. Nothing here is in the main bundle.
 *
 * Number rule: area, squares, per-plane numbers and computed sloped lengths render ONLY when the API status is
 * "complete", exactly as returned. Any other status is "Incomplete" with the reason and no computed numbers, even if
 * the payload carries them. The sketch is drawn from the report's sketch JSON, never from the SVG route.
 */
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent as RPointerEvent } from 'react';
import { Link } from 'react-router-dom';
import { NavBar } from '../../components/NavBar';
import {
  buildGable, editVertices, exportUrl, GableApiError, GableNetworkError, GableReport, getExport, getGable, getSessionRefs, PendingRef, PlanLine,
  putReferences, SessionRefs, SketchLine, Xyz,
} from './api';
import {
  BODY, BTN, EDGE_WORD, errorCopy, FACET_NAME, FACET_SR, HELP, LABEL, LINE_SR, LOUPE_SR, Msg, PENDING_REASON, PITCH_WARNINGS, reasonText, SIDE_WORD,
  STOP_4XX, TITLE, UNSUPPORTED_CODES, VERTEX_SR,
} from './copy';

type EdgeClass = 'eave' | 'rake' | 'ridge';
interface Trace { edgeClass: EdgeClass; side?: 'front' | 'back'; points: [number, number][] }
interface Snapshot { traces: Trace[]; moves: Record<string, Xyz> }
type Fault = { kind: 'unavailable' | 'network' | 'offline' | 'unknown'; retry: () => void };
interface Conflict { currentVersion: number | null; baseVersion: number; moves: Record<string, Xyz>; baseXyz: Record<string, Xyz>; reloaded: boolean; changes: string[] }
interface RefDraft { feet: number; inches: number; method: 'tape' | 'laser'; pitch: number; editing: boolean; dirty: boolean }

const VERTEX_IDS = ['S0', 'S1', 'R0', 'R1', 'N0', 'N1'];
const STEP = 0.5;       // feet per nudge (shown on the control)
const FINE_STEP = 0.1;  // feet per nudge with "Fine step"
const PATTERN: Record<string, string | undefined> = { eave: undefined, ridge: '14 6', rake: '5 5' };
const HIT = 48;         // px, vertex and control hit targets
const MARGIN = 40;      // px kept clear around the drawing so a 48 px target is never clipped

const codeOf = (x: unknown) => (typeof x === 'string' ? x : x && typeof x === 'object' ? String((x as { code?: unknown }).code ?? '') : '');
const sameXyz = (a: Xyz, b: Xyz) => a[0] === b[0] && a[1] === b[1] && a[2] === b[2];
const tidy = (n: number) => Math.round(n * 1e6) / 1e6; // nudge arithmetic only: keeps 0.1 + 0.1 from drifting
const fmt1 = (n: number) => n.toLocaleString('en-US', { minimumFractionDigits: 1, maximumFractionDigits: 1 });
const fmtPitch = (n: number | null) => (n == null ? '' : `${Number(n.toFixed(2))}/12`);
const feetInches = (inches: number) => { const r = Math.round(inches); return `${Math.floor(r / 12)} ft ${r % 12} in`; };

function useWidth<T extends HTMLElement>(): [React.RefObject<T>, number] {
  const ref = useRef<T>(null);
  const [w, setW] = useState(0);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const update = () => setW(el.clientWidth);
    update();
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(update) : null;
    ro?.observe(el);
    window.addEventListener('resize', update);
    return () => { ro?.disconnect(); window.removeEventListener('resize', update); };
  }, []);
  return [ref, w];
}

// ------------------------------------------------------------------ small pieces

function Message({ msg, testId, tone = 'error' }: { msg: Msg; testId: string; tone?: 'error' | 'quiet' }) {
  return (
    <div className={tone === 'error' ? 'gab-error' : 'gab-quiet'} role={tone === 'error' ? 'alert' : 'status'} data-testid={testId}>
      <p className="cap-p gab-strong">{msg.message}</p>
      {msg.recovery && <p className="cap-p">{msg.recovery}</p>}
    </div>
  );
}

function Stepper({ label, value, min, max, step, onChange }: { label: string; value: number; min: number; max: number; step: number; onChange: (v: number) => void }) {
  return (
    <div className="gab-stepper">
      <span className="gab-stepper__label">{label}</span>
      <button type="button" className="gab-btn gab-step" aria-label={`Less ${label}`} onClick={() => onChange(Math.max(min, value - step))}>−</button>
      <input className="gab-stepper__input" inputMode="decimal" aria-label={label} value={String(value)}
        onChange={e => { const v = Number(e.target.value); if (Number.isFinite(v)) onChange(Math.min(max, Math.max(min, v))); }} />
      <button type="button" className="gab-btn gab-step" aria-label={`More ${label}`} onClick={() => onChange(Math.min(max, value + step))}>+</button>
    </div>
  );
}

// ------------------------------------------------------------------ plan tracing canvas (plan units: 100 across)

const PLAN_W = 100, PLAN_H = 75;

function TraceCanvas({ traces, interactive, onAdd }: { traces: Trace[]; interactive: boolean; onAdd?: (pts: [number, number][]) => void }) {
  const [box, w] = useWidth<HTMLDivElement>();
  const h = Math.round(w * (PLAN_H / PLAN_W));
  const k = w / PLAN_W;
  const [start, setStart] = useState<[number, number] | null>(null);
  const down = useRef<{ px: number; py: number; p: [number, number] } | null>(null);
  const toPlan = (e: RPointerEvent<SVGSVGElement>): [number, number] => {
    const r = e.currentTarget.getBoundingClientRect();
    const x = (e.clientX - r.left) / k, y = PLAN_H - (e.clientY - r.top) / k;
    return [Math.round(x * 100) / 100, Math.round(y * 100) / 100];
  };
  const S = (p: [number, number]) => [p[0] * k, (PLAN_H - p[1]) * k] as const;
  return (
    <div className="gab-canvas" ref={box} style={{ height: h || undefined }} data-testid="trace-canvas">
      {w > 0 && (
        <svg width={w} height={h} className="gab-svg" role="img" aria-label={TITLE.trace}
          onPointerDown={interactive ? e => { e.currentTarget.setPointerCapture?.(e.pointerId); down.current = { px: e.clientX, py: e.clientY, p: toPlan(e) }; } : undefined}
          onPointerUp={interactive ? e => {
            const d = down.current; down.current = null;
            if (!d || !onAdd) return;
            const p = toPlan(e);
            if (Math.hypot(e.clientX - d.px, e.clientY - d.py) > 8) { setStart(null); onAdd([d.p, p]); return; } // a stroke
            if (!start) { setStart(p); return; }                                                                 // tap 1
            setStart(null); onAdd([start, p]);                                                                   // tap 2
          } : undefined}>
          <defs>
            <pattern id="gab-grid" width={10 * k} height={10 * k} patternUnits="userSpaceOnUse">
              <path d={`M ${10 * k} 0 L 0 0 0 ${10 * k}`} fill="none" stroke="#dde3ec" strokeWidth="1" />
            </pattern>
          </defs>
          <rect x="0" y="0" width={w} height={h} fill="url(#gab-grid)" />
          {traces.map((t, i) => {
            const pts = t.points.map(S);
            const mid = pts.length ? [(pts[0][0] + pts[pts.length - 1][0]) / 2, (pts[0][1] + pts[pts.length - 1][1]) / 2] : [0, 0];
            const word = `${EDGE_WORD[t.edgeClass]}${t.side ? ` (${SIDE_WORD[t.side]})` : ''}`;
            return (
              <g key={i} data-testid="trace-line" data-class={t.edgeClass}>
                <polyline points={pts.map(p => p.join(',')).join(' ')} fill="none" stroke="#0a1628" strokeWidth="3" strokeDasharray={PATTERN[t.edgeClass]} />
                <text x={mid[0]} y={mid[1] - 6} textAnchor="middle" className="gab-svg-label">{`${i + 1}. ${word}`}</text>
              </g>
            );
          })}
          {start && <circle cx={S(start)[0]} cy={S(start)[1]} r="6" fill="#1b5de0" data-testid="trace-start" />}
        </svg>
      )}
      <ul className="cap-sr">{traces.map((t, i) => <li key={i}>{LINE_SR[t.edgeClass]}</li>)}</ul>
    </div>
  );
}

// ------------------------------------------------------------------ plan sketch from the report JSON (feet)

interface SketchProps {
  report: GableReport; positions: Record<string, Xyz>; showNumbers: boolean; movedLocal: Set<string>;
  selected: string | null; onSelect: (v: string) => void; onDragStart: () => void; onDrag: (v: string, xyz: Xyz) => void; onDragEnd: (v: string, moved: boolean) => void;
  onNudgeKey: (v: string, e: KeyboardEvent<HTMLButtonElement>) => void; editable: boolean;
}

function Sketch({ report, positions, showNumbers, movedLocal, selected, onSelect, onDragStart, onDrag, onDragEnd, onNudgeKey, editable }: SketchProps) {
  const [box, w] = useWidth<HTMLDivElement>();
  const h = Math.min(Math.round(w * 0.8), 440);
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState<[number, number]>([0, 0]);
  const [drag, setDrag] = useState<{ v: string; cx: number; cy: number } | null>(null);
  const dragRef = useRef<{ v: string; x0: number; y0: number; xyz: Xyz; moved: boolean } | null>(null);
  const panRef = useRef<{ x0: number; y0: number; pan: [number, number] } | null>(null);
  const lines = report.sketch?.lines ?? [];
  const base = report.vertices ?? {};
  // bounds from the SAVED drawing so the view does not jump while a point is dragged
  const bounds = useMemo(() => {
    const pts: [number, number][] = [];
    for (const v of Object.values(base)) pts.push([v.xyz[0], v.xyz[1]]);
    for (const l of lines) { pts.push(l.from); pts.push(l.to); }
    if (!pts.length) return { cx: 0, cy: 0, bw: 1, bh: 1 };
    const xs = pts.map(p => p[0]), ys = pts.map(p => p[1]);
    const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
    return { cx: (x0 + x1) / 2, cy: (y0 + y1) / 2, bw: Math.max(x1 - x0, 1), bh: Math.max(y1 - y0, 1) };
  }, [report]); // eslint-disable-line react-hooks/exhaustive-deps
  const scale = w > 0 ? Math.min((w - 2 * MARGIN) / bounds.bw, (h - 2 * MARGIN) / bounds.bh) * zoom : 1;
  const cx = bounds.cx + pan[0], cy = bounds.cy + pan[1];
  const toS = (p: [number, number] | number[], sc = scale, ox = w / 2, oy = h / 2, ccx = cx, ccy = cy) => [ox + (p[0] - ccx) * sc, oy - (p[1] - ccy) * sc] as const;
  const endpoints = (l: SketchLine): [[number, number], [number, number], string[]] => {
    const ids = l.edge.split('|');
    const a = positions[ids[0]], b = positions[ids[1]];
    return a && b ? [[a[0], a[1]], [b[0], b[1]], ids] : [l.from, l.to, ids];
  };
  const edgeLabel = (l: SketchLine) => report.edges.find(e => e.key === l.edge)?.label ?? l.label ?? '';
  const movedSaved = (v: string) => report.vertices?.[v]?.provenance?.source === 'inspector_manual';

  const drawLines = (sc: number, ox: number, oy: number, ccx: number, ccy: number, labels: boolean) => (
    <>
      {showNumbers && report.sketch?.facets?.map(f => {
        const ids = f.id === 'south' ? ['S0', 'S1', 'R1', 'R0'] : f.id === 'north' ? ['R0', 'R1', 'N1', 'N0'] : [];
        if (!ids.every(v => positions[v])) return null;
        return <polygon key={f.id} points={ids.map(v => toS(positions[v], sc, ox, oy, ccx, ccy).join(',')).join(' ')} className={`gab-facet gab-facet--${f.id}`} />;
      })}
      {lines.map(l => {
        const [a, b, ids] = endpoints(l);
        const A = toS(a, sc, ox, oy, ccx, ccy), B = toS(b, sc, ox, oy, ccx, ccy);
        const stale = ids.some(v => movedLocal.has(v));
        const text = labels ? `${EDGE_WORD[l.class] ?? l.class}${showNumbers && !stale ? ` ${edgeLabel(l)}` : ''}` : '';
        return (
          <g key={l.edge} data-testid="sketch-line" data-class={l.class} data-edge={l.edge}>
            <line x1={A[0]} y1={A[1]} x2={B[0]} y2={B[1]} stroke="#0a1628" strokeWidth="3" strokeDasharray={PATTERN[l.class]} />
            {text && (() => {
              // labels sit inside the outline: beside a steep line (on the side toward the centre), above a flat one
              const mx = (A[0] + B[0]) / 2, my = (A[1] + B[1]) / 2;
              const steep = Math.abs(B[1] - A[1]) > Math.abs(B[0] - A[0]);
              const inward = mx < ox ? 1 : -1;
              return steep
                ? <text x={mx + inward * 8} y={my + 5} textAnchor={inward > 0 ? 'start' : 'end'} className="gab-svg-label">{text}</text>
                : <text x={mx} y={my - 6} textAnchor="middle" className="gab-svg-label">{text}</text>;
            })()}
          </g>
        );
      })}
    </>
  );

  const ids = VERTEX_IDS.filter(v => positions[v]);
  const loupeV = drag?.v ?? null;
  const LOUPE = 128, LZ = 3;
  let loupe: JSX.Element | null = null;
  if (loupeV && positions[loupeV] && w > 0) {
    const p = positions[loupeV];
    const vs = toS(p);
    // a magnified inset NEAR the thumb, never under it: the top corner on the other side of the drawing
    const left = vs[0] > w / 2 ? 8 : w - LOUPE - 8;
    const top = vs[1] > h / 2 ? 8 : h - LOUPE - 8;
    loupe = (
      <div className="gab-loupe" style={{ left, top, width: LOUPE, height: LOUPE }} role="img" aria-label={LOUPE_SR} data-testid="loupe">
        <svg width={LOUPE} height={LOUPE}>
          {drawLines(scale * LZ, LOUPE / 2, LOUPE / 2, p[0], p[1], false)}
          <circle cx={LOUPE / 2} cy={LOUPE / 2} r="7" className="gab-dot gab-dot--sel" />
          <line x1={LOUPE / 2 - 14} y1={LOUPE / 2} x2={LOUPE / 2 + 14} y2={LOUPE / 2} stroke="#c62828" strokeWidth="1" />
          <line x1={LOUPE / 2} y1={LOUPE / 2 - 14} x2={LOUPE / 2} y2={LOUPE / 2 + 14} stroke="#c62828" strokeWidth="1" />
        </svg>
      </div>
    );
  }

  return (
    <div className="gab-sketch">
      <div className="gab-canvas gab-canvas--sketch" ref={box} style={{ height: h || undefined }} data-testid="sketch">
        {w > 0 && (
          <svg width={w} height={h} className="gab-svg" role="img" aria-label={TITLE.results}
            onPointerDown={e => { e.currentTarget.setPointerCapture?.(e.pointerId); panRef.current = { x0: e.clientX, y0: e.clientY, pan }; }}
            onPointerMove={e => { const p = panRef.current; if (p) setPan([p.pan[0] - (e.clientX - p.x0) / scale, p.pan[1] + (e.clientY - p.y0) / scale]); }}
            onPointerUp={() => { panRef.current = null; }} onPointerCancel={() => { panRef.current = null; }}>
            {drawLines(scale, w / 2, h / 2, cx, cy, true)}
            {ids.map(v => {
              const s = toS(positions[v]);
              return (
                <g key={v}>
                  <circle cx={s[0]} cy={s[1]} r={selected === v ? 8 : 6} className={`gab-dot${selected === v ? ' gab-dot--sel' : ''}`} />
                  {movedSaved(v) && <text x={s[0] + (s[0] > w / 2 ? -12 : 12)} y={s[1] + (s[1] > h / 2 ? -14 : 22)} textAnchor={s[0] > w / 2 ? 'end' : 'start'} className="gab-svg-moved" data-testid={`moved-${v}`}>✎ {LABEL.moved}</text>}
                </g>
              );
            })}
          </svg>
        )}
        {w > 0 && editable && ids.map(v => {
          const s = toS(positions[v]);
          return (
            <button key={v} type="button" className={`gab-handle${selected === v ? ' is-selected' : ''}`} style={{ left: s[0] - HIT / 2, top: s[1] - HIT / 2, width: HIT, height: HIT }}
              aria-label={VERTEX_SR[v]} aria-pressed={selected === v} data-testid={`vertex-${v}`} data-vertex={v}
              onKeyDown={e => onNudgeKey(v, e)}
              onPointerDown={e => {
                e.stopPropagation(); e.preventDefault();
                e.currentTarget.setPointerCapture?.(e.pointerId);
                dragRef.current = { v, x0: e.clientX, y0: e.clientY, xyz: positions[v], moved: false };
                onSelect(v);
              }}
              onPointerMove={e => {
                const d = dragRef.current;
                if (!d) return;
                const dx = e.clientX - d.x0, dy = e.clientY - d.y0;
                if (!d.moved && Math.hypot(dx, dy) < 3) return;
                if (!d.moved) { d.moved = true; onDragStart(); }
                setDrag({ v, cx: e.clientX, cy: e.clientY });
                onDrag(v, [d.xyz[0] + dx / scale, d.xyz[1] - dy / scale, d.xyz[2]]);
              }}
              onPointerUp={() => { const d = dragRef.current; dragRef.current = null; setDrag(null); if (d) onDragEnd(v, d.moved); }}
              onPointerCancel={() => { const d = dragRef.current; dragRef.current = null; setDrag(null); if (d) onDragEnd(v, d.moved); }}>
              <span className="cap-sr">{VERTEX_SR[v]}</span>
            </button>
          );
        })}
        {loupe}
      </div>
      <div className="gab-row gab-zoom">
        <button type="button" className="gab-btn" onClick={() => setZoom(z => Math.min(8, z * 1.5))}>{BTN.zoomIn}</button>
        <button type="button" className="gab-btn" onClick={() => setZoom(z => Math.max(0.5, z / 1.5))}>{BTN.zoomOut}</button>
        <button type="button" className="gab-btn" onClick={() => { setZoom(1); setPan([0, 0]); }}>{BTN.fit}</button>
      </div>
      <ul className="cap-sr">{lines.map(l => <li key={l.edge}>{LINE_SR[l.class] ?? EDGE_WORD[l.class]}</li>)}</ul>
    </div>
  );
}

// ------------------------------------------------------------------ the editor

export default function GableEditor({ sessionId }: { sessionId: string }) {
  const [view, setView] = useState<'loading' | 'empty' | 'trace' | 'report'>('loading');
  const [report, setReport] = useState<GableReport | null>(null);
  const [session, setSession] = useState<SessionRefs | null>(null);
  const [stop, setStop] = useState<string | null>(null);
  const [fault, setFault] = useState<Fault | null>(null);
  const [busy, setBusy] = useState(false);
  const [inline, setInline] = useState<{ where: 'build' | 'edit' | 'refs'; msg: Msg } | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [conflict, setConflict] = useState<Conflict | null>(null);
  const [traces, setTraces] = useState<Trace[]>([]);
  const [moves, setMoves] = useState<Record<string, Xyz>>({});
  const [past, setPast] = useState<Snapshot[]>([]);
  const [future, setFuture] = useState<Snapshot[]>([]);
  const [edgeClass, setEdgeClass] = useState<EdgeClass>('eave');
  const [side, setSide] = useState<'front' | 'back' | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [fine, setFine] = useState(false);
  const [note, setNote] = useState('');
  const [ref, setRef] = useState<RefDraft>({ feet: 0, inches: 0, method: 'tape', pitch: 0, editing: false, dirty: false });
  const refsBox = useRef<HTMLDivElement>(null);
  const live = useRef<HTMLParagraphElement>(null);

  // ---------------------------------------------------------------- loading
  const fail = useCallback((err: unknown, where: 'load' | 'build' | 'edit' | 'refs', retry: () => void) => {
    if (err instanceof GableNetworkError) {
      setFault({ kind: where === 'load' && typeof navigator !== 'undefined' && navigator.onLine === false ? 'offline' : 'network', retry });
      return;
    }
    if (!(err instanceof GableApiError)) { setFault({ kind: 'unknown', retry }); return; }
    if (err.status === 503) { setFault({ kind: 'unavailable', retry }); return; }
    if (err.status >= 500) { setFault({ kind: 'unknown', retry }); return; }
    if (err.code === 'session_closed' && where !== 'refs') {
      // status `complete`: keep the results in view, read-only, with the calm note (not a stop screen)
      setSession(s => s ? { ...s, status: 'complete' } : { id: sessionId, status: 'complete', references: [] });
      setMoves({});
      return;
    }
    if (err.code === 'session_not_found' || err.code === 'session_withdrawn' || (err.code === 'consent_required' && where !== 'refs')) {
      setStop(err.code); return;
    }
    if (where === 'refs' && err.code === 'session_closed') {
      setInline({ where, msg: { message: BODY.refsLocked, recovery: '' } }); return;
    }
    if (where === 'load') { setFault({ kind: 'unknown', retry }); return; }
    setInline({ where, msg: errorCopy(where, err.status, err.code) });
  }, []);

  const applyReport = useCallback((r: GableReport) => {
    setReport(r); setView('report'); setMoves({}); setPast([]); setFuture([]); setSelected(null);
  }, []);

  const load = useCallback(async () => {
    setBusy(true); setFault(null); setStop(null); setInline(null); setNotice(null);
    const sref = getSessionRefs(sessionId).then(s => { setSession(s); return s; }).catch(() => null);
    try {
      const r = await getGable(sessionId);
      applyReport(r);
    } catch (e) {
      if (e instanceof GableApiError && e.status === 404 && e.code === 'gable_not_built') { setReport(null); setView(v => (v === 'trace' ? 'trace' : 'empty')); }
      else { setView(v => (v === 'loading' ? 'empty' : v)); fail(e, 'load', () => void load()); }
    } finally { await sref; setBusy(false); }
  }, [sessionId, applyReport, fail]);

  useEffect(() => { void load(); }, [load]);
  useEffect(() => { window.scrollTo(0, 0); }, [view]);

  // typed references (raw values the inspector entered; never computed)
  const typed = useMemo(() => {
    const att = report?.references?.attached ?? [];
    const pend = session?.references ?? [];
    const eaveAtt = att.find(a => a.role === 'primary_scale' && a.unit === 'in' && a.edgeKey === 'S0|S1');
    const eavePend = pend.find(p => p.role === 'primary_scale' && p.edgeTag === 'front_eave');
    const pitchAtt = att.find(a => a.role === 'pitch_inclinometer');
    const pitchPend = pend.find(p => p.role === 'pitch_inclinometer');
    return {
      eaveIn: eavePend?.value ?? eaveAtt?.value ?? null,
      eaveMethod: (eavePend?.method ?? eaveAtt?.method ?? 'tape') as 'tape' | 'laser',
      pitch: pitchPend?.value ?? pitchAtt?.value ?? null,
    };
  }, [report, session]);
  useEffect(() => {
    setRef(r => (r.dirty ? r : { ...r, feet: typed.eaveIn ? Math.floor(Math.round(typed.eaveIn) / 12) : 0, inches: typed.eaveIn ? Math.round(typed.eaveIn) % 12 : 0, method: typed.eaveMethod === 'laser' ? 'laser' : 'tape', pitch: typed.pitch ?? 0 }));
  }, [typed]);

  // ---------------------------------------------------------------- history (local, no API)
  const snap = (): Snapshot => ({ traces, moves });
  const remember = () => { setPast(p => [...p, snap()]); setFuture([]); };
  const restore = (s: Snapshot) => { setTraces(s.traces); setMoves(s.moves); };

  const positions = useMemo(() => {
    const out: Record<string, Xyz> = {};
    for (const [k, v] of Object.entries(report?.vertices ?? {})) out[k] = moves[k] ?? v.xyz;
    return out;
  }, [report, moves]);
  const changedMoves = useCallback((m: Record<string, Xyz>) => {
    const out: Record<string, Xyz> = {};
    for (const [k, xyz] of Object.entries(m)) { const b = report?.vertices?.[k]?.xyz; if (b && !sameXyz(b, xyz)) out[k] = xyz; }
    return out;
  }, [report]);
  const unsaved = Object.keys(changedMoves(moves));
  const movedLocal = useMemo(() => new Set(unsaved), [unsaved.join()]); // eslint-disable-line react-hooks/exhaustive-deps

  // saved undo (§5.4): the latest saved version's moved points go back to provenance.previous
  const lastSaved = useMemo(() => {
    if (!report?.vertices || report.graphVersion == null) return null;
    const ids = Object.entries(report.vertices).filter(([, v]) => v.provenance?.source === 'inspector_manual' && v.provenance.graphVersion === report.graphVersion).map(([k]) => k);
    if (!ids.length) return null;
    const back: Record<string, Xyz> = {};
    for (const k of ids) {
      const p = report.vertices[k].provenance.previous;
      if (!Array.isArray(p) || p.length !== 3 || !p.every(n => typeof n === 'number')) return { ok: false as const };
      back[k] = p as Xyz;
    }
    return { ok: true as const, back };
  }, [report]);

  // ---------------------------------------------------------------- saving moves (PATCH)
  const save = useCallback(async (m: Record<string, Xyz>, baseVersion: number, reason: string) => {
    setBusy(true); setInline(null); setNotice(null); setFault(null);
    try {
      const r = await editVertices(sessionId, baseVersion, m, reason || undefined);
      applyReport(r); setNote('');
      if (live.current) live.current.textContent = '';
    } catch (e) {
      if (e instanceof GableApiError && e.status === 400 && e.code === 'moves_unchanged') { setNotice(BODY.unchanged); return; }
      if (e instanceof GableApiError && e.status === 409 && e.code === 'graph_version_conflict') {
        const baseXyz: Record<string, Xyz> = {};
        for (const k of Object.keys(m)) if (report?.vertices?.[k]) baseXyz[k] = report.vertices[k].xyz;
        setConflict({ currentVersion: typeof e.body?.currentVersion === 'number' ? e.body.currentVersion : null, baseVersion, moves: m, baseXyz, reloaded: false, changes: [] });
        setMoves({}); setPast([]); setFuture([]);
        return;
      }
      if (e instanceof GableApiError && e.status === 409 && e.code === 'gable_provisional_no_geometry') {
        // drop the stale complete numbers immediately (same gate as the conflict path), then load the current Incomplete result
        setReport(r => r ? { ...r, status: 'provisional' } : r);
        setMoves({}); setPast([]); setFuture([]); setSelected(null);
        try { applyReport(await getGable(sessionId)); }
        catch (e2) { fail(e2, 'load', () => void load()); }
        return;
      }
      fail(e, 'edit', () => void save(m, baseVersion, reason));
    } finally { setBusy(false); }
  }, [sessionId, applyReport, fail, report]);

  const saveMoves = () => {
    if (!report || report.graphVersion == null) return;
    const m = changedMoves(moves);
    if (!Object.keys(m).length) { setNotice(BODY.unchanged); return; } // only changed points are ever sent
    void save(m, report.graphVersion, note.trim());
  };

  const undo = () => {
    if (past.length) { const prev = past[past.length - 1]; setFuture(f => [...f, snap()]); setPast(p => p.slice(0, -1)); restore(prev); return; }
    if (view === 'report' && report?.graphVersion != null && lastSaved?.ok) void save(lastSaved.back, report.graphVersion, '');
  };
  const redo = () => {
    if (!future.length) return;
    const next = future[future.length - 1]; setPast(p => [...p, snap()]); setFuture(f => f.slice(0, -1)); restore(next);
  };
  const canUndo = past.length > 0 || (view === 'report' && !!lastSaved?.ok && !busy);

  // ---------------------------------------------------------------- nudges (non-drag moves)
  const nudge = (v: string, dx: number, dy: number, dz: number) => {
    const cur = positions[v];
    if (!cur) return;
    const s = fine ? FINE_STEP : STEP;
    remember();
    setMoves(m => ({ ...m, [v]: [tidy(cur[0] + dx * s), tidy(cur[1] + dy * s), tidy(cur[2] + dz * s)] }));
    setSelected(v);
    setNotice(null);
  };
  const onNudgeKey = (v: string, e: KeyboardEvent<HTMLButtonElement>) => {
    const map: Record<string, [number, number, number]> = { ArrowLeft: [-1, 0, 0], ArrowRight: [1, 0, 0], ArrowUp: [0, 1, 0], ArrowDown: [0, -1, 0], PageUp: [0, 0, 1], PageDown: [0, 0, -1] };
    const d = map[e.key];
    if (!d) return;
    e.preventDefault();
    nudge(v, d[0], d[1], d[2]);
  };

  // ---------------------------------------------------------------- references + build
  const refsLocked = !!session && session.status !== 'capturing';
  const refItems = (): unknown[] => {
    const keep = (session?.references ?? []).filter(p => p.role !== 'primary_scale' && p.role !== 'pitch_inclinometer')
      .map(({ role, shotNo, edgeTag, note: n, method, value }: PendingRef) => ({ role, shotNo, edgeTag, note: n, method, value }));
    return [
      ...keep,
      { role: 'primary_scale', shotNo: 1, edgeTag: 'front_eave', method: ref.method, value: ref.feet * 12 + ref.inches },
      { role: 'pitch_inclinometer', shotNo: 3, method: 'inclinometer', value: ref.pitch },
    ];
  };

  const measure = useCallback(async () => {
    setBusy(true); setInline(null); setNotice(null); setFault(null);
    try {
      if (ref.dirty && !refsLocked) {
        try { setSession(await putReferences(sessionId, refItems())); setRef(r => ({ ...r, dirty: false, editing: false })); }
        catch (e) { fail(e, 'refs', () => void measure()); return; }
      }
      let lines: PlanLine[] = traces.map(t => ({ edgeClass: t.edgeClass, ...(t.side ? { side: t.side } : {}), points: t.points }));
      if (!lines.length && report) {
        try {
          const ex = await getExport(sessionId);
          lines = ex.traceSet?.inputKind === 'plan' ? ex.traceSet.traces.plan?.polylines ?? [] : [];
          setTraces(lines.map(l => ({ edgeClass: l.edgeClass, side: l.side, points: l.points })));
        } catch (e) { fail(e, 'build', () => void measure()); return; }
      }
      const r = await buildGable(sessionId, lines);
      applyReport(r);
    } catch (e) {
      fail(e, 'build', () => void measure());
    } finally { setBusy(false); }
  }, [ref, traces, report, sessionId, applyReport, fail]); // eslint-disable-line react-hooks/exhaustive-deps

  // ---------------------------------------------------------------- conflict (§9.1)
  const reloadLatest = async (): Promise<GableReport | null> => {
    if (!conflict) return null;
    setBusy(true); setFault(null); setInline(null);
    try {
      const r = await getGable(sessionId);
      const changes = Object.entries(r.vertices ?? {})
        .filter(([, v]) => v.provenance?.source === 'inspector_manual' && (v.provenance.graphVersion ?? 0) > conflict.baseVersion)
        .map(([k, v]) => `${VERTEX_SR[k] ?? k}${v.provenance.reason ? ` ${v.provenance.reason}` : ''}`);
      setReport(r); setView('report');
      setConflict(c => (c ? { ...c, reloaded: true, changes, currentVersion: r.graphVersion ?? c.currentVersion } : c));
      return r;
    } catch (e) { fail(e, 'load', () => void reloadLatest()); return null; } finally { setBusy(false); }
  };
  const reapply = async () => {
    if (!conflict) return;
    const r = conflict.reloaded ? report : await reloadLatest();
    if (!r || r.graphVersion == null) return;
    const m: Record<string, Xyz> = {};
    for (const [k, target] of Object.entries(conflict.moves)) {
      const latest = r.vertices?.[k]?.xyz, was = conflict.baseXyz[k];
      if (!latest) continue; // that point no longer exists: dropped
      m[k] = was ? [latest[0] + (target[0] - was[0]), latest[1] + (target[1] - was[1]), latest[2] + (target[2] - was[2])] : target;
    }
    setConflict(null);
    void save(m, r.graphVersion, '');
  };
  const discard = async () => {
    if (!conflict) return;
    if (!conflict.reloaded) await reloadLatest();
    setConflict(null); setMoves({}); setPast([]); setFuture([]);
  };

  // ---------------------------------------------------------------- render
  const readOnly = session?.status === 'complete';
  const complete = report?.status === 'complete';
  const showNumbers = !!report && complete && !busy && !fault && !conflict;
  const codes = report ? [...report.blocking, ...report.warnings].map(codeOf) : [];
  const unsupported = !!report && !complete && report.blocking.some(b => UNSUPPORTED_CODES.has(codeOf(b)));
  const pitchWarning = codes.some(c => PITCH_WARNINGS.has(c));
  const hasGraph = !!report?.sketch?.lines?.length;
  const banner = complete && (report!.warnings.length > 0 || report!.blocking.length > 0);
  const msgAt = (where: 'build' | 'edit' | 'refs') => (inline?.where === where ? <Message msg={inline.msg} testId={`error-${where}`} /> : null);

  // one primary action in the sticky bottom bar (§13); everything else sits in the page so the bar never hides content
  const primary = stop ? null
    : view === 'empty' ? <button type="button" className="gab-btn gab-btn--primary" onClick={() => setView('trace')} data-testid="trace-plan">{BTN.tracePlan}</button>
    : view === 'trace' || (view === 'report' && !complete && !readOnly) ? <button type="button" className="gab-btn gab-btn--primary" disabled={busy} onClick={() => void measure()} data-testid="measure">{BTN.measure}</button>
    : null;
  const undoRow = (view === 'trace' || view === 'report') && !stop && !readOnly && (
    <div className="gab-row" data-testid="undo-row">
      <button type="button" className="gab-btn" disabled={!canUndo} onClick={undo} data-testid="undo">{BTN.undo}</button>
      <button type="button" className="gab-btn" disabled={!future.length} onClick={redo} data-testid="redo">{BTN.redo}</button>
    </div>
  );
  const moreActions = view === 'report' && !stop && (
    <div className="gab-row gab-row--wrap" data-testid="more-actions">
      {complete && !fault && !conflict && !busy && <a className="gab-btn" href={exportUrl(sessionId)} download={`gable-${sessionId}.json`} data-testid="export">{BTN.exportJson}</a>}
      {!refsLocked && !readOnly && <button type="button" className="gab-btn" onClick={() => { setRef(r => ({ ...r, editing: true })); refsBox.current?.scrollIntoView({ block: 'start' }); }} data-testid="add-measurement">{BTN.addMeasurement}</button>}
      {!readOnly && <button type="button" className="gab-btn" onClick={() => setView('trace')} data-testid="trace-plan">{BTN.tracePlan}</button>}
      {complete && !readOnly && <button type="button" className="gab-btn" disabled={busy} onClick={() => void measure()} data-testid="measure">{BTN.measure}</button>}
    </div>
  );

  const faultPanel = fault && (
    <section className="gab-panel" data-testid={`fault-${fault.kind}`} role="alert">
      {fault.kind === 'unavailable' && (<><h2 className="cap-h2">{TITLE.unavailable}</h2><p className="cap-p">{BODY.unavailable}</p></>)}
      {fault.kind === 'network' && <p className="cap-p">{BODY.network}</p>}
      {fault.kind === 'offline' && <p className="cap-p">{BODY.offlineStart}</p>}
      {fault.kind === 'unknown' && <p className="cap-p">{BODY.unknown}</p>}
      <button type="button" className="gab-btn gab-btn--primary" onClick={() => fault.retry()}>{BTN.tryAgain}</button>
    </section>
  );

  const refsPanel = (
    <section className="gab-panel" ref={refsBox} data-testid="refs-panel" aria-labelledby="gab-refs-h">
      <h2 className="cap-h2" id="gab-refs-h">{TITLE.references}</h2>
      {!ref.editing && (typed.eaveIn != null || typed.pitch != null) ? (
        <>
          <dl className="gab-dl" data-testid="refs-typed">
            {typed.eaveIn != null && (<><dt>{LABEL.measuredEave}</dt><dd>{feetInches(typed.eaveIn)} <span className="cap-muted">{LABEL.typed}</span></dd></>)}
            {typed.pitch != null && (<><dt>{LABEL.pitch}</dt><dd>{typed.pitch} / 12 <span className="cap-muted">{LABEL.typed}</span></dd></>)}
          </dl>
          {!refsLocked && <button type="button" className="gab-btn" onClick={() => setRef(r => ({ ...r, editing: true }))} data-testid="refs-change">{BTN.change}</button>}
        </>
      ) : !refsLocked && (
        <div className="gab-refs-edit" data-testid="refs-edit">
          <p className="cap-p gab-strong">{LABEL.measuredEave}</p>
          <Stepper label={LABEL.feet} value={ref.feet} min={0} max={1000} step={1} onChange={feet => setRef(r => ({ ...r, feet, dirty: true }))} />
          <Stepper label={LABEL.inches} value={ref.inches} min={0} max={11} step={1} onChange={inches => setRef(r => ({ ...r, inches, dirty: true }))} />
          <div className="gab-row" role="group" aria-label={LABEL.method}>
            {(['tape', 'laser'] as const).map(mm => (
              <button key={mm} type="button" aria-pressed={ref.method === mm} className={`gab-btn gab-chip${ref.method === mm ? ' is-on' : ''}`} onClick={() => setRef(r => ({ ...r, method: mm, dirty: true }))}>{mm === 'tape' ? LABEL.tape : LABEL.laser}</button>
            ))}
          </div>
          <p className="cap-p gab-strong">{LABEL.pitch}</p>
          <Stepper label={LABEL.risePer12} value={ref.pitch} min={0} max={36} step={0.5} onChange={pitch => setRef(r => ({ ...r, pitch, dirty: true }))} />
        </div>
      )}
      {(report?.references?.pending ?? []).filter(p => p.reason && p.reason !== 'attaches_on_next_build').map((p, i) => (
        <p key={i} className="cap-p gab-reason" data-testid="pending-reason">{PENDING_REASON[p.reason as string] ?? BODY.pendingOther}</p>
      ))}
      {refsLocked && <p className="cap-p" data-testid="refs-locked">{BODY.refsLocked}</p>}
      <p className="cap-safety gab-safety" data-testid="safety">{BODY.safety}</p>
      {msgAt('refs')}
    </section>
  );

  const traceView = (
    <section className="cap-screen" data-testid="screen-trace">
      <h1 className="cap-h1">{TITLE.trace}</h1>
      <div className="gab-row" role="group" aria-label={LABEL.lineType}>
        <span className="gab-row__label">{LABEL.lineType}:</span>
        {(['eave', 'rake', 'ridge'] as EdgeClass[]).map(c => (
          <button key={c} type="button" aria-pressed={edgeClass === c} className={`gab-btn gab-chip${edgeClass === c ? ' is-on' : ''}`} data-testid={`type-${c}`} onClick={() => setEdgeClass(c)}>
            <svg width="28" height="8" aria-hidden="true"><line x1="0" y1="4" x2="28" y2="4" stroke="currentColor" strokeWidth="3" strokeDasharray={PATTERN[c]} /></svg> {EDGE_WORD[c]}
          </button>
        ))}
      </div>
      {edgeClass === 'eave' && (
        <div className="gab-row" role="group" aria-label={LABEL.eaveSide}>
          <span className="gab-row__label">{LABEL.eaveSide}:</span>
          {(['front', 'back'] as const).map(sd => (
            <button key={sd} type="button" aria-pressed={side === sd} className={`gab-btn gab-chip${side === sd ? ' is-on' : ''}`} data-testid={`side-${sd}`}
              onClick={() => {
                setSide(sd);
                // tagging right after a stroke: the last eave drawn without a side gets this one
                const last = traces.length - 1;
                if (last >= 0 && traces[last].edgeClass === 'eave' && !traces[last].side) { remember(); setTraces(t => t.map((x, i) => (i === last ? { ...x, side: sd } : x))); }
              }}>{SIDE_WORD[sd]}</button>
          ))}
        </div>
      )}
      <TraceCanvas traces={traces} interactive onAdd={pts => {
        remember();
        setTraces(t => [...t, { edgeClass, ...(edgeClass === 'eave' && side ? { side } : {}), points: pts }]);
      }} />
      {undoRow}
      {traces.length > 0 && (
        <ol className="gab-traces" data-testid="trace-list">
          {traces.map((t, i) => (
            <li key={i} className="gab-traces__item">
              <span>{EDGE_WORD[t.edgeClass]}{t.side ? ` (${SIDE_WORD[t.side]})` : ''}</span>
              <button type="button" className="gab-btn" aria-label={`${LABEL.delete} line ${i + 1}`} onClick={() => { remember(); setTraces(ts => ts.filter((_, j) => j !== i)); }}>{LABEL.delete}</button>
            </li>
          ))}
        </ol>
      )}
      {refsPanel}
      {msgAt('build')}
    </section>
  );

  const vertexControls = selected && positions[selected] && hasGraph && !conflict && !readOnly && (
    <section className="gab-panel" data-testid="nudge-panel">
      <p className="cap-p gab-strong">{LABEL.selected}: {selected}</p>
      <div className="gab-nudge" role="group" aria-label={VERTEX_SR[selected]}>
        <button type="button" className="gab-btn" onClick={() => nudge(selected, -1, 0, 0)}>← {LABEL.nudge.left}</button>
        <button type="button" className="gab-btn" onClick={() => nudge(selected, 1, 0, 0)}>{LABEL.nudge.right} →</button>
        <button type="button" className="gab-btn" onClick={() => nudge(selected, 0, -1, 0)}>↓ {LABEL.nudge.street}</button>
        <button type="button" className="gab-btn" onClick={() => nudge(selected, 0, 1, 0)}>↑ {LABEL.nudge.back}</button>
        <button type="button" className="gab-btn" onClick={() => nudge(selected, 0, 0, 1)}>{LABEL.nudge.up}</button>
        <button type="button" className="gab-btn" onClick={() => nudge(selected, 0, 0, -1)}>{LABEL.nudge.down}</button>
      </div>
      <div className="gab-row">
        <span data-testid="nudge-step">{LABEL.step}: {fine ? FINE_STEP : STEP} ft</span>
        <button type="button" aria-pressed={fine} className={`gab-btn gab-chip${fine ? ' is-on' : ''}`} onClick={() => setFine(f => !f)}>{BTN.fineStep}</button>
      </div>
      <label className="cap-label">{LABEL.note}
        <input className="cap-input" value={note} maxLength={600} onChange={e => setNote(e.target.value)} data-testid="move-note" />
      </label>
      <button type="button" className="gab-btn gab-btn--primary" disabled={busy || !unsaved.length} onClick={saveMoves} data-testid="save-moves">{BTN.saveMoves}</button>
    </section>
  );

  const numbers = showNumbers && report && (
    <section className="gab-numbers" data-testid="numbers">
      <h2 className="cap-h2">{LABEL.planes}</h2>
      {report.facets.map(f => (
        <div key={f.id} className="gab-plane" data-testid={`plane-${f.id}`} aria-label={`${FACET_NAME[f.id] ?? f.id}, ${FACET_SR}`}>
          <p className="cap-p gab-strong">{FACET_NAME[f.id] ?? f.id}</p>
          <p className="cap-p">{LABEL.area} {fmt1(f.area_sqft)} sq ft&nbsp;&nbsp; {LABEL.pitch} {fmtPitch(f.pitch_x12)}</p>
          {typeof f.plan_area_sqft === 'number' && <p className="cap-p cap-muted">{LABEL.planArea} {fmt1(f.plan_area_sqft)} sq ft</p>}
        </div>
      ))}
      <h2 className="cap-h2">{LABEL.edges}</h2>
      <dl className="gab-dl" data-testid="edges">
        {['eave', 'rake', 'ridge', 'hip', 'valley', 'flashing'].map(c => report.edges.filter(e => e.class === c).map(e => (
          <div key={e.key} className="gab-dl__row"><dt>{EDGE_WORD[c]}</dt><dd>{e.label}{e.reference ? <span className="gab-measured"> ✓ {LABEL.measured}</span> : null}</dd></div>
        )))}
      </dl>
      <dl className="gab-dl gab-totals" data-testid="totals">
        {typeof report.total_area_sqft === 'number' && <div className="gab-dl__row"><dt>{LABEL.totalArea}</dt><dd>{fmt1(report.total_area_sqft)} sq ft</dd></div>}
        {typeof report.squares === 'number' && <div className="gab-dl__row"><dt>{LABEL.squares}</dt><dd>{report.squares.toFixed(2)} squares</dd></div>}
      </dl>
      {report.lf && (
        <dl className="gab-dl" data-testid="lf">
          <p className="cap-p gab-strong">{LABEL.linearFeet}</p>
          {Object.entries(report.lf).filter(([c, v]) => ['eave', 'rake', 'ridge'].includes(c) || v > 0).map(([c, v]) => (
            <div key={c} className="gab-dl__row"><dt>{EDGE_WORD[c] ?? c}</dt><dd>{fmt1(v)} ft</dd></div>
          ))}
          {typeof report.lf_total === 'number' && <div className="gab-dl__row"><dt>{LABEL.total}</dt><dd>{fmt1(report.lf_total)} ft</dd></div>}
        </dl>
      )}
    </section>
  );

  const conflictPanel = conflict && (
    <section className="gab-panel gab-conflict" role="alert" data-testid="conflict">
      <h2 className="cap-h2">{TITLE.conflict}</h2>
      <p className="cap-p">{BODY.conflict(conflict.currentVersion ?? '')}</p>
      {!conflict.reloaded && <p className="cap-p">{BODY.conflictLatest(conflict.currentVersion ?? '')}</p>}
      {conflict.reloaded && conflict.changes.length > 0 && (
        <ul className="cap-list" data-testid="conflict-changes">{conflict.changes.map((c, i) => <li key={i}>{c} ✎ {LABEL.moved}</li>)}</ul>
      )}
      {!conflict.reloaded && <button type="button" className="gab-btn gab-btn--primary" disabled={busy} onClick={() => void reloadLatest()} data-testid="conflict-reload">{BTN.reload}</button>}
      <button type="button" className="gab-btn" disabled={busy} onClick={() => void reapply()} data-testid="conflict-reapply">{BTN.reapply}</button>
      <button type="button" className="gab-btn" disabled={busy} onClick={() => void discard()} data-testid="conflict-discard">{BTN.discard}</button>
    </section>
  );

  const reportView = report && (
    <section className="cap-screen" data-testid={complete ? 'screen-results' : 'screen-incomplete'}>
      <h1 className="cap-h1">{complete ? TITLE.results : TITLE.incomplete}</h1>
      {readOnly && <p className="gab-quiet" role="status" data-testid="session-readonly">{STOP_4XX.session_closed.message}</p>}
      {banner && !conflict && !fault && (
        <div className="gab-banner" role="alert" data-testid="warning-banner">
          <p className="cap-p gab-strong"><span aria-hidden="true">! </span>{TITLE.warning}</p>
          <p className="cap-p">{pitchWarning ? BODY.warningPitch : BODY.warningOther}</p>
          <ul className="cap-list">{[...report.warnings, ...report.blocking].map((w, i) => <li key={i}>{reasonText(w)}</li>)}</ul>
        </div>
      )}
      {!complete && unsupported && (
        <div className="gab-panel gab-unsupported" data-testid="unsupported">
          <h2 className="cap-h2">{TITLE.unsupported}</h2>
          <p className="cap-p">{BODY.unsupported}</p>
          <p className="cap-p">{BODY.unsupportedRecovery}</p>
        </div>
      )}
      {!complete && (
        <ul className="cap-list gab-reasons" data-testid="incomplete-reasons">
          {[...report.missing, ...report.blocking, ...report.warnings].map((x, i) => <li key={i}>{reasonText(x)}</li>)}
        </ul>
      )}
      {conflictPanel}
      {hasGraph ? (
        <Sketch report={report} positions={positions} showNumbers={showNumbers} movedLocal={movedLocal} selected={selected} editable={!conflict && !readOnly}
          onSelect={v => setSelected(v)} onDragStart={remember} onDrag={(v, xyz) => setMoves(m => ({ ...m, [v]: xyz }))}
          onDragEnd={(v, moved) => {
            if (!moved || report.graphVersion == null) return;
            const m = changedMoves({ ...moves, [v]: positions[v] });
            if (Object.keys(m).length) void save(m, report.graphVersion, note.trim()); // on release (§5.5)
          }}
          onNudgeKey={onNudgeKey} />
      ) : traces.length > 0 ? <TraceCanvas traces={traces} interactive={false} /> : null}
      {undoRow}
      {vertexControls}
      {msgAt('edit')}
      {notice && <p className="gab-quiet" role="status" data-testid="notice">{notice}</p>}
      {lastSaved && !lastSaved.ok && past.length === 0 && <p className="cap-p cap-muted" data-testid="saved-undo-missing">{BODY.savedUndoMissing}</p>}
      {busy && <p className="cap-p" role="status" data-testid="loading">{BODY.loading}</p>}
      {numbers}
      {moreActions}
      {refsPanel}
      {msgAt('build')}
    </section>
  );

  let body: JSX.Element | null;
  if (stop) {
    const msg = STOP_4XX[stop] ?? STOP_4XX.session_closed;
    body = (
      <section className="cap-screen" data-testid={`stop-${stop}`}>
        <h1 className="cap-h1">{msg.message}</h1>
        {msg.recovery && (stop === 'session_not_found' || stop === 'consent_required'
          ? <p className="cap-p"><Link className="cap-link" to="/capture">{stop === 'session_not_found' ? BTN.sessionList : msg.recovery}</Link></p>
          : <p className="cap-p">{msg.recovery}</p>)}
      </section>
    );
  } else if (view === 'loading') {
    body = <section className="cap-screen" data-testid="screen-loading"><p className="cap-p" role="status">{BODY.loading}</p></section>;
  } else if (view === 'empty') {
    body = (
      <section className="cap-screen" data-testid="screen-empty">
        <p className="cap-p cap-muted">{TITLE.results}</p>
        <h1 className="cap-h1">{TITLE.empty}</h1>
        <p className="cap-p">{BODY.empty}</p>
      </section>
    );
  } else if (view === 'trace') body = traceView;
  else body = reportView;

  return (
    <div className="min-h-screen">
      <NavBar />
      <main className="cap-page gab-page" data-testid="gable-editor">
        {faultPanel}
        {body}
        {primary && <div className="gab-bar" data-testid="action-bar">{primary}</div>}
        <p className="cap-sr" aria-live="polite" ref={live} />
        <p className="cap-p cap-muted gab-help">{HELP}</p>
      </main>
    </div>
  );
}
