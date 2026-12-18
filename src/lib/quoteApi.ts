import type { FullQuoteData } from '../types';

const MEASUREMENT_KEYS = [
  'hdzEstimate',
  'uhdzEstimate',
  'hdzPricePerSquare',
  'uhdzPricePerSquare',
  'uhdzUpgradePerSquare',
  'lowEstimate',
  'highEstimate',
  'totalAreaSqFt',
  'roofSquares',
  'pitchOver12',
  'quoteLow',
  'quoteHigh',
];

/** True when a payload carries prices or roof measurements. */
export function payloadHasMeasurements(data: unknown): boolean {
  const text = JSON.stringify(data ?? null);
  return MEASUREMENT_KEYS.some((key) => text.includes(`"${key}"`));
}

export function readQuoteId(data: unknown): string | null {
  if (!data || typeof data !== 'object') return null;
  const id = (data as { quoteId?: unknown }).quoteId;
  return typeof id === 'string' && id.length >= 16 ? id : null;
}

export function readErrorCode(data: unknown): string | undefined {
  if (!data || typeof data !== 'object') return undefined;
  const code = (data as { code?: unknown }).code;
  return typeof code === 'string' ? code : undefined;
}

export function readToken(data: unknown): string | null {
  if (!data || typeof data !== 'object') return null;
  const token = (data as { token?: unknown }).token;
  return typeof token === 'string' && token ? token : null;
}

export function readLeadCreated(data: unknown): boolean {
  if (!data || typeof data !== 'object') return false;
  return (data as { leadCreated?: unknown }).leadCreated === true;
}

export function readPricedQuote(data: unknown): FullQuoteData | null {
  if (!data || typeof data !== 'object') return null;
  const body = data as {
    address?: unknown;
    lat?: unknown;
    lng?: unknown;
    roofData?: {
      totalAreaSqFt?: unknown;
      segments?: unknown;
      avgPitchDegrees?: unknown;
      imageryQuality?: unknown;
    };
    quote?: {
      hdzEstimate?: unknown;
      uhdzEstimate?: unknown;
      roofSquares?: unknown;
      pitchOver12?: unknown;
      pitchCategory?: unknown;
      totalAreaSqFt?: unknown;
      lowEstimate?: unknown;
      highEstimate?: unknown;
      avgPitchDegrees?: unknown;
      wasteFactor?: unknown;
      materialNote?: unknown;
    };
  };
  const quote = body.quote;
  const roof = body.roofData;
  if (!quote || !roof) return null;
  if (typeof body.address !== 'string' || typeof body.lat !== 'number' || typeof body.lng !== 'number') return null;
  if (typeof quote.hdzEstimate !== 'number' || typeof quote.uhdzEstimate !== 'number') return null;
  if (typeof roof.totalAreaSqFt !== 'number' || typeof quote.roofSquares !== 'number') return null;
  if (typeof quote.pitchOver12 !== 'number' || typeof quote.pitchCategory !== 'string') return null;
  return {
    address: body.address,
    lat: body.lat,
    lng: body.lng,
    roofData: {
      totalAreaSqFt: roof.totalAreaSqFt,
      segments: typeof roof.segments === 'number' ? roof.segments : 0,
      avgPitchDegrees: typeof roof.avgPitchDegrees === 'number' ? roof.avgPitchDegrees : 0,
      imageryQuality: typeof roof.imageryQuality === 'string' ? roof.imageryQuality : '',
    },
    quote: {
      roofSquares: quote.roofSquares,
      totalAreaSqFt: typeof quote.totalAreaSqFt === 'number' ? quote.totalAreaSqFt : roof.totalAreaSqFt,
      wasteFactor: typeof quote.wasteFactor === 'number' ? quote.wasteFactor : 0,
      hdzEstimate: quote.hdzEstimate,
      uhdzEstimate: quote.uhdzEstimate,
      lowEstimate: typeof quote.lowEstimate === 'number' ? quote.lowEstimate : quote.hdzEstimate,
      highEstimate: typeof quote.highEstimate === 'number' ? quote.highEstimate : quote.uhdzEstimate,
      avgPitchDegrees: typeof quote.avgPitchDegrees === 'number' ? quote.avgPitchDegrees : 0,
      pitchOver12: quote.pitchOver12,
      pitchCategory: quote.pitchCategory,
      materialNote: typeof quote.materialNote === 'string' ? quote.materialNote : '',
    },
  };
}
