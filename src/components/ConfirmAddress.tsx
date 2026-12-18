import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { COPY, type MeasureProblem } from '../quoteCopy';
import { postDocumentHeight } from '../quoteChrome';
import { mapGestureHandling, mapsScriptUrl, prefersMobileMap } from '../lib/quoteMap';
import { PinIcon } from './quoteIcons';
import { CallSentence, PhoneLink, StepHeading } from './QuoteShell';

type SatellitePanelProps = {
  unavailable: boolean;
  pinDragged: boolean;
  measuring: boolean;
  showSkeleton: boolean;
  mapSlot?: ReactNode;
};

/** Map canvas, or the unavailable panel. The drag hint is only for a live map. */
export function SatellitePanel({ unavailable, pinDragged, measuring, showSkeleton, mapSlot }: SatellitePanelProps) {
  return (
    <>
      {unavailable ? (
        <div className="kq-map kq-map--fallback" data-map-state="fallback">
          <div className="kq-map__fallback">
            <PinIcon variant="fallback" />
            <p>{COPY.mapUnavailable}</p>
          </div>
        </div>
      ) : (
        <div className="kq-map" data-map-state="interactive">
          {mapSlot}
          {showSkeleton && <div className="kq-skeleton" aria-hidden="true" />}
          {measuring && <div className="kq-map__overlay">{COPY.measuringOverlay}</div>}
        </div>
      )}
      {!unavailable && (
        <p className="kq-help" data-satellite-hint="drag">{pinDragged ? COPY.pinMoved : COPY.dragPin}</p>
      )}
    </>
  );
}

declare global {
  interface Window {
    google: any;
  }
}

interface Props {
  address: string;
  lat: number;
  lng: number;
  measuring: boolean;
  problem: '' | MeasureProblem;
  titleTag: 'h1' | 'h2';
  onConfirm: (lat: number, lng: number) => void;
  onEditAddress: () => void;
  onTryAnother: () => void;
}

let mapsLoaded = false;
let mapsLoadPromise: Promise<void> | null = null;

function loadGoogleMaps(apiKey: string): Promise<void> {
  if (mapsLoaded && window.google?.maps) return Promise.resolve();
  if (mapsLoadPromise) return mapsLoadPromise;

  mapsLoadPromise = new Promise((resolve, reject) => {
    const script = document.createElement('script');
    script.src = mapsScriptUrl(apiKey);
    script.async = true;
    script.defer = true;
    script.onload = () => {
      mapsLoaded = true;
      resolve();
    };
    script.onerror = () => {
      mapsLoadPromise = null;
      reject(new Error('map-unavailable'));
    };
    document.head.appendChild(script);
  });

  return mapsLoadPromise;
}

export function ConfirmAddress({
  address,
  lat,
  lng,
  measuring,
  problem,
  titleTag,
  onConfirm,
  onEditAddress,
  onTryAnother,
}: Props) {
  const mapRef = useRef<HTMLDivElement>(null);
  const [pin, setPin] = useState({ lat, lng });
  const [pinDragged, setPinDragged] = useState(false);
  const [mapReady, setMapReady] = useState(false);
  const [mapError, setMapError] = useState(false);
  const [slow, setSlow] = useState(false);
  const showMap = problem === '' || problem === 'network';

  useEffect(() => {
    setPin({ lat, lng });
    setPinDragged(false);
  }, [lat, lng]);

  const initMap = useCallback(async () => {
    try {
      const res = await fetch('/api/roof/maps-key', { credentials: 'include' });
      const data = await res.json().catch(() => null);
      const key = data && typeof data.key === 'string' ? data.key : '';
      if (!key) {
        setMapError(true);
        return;
      }
      await loadGoogleMaps(key);
      if (!mapRef.current || !window.google?.maps) {
        setMapError(true);
        return;
      }

      const position = { lat, lng };
      const map = new window.google.maps.Map(mapRef.current, {
        center: position,
        zoom: 20,
        mapTypeId: 'hybrid',
        disableDefaultUI: true,
        zoomControl: true,
        gestureHandling: mapGestureHandling(prefersMobileMap()),
      });

      const marker = new window.google.maps.Marker({
        position,
        map,
        draggable: true,
        title: 'Roof pin',
        icon: {
          path: window.google.maps.SymbolPath.CIRCLE,
          scale: 10,
          fillColor: '#1B5DE0',
          fillOpacity: 1,
          strokeColor: '#F5A623',
          strokeWeight: 3,
        },
      });

      marker.addListener('dragend', () => {
        const pos = marker.getPosition();
        if (!pos) return;
        setPin({ lat: pos.lat(), lng: pos.lng() });
        setPinDragged(true);
      });

      map.addListener('idle', () => setMapReady(true));
    } catch {
      setMapError(true);
    }
  }, [lat, lng]);

  useEffect(() => {
    if (!showMap) return;
    setMapReady(false);
    setMapError(false);
    setSlow(false);
    initMap();
  }, [initMap, showMap]);

  useEffect(() => {
    if (!showMap || mapReady || mapError) return;
    const timer = window.setTimeout(() => setSlow(true), 1500);
    return () => window.clearTimeout(timer);
  }, [showMap, mapReady, mapError]);

  useEffect(() => {
    postDocumentHeight();
  }, [mapReady, mapError, slow, pinDragged, measuring, problem, showMap]);

  const failed = problem === 'roof_failed';

  return (
    <>
      <StepHeading as={titleTag}>{failed ? COPY.roofFailedTitle : COPY.step2Title}</StepHeading>
      <div className="kq-address-pill">
        <span className="kq-input-icon kq-input-icon--inline"><PinIcon /></span>
        <p className="kq-address-pill__text">{address}</p>
        <button type="button" className="kq-textlink" onClick={onEditAddress}>{COPY.changeAddress}</button>
      </div>

      {failed && (
        <div className="kq-problem" role="alert">
          <p><CallSentence before={COPY.roofFailedBefore} after={COPY.roofFailedAfter} /></p>
          <div className="kq-actions">
            <PhoneLink className="kq-btn kq-btn--primary">{COPY.callPhone}</PhoneLink>
            <button type="button" className="kq-btn kq-btn--outline" onClick={onTryAnother}>{COPY.tryAnother}</button>
          </div>
        </div>
      )}

      {problem === 'busy' && (
        <div className="kq-problem" role="alert">
          <p><CallSentence before={COPY.busyBefore} /></p>
          <div className="kq-actions">
            <PhoneLink className="kq-btn kq-btn--primary">{COPY.callPhone}</PhoneLink>
            <button type="button" className="kq-btn kq-btn--outline" onClick={onTryAnother}>{COPY.tryAnother}</button>
          </div>
        </div>
      )}

      {showMap && (
        <>
          <SatellitePanel
            unavailable={mapError}
            pinDragged={pinDragged}
            measuring={measuring}
            showSkeleton={!mapReady && slow}
            mapSlot={<div ref={mapRef} className="kq-map__canvas" />}
          />
          {problem === 'network' && (
            <p className="kq-error" role="alert"><CallSentence before={COPY.networkBefore} /></p>
          )}
          <div className="kq-actions">
            <button
              type="button"
              className="kq-btn kq-btn--primary"
              onClick={() => onConfirm(pin.lat, pin.lng)}
              disabled={measuring}
              aria-busy={measuring || undefined}
            >
              {measuring && <span className="kq-spinner" aria-hidden="true" />}
              {measuring ? COPY.measuring : COPY.confirmRoof}
            </button>
            {problem === 'network' && (
              <button type="button" className="kq-btn kq-btn--outline" onClick={() => onConfirm(pin.lat, pin.lng)} disabled={measuring}>
                {COPY.tryAgain}
              </button>
            )}
          </div>
          <div className="kq-center">
            <button type="button" className="kq-textlink" onClick={onEditAddress} disabled={measuring}>
              {COPY.notMyRoof}
            </button>
          </div>
        </>
      )}
    </>
  );
}
