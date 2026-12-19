import { Router, Request, Response } from 'express';
import { z } from 'zod';
import { roofApiKeyMatches } from '../middleware/roofAccess';
import { rejectIfPublicDailyCap } from '../publicDailyCap';
import {
  GEOCODE_FAILED,
  GEOCODE_INVALID_ADDRESS,
  GEOCODE_NOT_FOUND,
  QUOTE_INVALID_COORDINATES,
  quoteErrorBody,
} from '../quoteCustomerCopy';
import { buildAddressRoofReport } from '../services/addressReport';
import { geocodeAddress } from '../services/geocode';
import { createQuoteSession, progressBody } from '../services/quoteAccess';
import { getBuildingInsights } from '../services/solar';
import { mountQuoteGate } from './quoteGate';

export const roofRouter = Router();

/** Quotes, commas, and whitespace must not disguise the imagery key. */
function normalizeKey(value: string | undefined): string {
  return (value ?? '').replace(/['"`,\s]+/g, '').toLowerCase();
}

// Browser-restricted Maps JavaScript API key. Never the server imagery key.
roofRouter.get('/maps-key', (_req: Request, res: Response) => {
  const browserRaw = process.env.GOOGLE_MAPS_BROWSER_KEY ?? '';
  const serverNorm = normalizeKey(process.env.GOOGLE_SOLAR_API_KEY);
  const browserNorm = normalizeKey(browserRaw);
  // The map runs in the browser, so it gets only the referrer-restricted Maps key.
  // Any browser value that still contains the server imagery key after normalization is withheld.
  const key = serverNorm !== '' && browserNorm.includes(serverNorm) ? '' : browserRaw.trim();
  res.json({ key });
});

/** Staff sessions and a valid ROOF_API_KEY do not use the public daily cap. */
function skipsPublicDailyCap(req: Request): boolean {
  if ((req.session as { userId?: number } | undefined)?.userId) return true;
  return roofApiKeyMatches(req.header('x-api-key'));
}

const addressSchema = z.object({
  address: z.string().min(5, GEOCODE_INVALID_ADDRESS),
});

const quoteSchema = z.object({
  lat: z.number(),
  lng: z.number(),
});

const addressReportSchema = quoteSchema.extend({
  address: z.string().optional(),
});

const ADDRESS_REPORT_NO_ROOF_DATA = "We don't have roof data for this location yet. Call K&D Roofing at (919) 977-4074 to schedule a documented inspection.";

function noStore(res: Response) {
  res.set('Cache-Control', 'no-store');
}

// Step 1: Geocode only — returns lat/lng and formatted address
roofRouter.post('/geocode', async (req: Request, res: Response) => {
  try {
    const parsed = addressSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: parsed.error.issues[0].message });
    }
    if (!skipsPublicDailyCap(req) && rejectIfPublicDailyCap(res)) return;

    const location = await geocodeAddress(parsed.data.address);
    if (!location) {
      return res.status(404).json({ error: GEOCODE_NOT_FOUND });
    }

    return res.json({
      address: location.formattedAddress,
      lat: location.lat,
      lng: location.lng,
    });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : err;
    console.error('Geocode error:', message);
    return res.status(500).json({ error: GEOCODE_FAILED });
  }
});

// Step 2: Measure the confirmed pin. Prices stay in the session until quote-lead.
roofRouter.post('/quote', async (req: Request, res: Response) => {
  noStore(res);
  try {
    const parsed = quoteSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json(quoteErrorBody('invalid_coordinates'));
    }
    if (!skipsPublicDailyCap(req) && rejectIfPublicDailyCap(res)) return;

    const { lat, lng } = parsed.data;

    const building = await getBuildingInsights(lat, lng);
    if (!building) {
      return res.status(404).json(quoteErrorBody('no_roof_data'));
    }

    const report = buildAddressRoofReport(building);
    const session = createQuoteSession({
      lat,
      lng,
      quote: report.quote,
      roof: report.roofData,
    });

    return res.json(progressBody(session));
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : err;
    console.error('Quote error:', message);
    return res.status(500).json(quoteErrorBody('quote_failed'));
  }
});

// Address-only roof report. Same satellite data as /quote, plus wall
// measurements. Photos are not accepted and Gemini is not called.
roofRouter.post('/address-report', async (req: Request, res: Response) => {
  try {
    const parsed = addressReportSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: QUOTE_INVALID_COORDINATES });
    }

    const { lat, lng, address } = parsed.data;
    const building = await getBuildingInsights(lat, lng);
    if (!building) {
      return res.status(404).json({ error: ADDRESS_REPORT_NO_ROOF_DATA });
    }

    const report = buildAddressRoofReport(building);
    return res.json({
      lat,
      lng,
      address: address || '',
      ...report,
    });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : err;
    console.error('Address report error:', message);
    return res.status(500).json({
      error: 'Something went wrong generating your roof report. Please try again or call us directly.',
    });
  }
});

mountQuoteGate(roofRouter);
