import type { ReactNode } from 'react';
import { COPY, PHONE_DISPLAY, PHONE_HREF, SITE_URL } from '../quoteCopy';
import { PhoneIcon } from './quoteIcons';

export function PhoneLink({ children, className }: { children?: ReactNode; className?: string }) {
  return (
    <a className={className} href={PHONE_HREF}>
      {children ?? PHONE_DISPLAY}
    </a>
  );
}

export function CallSentence({ before, after }: { before: string; after?: string }) {
  return (
    <>
      {before} <PhoneLink />
      {after ? ` ${after}` : '.'}
    </>
  );
}

export function QuoteHeader() {
  return (
    <header className="kq-header">
      <div className="kq-header__inner">
        <a className="kq-logo" href={SITE_URL}>
          <picture>
            <source srcSet="/brand/logo-header.webp" type="image/webp" />
            <img src="/brand/logo-header.png" alt={COPY.logoAlt} />
          </picture>
        </a>
        <a className="kq-header__phone" href={PHONE_HREF}>
          <PhoneIcon />
          {PHONE_DISPLAY}
        </a>
      </div>
    </header>
  );
}

export function QuoteFooter() {
  return (
    <footer className="kq-footer">
      {COPY.footer} <PhoneLink />
    </footer>
  );
}

export function StepHeading({ as, children }: { as: 'h1' | 'h2'; children: string }) {
  const Tag = as;
  return <Tag className="kq-title">{children}</Tag>;
}
