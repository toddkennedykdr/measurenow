import { useEffect, useState } from 'react';
import { useLocation } from 'react-router-dom';
import { AddressForm } from './components/AddressForm';
import { ConfirmAddress } from './components/ConfirmAddress';
import { QuoteGate } from './components/QuoteGate';
import { QuoteProgress } from './components/QuoteProgress';
import { QuoteResult } from './components/QuoteResult';
import { QuoteFooter, QuoteHeader } from './components/QuoteShell';
import {
  applyQuoteDocumentMode,
  bindQuoteFrameMessaging,
  clearQuoteDocumentMode,
  isFramedWindow,
  notifyParentLeadSubmitted,
  notifyParentStep,
  quoteShowsSiteChrome,
} from './quoteChrome';
import { failureForLead, failureForMeasure, type LeadProblem, type MeasureProblem } from './quoteCopy';
import { payloadHasMeasurements, readErrorCode, readLeadCreated, readPricedQuote, readQuoteId, readToken } from './lib/quoteApi';
import type { FullQuoteData, GeocodeResponse, Step } from './types';

const QUOTE_ACCESS_STORAGE = 'measurenow.quoteAccess';
const STEP_INDEX: Record<Step, number> = { address: 0, confirm: 1, gate: 2, quote: 3 };

function readStoredToken(): string | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = sessionStorage.getItem(QUOTE_ACCESS_STORAGE);
    if (!raw) return null;
    const token = JSON.parse(raw).token;
    return typeof token === 'string' && token ? token : null;
  } catch {
    return null;
  }
}

function storeToken(token: string) {
  try {
    sessionStorage.setItem(QUOTE_ACCESS_STORAGE, JSON.stringify({ token }));
  } catch {
    // Private browsing can block storage. The estimate still shows for this view.
  }
}

function clearToken() {
  try {
    sessionStorage.removeItem(QUOTE_ACCESS_STORAGE);
  } catch {
    // Ignore storage failures.
  }
}

export default function App() {
  const location = useLocation();
  const embedded = !quoteShowsSiteChrome(location.search, isFramedWindow());
  const titleTag = embedded ? 'h2' : 'h1';
  const [step, setStep] = useState<Step>('address');
  const [addressDraft, setAddressDraft] = useState('');
  const [geocodeData, setGeocodeData] = useState<GeocodeResponse | null>(null);
  const [quoteId, setQuoteId] = useState('');
  const [quoteData, setQuoteData] = useState<FullQuoteData | null>(null);
  const [measuring, setMeasuring] = useState(false);
  const [measureProblem, setMeasureProblem] = useState<'' | MeasureProblem>('');
  const [leadProblem, setLeadProblem] = useState<'' | LeadProblem>('');
  const [leadSubmitting, setLeadSubmitting] = useState(false);

  useEffect(() => {
    applyQuoteDocumentMode(embedded);
    return () => clearQuoteDocumentMode();
  }, [embedded]);

  useEffect(() => {
    notifyParentStep(step);
    return bindQuoteFrameMessaging();
  }, [step]);

  useEffect(() => {
    const token = readStoredToken();
    if (!token) return;
    let cancelled = false;
    (async () => {
      try {
        const res = await fetch('/api/roof/quote-reveal', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          credentials: 'include',
          body: JSON.stringify({ token }),
        });
        const data = await res.json().catch(() => null);
        if (cancelled) return;
        const priced = readPricedQuote(data);
        const nextToken = readToken(data);
        if (!res.ok || !priced) {
          clearToken();
          return;
        }
        if (nextToken) storeToken(nextToken);
        setQuoteData(priced);
        setStep('quote');
      } catch {
        if (!cancelled) clearToken();
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  const handleGeocoded = (data: GeocodeResponse) => {
    setGeocodeData(data);
    setAddressDraft(data.address);
    setMeasureProblem('');
    setStep('confirm');
  };

  const handleLocationConfirmed = async (lat: number, lng: number) => {
    if (!geocodeData || measuring) return;
    setMeasuring(true);
    setMeasureProblem('');
    try {
      const res = await fetch('/api/roof/quote', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({ lat, lng }),
      });
      const data = await res.json().catch(() => null);
      const id = readQuoteId(data);
      if (!res.ok || !id || payloadHasMeasurements(data)) {
        setMeasureProblem(failureForMeasure(res.status));
        return;
      }
      setGeocodeData({ ...geocodeData, lat, lng });
      setQuoteId(id);
      setLeadProblem('');
      setStep('gate');
    } catch {
      setMeasureProblem('network');
    } finally {
      setMeasuring(false);
    }
  };

  const handleGateSubmit = async (fields: { name: string; email: string; phone: string; address: string }) => {
    if (!quoteId || leadSubmitting) return;
    setLeadSubmitting(true);
    setLeadProblem('');
    try {
      const res = await fetch('/api/roof/quote-lead', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({ quoteId, ...fields }),
      });
      const data = await res.json().catch(() => null);
      const priced = readPricedQuote(data);
      if (!res.ok || !priced) {
        setLeadProblem(failureForLead(res.status, readErrorCode(data)));
        return;
      }
      const token = readToken(data);
      if (token) storeToken(token);
      if (readLeadCreated(data)) notifyParentLeadSubmitted();
      setQuoteData(priced);
      setStep('quote');
    } catch {
      setLeadProblem('network');
    } finally {
      setLeadSubmitting(false);
    }
  };

  const backToAddress = () => {
    setStep('address');
    setMeasureProblem('');
    setLeadProblem('');
    setMeasuring(false);
  };

  const handleStartOver = () => {
    clearToken();
    setStep('address');
    setAddressDraft('');
    setGeocodeData(null);
    setQuoteId('');
    setQuoteData(null);
    setMeasureProblem('');
    setLeadProblem('');
    setMeasuring(false);
    setLeadSubmitting(false);
  };

  return (
    <div className={embedded ? 'kq kq--embed' : 'kq kq--standalone'}>
      {!embedded && <QuoteHeader />}
      <div className="kq-frame">
        <div className={step === 'quote' ? 'kq-card kq-card--wide' : 'kq-card'}>
          <QuoteProgress current={STEP_INDEX[step]} />
          {step === 'address' && (
            <AddressForm
              address={addressDraft}
              titleTag={titleTag}
              onAddressChange={setAddressDraft}
              onGeocoded={handleGeocoded}
            />
          )}
          {step === 'confirm' && geocodeData && (
            <ConfirmAddress
              address={geocodeData.address}
              lat={geocodeData.lat}
              lng={geocodeData.lng}
              measuring={measuring}
              problem={measureProblem}
              titleTag={titleTag}
              onConfirm={handleLocationConfirmed}
              onEditAddress={backToAddress}
              onTryAnother={handleStartOver}
            />
          )}
          {step === 'gate' && geocodeData && (
            <QuoteGate
              address={geocodeData.address}
              submitting={leadSubmitting}
              serverProblem={leadProblem}
              titleTag={titleTag}
              onSubmit={handleGateSubmit}
              onChangeAddress={backToAddress}
              onConfirmAgain={() => {
                setLeadProblem('');
                setStep('confirm');
              }}
            />
          )}
          {step === 'quote' && quoteData && (
            <QuoteResult data={quoteData} titleTag={titleTag} onStartOver={handleStartOver} />
          )}
        </div>
      </div>
      {!embedded && <QuoteFooter />}
    </div>
  );
}
