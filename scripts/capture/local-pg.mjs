// Throwaway LOCAL Postgres for the MN-04 capture tests and screenshots. Unix socket only (listen_addresses='').
// Never reads DATABASE_URL or any PG* variable. Needs Postgres server binaries: set CAPTURE_SCHEMA_PG_BIN to the
// directory that holds initdb, pg_ctl and postgres (same variable the capture-schema tests use).
// The capture schema is applied with the guarded runner capture-schema/migrate.py, never by the app.
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

function pgBin() {
  let system = [];
  try { system = fs.readdirSync('/usr/lib/postgresql', { withFileTypes: true }).filter(d => d.isDirectory()).map(d => path.join('/usr/lib/postgresql', d.name, 'bin')); } catch { /* no system Postgres */ }
  const candidates = [process.env.CAPTURE_SCHEMA_PG_BIN, ...system].filter(Boolean);
  for (const c of candidates) if (fs.existsSync(path.join(c, 'initdb')) && fs.existsSync(path.join(c, 'pg_ctl'))) return c;
  throw new Error('No Postgres server binaries found. Set CAPTURE_SCHEMA_PG_BIN to the directory holding initdb and pg_ctl.');
}

const cleanEnv = () => Object.fromEntries(Object.entries(process.env).filter(([k]) => k !== 'DATABASE_URL' && !k.startsWith('PG')));

export function startLocalPg({ databases = ['capture_dev'], migrate = databases } = {}) {
  const bin = pgBin();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mn04-pg-'));
  const sock = path.join(dir, 'sock');
  fs.mkdirSync(sock);
  let port;
  do { port = 55000 + Math.floor(Math.random() * 4999); } while (port === 55529);
  const env = cleanEnv();
  execFileSync(path.join(bin, 'initdb'), ['-D', path.join(dir, 'data'), '-U', 'postgres', '--auth=trust', '-E', 'UTF8', '--no-sync'], { env, stdio: 'pipe' });
  execFileSync(path.join(bin, 'pg_ctl'), ['-D', path.join(dir, 'data'), '-o', `-p ${port} -k ${sock} -c listen_addresses= -c fsync=off -c synchronous_commit=off -c full_page_writes=off`,
    '-l', path.join(dir, 'pg.log'), '-w', '-t', '60', 'start'], { env, stdio: 'pipe' });
  const psql = (db, sql) => execFileSync('psql', ['-h', sock, '-p', String(port), '-U', 'postgres', '-d', db, '-v', 'ON_ERROR_STOP=1', '-qAt', '-c', sql], { env, encoding: 'utf8' });
  for (const db of databases) {
    psql('postgres', `CREATE DATABASE "${db}"`);
    if (migrate.includes(db)) {
      execFileSync('python3', [path.join(root, 'capture-schema', 'migrate.py'), 'up', '--host', sock, '--port', String(port), '--dbname', db, '--user', 'postgres'], { env, stdio: 'pipe' });
    }
  }
  const url = (db) => `postgresql://postgres@/${db}?host=${encodeURIComponent(sock)}&port=${port}`;
  return {
    dir, sock, port, url, psql,
    stop() {
      try { execFileSync(path.join(bin, 'pg_ctl'), ['-D', path.join(dir, 'data'), '-m', 'immediate', '-w', 'stop'], { env, stdio: 'pipe' }); } catch { /* already stopped */ }
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}
