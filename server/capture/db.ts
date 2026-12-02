import { Pool, PoolClient } from 'pg';
import { CaptureConfigError } from './config';

/**
 * The capture database. Its own pool, from CAPTURE_DATABASE_URL only (never DATABASE_URL), and LOCAL ONLY:
 * the host must be a unix-socket directory, localhost, 127.0.0.1 or ::1. This mirrors capture-schema/migrate.py.
 * Pointing the capture feature at a hosted database is a separate, approved change that edits this guard.
 */
export function assertLocalDatabaseUrl(url: string): void {
  // Parsed by hand: `postgresql://user@/db?host=/socket/dir` (empty host) is valid for libpq but not for the WHATWG URL parser.
  const m = /^[a-z][a-z0-9+.-]*:\/\/(?:[^@/?#]*@)?(\[[^\]]+\]|[^/?#:]*)(?::\d*)?(?:\/[^?#]*)?(?:\?([^#]*))?$/i.exec(url);
  if (!m) throw new CaptureConfigError('capture_database_url_invalid');
  let host = m[1].replace(/^\[|\]$/g, '');
  if (!host) host = new URLSearchParams(m[2] ?? '').get('host') ?? '';
  const local = host.startsWith('/') || host === 'localhost' || host === '127.0.0.1' || host === '::1';
  if (!local) throw new CaptureConfigError('capture_database_not_local');
}

let pool: Pool | null = null;
let poolUrl = '';

export function capturePool(url: string): Pool {
  assertLocalDatabaseUrl(url);
  if (pool && poolUrl === url) return pool;
  pool = new Pool({ connectionString: url, max: 4 });
  poolUrl = url;
  pool.on('error', () => { console.error(JSON.stringify({ type: 'capture-pool-error' })); });
  return pool;
}

export async function closeCapturePool(): Promise<void> {
  if (pool) { const p = pool; pool = null; poolUrl = ''; await p.end(); }
}

export async function inTransaction<T>(p: Pool, fn: (c: PoolClient) => Promise<T>): Promise<T> {
  const c = await p.connect();
  try {
    await c.query('BEGIN');
    const out = await fn(c);
    await c.query('COMMIT');
    return out;
  } catch (err) {
    try { await c.query('ROLLBACK'); } catch { /* connection already gone */ }
    throw err;
  } finally {
    c.release();
  }
}

/** The schema must be migrated (through 0007) by the guarded runner. The app never runs migrations. */
export async function schemaIsReady(p: Pool): Promise<boolean> {
  try {
    const r = await p.query(`SELECT max(version)::int AS v FROM capture.capture_schema_migrations`);
    return (r.rows[0]?.v ?? 0) >= 7;
  } catch {
    return false;
  }
}
