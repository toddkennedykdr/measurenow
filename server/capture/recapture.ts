import { shotLabel } from './shots';

/** One consolidated recapture list (spec 11.3): only current photos, grouped by photo, using the exact photo-qc reason codes. */

export interface ListedPhoto {
  id: string;
  kind: 'standard' | 'extra_ground' | 'drone_nadir' | 'drone_oblique';
  shotNo: number | null;
  isCurrent: boolean;
  landscape: boolean | null;
  qc: { overall: 'pass' | 'warn' | 'fail'; reasons: string[] } | null;
  uploadedAt?: string;
  /** The person on site chose "Use this photo anyway" for the latest check. */
  userOverridden?: boolean;
}

export interface RecaptureItem {
  photoId: string;
  shotNo: number | null;
  label: string;
  severity: 'fail' | 'warn';
  reasons: string[];
  offerInBetween: boolean;
  userOverridden: boolean;
}

/** Reasons that are not photo-qc codes. `portrait_orientation` is detected on the server from the decoded size;
 *  `qc_not_run` means the photo is saved but the check did not run (spec 12.11). */
export const CLIENT_REASONS = ['portrait_orientation', 'qc_not_run'] as const;

export function buildRecaptureList(photos: ListedPhoto[]): RecaptureItem[] {
  const current = photos.filter(p => p.isCurrent && (p.kind === 'standard' || p.kind === 'extra_ground'));
  const extras = current.filter(p => p.kind === 'extra_ground')
    .sort((a, b) => (a.uploadedAt ?? '').localeCompare(b.uploadedAt ?? ''));
  const rows: { item: RecaptureItem; group: number }[] = [];
  const add = (p: ListedPhoto, label: string, group: number) => {
    const reasons: string[] = [];
    if (p.landscape === false) reasons.push('portrait_orientation');
    if (!p.qc) reasons.push('qc_not_run');
    else reasons.push(...p.qc.reasons);
    if (reasons.length === 0) return;
    const fail = p.landscape === false || (p.qc?.overall === 'fail');
    const severity: 'fail' | 'warn' = fail ? 'fail' : 'warn';
    rows.push({
      group: group + (severity === 'fail' ? 0 : 1),
      item: {
        photoId: p.id, shotNo: p.shotNo, label, severity, reasons,
        offerInBetween: reasons.includes('low_overlap'),
        userOverridden: !!p.userOverridden,
      },
    });
  };
  for (const p of current.filter(p => p.kind === 'standard').sort((a, b) => (a.shotNo ?? 0) - (b.shotNo ?? 0))) {
    add(p, shotLabel(p.shotNo ?? 0), 0);
  }
  extras.forEach((p, i) => add(p, `Extra photo ${i + 1}`, 2));
  // fails first, then optional warnings, then extras (stable within each group)
  return rows.map((r, i) => ({ ...r, i })).sort((a, b) => a.group - b.group || a.i - b.i).map(r => r.item);
}
