import { PLAN_NOTE, SHOTS } from '../copy';
import { ShotView } from '../api';

export type StationState = 'done' | 'warn' | 'fail' | 'queued' | 'todo';

/** Top-down plan, drawn from the VIEWER's point of view: you stand in the street facing the front of the house, so the front is at the
 *  bottom and the house's right side is on YOUR right. Station order is the protocol's walk (front, front-right corner, right side, ...). */
export const POS: [number, number][] = [[100, 118], [170, 118], [170, 66], [170, 14], [100, 14], [30, 14], [30, 66], [30, 118]];

const SYMBOL: Record<StationState, string> = { done: '✓', warn: '!', fail: '!', queued: '…', todo: '' };
const WORD: Record<StationState, string> = { done: 'Done', warn: 'Check this', fail: 'Retake', queued: 'Waiting to send', todo: '' };

export function ProgressPath({ current, states }: { current: number; states: StationState[] }) {
  const done = states.map((s, i) => (s === 'done' || s === 'warn' ? i + 1 : 0)).filter(Boolean);
  const label = `Photo ${current} of 8, ${SHOTS[current - 1].label.toLowerCase()}.${done.length ? ` Photos ${done.join(', ')} are done.` : ''}`;
  return (
    <div className="cap-progress">
      <p className="cap-progress__text" aria-live="polite"><strong>Photo {current} of 8 · {SHOTS[current - 1].label}</strong></p>
      <p className="cap-sr">{label}</p>
      <svg viewBox="0 0 200 154" className="cap-progress__plan" role="img" aria-label={label} focusable="false">
        <rect x="62" y="40" width="76" height="52" rx="4" fill="#e8effc" stroke="#0a1628" strokeWidth="2" />
        <text x="100" y="70" textAnchor="middle" className="cap-progress__house">House</text>
        <text x="100" y="152" textAnchor="middle" className="cap-progress__street">street</text>
        {POS.map(([x, y], i) => {
          const st = states[i] ?? 'todo';
          const isCur = i + 1 === current;
          return (
            <g key={i}>
              <circle cx={x} cy={y} r={isCur ? 13 : 10} className={`cap-station cap-station--${st}${isCur ? ' cap-station--current' : ''}`} />
              <text x={x} y={y + 4} textAnchor="middle" className="cap-station__txt">{SYMBOL[st] || i + 1}</text>
            </g>
          );
        })}
      </svg>
      {/* Visible on the shot screen itself (not only in Framing tips or to screen readers): whose left and right the plan uses. */}
      <p className="cap-p cap-plan-note" data-testid="plan-note-shot">{PLAN_NOTE}</p>
      <ol className="cap-dots" aria-hidden="true">
        {states.map((s, i) => (
          <li key={i} className={`cap-dot cap-dot--${s}${i + 1 === current ? ' cap-dot--current' : ''}`}>{SYMBOL[s] || i + 1}</li>
        ))}
      </ol>
      {states[current - 1] && states[current - 1] !== 'todo' && <p className="cap-progress__state">{WORD[states[current - 1]]}</p>}
    </div>
  );
}

export function stationStates(shots: ShotView[], queuedShots: Set<number>): StationState[] {
  return shots.map(s => {
    const q = s.photo?.qc;
    if (!s.photo) return queuedShots.has(s.shotNo) ? 'queued' : 'todo';
    if (s.photo.landscape === false || q?.overall === 'fail') return 'fail';
    if (!q || q.overall === 'warn') return 'warn';
    return 'done';
  });
}
