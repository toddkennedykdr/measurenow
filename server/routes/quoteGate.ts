import { Router, Request, Response } from 'express';
import { z } from 'zod';
import { quoteErrorBody } from '../quoteCustomerCopy';
import {
  getQuoteSession,
  openQuoteForContact,
  pricedBody,
  signQuoteToken,
  usPhoneDigits,
  verifyQuoteToken,
} from '../services/quoteAccess';

const gateSchema = z.object({
  quoteId: z.string().min(16).max(200),
  name: z.string().trim().min(1).max(200),
  email: z.string().trim().email().max(200),
  phone: z.string().trim().min(1).max(40),
  address: z.string().trim().min(5).max(300),
});

function noStore(res: Response) {
  res.set('Cache-Control', 'no-store');
}

/**
 * Price reveal and the contact gate. Lead delivery stays on the existing
 * capture route, called as-is. These routes reuse a quote that POST /quote
 * already paid for, so they do not spend the public daily cap.
 */
export function mountQuoteGate(router: Router) {
  router.post('/quote-lead', async (req: Request, res: Response) => {
    noStore(res);
    const parsed = gateSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json(quoteErrorBody('invalid_contact'));
    }
    if (!usPhoneDigits(parsed.data.phone)) {
      return res.status(400).json(quoteErrorBody('invalid_contact'));
    }

    const session = getQuoteSession(parsed.data.quoteId);
    if (!session) {
      return res.status(400).json(quoteErrorBody('session_expired'));
    }

    try {
      const result = await openQuoteForContact(session, parsed.data, req);
      if (!result.ok) {
        return res.status(result.status).json(quoteErrorBody(result.code));
      }
      return res.json({
        ...result.body,
        token: result.token,
        leadCreated: result.leadCreated,
      });
    } catch {
      console.error('quote gate error');
      return res.status(500).json(quoteErrorBody('lead_failed'));
    }
  });

  router.post('/quote-reveal', (req: Request, res: Response) => {
    noStore(res);
    const parsed = verifyQuoteToken(req.body?.token);
    if (!parsed) return res.status(401).json(quoteErrorBody('reveal_denied'));
    const session = getQuoteSession(parsed.id);
    if (!session || !session.leadSent || !session.address) {
      return res.status(401).json(quoteErrorBody('reveal_denied'));
    }
    return res.json({
      ...pricedBody(session),
      token: signQuoteToken(session.id, session.expiresAt),
      leadCreated: false,
    });
  });
}
