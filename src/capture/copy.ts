// MN-04 staff-facing copy, verbatim from /workspace/mn-p1/design/MN-04-capture-ux-spec.md (v0.2, sha256 e7c3a37a...).
// Consent and retention wording is a PROPOSAL FOR TODD and must not go to real customers until he approves the exact text.
// Copy rules (see the spec): the full company name every time, no reassurance slogans, no solar, no prices, no "free". The client copy test enforces them.

export const HELP_PHONE_TEXT = '(919) 977-4074';
export const HELP_PHONE_HREF = 'tel:+19199774074';
export const HELP_LINE = `Call K&D Roofing at ${HELP_PHONE_TEXT}.`;
export const SAFETY_LINE = 'Stay on the ground. Do not use a ladder or get on the roof.';

export const CONSENT_TEXT_VERSION = 'mn-04-consent-v0.1-proposal';
export const DRAFT_MARKER = 'DRAFT, not approved';
export const DRAFT_NOTE = 'This wording is a proposal. Do not use it with real customers until approved.';

export const CONSENT_TITLE = 'Photos of your roof';
export const CONSENT_BODY: string[] = [
  'K&D Roofing would like to take photos of your roof from the ground. We use the photos to measure the roof and to prepare your report.',
  'The photos may include the time and the location stored by the camera. That information can show where your home is.',
  'The photos may also show walls, yards, and anything else in the picture.',
  'We keep the original photos in a private store used by K&D Roofing. We do not post them publicly.',
  'We keep the original photos for 24 months after the photo session. After that we delete the photo files. We may keep a record that the photos were taken, without keeping the pictures themselves.',
  'You can decline before any photos are taken. You can later ask us to delete the photos. Call K&D Roofing at (919) 977-4074.',
  'We stay on the ground for every photo. We will not use a ladder or get on the roof.',
];
export const CONSENT_CHECKBOX = 'I am the homeowner, or I can agree for this property. I agree that K&D Roofing may take and store these photos as described above.';
export const CONSENT_ATTESTED = 'The customer agreed after I read the photo notice to them.';
export const GROUND_ACK = "I will stay on the ground for every photo. I will not use a ladder or get on the roof. I will not go onto a neighbor's property without permission. I will stop walking, then take the photo — I will not walk backward while looking at the screen.";

export const BTN = {
  start: 'Start photo guide',
  notNow: 'Not now',
  decline: 'The customer does not agree',
  takeFront: 'Take the front photo',
  openCamera: 'Open camera',
  library: 'Use a photo already on this phone',
  retake: 'Retake',
  useAnyway: 'Use this photo anyway',
  finish: 'Finish',
  finishDisabled: 'Finish (8 photos needed)',
  finishAnyway: 'Finish anyway',
  addAnother: 'Add another photo',
  addInBetween: 'Add a photo in between',
  addMeasurement: 'Add a measurement',
  goToRetakes: 'Go to retakes',
  continueToReview: 'Continue to review',
  retakeAsJpeg: 'Retake as JPEG',
  tryAgain: 'Try again',
  tryAgainLater: 'Try again later',
  tryCameraAgain: 'Try the camera again',
  tryCheckAgain: 'Try the check again',
  dontKnow: "I don't know",
  skip: 'Skip for now',
  cancel: 'Cancel',
  ok: 'OK',
  getHelp: 'Get help',
} as const;

export const INTRO_TITLE = 'K&D Roofing photo guide';
export const INTRO_BODY = 'Stay on the ground for every photo. Walk around the house and take 8 photos: the front, each corner, and each side. Keep the whole roof in the picture.';
export const INTRO_SETTINGS: string[] = [
  "Use the phone's main camera, at 1×. Do not zoom. Do not use the ultra-wide lens.",
  'Turn the phone sideways.',
  'Hold it at chest or eye height.',
  'Stand far enough back that the whole roof fills most of the picture, with sky showing above the ridge.',
  'Prefer the sun behind or beside you, not straight ahead.',
  'Tap to focus on the roof edge.',
];

export const SHARED_FRAMING: string[] = [
  'Stay on the ground.',
  'Landscape orientation.',
  'Main 1× lens only.',
  'Back up until the full roof width of that side fills about 60–80% of the frame width. That is usually 30–60 ft from the wall for a one- or two-story house.',
  'Keep the whole roofline in the frame, with sky visible above the ridge.',
  'Tap to focus on the roof edge.',
  'Stop walking, then shoot.',
];

export interface ShotCopy {
  shotNo: number;
  code: string;
  label: string;
  tip: string;
  overlay: 'square' | 'corner';
  example: string;
}

export const SHOTS: ShotCopy[] = [
  { shotNo: 1, code: 'front', label: 'Front', overlay: 'square', example: 'front elevation',
    tip: 'Stand in front of the house, on the ground, and face the front wall straight on. Back up until the whole front roof is in the picture, with sky above the ridge.' },
  { shotNo: 2, code: 'front_right_corner', label: 'Front-right corner', overlay: 'corner', example: 'front-right corner',
    tip: 'Walk to the front-right corner. Stand on the ground on the diagonal so you can see the front and the right side together. Keep both roof edges in the picture.' },
  { shotNo: 3, code: 'right', label: 'Right side', overlay: 'square', example: 'square-on gable',
    tip: 'Stand on the ground, straight in front of the right wall. Include the whole right roof. If this end is a gable, keep the sloped edge and the bottom edge in the picture — we use this photo for pitch.' },
  { shotNo: 4, code: 'rear_right_corner', label: 'Rear-right corner', overlay: 'corner', example: 'rear-right corner',
    tip: "Walk to the back-right corner, staying on the customer's property. Stand on the ground on the diagonal so the back and the right side share the picture." },
  { shotNo: 5, code: 'rear', label: 'Rear', overlay: 'square', example: 'rear elevation',
    tip: 'Stand on the ground behind the house, straight on to the back wall. Include porches or additions, and keep the whole back roof in the picture.' },
  { shotNo: 6, code: 'rear_left_corner', label: 'Rear-left corner', overlay: 'corner', example: 'rear-left corner',
    tip: "Walk to the back-left corner, still on the customer's property. Stand on the ground on the diagonal so the back and the left side share the picture." },
  { shotNo: 7, code: 'left', label: 'Left side', overlay: 'square', example: 'square-on gable',
    tip: 'Stand on the ground, straight in front of the left wall. Include the whole left roof. If this end is a gable, keep the sloped edge and the bottom edge in the picture.' },
  { shotNo: 8, code: 'front_left_corner', label: 'Front-left corner', overlay: 'corner', example: 'front-left corner',
    tip: 'Walk to the front-left corner. Stand on the ground on the diagonal so the front and the left side share the picture. This last photo should overlap the front photo you already took.' },
];

export const EXTRA_TIP = 'Stay on the ground. Photograph details the eight photos may have missed, such as a valley, a chimney, or an addition. Keep the roof edge in the picture.';
export const IN_BETWEEN_TIP = 'Stand on the ground halfway between these two places and take one more photo that shows some of the same roof as both.';

export const PORTRAIT_PROMPT = 'Turn your phone sideways, then take the photo.';
export const LIBRARY_WARNING = 'Use an original photo from this phone, not a screenshot and not a photo that was cropped or sent through a message app. Stay on the ground. Do not use a photo taken from a ladder or from the roof.';
export const CHECKING = 'Checking the photo…';

export interface ReasonCopy { title: string; todo: string }
/** Reason code -> staff copy (spec 11.4). {N} is the photo number. */
export const REASONS: Record<string, ReasonCopy> = {
  blur: { title: 'This photo is blurry', todo: 'Hold the phone steady, then retake photo {N}. Stop walking before you shoot.' },
  overexposed: { title: 'This photo is too bright', todo: 'The roof is washed out. Turn so the sun is behind or beside you, or wait for softer light, then retake photo {N}.' },
  underexposed: { title: 'This photo is too dark', todo: 'The roof is too dark to measure. Move to a place with more light on the roof, or face a different way, then retake photo {N}. Stay on the ground.' },
  low_resolution: { title: 'This photo is too small', todo: "Take it again with the phone's main camera, with no zoom and no edits. Do not send a screenshot or a copy from a message." },
  digital_zoom: { title: 'This photo was zoomed in', todo: 'Zoom all the way out to 1× and retake photo {N}. Back up on the ground if you need to fit the roof.' },
  wrong_lens: { title: 'This photo did not use the main camera', todo: 'Switch to the main 1× camera. Do not use the ultra-wide or a long lens. Then retake photo {N}.' },
  exif_unreadable: { title: 'We could not read the camera details', todo: 'You can use this photo, but we will be less sure of the measurement. If you can, retake it with the phone\'s camera and do not edit it.' },
  exif_missing: { title: 'This photo has no camera details', todo: "You can use this photo, but we will be less sure of the measurement. Retake it with the phone's camera if you can, and do not edit it." },
  exif_partial: { title: 'Some camera details are missing', todo: "You can use this photo, but we will be less sure of the measurement. Retake it with the phone's camera if you can." },
  low_overlap: { title: 'This photo does not overlap enough with the last one', todo: 'Move a little closer to the place you took the previous photo, still on the ground, and retake photo {N}. Or add one photo in between.' },
  unreadable_image: { title: 'We could not open this file', todo: "Take the photo again with the phone's main camera." },
  // client-side, not photo-qc codes
  portrait_orientation: { title: 'This photo is turned the wrong way', todo: 'Turn the phone sideways and retake photo {N}.' },
  file_too_large: { title: 'This file is too large to send', todo: "Take the photo again with the phone's main camera, with no edits." },
};

/** `photoNo` is the standard shot number, or null for an extra photo ("this photo"). */
export function reasonCopy(code: string, photoNo: number | null): ReasonCopy | null {
  const r = REASONS[code];
  if (!r) return null;
  const todo = photoNo === null ? r.todo.replace('photo {N}', 'this photo') : r.todo.replace('{N}', String(photoNo));
  return { title: r.title, todo };
}

export const RETAKE_SHEET_TITLE = 'Please retake this photo';
export const WARN_SHEET_TITLE = 'This photo is missing some camera details';

export const CAMERA_DENIED = {
  title: 'The browser cannot use the camera',
  body: 'You can still finish the 8 photos by choosing original photos already on this phone, or by turning the camera on for this site and taking new ones. Stay on the ground for every photo.',
  ios: 'iPhone / iPad (Safari): Open the Settings app, scroll to Safari, then tap Camera, and allow it for this site. If you were asked once and said no, also check Settings → Safari → Settings for This Website. Then return here and tap Open camera again.',
  iosOther: 'iPhone (Chrome or another browser): Open Settings, tap that browser, turn on Camera, then return here.',
  android: 'Android (Chrome): Tap the lock icon or the site settings in the address bar, then allow Camera. Or go to Settings → Apps → Chrome → Permissions → Camera. Then return here.',
};
export const OFFLINE = {
  title: 'You are offline',
  body: 'Your photos will stay on this phone and will send when you are back online. You can keep walking and taking the 8 photos.',
  waiting: (n: number) => `Waiting to send: ${n} ${n === 1 ? 'photo' : 'photos'}`,
  notChecked: 'Not checked yet',
  finishOffline: 'We will mark this session sent as soon as the photos go through. Please keep this page open, or come back when you have a signal.',
};
/** Added with MN-04 fixes (not in the QC-passed copy deck): what the offline queue says when this phone is holding too much. */
export const QUEUE_FULL = {
  title: 'This phone is holding too many photos',
  count: (max: number) => `This phone is holding ${max} photos that have not sent yet. Connect to Wi-Fi or get a signal so they can send, then take the next photo. Nothing was lost.`,
  bytes: 'The photos waiting to send take up a lot of space on this phone. Connect to Wi-Fi or get a signal so they can send, then take the next photo. Nothing was lost.',
};
/** Added with MN-04 fixes: left and right on the plan are the viewer's, standing in the street facing the front. */
export const PLAN_NOTE = 'Left and right are as you see them from the street, facing the front of the house.';
export const OVERRIDDEN_NOTE = 'You chose to keep this photo. It stays on this list, and the report may be marked provisional.';
export const UPLOAD_FAILED = { title: 'The photo did not send', body: 'The photo is still on this phone. Nothing was lost. Try sending it again.' };
export const HEIC = {
  title: 'This photo needs to be taken as a JPEG',
  body: 'We cannot use this photo\'s file type yet. Please take it again as a JPEG. On iPhone, open Settings, tap Camera, tap Formats, and choose Most Compatible. Or use the browser camera, which should save a JPEG. Stay on the ground. Call K&D Roofing at (919) 977-4074 if you need help.',
};
export const QC_DID_NOT_RUN = {
  title: 'We could not check this photo',
  body: 'The photo was sent, but the quality check did not run. The photo is still saved. Try the check again. If that does not work, you can retake the photo, or call K&D Roofing at (919) 977-4074.',
};
export const DUPLICATE_FILE = 'This is the same file as a photo you already added. Take a new photo.';
export const WITHDRAWN = 'This photo session was withdrawn. Start a new session if the customer agrees again.';

export const FINISH = {
  remainingFails: 'Some photos still need a retake. If you finish now, the report will be provisional, or it will go to a person for review. It will not be marked verified.',
  noPrimary: 'No measured length was entered. If you finish now, the report can only be provisional.',
  noSecondary: 'A second measured length is used to check the first. Without it, the report cannot be marked verified.',
  noPitch: 'Pitch will be marked unverified on the report.',
  done: 'Photos sent. K&D Roofing will use them to measure the roof. If we need another photo, we will say which one.',
};

export const REFS = {
  safety: 'Measure from the ground only. Use a tape or a laser distance meter. Do not climb, and do not get on the roof to take a measurement.',
  tooLarge: 'That number is too large. Please check the tape and enter it again.',
};

export const RECAPTURE_EMPTY = 'All required photos look usable.';
