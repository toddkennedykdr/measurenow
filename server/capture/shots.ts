/** The 8 standard shots, clockwise from the street. Must equal the array in capture-schema migration 0002 (a test asserts it). */
export const SHOTS = [
  { shotNo: 1, code: 'front', label: 'Front' },
  { shotNo: 2, code: 'front_right_corner', label: 'Front-right corner' },
  { shotNo: 3, code: 'right', label: 'Right side' },
  { shotNo: 4, code: 'rear_right_corner', label: 'Rear-right corner' },
  { shotNo: 5, code: 'rear', label: 'Rear' },
  { shotNo: 6, code: 'rear_left_corner', label: 'Rear-left corner' },
  { shotNo: 7, code: 'left', label: 'Left side' },
  { shotNo: 8, code: 'front_left_corner', label: 'Front-left corner' },
] as const;

export function shotCode(shotNo: number): string | null {
  return SHOTS.find(s => s.shotNo === shotNo)?.code ?? null;
}
export function shotLabel(shotNo: number): string {
  return SHOTS.find(s => s.shotNo === shotNo)?.label ?? `Photo ${shotNo}`;
}
