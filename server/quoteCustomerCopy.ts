/**
 * Customer quote API strings. The widget maps by status and `code`
 * and does not render these sentences, but they still have to stay
 * clear of banned wording because they leave the server.
 */
export const QUOTE_NO_ROOF_DATA =
  "We don't have roof data for this location yet. Please call K&D Roofing at (919) 977-4074.";

export const QUOTE_FAILED =
  'Something went wrong generating your quote. Please try again or call K&D Roofing at (919) 977-4074.';

export const QUOTE_INVALID_COORDINATES = 'Invalid coordinates.';

export const GEOCODE_INVALID_ADDRESS = 'Please enter a valid address';

export const GEOCODE_NOT_FOUND =
  "We couldn't find that address. Please check and try again.";

export const GEOCODE_FAILED = 'Something went wrong. Please try again.';

export const SESSION_EXPIRED = 'Please confirm your address again.';

export const REVEAL_DENIED = 'Please submit your contact info to view your estimate.';

export const LEAD_SAVE_FAILED = 'Failed to save your information. Please call us directly.';

export const INVALID_CONTACT = 'Please check your contact details and try again.';

export const BUSY_ESTIMATE =
  'Online estimates are busy right now. Please try again later, or call K&D Roofing at (919) 977-4074.';

export const QUOTE_CUSTOMER_ERROR_STRINGS = [
  QUOTE_NO_ROOF_DATA,
  QUOTE_FAILED,
  QUOTE_INVALID_COORDINATES,
  GEOCODE_INVALID_ADDRESS,
  GEOCODE_NOT_FOUND,
  GEOCODE_FAILED,
  SESSION_EXPIRED,
  REVEAL_DENIED,
  LEAD_SAVE_FAILED,
  INVALID_CONTACT,
  BUSY_ESTIMATE,
] as const;

export type QuoteErrorCode =
  | 'no_roof_data'
  | 'quote_failed'
  | 'invalid_coordinates'
  | 'session_expired'
  | 'reveal_denied'
  | 'lead_failed'
  | 'invalid_contact'
  | 'busy';

const ERROR_TEXT: Record<QuoteErrorCode, string> = {
  no_roof_data: QUOTE_NO_ROOF_DATA,
  quote_failed: QUOTE_FAILED,
  invalid_coordinates: QUOTE_INVALID_COORDINATES,
  session_expired: SESSION_EXPIRED,
  reveal_denied: REVEAL_DENIED,
  lead_failed: LEAD_SAVE_FAILED,
  invalid_contact: INVALID_CONTACT,
  busy: BUSY_ESTIMATE,
};

export function quoteErrorBody(code: QuoteErrorCode): { error: string; code: QuoteErrorCode } {
  return { error: ERROR_TEXT[code], code };
}
