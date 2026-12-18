import type { RequestHandler } from 'express';
import helmet from 'helmet';

/**
 * Helmet's default frameguard sends X-Frame-Options: SAMEORIGIN on every response,
 * which blocks https://kanddroofingnc.com from embedding the public quote page.
 * Only that document is embeddable. Its scripts and styles are same-origin
 * subresources of the framed page, so they keep the default framing headers.
 * CSP is frame-ancestors only: a full Helmet CSP would change script and style
 * loading. Helmet still requires a default-src key, so it is explicitly disabled.
 * CORP is cross-origin on that document only. The marketing site's no-cors
 * probe of the iframe URL fails when Helmet's default same-origin CORP is set,
 * even after the page is embeddable. Other routes keep same-origin.
 *
 * req.path has no query string, so /quote?embed=1 is the same document as /quote.
 */
const QUOTE_FRAME_ANCESTORS = [
  "'self'",
  'https://kanddroofingnc.com',
  'https://www.kanddroofingnc.com',
];

const defaultHelmet = helmet({ contentSecurityPolicy: false });
const quoteEmbedHelmet = helmet({
  contentSecurityPolicy: {
    useDefaults: false,
    directives: {
      'default-src': helmet.contentSecurityPolicy.dangerouslyDisableDefaultSrc,
      'frame-ancestors': QUOTE_FRAME_ANCESTORS,
    },
  },
  frameguard: false,
  crossOriginResourcePolicy: { policy: 'cross-origin' },
});

function isQuoteDocument(urlPath: string): boolean {
  return urlPath === '/quote' || urlPath === '/quote/';
}

export const quoteEmbedHeaders: RequestHandler = (req, res, next) => {
  if (isQuoteDocument(req.path)) {
    quoteEmbedHelmet(req, res, next);
    return;
  }
  defaultHelmet(req, res, next);
};
