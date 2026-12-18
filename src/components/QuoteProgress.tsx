import { STEP_LABELS, stepAnnouncement, stepDesktopLabel, stepMobileLabel } from '../quoteCopy';
import { CheckIcon } from './quoteIcons';

export function QuoteProgress({ current }: { current: number }) {
  const safe = Math.min(Math.max(current, 0), STEP_LABELS.length - 1);
  return (
    <nav className="kq-progress" aria-label="Quote progress">
      <p className="kq-sr" aria-live="polite">{stepAnnouncement(safe)}</p>
      <div className="kq-mobile-progress">
        <p className="kq-mobile-progress__label">{stepMobileLabel(safe)}</p>
        <div className="kq-mobile-bar" aria-hidden="true">
          {STEP_LABELS.map((label, index) => {
            const state = index < safe ? 'is-done' : index === safe ? 'is-active' : '';
            return <span key={label} className={state} />;
          })}
        </div>
      </div>
      <ol className="kq-steps">
        {STEP_LABELS.map((label, index) => {
          const state = index < safe ? 'kq-step--done' : index === safe ? 'kq-step--active' : 'kq-step--upcoming';
          return (
            <li key={label} className={`kq-step ${state}`} aria-current={index === safe ? 'step' : undefined}>
              <span className="kq-step__dot">
                {index < safe ? <CheckIcon /> : index + 1}
              </span>
              <span className="kq-step__label">{stepDesktopLabel(index)}</span>
            </li>
          );
        })}
      </ol>
    </nav>
  );
}
