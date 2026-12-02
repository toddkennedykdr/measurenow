import crypto from 'crypto';
import { Pool, PoolClient } from 'pg';
import { CaptureConfig, CONSENT_TEXT_VERSION, MAX_ORIGINAL_BYTES, PROTOCOL_VERSION } from './config';
import { inTransaction } from './db';
import { CaptureStorage, originalKey } from './storage';
import { QcJob, QcOut, QcRunner, QcUnavailable } from './qc';
import { SHOTS, shotCode, shotLabel } from './shots';
import { buildRecaptureList, ListedPhoto, RecaptureItem } from './recapture';
import { PendingReference, validateReferences } from './refs';
import type { GableRunner } from './gable-engine';

export class CaptureError extends Error {
  constructor(public readonly status: number, public readonly code: string, public readonly detail?: Record<string, unknown>) { super(code); }
}

export interface Deps { cfg: CaptureConfig; pool: Pool; storage: CaptureStorage; qc: QcRunner; gable?: GableRunner }
export interface Actor { id: number; admin: boolean }

export const actorRef = (a: Actor) => `user:${a.id}`;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
export const isUuid = (s: unknown): s is string => typeof s === 'string' && UUID.test(s);

/** One upload at a time per session, so "previous shot" lookups and attempt numbers cannot race. */
const locks = new Map<string, Promise<unknown>>();
export async function withSessionLock<T>(id: string, fn: () => Promise<T>): Promise<T> {
  const prev = locks.get(id) ?? Promise.resolve();
  const run = prev.catch(() => undefined).then(fn);
  const tail = run.catch(() => undefined);
  locks.set(id, tail);
  try { return await run; } finally { if (locks.get(id) === tail) locks.delete(id); }
}

// ---------------------------------------------------------------- sessions

export function propertyKey(address: string, salt: string): string {
  const norm = address.normalize('NFKC').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  return crypto.createHash('sha256').update(`${salt}\u0000${norm}`).digest('hex');
}

export interface NewSessionInput {
  address: unknown;
  consentSource: unknown;
  consentTextVersion: unknown;
  groundAck: unknown;
  consentGiven: unknown;
}

/**
 * Creates the session and records consent plus the ground-safety acknowledgement in ONE insert, straight to `capturing`.
 * Declining or "Not now" never reaches this function, so a declined visit leaves no row and no file.
 */
export async function createSession(d: Deps, actor: Actor, input: NewSessionInput): Promise<{ id: string }> {
  if (typeof input.address !== 'string' || input.address.trim().length < 5 || input.address.length > 300) throw new CaptureError(400, 'address_required');
  if (input.consentGiven !== true) throw new CaptureError(409, 'consent_required');
  if (input.groundAck !== true) throw new CaptureError(409, 'ground_ack_required');
  if (input.consentSource !== 'in_app_checkbox' && input.consentSource !== 'staff_attested') throw new CaptureError(400, 'consent_source_invalid');
  if (input.consentTextVersion !== CONSENT_TEXT_VERSION) throw new CaptureError(409, 'consent_text_version_mismatch');
  const key = propertyKey(input.address, d.cfg.propertySalt);
  const r = await d.pool.query(
    `INSERT INTO capture.capture_sessions
       (property_key, status, protocol_version, capture_mode, ground_safety_ack_at,
        consent_given, consent_at, consent_source, consent_text_version, started_at, created_by_ref)
     VALUES ($1, 'capturing', $2, 'phone_ground', now(), true, now(), $3, $4, now(), $5)
     RETURNING id`,
    [key, PROTOCOL_VERSION, input.consentSource, CONSENT_TEXT_VERSION, actorRef(actor)]);
  return { id: r.rows[0].id };
}

export interface SessionRow {
  id: string; status: string; consent_given: boolean; consent_at: Date | null; consent_source: string | null;
  consent_text_version: string | null; consent_withdrawn_at: Date | null; ground_safety_ack_at: Date | null;
  started_at: Date | null; submitted_at: Date | null; report_label: string | null; created_at: Date;
  capture_conditions: Record<string, any>; created_by_ref: string | null;
}

export async function loadSession(q: Pick<Pool | PoolClient, 'query'>, id: string, actor: Actor, forUpdate = false): Promise<SessionRow> {
  if (!isUuid(id)) throw new CaptureError(404, 'session_not_found');
  const r = await q.query(`SELECT * FROM capture.capture_sessions WHERE id = $1${forUpdate ? ' FOR UPDATE' : ''}`, [id]);
  const row: SessionRow | undefined = r.rows[0];
  if (!row || (!actor.admin && row.created_by_ref !== actorRef(actor))) throw new CaptureError(404, 'session_not_found');
  return row;
}

/** Photos may only be stored in a consenting, non-withdrawn, not-yet-submitted session. */
function assertCanAddPhotos(s: SessionRow): void {
  if (s.status === 'withdrawn' || s.consent_withdrawn_at) throw new CaptureError(409, 'session_withdrawn');
  if (s.status === 'draft' || !s.consent_given || !s.ground_safety_ack_at) throw new CaptureError(409, 'consent_required');
  if (s.status !== 'capturing') throw new CaptureError(409, 'session_closed');
}

export async function assertSessionAcceptsPhotos(d: Deps, actor: Actor, id: string): Promise<void> {
  assertCanAddPhotos(await loadSession(d.pool, id, actor));
}

// ---------------------------------------------------------------- photos

interface PhotoRow {
  id: string; shot_kind: ListedPhoto['kind']; shot_no: number | null; attempt: number; is_current: boolean; storage_key: string;
  byte_size: string; width_px: number | null; height_px: number | null; lens_used: string; orientation_landscape: boolean | null;
  uploaded_at: Date; overall_status: 'pass' | 'warn' | 'fail' | null; fail_reasons: string[] | null; thresholds_version: string | null;
  processing_ms: number | null; has_qc: boolean; qc_id: string | null;
  override_at: Date | null; override_by: string | null; override_reasons: string[] | null;
}

async function loadPhotos(q: Pick<Pool | PoolClient, 'query'>, sessionId: string): Promise<PhotoRow[]> {
  const r = await q.query(
    `SELECT p.id, p.shot_kind, p.shot_no, p.attempt, p.is_current, p.storage_key, p.byte_size::text, p.width_px, p.height_px,
            p.lens_used, p.orientation_landscape, p.uploaded_at,
            c.overall_status, c.fail_reasons, c.thresholds_version, c.processing_ms, (c.id IS NOT NULL) AS has_qc, c.id AS qc_id,
            o.overridden_at AS override_at, o.overridden_by_ref AS override_by, o.failed_reasons AS override_reasons
       FROM capture.photos p
       LEFT JOIN LATERAL (SELECT * FROM capture.photo_quality_checks q WHERE q.photo_id = p.id
                           ORDER BY q.checked_at DESC, q.id LIMIT 1) c ON true
       LEFT JOIN capture.photo_qc_overrides o ON o.photo_id = p.id AND o.quality_check_id IS NOT DISTINCT FROM c.id
      WHERE p.session_id = $1
      ORDER BY p.shot_no NULLS LAST, p.attempt, p.uploaded_at, p.id`, [sessionId]);
  return r.rows;
}

export interface PhotoView {
  id: string; kind: string; shotNo: number | null; attempt: number; isCurrent: boolean; byteSize: number;
  width: number | null; height: number | null; landscape: boolean | null; lensUsed: string; forShot: number | null;
  qc: { overall: 'pass' | 'warn' | 'fail'; reasons: string[]; thresholdsVersion: string; processingMs: number | null } | null;
  uploadedAt: string;
  /** Set when the person on site chose "Use this photo anyway" for the latest check. The failure itself is never hidden. */
  override: { at: string; failedReasons: string[] } | null;
}

function toView(p: PhotoRow, forShot: Record<string, number>): PhotoView {
  return {
    id: p.id, kind: p.shot_kind, shotNo: p.shot_no, attempt: p.attempt, isCurrent: p.is_current, byteSize: Number(p.byte_size),
    width: p.width_px, height: p.height_px, landscape: p.orientation_landscape, lensUsed: p.lens_used, forShot: forShot[p.id] ?? null,
    qc: p.has_qc ? { overall: p.overall_status!, reasons: p.fail_reasons ?? [], thresholdsVersion: p.thresholds_version!, processingMs: p.processing_ms } : null,
    uploadedAt: p.uploaded_at.toISOString(),
    override: p.override_at ? { at: p.override_at.toISOString(), failedReasons: p.override_reasons ?? [] } : null,
  };
}

function conditions(s: SessionRow) {
  const c = s.capture_conditions ?? {};
  return {
    forShot: (c.extras_for_shot && typeof c.extras_for_shot === 'object' ? c.extras_for_shot : {}) as Record<string, number>,
    refs: (Array.isArray(c.pending_references) ? c.pending_references : []) as PendingReference[],
  };
}

export async function getSessionView(d: Deps, actor: Actor, id: string) {
  const s = await loadSession(d.pool, id, actor);
  const rows = await loadPhotos(d.pool, id);
  const { forShot, refs } = conditions(s);
  const views = rows.map(p => toView(p, forShot));
  const current = views.filter(v => v.isCurrent);
  const standard = SHOTS.map(sh => ({ ...sh, photo: current.find(v => v.kind === 'standard' && v.shotNo === sh.shotNo) ?? null }));
  const extras = current.filter(v => v.kind === 'extra_ground');
  const recapture = buildRecaptureList(current.map(v => ({
    id: v.id, kind: v.kind as ListedPhoto['kind'], shotNo: v.shotNo, isCurrent: true, landscape: v.landscape,
    qc: v.qc ? { overall: v.qc.overall, reasons: v.qc.reasons } : null, uploadedAt: v.uploadedAt, userOverridden: !!v.override,
  })));
  const standardCurrent = standard.filter(x => x.photo).length;
  return {
    id: s.id,
    status: s.status,
    consent: { given: s.consent_given, at: s.consent_at, source: s.consent_source, textVersion: s.consent_text_version, withdrawnAt: s.consent_withdrawn_at },
    groundAckAt: s.ground_safety_ack_at,
    startedAt: s.started_at, submittedAt: s.submitted_at,
    reportLabel: s.report_label, // never set by this flow: "verified" is not a button here
    shots: standard,
    extras,
    references: refs,
    recapture,
    standardCurrent,
    canFinish: s.status === 'capturing' && standardCurrent === 8,
  };
}

// --- sequence logic: which photo does each one overlap against?

interface SeqPhoto { id: string; kind: string; shotNo: number | null; forShot: number | null; storageKey: string; unreadable: boolean; uploadedAt: string }

/** Order of the walk: for N = 1..8, any in-between extras declared for N, then standard shot N. Other extras are outside the sequence. */
function sequence(photos: SeqPhoto[]): SeqPhoto[] {
  const out: SeqPhoto[] = [];
  for (const sh of SHOTS) {
    out.push(...photos.filter(p => p.kind === 'extra_ground' && p.forShot === sh.shotNo).sort((a, b) => a.uploadedAt.localeCompare(b.uploadedAt)));
    const std = photos.find(p => p.kind === 'standard' && p.shotNo === sh.shotNo);
    if (std) out.push(std);
  }
  return out;
}

/** Previous readable photo in the walk (skips unreadable files, as photo-qc does). */
function previousOf(seq: SeqPhoto[], id: string): SeqPhoto | null {
  const i = seq.findIndex(p => p.id === id);
  for (let k = i - 1; k >= 0; k--) if (!seq[k].unreadable) return seq[k];
  return null;
}

function seqPhotos(rows: PhotoRow[], forShot: Record<string, number>): SeqPhoto[] {
  return rows.filter(r => r.is_current && (r.shot_kind === 'standard' || r.shot_kind === 'extra_ground')).map(r => ({
    id: r.id, kind: r.shot_kind, shotNo: r.shot_no, forShot: forShot[r.id] ?? null, storageKey: r.storage_key,
    unreadable: (r.fail_reasons ?? []).includes('unreadable_image'), uploadedAt: r.uploaded_at.toISOString(),
  }));
}

async function withFiles<T>(d: Deps, keys: string[], fn: (paths: Map<string, string>) => Promise<T>): Promise<T> {
  const uniq = [...new Set(keys)];
  const paths = new Map<string, string>();
  const go = async (i: number): Promise<T> => {
    if (i === uniq.length) return fn(paths);
    return d.storage.withLocalFile(uniq[i], async p => { paths.set(uniq[i], p); return go(i + 1); });
  };
  return go(0);
}

function lensUsed(exif: QcOut['exif'], zoomOk: boolean): string {
  if (!exif) return 'unknown';
  if (exif.digital_zoom_ratio && exif.digital_zoom_ratio > 1.01) return 'digital_zoom';
  const f = exif.focal_length_35mm;
  if (!f) return 'unknown';
  if (f < 22) return 'ultra_wide';
  if (f > 30) return 'telephoto';
  return zoomOk ? 'main_1x' : 'unknown';
}

const num = (v: unknown, min: number, max: number): number | null => (typeof v === 'number' && Number.isFinite(v) && v > min && v <= max ? v : null);

function exifTimestamp(v: string | null): string | null {
  const m = v && /^(\d{4}):(\d{2}):(\d{2}) (\d{2}):(\d{2}):(\d{2})$/.exec(v);
  return m ? `${m[1]}-${m[2]}-${m[3]} ${m[4]}:${m[5]}:${m[6]}` : null;
}

async function insertExif(c: PoolClient, photoId: string, q: QcOut): Promise<void> {
  const e = q.exif;
  if (!e) return;
  const present = e.present;
  const raw = present ? Object.fromEntries(Object.entries(e).filter(([, v]) => v !== null && v !== undefined)) : {};
  await c.query(
    `INSERT INTO capture.photo_exif (photo_id, exif_present, make, model, lens_model, focal_length_mm, focal_length_35mm, digital_zoom_ratio,
        f_number, exposure_time_s, iso, orientation, image_width_px, image_height_px, datetime_original, raw, extractor)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16::jsonb,'photo-qc')
     ON CONFLICT (photo_id) DO NOTHING`,
    [photoId, present, present ? e.make : null, present ? e.model : null, present ? e.lens_model : null,
     present ? num(e.focal_length_mm, 0, 99999) : null, present ? num(e.focal_length_35mm, 0, 99999) : null,
     present ? num(e.digital_zoom_ratio, 0, 999) : null, present ? num(e.f_number, 0, 999) : null,
     present ? num(e.exposure_time_s, 0, 9999) : null, present && e.iso && e.iso > 0 && e.iso < 2_000_000_000 ? e.iso : null,
     present && e.orientation && e.orientation >= 1 && e.orientation <= 8 ? e.orientation : null,
     present && e.pixel_x && e.pixel_x <= 30000 ? e.pixel_x : null, present && e.pixel_y && e.pixel_y <= 30000 ? e.pixel_y : null,
     present ? exifTimestamp(e.datetime_original) : null, JSON.stringify(raw)]);
}

const QC_COLUMNS = ['thresholds_version', 'blur_laplacian_var', 'blur_pass', 'clipped_highlight_pct', 'exposure_pass', 'long_edge_px', 'resolution_pass',
  'focal_length_ok', 'exif_pass', 'overlap_prev_matches', 'overlap_pass', 'overall_status', 'fail_reasons', 'processing_ms'] as const;

async function insertQuality(c: PoolClient, photoId: string, q: QcOut): Promise<void> {
  const row = q.db_row as Record<string, unknown>;
  const cols = QC_COLUMNS.filter(k => row[k] !== undefined);
  await c.query(
    `INSERT INTO capture.photo_quality_checks (photo_id, checked_at, ${cols.join(', ')})
     VALUES ($1, clock_timestamp(), ${cols.map((_, i) => `$${i + 2}`).join(', ')})`,
    [photoId, ...cols.map(k => row[k])]);
}

function detectType(buf: Buffer): 'jpeg' | 'heic' | 'other' {
  if (buf.length > 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'jpeg';
  if (buf.length > 12 && buf.toString('latin1', 4, 8) === 'ftyp' && /^(heic|heix|hevc|hevx|heim|heis|hevm|hevs|mif1|msf1)$/.test(buf.toString('latin1', 8, 12))) return 'heic';
  return 'other';
}

export interface UploadInput {
  kind: 'standard' | 'extra';
  shotNo: number | null;
  replaces: string | null;
  forShot: number | null;
  sha256Header: string | null;
}

export async function uploadPhoto(d: Deps, actor: Actor, sessionId: string, input: UploadInput, body: Buffer) {
  if (!Buffer.isBuffer(body) || body.length === 0) throw new CaptureError(400, 'empty_body');
  if (body.length > MAX_ORIGINAL_BYTES) throw new CaptureError(413, 'file_too_large');
  if (input.kind === 'standard' && !(Number.isInteger(input.shotNo) && input.shotNo! >= 1 && input.shotNo! <= 8)) throw new CaptureError(400, 'shot_invalid');
  if (input.forShot != null && !(Number.isInteger(input.forShot) && input.forShot >= 2 && input.forShot <= 8)) throw new CaptureError(400, 'shot_invalid');
  if (input.replaces != null && !isUuid(input.replaces)) throw new CaptureError(400, 'shot_invalid');
  const type = detectType(body);
  if (type === 'heic') throw new CaptureError(415, 'heic_not_supported'); // spec 12.10: never kept as the current standard shot
  if (type !== 'jpeg') throw new CaptureError(415, 'unsupported_type');
  const sha = crypto.createHash('sha256').update(body).digest('hex'); // verified server-side against the client's hash
  if (input.sha256Header && input.sha256Header.toLowerCase() !== sha) throw new CaptureError(422, 'checksum_mismatch');

  return withSessionLock(sessionId, async () => {
    const session = await loadSession(d.pool, sessionId, actor);
    assertCanAddPhotos(session); // consent gate: nothing is written to disk or the database before this passes
    const dup = await d.pool.query(`SELECT 1 FROM capture.photos WHERE session_id = $1 AND sha256 = $2`, [sessionId, sha]);
    if (dup.rowCount) throw new CaptureError(409, 'duplicate_file');

    const existing = await loadPhotos(d.pool, sessionId);
    const { forShot } = conditions(session);
    const photoId = crypto.randomUUID();
    const key = originalKey(d.cfg.storageEnv, session.created_at.getUTCFullYear(), sessionId, photoId);
    const replaced = input.replaces ? existing.find(p => p.id === input.replaces && p.shot_kind === 'extra_ground' && p.is_current) : null;
    if (input.replaces && !replaced) throw new CaptureError(404, 'photo_not_found');

    await d.storage.put(key, body);
    let committed = false;
    try {
      // hypothetical walk including the new photo
      const base = seqPhotos(existing, forShot).filter(p => p.id !== replaced?.id && !(input.kind === 'standard' && p.kind === 'standard' && p.shotNo === input.shotNo));
      const me: SeqPhoto = { id: photoId, kind: input.kind === 'standard' ? 'standard' : 'extra_ground', shotNo: input.kind === 'standard' ? input.shotNo : null,
        forShot: input.kind === 'extra' ? input.forShot : null, storageKey: key, unreadable: false, uploadedAt: new Date().toISOString() };
      const seq = sequence([...base, me]);
      const prev = previousOf(seq, photoId);
      const idx = seq.findIndex(p => p.id === photoId);
      const succ = idx >= 0 && idx + 1 < seq.length ? seq[idx + 1] : null;

      let results: QcOut[] | null = null;
      let qcReason: string | null = null;
      try {
        const runJobs = (jobs: { id: string; photo: SeqPhoto; prev: SeqPhoto | null }[]) =>
          withFiles(d, jobs.flatMap(j => [j.photo.storageKey, ...(j.prev ? [j.prev.storageKey] : [])]), paths =>
            d.qc(jobs.map<QcJob>(j => ({ id: j.id, photo: paths.get(j.photo.storageKey)!, prev: j.prev ? paths.get(j.prev.storageKey)! : null }))));
        results = await runJobs([{ id: photoId, photo: me, prev }, ...(succ ? [{ id: succ.id, photo: succ, prev: me }] : [])]);
        const mine = results.find(r => r.id === photoId);
        if (mine?.ok && mine.qc.fail_reasons.includes('unreadable_image') && succ) {
          // the new file cannot be read: the next shot is measured against the one before it, as photo-qc does
          const again = await runJobs([{ id: succ.id, photo: succ, prev }]);
          results = [mine, ...again];
        }
      } catch (err) {
        qcReason = err instanceof QcUnavailable ? err.reason : 'qc_failed';
      }
      const mine = results?.find(r => r.id === photoId && r.ok) ?? null;
      if (!mine && !qcReason) qcReason = 'qc_failed';

      const result = await inTransaction(d.pool, async c => {
        const s = await loadSession(c, sessionId, actor, true);
        assertCanAddPhotos(s);
        let attempt = 1;
        if (input.kind === 'standard') {
          const a = await c.query(`SELECT COALESCE(max(attempt), 0)::int AS m FROM capture.photos WHERE session_id = $1 AND shot_kind = 'standard' AND shot_no = $2`, [sessionId, input.shotNo]);
          attempt = a.rows[0].m + 1;
          if (attempt > 20) throw new CaptureError(409, 'too_many_attempts');
          await c.query(`UPDATE capture.photos SET is_current = false WHERE session_id = $1 AND shot_kind = 'standard' AND shot_no = $2 AND is_current`, [sessionId, input.shotNo]);
        } else if (replaced) {
          await c.query(`UPDATE capture.photos SET is_current = false WHERE id = $1`, [replaced.id]);
        }
        const w = mine?.width ?? null, h = mine?.height ?? null;
        const landscape = w && h ? w > h : null;
        await c.query(
          `INSERT INTO capture.photos (id, session_id, shot_kind, shot_no, shot_code, attempt, is_current, storage_bucket, storage_key, sha256, byte_size,
              content_type, width_px, height_px, lens_used, orientation_landscape, uploaded_at, created_by_ref)
           VALUES ($1,$2,$3,$4,$5,$6,true,$7,$8,$9,$10,'image/jpeg',$11,$12,$13,$14,now(),$15)`,
          [photoId, sessionId, input.kind === 'standard' ? 'standard' : 'extra_ground', input.kind === 'standard' ? input.shotNo : null,
           input.kind === 'standard' ? shotCode(input.shotNo!) : null, attempt, d.storage.bucket, key, sha, body.length,
           w && w <= 30000 ? w : null, h && h <= 30000 ? h : null, lensUsed(mine?.exif ?? null, true), landscape, actorRef(actor)]);
        if (mine) { await insertExif(c, photoId, mine); await insertQuality(c, photoId, mine); }
        for (const r of results ?? []) {
          if (r.id !== photoId && r.ok) await insertQuality(c, r.id, r); // the next shot, re-checked against this one
        }
        if (mine?.exif?.model) {
          await c.query(`UPDATE capture.capture_sessions SET capture_device_model = COALESCE(capture_device_model, left($2, 128)) WHERE id = $1`, [sessionId, mine.exif.model]);
        }
        if (input.kind === 'extra' && input.forShot) {
          await c.query(
            `UPDATE capture.capture_sessions SET capture_conditions = jsonb_set(
               capture_conditions, '{extras_for_shot}', COALESCE(capture_conditions->'extras_for_shot', '{}'::jsonb) || jsonb_build_object($2::text, $3::int)) WHERE id = $1`,
            [sessionId, photoId, input.forShot]);
        }
        return { attempt };
      });
      committed = true;
      return {
        photoId, attempt: result.attempt, qcRan: !!mine, qcError: mine ? null : qcReason,
        refreshed: (results ?? []).filter(r => r.ok).map(r => r.id),
        session: await getSessionView(d, actor, sessionId),
      };
    } catch (err) {
      if (!committed) await d.storage.delete(key).catch(() => undefined); // never leave an orphan original behind
      if (err instanceof CaptureError) throw err;
      const code = (err as { code?: string }).code;
      if (code === '23505') throw new CaptureError(409, 'duplicate_file');
      if (code === '23514') throw new CaptureError(409, 'consent_required');
      throw err;
    }
  });
}

/** "Try the check again" (spec 12.11): re-run photo-qc on a photo that is already saved. */
export async function rerunQc(d: Deps, actor: Actor, sessionId: string, photoId: string) {
  if (!isUuid(photoId)) throw new CaptureError(404, 'photo_not_found');
  return withSessionLock(sessionId, async () => {
    const s = await loadSession(d.pool, sessionId, actor);
    const rows = await loadPhotos(d.pool, sessionId);
    const { forShot } = conditions(s);
    const target = rows.find(r => r.id === photoId);
    if (!target) throw new CaptureError(404, 'photo_not_found');
    const seq = sequence(seqPhotos(rows, forShot));
    const prev = target.is_current ? previousOf(seq, photoId) : null;
    const me = { id: photoId, kind: target.shot_kind, shotNo: target.shot_no, forShot: forShot[photoId] ?? null, storageKey: target.storage_key, unreadable: false, uploadedAt: '' };
    let out: QcOut[];
    try {
      out = await withFiles(d, [target.storage_key, ...(prev ? [prev.storageKey] : [])], paths =>
        d.qc([{ id: photoId, photo: paths.get(target.storage_key)!, prev: prev ? paths.get(prev.storageKey)! : null }]));
    } catch (err) {
      throw new CaptureError(502, 'qc_unavailable', { reason: err instanceof QcUnavailable ? err.reason : 'qc_failed' });
    }
    const mine = out.find(r => r.id === me.id && r.ok);
    if (!mine) throw new CaptureError(502, 'qc_unavailable');
    await inTransaction(d.pool, async c => {
      const exists = await c.query(`SELECT 1 FROM capture.photo_exif WHERE photo_id = $1`, [photoId]);
      if (!exists.rowCount) await insertExif(c, photoId, mine);
      if (mine.width && mine.height) {
        await c.query(`UPDATE capture.photos SET width_px = $2, height_px = $3, orientation_landscape = $4, lens_used = $5 WHERE id = $1`,
          [photoId, mine.width <= 30000 ? mine.width : null, mine.height <= 30000 ? mine.height : null, mine.width > mine.height, lensUsed(mine.exif, true)]);
      }
      await insertQuality(c, photoId, mine);
    });
    return getSessionView(d, actor, sessionId);
  });
}

/** "Use this photo anyway": records who chose to keep a failed photo, when, and which checks had failed (migration 0006).
 *  Allowed only for a current photo whose latest check is a fail, or that is portrait. It does not alter the check and
 *  the photo stays on the recapture list. Whether an overridden photo may support a final report is an open question (Q10). */
export async function overridePhoto(d: Deps, actor: Actor, sessionId: string, photoId: string) {
  if (!isUuid(photoId)) throw new CaptureError(404, 'photo_not_found');
  return withSessionLock(sessionId, async () => {
    const s = await loadSession(d.pool, sessionId, actor);
    assertCanAddPhotos(s);
    const rows = await loadPhotos(d.pool, sessionId);
    const p = rows.find(r => r.id === photoId);
    if (!p || !p.is_current) throw new CaptureError(404, 'photo_not_found');
    const reasons: string[] = [];
    if (p.orientation_landscape === false) reasons.push('portrait_orientation');
    if (p.has_qc && p.overall_status === 'fail') reasons.push(...(p.fail_reasons ?? []));
    if (reasons.length === 0) throw new CaptureError(409, 'nothing_to_override');
    await d.pool.query(
      `INSERT INTO capture.photo_qc_overrides (photo_id, quality_check_id, failed_reasons, overridden_by_ref)
       VALUES ($1, $2, $3, $4) ON CONFLICT DO NOTHING`,
      [photoId, p.qc_id, reasons.slice(0, 20), actorRef(actor)]);
    return getSessionView(d, actor, sessionId);
  });
}

export async function readOriginal(d: Deps, actor: Actor, sessionId: string, photoId: string): Promise<Buffer> {
  await loadSession(d.pool, sessionId, actor);
  if (!isUuid(photoId)) throw new CaptureError(404, 'photo_not_found');
  const r = await d.pool.query(`SELECT storage_key, purged_at FROM capture.photos WHERE id = $1 AND session_id = $2`, [photoId, sessionId]);
  if (!r.rowCount || r.rows[0].purged_at) throw new CaptureError(404, 'photo_not_found');
  return d.storage.get(r.rows[0].storage_key);
}

// ---------------------------------------------------------------- references, recapture, finish

export async function saveReferences(d: Deps, actor: Actor, sessionId: string, input: unknown) {
  let refs: PendingReference[];
  try { refs = validateReferences((input as { items?: unknown })?.items); } catch (err) {
    throw new CaptureError(400, (err as Error).message || 'references_invalid');
  }
  const s = await loadSession(d.pool, sessionId, actor);
  if (s.status !== 'capturing') throw new CaptureError(409, s.status === 'withdrawn' ? 'session_withdrawn' : 'session_closed');
  const payload = JSON.stringify(refs);
  if (Buffer.byteLength(payload) > 3000) throw new CaptureError(400, 'references_invalid');
  await d.pool.query(
    `UPDATE capture.capture_sessions SET capture_conditions = jsonb_set(capture_conditions, '{pending_references}', $2::jsonb) WHERE id = $1`, [sessionId, payload]);
  return getSessionView(d, actor, sessionId);
}

/** Snapshot the consolidated list into capture.recapture_requests (one open request per session). */
export async function snapshotRecapture(d: Deps, actor: Actor, sessionId: string) {
  const view = await getSessionView(d, actor, sessionId);
  const items: RecaptureItem[] = view.recapture.slice(0, 40);
  await inTransaction(d.pool, async c => {
    const open = await c.query(`SELECT id FROM capture.recapture_requests WHERE session_id = $1 AND resolved_at IS NULL ORDER BY requested_at DESC LIMIT 1`, [sessionId]);
    if (items.length === 0) {
      if (open.rowCount) await c.query(`UPDATE capture.recapture_requests SET resolved_at = clock_timestamp() WHERE id = $1`, [open.rows[0].id]);
      return;
    }
    const json = JSON.stringify(items.map(i => ({ photo_id: i.photoId, shot_no: i.shotNo, label: i.label, severity: i.severity, reasons: i.reasons })));
    if (open.rowCount) await c.query(`UPDATE capture.recapture_requests SET items = $2::jsonb WHERE id = $1`, [open.rows[0].id, json]);
    else await c.query(`INSERT INTO capture.recapture_requests (session_id, items) VALUES ($1, $2::jsonb)`, [sessionId, json]);
  });
  return view;
}

export interface FinishInput { confirmProvisional?: unknown }

export async function finishSession(d: Deps, actor: Actor, sessionId: string, input: FinishInput) {
  return withSessionLock(sessionId, async () => {
    const view = await getSessionView(d, actor, sessionId);
    if (view.status === 'submitted') throw new CaptureError(409, 'already_submitted');
    if (view.status === 'withdrawn') throw new CaptureError(409, 'session_withdrawn');
    if (view.status !== 'capturing') throw new CaptureError(409, 'session_closed');
    if (view.standardCurrent < 8) throw new CaptureError(409, 'need_8_photos', { have: view.standardCurrent });
    const refs = view.references;
    const needs: string[] = [];
    if (view.recapture.some(i => i.severity === 'fail')) needs.push('remaining_fails');
    if (view.recapture.some(i => i.reasons.includes('qc_not_run'))) needs.push('unchecked_photos');
    if (!refs.some(r => r.role === 'primary_scale')) needs.push('missing_primary');
    else if (!refs.some(r => r.role === 'secondary_scale')) needs.push('missing_secondary');
    if (needs.length && input.confirmProvisional !== true) throw new CaptureError(409, 'confirm_required', { reasons: needs });
    await snapshotRecapture(d, actor, sessionId);
    // report_label stays NULL on purpose: "verified" is decided later (MN-10), never by this button.
    await d.pool.query(`UPDATE capture.capture_sessions SET status = 'submitted', submitted_at = now() WHERE id = $1 AND status = 'capturing'`, [sessionId]);
    return { ...(await getSessionView(d, actor, sessionId)), provisionalReasons: needs, missingPitch: !refs.some(r => r.role === 'pitch_inclinometer') };
  });
}

export { shotLabel };
