import { TRUST_CHIPS } from '../quoteCopy';
import { CheckIcon } from './quoteIcons';

export function TrustBar() {
  return (
    <ul className="kq-trust">
      {TRUST_CHIPS.map((chip) => (
        <li key={chip} className="kq-chip">
          <span className="kq-chip__icon"><CheckIcon /></span>
          {chip}
        </li>
      ))}
    </ul>
  );
}
