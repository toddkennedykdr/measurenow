import fs from 'fs';
import path from 'path';
import crypto from 'crypto';

/**
 * Where original photo bytes live. The capture code only talks to this interface, so a bucket adapter
 * can replace the local one later. NO bucket and no cloud resource is used in MN-04.
 */
export interface CaptureStorage {
  readonly bucket: string;
  put(key: string, data: Buffer): Promise<void>;
  get(key: string): Promise<Buffer>;
  delete(key: string): Promise<void>;
  exists(key: string): Promise<boolean>;
  /** Run `fn` with a readable local path for the object (a bucket adapter would download it to a temp file). */
  withLocalFile<T>(key: string, fn: (localPath: string) => Promise<T>): Promise<T>;
}

/** Same shape the schema enforces (photos_key_layout). */
export const KEY_PATTERN = /^captures\/(dev|test|prod)\/[0-9]{4}\/[0-9a-f-]{36}\/orig\/[0-9a-f-]{36}\.(jpg|jpeg)$/;

export function originalKey(env: string, year: number, sessionId: string, photoId: string): string {
  return `captures/${env}/${String(year).padStart(4, '0')}/${sessionId}/orig/${photoId}.jpg`;
}

export class StorageRefused extends Error {
  constructor(public readonly reason: 'invalid_key' | 'symlink' | 'outside_root' | 'not_a_file') { super(`storage refused: ${reason}`); }
}

const NOFOLLOW = fs.constants.O_NOFOLLOW ?? 0; // 0 only where the platform has no such flag (the lstat walk below still applies)

/**
 * Local filesystem adapter. It never follows a symlink under its root: every directory below the root and the file itself are
 * lstat'ed (a link, or anything that is not a plain directory/file, is refused), the real path must stay inside the real root,
 * and files are opened with O_NOFOLLOW. The root itself may be a symlink (an operator's choice, e.g. /tmp on macOS); only what
 * is found *under* it is distrusted. A swap between the check and the open is narrowed by O_NOFOLLOW on the final component,
 * not removed for the directories above it; this guards against planted links and mis-linked folders, not a hostile local root.
 */
export class LocalFsStorage implements CaptureStorage {
  readonly bucket: string;
  private readonly root: string;

  constructor(root: string, bucket = 'local-fs') {
    this.root = path.resolve(root);
    this.bucket = bucket;
  }

  private resolve(key: string): string {
    if (!KEY_PATTERN.test(key)) throw new StorageRefused('invalid_key');
    const full = path.resolve(this.root, key);
    if (!full.startsWith(this.root + path.sep)) throw new StorageRefused('invalid_key');
    return full;
  }

  /** Walk root -> parent directory of `full`. With `create`, missing directories are made one level at a time (never through a link). */
  private async checkedParent(full: string, create: boolean): Promise<void> {
    if (create) await fs.promises.mkdir(this.root, { recursive: true, mode: 0o700 });
    const rootReal = await fs.promises.realpath(this.root);
    const rel = path.relative(this.root, path.dirname(full));
    let cur = this.root;
    for (const part of rel.split(path.sep).filter(Boolean)) {
      cur = path.join(cur, part);
      let st: fs.Stats;
      try {
        st = await fs.promises.lstat(cur);
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code !== 'ENOENT' || !create) throw err;
        await fs.promises.mkdir(cur, { mode: 0o700 }).catch(e => { if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e; });
        st = await fs.promises.lstat(cur);
      }
      if (st.isSymbolicLink()) throw new StorageRefused('symlink');
      if (!st.isDirectory()) throw new StorageRefused('not_a_file');
    }
    const parentReal = await fs.promises.realpath(path.dirname(full));
    if (parentReal !== rootReal && !parentReal.startsWith(rootReal + path.sep)) throw new StorageRefused('outside_root');
  }

  /** lstat the final component. Returns false if it does not exist. A link or non-regular file is refused. */
  private async checkedFile(full: string): Promise<boolean> {
    let st: fs.Stats;
    try { st = await fs.promises.lstat(full); } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return false;
      throw err;
    }
    if (st.isSymbolicLink()) throw new StorageRefused('symlink');
    if (!st.isFile()) throw new StorageRefused('not_a_file');
    return true;
  }

  async put(key: string, data: Buffer): Promise<void> {
    const full = this.resolve(key);
    await this.checkedParent(full, true);
    await this.checkedFile(full); // a planted link at the final name is refused, not replaced
    const tmp = `${full}.${crypto.randomBytes(6).toString('hex')}.part`;
    const fh = await fs.promises.open(tmp, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | NOFOLLOW, 0o600);
    try { await fh.writeFile(data); } finally { await fh.close(); }
    try {
      await fs.promises.rename(tmp, full); // atomic: a reader never sees half a file
    } catch (err) {
      await fs.promises.rm(tmp, { force: true });
      throw err;
    }
  }

  async get(key: string): Promise<Buffer> {
    const full = this.resolve(key);
    await this.checkedParent(full, false);
    if (!(await this.checkedFile(full))) throw Object.assign(new Error('ENOENT: no such object'), { code: 'ENOENT' });
    const fh = await fs.promises.open(full, fs.constants.O_RDONLY | NOFOLLOW);
    try { return await fh.readFile(); } finally { await fh.close(); }
  }

  async delete(key: string): Promise<void> {
    const full = this.resolve(key);
    try { await this.checkedParent(full, false); } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return; // nothing there to delete
      throw err;
    }
    if (await this.checkedFile(full)) await fs.promises.rm(full, { force: true });
  }

  async exists(key: string): Promise<boolean> {
    const full = this.resolve(key);
    try { await this.checkedParent(full, false); return await this.checkedFile(full); } catch (err) {
      if (err instanceof StorageRefused) throw err;
      return false;
    }
  }

  async withLocalFile<T>(key: string, fn: (localPath: string) => Promise<T>): Promise<T> {
    const full = this.resolve(key);
    await this.checkedParent(full, false);
    if (!(await this.checkedFile(full))) throw Object.assign(new Error('ENOENT: no such object'), { code: 'ENOENT' });
    return fn(full);
  }
}
