import { useState } from 'react';
import type { FullQuoteData } from '../types';
import { postDocumentHeight } from '../quoteChrome';
import { GAF_CONTRACTOR_ID, GAF_MASTER_ELITE_LABEL, QUOTE_INCLUDES, QUOTE_WARRANTY } from '../quoteIncludes';
import { CONTACT_URL, COPY, PHONE_HREF } from '../quoteCopy';
import { PinIcon } from './quoteIcons';
import { StepHeading } from './QuoteShell';
import { TrustBar } from './TrustBar';

interface Props {
  data: FullQuoteData;
  titleTag: 'h1' | 'h2';
  onStartOver: () => void;
}

type Tier = 'hdz' | 'uhdz';

function formatUsd(amount: number): string {
  return amount.toLocaleString('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 0 });
}

function TierCard({ tier, price }: { tier: Tier; price: number }) {
  const upgrade = tier === 'uhdz';
  const photo = upgrade
    ? { src: '/images/gaf-timberline-uhdz.webp', alt: COPY.uhdzAlt }
    : { src: '/images/gaf-timberline-hdz.webp', alt: COPY.hdzAlt };
  return (
    <article className={upgrade ? 'kq-tier kq-tier--upgrade' : 'kq-tier'}>
      <img
        className="kq-tier__photo"
        src={photo.src}
        alt={photo.alt}
        width={800}
        height={315}
        onLoad={() => postDocumentHeight()}
      />
      <div className="kq-tier__body">
        {upgrade && <span className="kq-badge">{COPY.upgrade}</span>}
        <h3 className="kq-tier__name">{upgrade ? COPY.uhdzName : COPY.hdzName}</h3>
        <p className="kq-price">{formatUsd(price)}</p>
        <p className="kq-price-caption">{COPY.priceCaption}</p>
        <p className="kq-warranty">
          <strong>{QUOTE_WARRANTY.label} </strong>
          {QUOTE_WARRANTY.goldenPledge[tier]}
        </p>
        <p className="kq-warranty">{QUOTE_WARRANTY.algae[tier]}</p>
        <p className="kq-warranty">{QUOTE_WARRANTY.wind}</p>
      </div>
    </article>
  );
}

export function QuoteResult({ data, titleTag, onStartOver }: Props) {
  const [includesOpen, setIncludesOpen] = useState(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false;
    return window.matchMedia('(min-width: 640px)').matches;
  });
  const { quote, roofData, address } = data;

  return (
    <>
      <StepHeading as={titleTag}>{COPY.step4Title}</StepHeading>
      <p className="kq-address-line">
        <PinIcon />
        <span>{address}</span>
      </p>
      <div className="kq-stats" role="group" aria-label={COPY.preliminaryMeasure}>
        <div className="kq-stat">
          <span className="kq-stat__label">{COPY.areaLabel}</span>
          <span className="kq-stat__value">{roofData.totalAreaSqFt.toLocaleString()}</span>
          <span className="kq-stat__unit">{COPY.areaUnit}</span>
        </div>
        <div className="kq-stat">
          <span className="kq-stat__label">{COPY.squaresLabel}</span>
          <span className="kq-stat__value">{quote.roofSquares}</span>
        </div>
        <div className="kq-stat">
          <span className="kq-stat__label">{COPY.pitchLabel}</span>
          <span className="kq-stat__value">{quote.pitchOver12}/12</span>
          <span className="kq-stat__unit">{quote.pitchCategory}</span>
        </div>
      </div>
      <p className="kq-caption">{COPY.preliminaryMeasure}</p>
      <div className="kq-tiers">
        <TierCard tier="hdz" price={quote.hdzEstimate} />
        <TierCard tier="uhdz" price={quote.uhdzEstimate} />
      </div>
      <details
        className="kq-includes"
        open={includesOpen}
        onToggle={(event) => {
          setIncludesOpen(event.currentTarget.open);
          postDocumentHeight();
        }}
      >
        <summary>{COPY.includesTitle}</summary>
        <ul>
          {QUOTE_INCLUDES.map((item) => (
            <li key={item.text}>
              {item.href && item.linkText ? (
                <>
                  {`${item.text} `}
                  <a href={item.href} target="_blank" rel="noopener noreferrer">{item.linkText}</a>
                </>
              ) : item.text}
            </li>
          ))}
        </ul>
      </details>
      <section className="kq-next">
        <h3>{COPY.nextTitle}</h3>
        <p>{COPY.nextBody}</p>
        <div className="kq-actions">
          <a className="kq-btn kq-btn--primary" href={CONTACT_URL} target="_blank" rel="noopener">
            {COPY.schedule}
          </a>
          <a className="kq-btn kq-btn--outline" href={PHONE_HREF}>{COPY.callPhone}</a>
        </div>
      </section>
      <p className="kq-disclaimer">{COPY.disclaimer}</p>
      <TrustBar />
      <p className="kq-elite">{`${GAF_MASTER_ELITE_LABEL} ID ${GAF_CONTRACTOR_ID}`}</p>
      <div className="kq-restart">
        <button type="button" className="kq-textlink" onClick={onStartOver}>{COPY.startOver}</button>
        <a className="kq-textlink" href={PHONE_HREF}>{COPY.callLabel}</a>
      </div>
    </>
  );
}
