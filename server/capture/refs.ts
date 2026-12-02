/** Pending reference measurements (spec 10). Held on the session until MN-06 binds them to roof-graph edges. */

export const ROLES = ['primary_scale', 'secondary_scale', 'overhang', 'pitch_inclinometer'] as const;
export type Role = (typeof ROLES)[number];
export const EDGE_TAGS = ['front_foundation_wall', 'front_eave', 'right_foundation_wall', 'right_rake', 'garage_door', 'other'] as const;
export const MAX_INCHES = 12_000; // 1000 ft, same as the schema
export const MAX_PITCH = 36;

export interface PendingReference {
  role: Role;
  shotNo: number | null;
  edgeTag: (typeof EDGE_TAGS)[number] | null;
  note: string | null;
  method: 'tape' | 'laser' | 'inclinometer';
  /** inches for lengths; rise per 12 for pitch */
  value: number;
  unit: 'in' | 'rise_per_12';
}

export class RefError extends Error {
  constructor(public readonly code: string) { super(code); }
}

export function validateReferences(input: unknown): PendingReference[] {
  if (!Array.isArray(input) || input.length > 8) throw new RefError('references_invalid');
  const out: PendingReference[] = [];
  for (const raw of input) {
    if (!raw || typeof raw !== 'object') throw new RefError('references_invalid');
    const r = raw as Record<string, unknown>;
    if (!ROLES.includes(r.role as Role)) throw new RefError('references_invalid');
    const role = r.role as Role;
    const value = r.value;
    if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) throw new RefError('reference_value_missing'); // zero or empty is never stored
    let shotNo: number | null = null;
    if (r.shotNo != null) {
      if (!Number.isInteger(r.shotNo) || (r.shotNo as number) < 1 || (r.shotNo as number) > 8) throw new RefError('references_invalid');
      shotNo = r.shotNo as number;
    }
    let note: string | null = null;
    if (r.note != null) {
      if (typeof r.note !== 'string' || r.note.length > 500) throw new RefError('references_invalid');
      note = r.note.trim() || null;
    }
    if (role === 'pitch_inclinometer') {
      if (value > MAX_PITCH) throw new RefError('reference_too_large');
      if (Math.round(value * 2) !== value * 2) throw new RefError('references_invalid'); // half steps
      if (r.method !== 'inclinometer') throw new RefError('references_invalid');
      out.push({ role, shotNo, edgeTag: null, note, method: 'inclinometer', value, unit: 'rise_per_12' });
      continue;
    }
    if (value > MAX_INCHES) throw new RefError('reference_too_large');
    if (r.method !== 'tape' && r.method !== 'laser') throw new RefError('references_invalid');
    if (!EDGE_TAGS.includes(r.edgeTag as (typeof EDGE_TAGS)[number])) throw new RefError('references_invalid');
    out.push({ role, shotNo, edgeTag: r.edgeTag as (typeof EDGE_TAGS)[number], note, method: r.method, value: Math.round(value * 100) / 100, unit: 'in' });
  }
  const count = (role: Role) => out.filter(x => x.role === role).length;
  if (count('primary_scale') > 1 || count('secondary_scale') > 1 || count('overhang') > 1 || count('pitch_inclinometer') > 1) {
    throw new RefError('references_duplicate_role');
  }
  const p = out.find(x => x.role === 'primary_scale');
  const s = out.find(x => x.role === 'secondary_scale');
  // schema rule: the secondary check must be a DIFFERENT edge than the primary
  if (p && s && p.edgeTag === s.edgeTag && p.edgeTag !== 'other') throw new RefError('references_same_edge');
  return out;
}
