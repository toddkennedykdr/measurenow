import { spawn } from 'child_process';
import path from 'path';
import { REPO_ROOT } from './config';
import { childEnv } from './qc';

/** How Node calls the MN-06 gable engine (gable-manual/ + geometry/): a short-lived Python child, one JSON request on
 *  stdin and one JSON response on stdout, with a hard timeout. Same pattern as the photo-qc bridge (qc.ts). */

export type GableRunner = (op: 'build' | 'edit' | 'report', payload: Record<string, unknown>) => Promise<any>;

export class GableInputError extends Error {
  constructor(public readonly code: string) { super(code); }
}
export class GableUnavailable extends Error {
  constructor(public readonly reason: string) { super(reason); }
}

export const GABLE_WORKER_PATH = path.join(REPO_ROOT, 'server', 'capture', 'gable_worker.py');
const MAX_STDOUT = 4 * 1024 * 1024;

export function pythonGableRunner(python: string, timeoutMs: number): GableRunner {
  return (op, payload) => new Promise((resolve, reject) => {
    let child;
    try {
      child = spawn(python, [GABLE_WORKER_PATH], { env: childEnv(), stdio: ['pipe', 'pipe', 'pipe'] });
    } catch {
      reject(new GableUnavailable('spawn_failed'));
      return;
    }
    let out = '';
    let overflow = false;
    let settled = false;
    const done = (fn: () => void) => { if (!settled) { settled = true; clearTimeout(timer); fn(); } };
    const timer = setTimeout(() => { child.kill('SIGKILL'); done(() => reject(new GableUnavailable('timeout'))); }, timeoutMs);
    child.stdout.on('data', (d: Buffer) => {
      out += d.toString('utf8');
      if (out.length > MAX_STDOUT) { overflow = true; child.kill('SIGKILL'); }
    });
    child.stderr.on('data', () => { /* never logged */ });
    child.on('error', () => done(() => reject(new GableUnavailable('spawn_failed'))));
    child.on('close', (code) => done(() => {
      if (overflow) return reject(new GableUnavailable('output_too_large'));
      if (code !== 0) return reject(new GableUnavailable('worker_failed'));
      try {
        const res = JSON.parse(out);
        if (!res.ok) {
          if (res.input_error) return reject(new GableInputError(String(res.error).replace(/[^a-z0-9_]/g, '').slice(0, 60) || 'gable_input_invalid'));
          return reject(new GableUnavailable(String(res.error || 'worker_failed').slice(0, 60)));
        }
        resolve(res.result);
      } catch {
        reject(new GableUnavailable('bad_worker_output'));
      }
    }));
    child.stdin.on('error', () => { /* child exited early; the close handler reports it */ });
    child.stdin.end(JSON.stringify({ repo_root: REPO_ROOT, op, ...payload }));
  });
}
