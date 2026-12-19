import { useEffect, useRef, useState, type FormEvent } from 'react';
import { COPY, PRIVACY_URL, usPhoneDigits, type LeadProblem } from '../quoteCopy';
import { LockIcon } from './quoteIcons';
import { CallSentence, StepHeading } from './QuoteShell';
import { TrustBar } from './TrustBar';

interface Props {
  address: string;
  submitting: boolean;
  serverProblem: '' | LeadProblem;
  titleTag: 'h1' | 'h2';
  onSubmit: (fields: { name: string; email: string; phone: string; address: string }) => void;
  onChangeAddress: () => void;
  onConfirmAgain: () => void;
}

const GATE_FIELDS = ['name', 'phone', 'email'] as const;
type GateField = typeof GATE_FIELDS[number];

type FieldErrors = Partial<Record<GateField, string>>;

export function firstInvalidGateField(errors: FieldErrors): GateField | null {
  return GATE_FIELDS.find((field) => errors[field]) ?? null;
}

function fieldErrors(fields: { name: string; email: string; phone: string }): FieldErrors {
  const errors: FieldErrors = {};
  if (!fields.name.trim()) errors.name = COPY.nameError;
  if (!usPhoneDigits(fields.phone)) errors.phone = COPY.phoneError;
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(fields.email.trim())) errors.email = COPY.emailError;
  return errors;
}

export function QuoteGate({
  address,
  submitting,
  serverProblem,
  titleTag,
  onSubmit,
  onChangeAddress,
  onConfirmAgain,
}: Props) {
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [phone, setPhone] = useState('');
  const [errors, setErrors] = useState<FieldErrors>({});
  const [errorTick, setErrorTick] = useState(0);
  const fieldRefs = useRef<Record<GateField, HTMLInputElement | null>>({
    name: null,
    phone: null,
    email: null,
  });

  useEffect(() => {
    if (errorTick === 0) return;
    const first = firstInvalidGateField(errors);
    if (first) fieldRefs.current[first]?.focus();
  }, [errorTick, errors]);

  const blur = (field: GateField, value: string) => {
    const next = fieldErrors({
      name: field === 'name' ? value : name,
      phone: field === 'phone' ? value : phone,
      email: field === 'email' ? value : email,
    });
    setErrors((current) => ({ ...current, [field]: next[field] }));
  };

  const handleSubmit = (event: FormEvent) => {
    event.preventDefault();
    if (submitting) return;
    const next = fieldErrors({ name, email, phone });
    setErrors(next);
    if (Object.keys(next).length > 0) {
      setErrorTick((tick) => tick + 1);
      return;
    }
    onSubmit({
      name: name.trim(),
      email: email.trim(),
      phone: phone.trim(),
      address,
    });
  };

  return (
    <>
      <StepHeading as={titleTag}>{COPY.step3Title}</StepHeading>
      <p className="kq-sub">{COPY.step3Sub}</p>
      <div className="kq-momentum">
        <div className="kq-found">
          <span>✓ {COPY.roofFound} {address}</span>
          <button type="button" className="kq-textlink" onClick={onChangeAddress}>{COPY.change}</button>
        </div>
        <div className="kq-teaser">
          <span className="kq-teaser__lock" aria-hidden="true"><LockIcon /></span>
          <span className="kq-teaser__price" aria-hidden="true">{COPY.lockedPrice}</span>
          <span className="kq-teaser__label">{COPY.estimateReady}</span>
        </div>
      </div>

      {serverProblem === 'session_expired' && (
        <div className="kq-problem" role="alert">
          <p>{COPY.sessionExpired}</p>
          <button type="button" className="kq-btn kq-btn--primary" onClick={onConfirmAgain}>{COPY.confirmAgain}</button>
        </div>
      )}
      {serverProblem === 'invalid_contact' && (
        <p className="kq-error" role="alert">{COPY.invalidContact}</p>
      )}
      {serverProblem === 'estimate_failed' && (
        <p className="kq-error" role="alert"><CallSentence before={COPY.estimateFailedBefore} /></p>
      )}
      {(serverProblem === 'busy' || serverProblem === 'network') && (
        <p className="kq-error" role="alert">
          <CallSentence before={serverProblem === 'busy' ? COPY.busyBefore : COPY.networkBefore} />
        </p>
      )}

      <form onSubmit={handleSubmit} noValidate>
        <input type="hidden" name="address" value={address} />
        <div className="kq-field">
          <label htmlFor="gate-name">{COPY.nameLabel}</label>
          <input
            id="gate-name"
            type="text"
            className={errors.name ? 'kq-input kq-input--error' : 'kq-input'}
            placeholder={COPY.namePlaceholder}
            ref={(node) => { fieldRefs.current.name = node; }}
            value={name}
            onChange={(event) => setName(event.target.value)}
            onBlur={(event) => blur('name', event.target.value)}
            disabled={submitting}
            autoComplete="name"
            aria-invalid={errors.name ? true : undefined}
            aria-describedby={errors.name ? 'gate-name-error' : undefined}
          />
          {errors.name && <p id="gate-name-error" className="kq-error" role="alert">{errors.name}</p>}
        </div>
        <div className="kq-split">
          <div className="kq-field">
            <label htmlFor="gate-phone">{COPY.phoneLabel}</label>
            <input
              id="gate-phone"
              type="tel"
              className={errors.phone ? 'kq-input kq-input--error' : 'kq-input'}
              placeholder={COPY.phonePlaceholder}
              ref={(node) => { fieldRefs.current.phone = node; }}
              value={phone}
              onChange={(event) => setPhone(event.target.value)}
              onBlur={(event) => blur('phone', event.target.value)}
              disabled={submitting}
              autoComplete="tel"
              inputMode="tel"
              aria-invalid={errors.phone ? true : undefined}
              aria-describedby={errors.phone ? 'gate-phone-error' : undefined}
            />
            {errors.phone && <p id="gate-phone-error" className="kq-error" role="alert">{errors.phone}</p>}
          </div>
          <div className="kq-field">
            <label htmlFor="gate-email">{COPY.emailLabel}</label>
            <input
              id="gate-email"
              type="email"
              className={errors.email ? 'kq-input kq-input--error' : 'kq-input'}
              placeholder={COPY.emailPlaceholder}
              ref={(node) => { fieldRefs.current.email = node; }}
              value={email}
              onChange={(event) => setEmail(event.target.value)}
              onBlur={(event) => blur('email', event.target.value)}
              disabled={submitting}
              autoComplete="email"
              inputMode="email"
              aria-invalid={errors.email ? true : undefined}
              aria-describedby={errors.email ? 'gate-email-error' : undefined}
            />
            {errors.email && <p id="gate-email-error" className="kq-error" role="alert">{errors.email}</p>}
          </div>
        </div>
        <button type="submit" className="kq-btn kq-btn--primary" disabled={submitting} aria-busy={submitting || undefined}>
          {submitting && <span className="kq-spinner" aria-hidden="true" />}
          {submitting ? COPY.preparing : COPY.showPrice}
        </button>
      </form>
      <p className="kq-consent">
        {COPY.consentBefore}{' '}
        <a href={PRIVACY_URL} target="_blank" rel="noopener">
          {COPY.privacyLabel}
        </a>.
      </p>
      <TrustBar />
    </>
  );
}
