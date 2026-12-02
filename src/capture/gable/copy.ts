/**
 * MN-06 inspector gable editor: every on-screen string, verbatim from the MN-06 editor spec v0.3.
 * Inspector-only. No customer copy. On-screen labels never say "provisional" or "verified".
 */

export const HELP_PHONE = '(919) 977-4074';
export const HELP = `Call K&D Roofing at ${HELP_PHONE}.`;

export const TITLE = {
  results: 'Gable measurement',
  incomplete: 'Incomplete — this roof is not measured yet',
  empty: 'No gable drawing yet',
  trace: 'Trace on a plan',
  warning: 'Check this result',
  unsupported: 'This tool measures a simple gable only',
  unavailable: 'The measurement service is unavailable',
  conflict: 'This drawing was updated',
  references: 'Measured references',
};

export const BODY = {
  empty: 'Trace the roof edges and enter a measured eave length and pitch to measure this gable.',
  warningPitch: 'The measured pitch and the drawing may not agree. Read the reason below. The numbers below are from the server. This is not a final signed-off measurement.',
  warningOther: 'A warning came back with this measurement. Read the reason below. The numbers below are from the server. This is not a final signed-off measurement.',
  unsupported: 'This roof looks like it is not a simple gable. This screen cannot measure a hip roof, an L-shaped roof, or a roof with more than one pitch. No measurement numbers are shown. Stay on the ground. Do not climb or get on the roof to try another method here.',
  unsupportedRecovery: 'Change the traces if it actually is a simple gable; otherwise leave the session Incomplete and do not export numbers.',
  unavailable: `We could not measure this roof right now. Nothing new was calculated. Try again. If it continues, call K&D Roofing at ${HELP_PHONE}.`,
  conflict: (v: number | string) => `Someone saved a newer version of this drawing (version ${v}). Your unsaved moves were not applied.`,
  conflictLatest: (v: number | string) => `The latest version is ${v}. Reload to see the current points.`,
  unchanged: 'Nothing moved. The drawing is unchanged.',
  safety: 'Measure from the ground only. Do not climb, and do not get on the roof.',
  network: 'We could not reach the server. Your unsaved traces are still on this phone.',
  offlineStart: 'You are offline. You can prepare traces, but they will not be measured until you are back online.',
  unknown: 'Something went wrong. Try again.',
  loading: 'Loading',
  savedUndoMissing: 'Reload the latest drawing, then move the point back.',
  fallback400: `The drawing could not be used. Reload and try again, or call K&D Roofing at ${HELP_PHONE}.`,
  tooLarge: 'This drawing is too large to send. Remove extra points or redraw with simpler lines.',
  pendingOther: 'This measurement could not be used for the roof numbers. Check the edge or the photo, then enter it again.',
  refsLocked: 'Measured references are locked after you submit.',
};

export const BTN = {
  tracePlan: 'Trace on a plan',
  measure: 'Measure this roof',
  reload: 'Reload the latest',
  reapply: 'Re-apply my moves',
  discard: 'Discard my moves',
  tryAgain: 'Try again',
  undo: 'Undo',
  redo: 'Redo',
  exportJson: 'Export JSON',
  addMeasurement: 'Add a measurement',
  change: 'Change',
  saveMoves: 'Save moves',
  zoomIn: 'Zoom in',
  zoomOut: 'Zoom out',
  fit: 'Fit',
  fineStep: 'Fine step',
  sessionList: 'Return to the session list.',
};

/** Line types: only these three are offered (§5.2). Pattern + words, never colour alone. */
export const EDGE_WORD: Record<string, string> = { eave: 'Eave', rake: 'Rake', ridge: 'Ridge', hip: 'Hip', valley: 'Valley', flashing: 'Flashing' };
export const SIDE_WORD: Record<string, string> = { front: 'Front', back: 'Back' };
/** Screen-reader names (§12). */
export const LINE_SR: Record<string, string> = { eave: 'Eave, solid line.', ridge: 'Ridge, dashed line.', rake: 'Rake, short dashed line.' };
export const VERTEX_SR: Record<string, string> = {
  S0: 'Front left eave point, S0.', S1: 'Front right eave point, S1.',
  R0: 'Left ridge point, R0.', R1: 'Right ridge point, R1.',
  N0: 'Back left eave point, N0.', N1: 'Back right eave point, N1.',
};
export const FACET_NAME: Record<string, string> = { south: 'Front plane', north: 'Back plane' };
export const FACET_SR = 'area from the server, pitch from the server.';
export const LOUPE_SR = 'Magnified view of the selected point.';

export interface Msg { message: string; recovery: string }
const m = (message: string, recovery: string): Msg => ({ message, recovery });

/** §7.1 Build and trace (POST .../gable and the engine). Engineer-only notes in the spec table are not shown. */
export const BUILD_400: Record<string, Msg> = {
  input_kind_invalid: m('The request did not say this is a plan trace.', 'Reload and try Measure this roof again.'),
  plan_invalid: m('The plan drawing is not in a form we can use.', 'Redraw the plan traces (front eave, back eave, and ridge) and try again.'),
  plan_eave_side_required: m('Each eave on the plan must be marked Front or Back.', 'Select the eave and set Front or Back, then try again.'),
  traces_invalid: m('The traces are not in a form we can use.', 'Redraw the lines and try again.'),
  trace_edge_class_invalid: m('That line type is not used on this gable tool. Use Eave, Rake, or Ridge only.', 'Change the line type and try again.'),
  trace_points_invalid: m('This line needs at least two points.', 'Draw the line again, from one end of the edge to the other.'),
  trace_zero_length: m('This line has no length.', 'Draw a longer line along the roof edge.'),
  point_invalid: m('A point on this line is not valid.', 'Undo and redraw that line.'),
  trace_photo_unknown: m('This line is not tied to a photo in this session.', 'Open the photo you want, draw on it, and try again.'),
  trace_photo_not_square_on: m('Photo traces must be on a front, back, or side photo taken straight on. Corner photos cannot be used here.', 'Switch to shot 1, 3, 5, or 7 and trace there.'),
  trace_rake_on_eave_photo: m('A rake cannot be traced on the front or back photo.', 'Trace rakes on the right-side photo (shot 3) or the left-side photo (shot 7).'),
  trace_eave_on_gable_photo: m('An eave or ridge cannot be traced on a gable-end photo.', 'Trace eaves and the ridge on the front photo (shot 1) or the back photo (shot 5).'),
  plan_rakeN_does_not_reach_ridge: m('This rake does not reach the ridge.', 'Extend that rake to the ridge, staying on the plan, and try again.'),
  shots_invalid: m('The photo-to-shot list is not valid.', `Reload the session and try again. If it continues, call K&D Roofing at ${HELP_PHONE}.`),
  references_invalid: m('The measured length or pitch is not in a form we can use.', 'Check the feet, inches, and method, then save again.'),
  build_invalid: m('The saved drawing record is not in a form we can use.', `Reload the latest drawing. If it continues, call K&D Roofing at ${HELP_PHONE}.`),
};

/** §7.2 Vertex edits (PATCH .../gable/vertices and the engine). */
export const EDIT_400: Record<string, Msg> = {
  base_version_required: m('We could not tell which version of the drawing you were editing.', 'Reload the latest drawing, then move the point again.'),
  moves_invalid: m('That move is not valid.', 'Reload, then move the point again. Stay within the outline of the roof on the plan.'),
  unknown_vertex: m('That point is not on this gable.', 'Reload the latest drawing and use the points shown.'),
  reason_invalid: m('The note is too long or is not valid text.', 'Shorten the note (500 characters or fewer) or clear it, then save again.'),
  photo_not_found: m('That photo is not in this session.', 'Save the move without a photo, or pick a photo from this session.'),
  graph_invalid: m('The stored drawing is not in a form we can use.', `Reload the latest drawing. If it continues, call K&D Roofing at ${HELP_PHONE}.`),
  graph_not_a_gable: m('The stored drawing is not a simple gable, so it cannot be edited here.', 'Start a new gable trace, or stop and leave this roof for a later tool.'),
};

/** §7.3 Reference entry (PUT .../references). */
export const REF_400: Record<string, Msg> = {
  references_invalid: m('The measured length or pitch is not in a form we can use.', 'Check the number, the method, and the edge, then save again.'),
  reference_value_missing: m('Enter a measured length or pitch greater than zero.', 'Use the steppers to enter a measured value. Do not guess.'),
  reference_too_large: m('That number is too large.', 'Check the tape or the pitch and enter it again.'),
  references_duplicate_role: m('That kind of measurement was already entered.', 'Change the existing one, or remove it first.'),
  references_same_edge: m('The second measured length must be a different edge than the first.', 'Tag the second length on a different edge.'),
};

/** §9.1 other 409s and the 404. */
export const STOP_4XX: Record<string, Msg> = {
  gable_provisional_no_geometry: m('This roof does not have a measured drawing to edit yet.', 'Finish traces and references until a drawing is built.'),
  session_withdrawn: m('This session was withdrawn. You cannot edit it.', ''),
  consent_required: m('Customer consent is required before this tool can be used.', 'Return to the capture flow.'),
  session_closed: m('This session cannot be edited.', ''),
  session_not_found: m('This session is not available.', 'Return to the session list.'),
};

/** §8.2 Missing inputs. */
export const MISSING: Record<string, string> = {
  eave_length_reference: 'A measured eave length is needed. Measure the drip edge from the ground and enter it.',
  pitch_reference: 'A measured pitch is needed. Sight it from the ground on a gable end (the right or left side photo).',
  rake_length_reference: 'Photo tracing also needs a measured rake length. Measure a rake from the ground and enter it.',
  front_eave_trace: 'Trace the front eave on the plan.',
  back_eave_trace: 'Trace the back eave on the plan.',
  ridge_trace: 'Trace the ridge on the plan.',
  gable_photo_rake_traces: 'Trace both rakes on a gable-end photo (shot 3 or 7).',
};

/** §8.3 Blocking and warning codes. */
export const REASON: Record<string, string> = {
  trace_not_straight: 'This line is not straight enough. Redraw it along the edge.',
  eave_references_disagree: 'The two measured eave lengths do not agree. Check the tape and enter them again.',
  plan_not_a_simple_gable: 'This drawing does not look like a simple gable (one front eave, one back eave, one ridge).',
  eaves_not_parallel: 'The front and back eaves are not parallel enough. Adjust the traces.',
  eaves_not_equal: 'The front and back eaves are not the same length in the drawing. Adjust the traces.',
  eaves_overlap: 'The front and back eaves overlap in the drawing. Move them apart.',
  eaves_not_aligned: 'The eaves do not line up as a simple rectangle. Adjust the traces.',
  ridge_not_centered: 'The ridge is not centered. This tool cannot measure an off-centre ridge (that needs a pitch for each side).',
  ridge_not_parallel: 'The ridge is not parallel to the eave in the drawing. Adjust the ridge.',
  ridge_length_differs_from_eave: 'The ridge length does not match the eave closely enough. Adjust the traces.',
  rake_reference_disagrees: 'The measured rake and the plan depth do not agree. Check the rake measurement or the traces.',
  gable_photo_needs_two_rakes: 'This gable-end photo needs both rakes traced.',
  gable_photo_rakes_degenerate: 'The rakes on this photo do not form a usable gable end. Redraw them.',
  rakes_do_not_meet: 'The two rakes do not meet at the peak closely enough. Redraw them.',
  rakes_not_symmetric: 'The two rakes are not even enough. This tool cannot measure an uneven gable (that needs a pitch for each side).',
  eave_photo_too_many_traces: 'There are too many eave or ridge lines on this photo. Keep one eave and one ridge.',
  photo_pitch_disagrees: 'The pitch implied by the photo does not agree with the measured pitch. Check the pitch or the traces.',
  gable_ends_disagree: 'The two gable-end photos do not agree on the roof depth. Check the traces on shots 3 and 7.',
  dimension_out_of_range: 'A derived length is outside the range this tool will use. Check the measured length and the traces.',
  geometry_disagrees_with_reference: 'The drawing no longer agrees with a measured length or pitch. Move the points back, or change the measurement if the tape reading was wrong.',
  edge_differs_from_reference: 'This edge no longer matches its measured length.',
  facet_pitch_differs_from_reference: 'This plane\'s pitch no longer matches the measured pitch.',
  geometry_errors: 'The drawing has geometry problems. Undo the last move or reload the latest drawing.',
  rake_trace_off_corner: 'This rake does not start at an eave corner.',
  rake_reference_differs: 'The measured rake and the plan depth differ slightly.',
  photo_pitch_differs: 'The photo-implied pitch differs slightly from the measured pitch.',
  ridge_shorter_or_longer_than_eave_in_photo: 'The ridge and eave lengths in this photo differ.',
};

/** §8.4: blocking codes that mean "not a simple gable". */
export const UNSUPPORTED_CODES = new Set(['plan_not_a_simple_gable', 'ridge_not_centered', 'rakes_not_symmetric']);
/** §8.5: warnings that are a pitch disagreement. */
export const PITCH_WARNINGS = new Set(['photo_pitch_differs', 'facet_pitch_differs_from_reference']);

/** §6 pending-reference reasons (never the raw code). */
export const PENDING_REASON: Record<string, string> = {
  not_a_roof_edge: 'This measurement is on a wall, a door, or another edge that is not the roof, so it is not used for the roof numbers. Measure the drip edge instead.',
  overhang_not_used_drip_edge_traced: 'An overhang measurement is not used. Measure the drip edge (the roof outline).',
  no_photo_for_shot: 'This measurement is tied to a photo that is not in this session. Use a photo from this session, or enter the measurement again.',
  pitch_shot_not_a_gable_end: 'This pitch is not tied to a gable-end photo (the right or left side). Sight the pitch from the ground on shot 3 or 7.',
};

export const LABEL = {
  lineType: 'Line type',
  eaveSide: 'Eave',
  measuredEave: 'Measured eave',
  pitch: 'Pitch',
  feet: 'Feet',
  inches: 'Inches',
  risePer12: 'Rise per 12',
  method: 'Method',
  tape: 'Tape',
  laser: 'Laser',
  typed: '(typed)',
  selected: 'Selected',
  step: 'Step',
  note: 'Note (optional)',
  moved: 'Moved',
  measured: 'Measured',
  planes: 'Planes',
  edges: 'Edges',
  area: 'Area',
  planArea: 'Plan area',
  totalArea: 'Total area',
  squares: 'Squares',
  linearFeet: 'Linear feet',
  total: 'Total',
  delete: 'Delete',
  nudge: { left: 'Left', right: 'Right', street: 'Toward the street', back: 'Toward the back', up: 'Up', down: 'Down' },
};

/** Plain-language text for one status item (string or {code,...}); never the raw code alone. */
export function reasonText(item: unknown): string {
  const code = typeof item === 'string' ? item : (item && typeof item === 'object' ? String((item as { code?: unknown }).code ?? '') : '');
  const shot = item && typeof item === 'object' ? (item as { shot?: unknown }).shot : undefined;
  const base = MISSING[code] ?? REASON[code] ?? BODY.fallback400;
  return typeof shot === 'number' && REASON[code] ? `${base} (shot ${shot})` : base;
}

/** §7 lookup for a 4xx code in a given context, with the spec fallback. Never returns the raw code. */
export function errorCopy(ctx: 'build' | 'edit' | 'refs', status: number, code: string): Msg {
  if (status === 413 || code === 'traces_too_large') return m(BODY.tooLarge, '');
  const rake = /^plan_rake(\d+)_does_not_reach_ridge$/.exec(code);
  if (rake) { const c = BUILD_400.plan_rakeN_does_not_reach_ridge; return m(`Rake ${Number(rake[1]) + 1}: ${c.message}`, c.recovery); }
  if (STOP_4XX[code]) return STOP_4XX[code];
  const table = ctx === 'refs' ? { ...BUILD_400, ...EDIT_400, ...REF_400 } : ctx === 'edit' ? { ...BUILD_400, ...REF_400, ...EDIT_400 } : { ...EDIT_400, ...REF_400, ...BUILD_400 };
  return table[code] ?? m(BODY.fallback400, '');
}
