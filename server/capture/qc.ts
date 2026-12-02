import { spawn } from 'child_process';
import path from 'path';
import { REPO_ROOT } from './config';

/** How Node calls photo-qc: a short-lived Python child process (the photo-qc venv interpreter), one JSON request on stdin,
 *  one JSON response on stdout, with a hard timeout. See photo-qc/README.md and server/capture/README.md. */

export interface QcJob { id: string; photo: string; prev: string | null }

export interface ExifOut {
  readable: boolean; present: boolean; make: string | null; model: string | null; lens_model: string | null;
  orientation: number | null; focal_length_mm: number | null; focal_length_35mm: number | null;
  digital_zoom_ratio: number | null; pixel_x: number | null; pixel_y: number | null;
  datetime_original: string | null; has_gps: boolean; f_number: number | null; exposure_time_s: number | null; iso: number | null;
}

export interface QcOut {
  id: string;
  ok: boolean;
  error?: string;
  width: number | null;
  height: number | null;
  exif: ExifOut | null;
  qc: { thresholds_version: string; overall_status: 'pass' | 'warn' | 'fail'; fail_reasons: string[]; processing_ms: number; error: string | null } & Record<string, unknown>;
  db_row: Record<string, unknown>;
}

export type QcRunner = (jobs: QcJob[]) => Promise<QcOut[]>;

export class QcUnavailable extends Error {
  constructor(public readonly reason: string) { super(reason); }
}

export const WORKER_PATH = path.join(REPO_ROOT, 'server', 'capture', 'qc_worker.py');
export const PHOTO_QC_DIR = path.join(REPO_ROOT, 'photo-qc');
const MAX_STDOUT = 4 * 1024 * 1024;

/** Only what Python needs: no DATABASE_URL, no keys, no PG* variables. */
export function childEnv(): NodeJS.ProcessEnv {
  const keep = ['PATH', 'HOME', 'LANG', 'LC_ALL', 'TMPDIR', 'SYSTEMROOT'];
  const env: NodeJS.ProcessEnv = { PYTHONDONTWRITEBYTECODE: '1', PYTHONIOENCODING: 'utf-8', OMP_NUM_THREADS: '2' };
  for (const k of keep) if (process.env[k]) env[k] = process.env[k];
  return env;
}

export function pythonQcRunner(python: string, timeoutMs: number): QcRunner {
  return (jobs) => new Promise<QcOut[]>((resolve, reject) => {
    let child;
    try {
      child = spawn(python, [WORKER_PATH], { env: childEnv(), stdio: ['pipe', 'pipe', 'pipe'] });
    } catch {
      reject(new QcUnavailable('spawn_failed'));
      return;
    }
    let out = '';
    let overflow = false;
    let settled = false;
    const done = (fn: () => void) => { if (!settled) { settled = true; clearTimeout(timer); fn(); } };
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      done(() => reject(new QcUnavailable('timeout')));
    }, timeoutMs);
    child.stdout.on('data', (d: Buffer) => {
      out += d.toString('utf8');
      if (out.length > MAX_STDOUT) { overflow = true; child.kill('SIGKILL'); }
    });
    child.stderr.on('data', () => { /* never logged: could contain file paths */ });
    child.on('error', () => done(() => reject(new QcUnavailable('spawn_failed'))));
    child.on('close', (code) => done(() => {
      if (overflow) return reject(new QcUnavailable('output_too_large'));
      if (code !== 0) return reject(new QcUnavailable('worker_failed'));
      try {
        const res = JSON.parse(out);
        if (!res.ok) return reject(new QcUnavailable(String(res.error || 'worker_failed').slice(0, 60)));
        resolve(res.results as QcOut[]);
      } catch {
        reject(new QcUnavailable('bad_worker_output'));
      }
    }));
    child.stdin.on('error', () => { /* child exited early; the close handler reports it */ });
    child.stdin.end(JSON.stringify({ photo_qc_dir: PHOTO_QC_DIR, jobs }));
  });
}
