/** Customer-facing quote copy. Phone links use `phoneHref`. */

export const PHONE_HREF = 'tel:+19199774074';
export const PHONE_DISPLAY = '(919) 977-4074';
export const SITE_URL = 'https://kanddroofingnc.com';
export const PRIVACY_URL = 'https://kanddroofingnc.com/privacy-policy';
export const CONTACT_URL = 'https://kanddroofingnc.com/contact';

export const TRUST_CHIPS = [
  'Veteran-owned',
  'Local since 2017',
  'BBB A+ since 2017',
  'GAF Master Elite',
  'Licensed & Insured',
] as const;

export const STEP_LABELS = ['Address', 'Confirm Roof', 'Your Details', 'Your Estimate'] as const;

export const COPY = {
  step1Title: 'What Will My Roof Cost?',
  step1Sub: 'Enter your home address and see a preliminary roof estimate in seconds.',
  addressLabel: 'Property Address',
  addressPlaceholder: 'Start typing your street address',
  seeEstimate: 'See My Roof Estimate',
  findingAddress: 'Finding your address…',
  reassurance: 'Takes about 60 seconds · No phone call needed to see your estimate',
  emptyAddress: 'Please enter your street address.',
  addressNotFound: "We couldn't find that address. Check the spelling and include the city and ZIP code.",
  networkBefore: 'Something went wrong. Please try again, or call K&D Roofing at',
  busyBefore: 'Online estimates are busy right now. Please try again later, or call K&D Roofing at',
  step2Title: 'Confirm we have the right roof',
  changeAddress: 'Change address',
  dragPin: 'Drag the pin onto your roof if needed.',
  pinMoved: "Pin moved. We'll measure the roof at the new pin.",
  confirmRoof: 'Confirm This Roof',
  measuring: 'Measuring your roof…',
  measuringOverlay: 'Measuring your roof from satellite imagery…',
  mapUnavailable: "Satellite view isn't available right now. If the address above is correct, continue.",
  notMyRoof: 'Not my roof',
  roofFailedTitle: "We couldn't measure this roof automatically",
  roofFailedBefore: 'Some roofs need a closer look. Call K&D Roofing at',
  roofFailedAfter: "and we'll prepare your estimate.",
  callPhone: `Call ${PHONE_DISPLAY}`,
  tryAnother: 'Try another address',
  tryAgain: 'Try again',
  step3Title: 'Almost Done!',
  step3Sub: 'Enter your details to unlock your instant roof estimate.',
  roofFound: 'Roof found at',
  change: 'Change',
  lockedPrice: '$ ••,•••',
  estimateReady: 'Your estimate is ready',
  nameLabel: 'Full Name',
  namePlaceholder: 'Jane Smith',
  phoneLabel: 'Phone',
  phonePlaceholder: '(919) 555-0134',
  emailLabel: 'Email',
  emailPlaceholder: 'jane@example.com',
  nameError: 'Please enter your name.',
  phoneError: 'Please enter a valid US phone number.',
  emailError: 'Please enter a valid email.',
  showPrice: 'Show My Price',
  preparing: 'Preparing your estimate…',
  consentBefore: 'By selecting Show My Price, you agree that K&D Roofing may contact you about your estimate by phone, text or email. See our',
  privacyLabel: 'Privacy Policy',
  sessionExpired: 'Your session expired. Please confirm your address again.',
  confirmAgain: 'Confirm Roof Again',
  invalidContact: 'Please check your name, phone, and email.',
  estimateFailedBefore: "We couldn't load your estimate. Please try again, or call K&D Roofing at",
  step4Title: 'Your Preliminary Roof Estimate',
  areaLabel: 'Roof Area',
  areaUnit: 'sq ft',
  squaresLabel: 'Squares',
  pitchLabel: 'Pitch',
  preliminaryMeasure: 'Preliminary satellite measurement',
  hdzName: 'GAF Timberline HDZ',
  uhdzName: 'GAF Timberline UHDZ',
  upgrade: 'Upgrade',
  priceCaption: 'Preliminary estimate',
  includesTitle: "What's included in your estimate",
  nextTitle: 'Want exact numbers?',
  nextBody: 'K&D Roofing confirms measurements and final pricing with an on-site inspection.',
  schedule: 'Schedule an On-Site Measurement',
  disclaimer: 'This is a preliminary budget estimate based on satellite measurements, not a bid or quote. Final pricing is confirmed after an on-site inspection by K&D Roofing.',
  startOver: 'Start another address',
  callLabel: `Call K&D Roofing: ${PHONE_DISPLAY}`,
  footer: '© 2026 K&D Roofing · Local since 2017 · License #L.101285 ·',
  logoAlt: 'K&D Roofing',
  hdzAlt: 'Home roof with GAF Timberline HDZ shingles',
  uhdzAlt: 'Home roof with GAF Timberline UHDZ shingles',
} as const;

export function stepAnnouncement(index: number): string {
  const label = STEP_LABELS[index] ?? STEP_LABELS[0];
  return `Step ${index + 1} of 4: ${label}`;
}

export function stepMobileLabel(index: number): string {
  const label = STEP_LABELS[index] ?? STEP_LABELS[0];
  return `Step ${index + 1} of 4 · ${label}`;
}

export function stepDesktopLabel(index: number): string {
  const label = STEP_LABELS[index] ?? STEP_LABELS[0];
  return `${index + 1}. ${label}`;
}

/** Same US check as the server gate: 10 digits, optional leading 1, area and exchange codes 2-9. */
export function usPhoneDigits(input: string): string | null {
  const digits = input.replace(/\D/g, '');
  const national = digits.length === 11 && digits.startsWith('1') ? digits.slice(1) : digits;
  if (!/^[2-9]\d{2}[2-9]\d{6}$/.test(national)) return null;
  return national;
}

export type GeocodeProblem = 'not_found' | 'busy' | 'network';
export type MeasureProblem = 'roof_failed' | 'busy' | 'network';
export type LeadProblem = 'session_expired' | 'invalid_contact' | 'estimate_failed' | 'busy' | 'network';

export function failureForGeocode(status: number): GeocodeProblem {
  if (status === 404) return 'not_found';
  if (status === 429 || status === 503) return 'busy';
  return 'network';
}

export function failureForMeasure(status: number): MeasureProblem {
  if (status === 404) return 'roof_failed';
  if (status === 429 || status === 503) return 'busy';
  return 'network';
}

export function failureForLead(status: number, code?: string): LeadProblem {
  if (status === 429 || status === 503 || code === 'busy') return 'busy';
  if (code === 'session_expired') return 'session_expired';
  if (status === 400) return 'invalid_contact';
  return 'estimate_failed';
}
