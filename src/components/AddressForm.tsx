import { useState, type FormEvent } from 'react';
import type { GeocodeResponse } from '../types';
import { COPY, failureForGeocode, type GeocodeProblem } from '../quoteCopy';
import { PinIcon } from './quoteIcons';
import { CallSentence, StepHeading } from './QuoteShell';
import { TrustBar } from './TrustBar';

interface Props {
  address: string;
  titleTag: 'h1' | 'h2';
  onAddressChange: (value: string) => void;
  onGeocoded: (data: GeocodeResponse) => void;
}

type AddressProblem = '' | 'empty' | GeocodeProblem;

export function AddressForm({ address, titleTag, onAddressChange, onGeocoded }: Props) {
  const [loading, setLoading] = useState(false);
  const [problem, setProblem] = useState<AddressProblem>('');
  const ready = address.trim().length >= 5;

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    if (loading) return;
    if (!ready) {
      setProblem('empty');
      return;
    }

    setLoading(true);
    setProblem('');
    try {
      const res = await fetch('/api/roof/geocode', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({ address: address.trim() }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok || !data || typeof data.address !== 'string' || typeof data.lat !== 'number' || typeof data.lng !== 'number') {
        setProblem(failureForGeocode(res.status));
        return;
      }
      onGeocoded({ address: data.address, lat: data.lat, lng: data.lng });
    } catch {
      setProblem('network');
    } finally {
      setLoading(false);
    }
  };

  return (
    <>
      <StepHeading as={titleTag}>{COPY.step1Title}</StepHeading>
      <p className="kq-sub">{COPY.step1Sub}</p>
      <form onSubmit={handleSubmit} noValidate>
        <div className="kq-field">
          <label htmlFor="kq-address">{COPY.addressLabel}</label>
          <div className="kq-input-wrap">
            <span className="kq-input-icon"><PinIcon /></span>
            <input
              id="kq-address"
              type="text"
              className={problem ? 'kq-input kq-input--error' : 'kq-input'}
              placeholder={COPY.addressPlaceholder}
              value={address}
              onChange={(event) => {
                onAddressChange(event.target.value);
                if (problem) setProblem('');
              }}
              disabled={loading}
              autoComplete="street-address"
              inputMode="text"
              enterKeyHint="go"
              aria-invalid={problem ? true : undefined}
              aria-describedby={problem ? 'kq-address-error' : undefined}
            />
          </div>
          {problem === 'empty' && (
            <p id="kq-address-error" className="kq-error" role="alert">{COPY.emptyAddress}</p>
          )}
          {problem === 'not_found' && (
            <p id="kq-address-error" className="kq-error" role="alert">{COPY.addressNotFound}</p>
          )}
          {problem === 'network' && (
            <p id="kq-address-error" className="kq-error" role="alert">
              <CallSentence before={COPY.networkBefore} />
            </p>
          )}
          {problem === 'busy' && (
            <p id="kq-address-error" className="kq-error" role="alert">
              <CallSentence before={COPY.busyBefore} />
            </p>
          )}
        </div>
        <button
          type="submit"
          className="kq-btn kq-btn--primary"
          disabled={loading || !ready}
          aria-busy={loading || undefined}
        >
          {loading && <span className="kq-spinner" aria-hidden="true" />}
          {loading ? COPY.findingAddress : COPY.seeEstimate}
        </button>
      </form>
      <p className="kq-reassure">{COPY.reassurance}</p>
      <TrustBar />
    </>
  );
}
