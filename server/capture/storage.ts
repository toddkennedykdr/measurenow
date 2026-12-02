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

export class LocalFsStorage implements CaptureStorage {
  readonly bucket: string;
  private readonly root: string;

  constructor(root: string, bucket = 'local-fs') {
    this.root = path.resolve(root);
    this.bucket = bucket;
  }

  private resolve(key: string): string {
    if (!KEY_PATTERN.test(key)) throw new Error('invalid storage key');
    const full = path.resolve(this.root, key);
    if (!full.startsWith(this.root + path.sep)) throw new Error('invalid storage key');
    return full;
  }

  async put(key: string, data: Buffer): Promise<void> {
    const full = this.resolve(key);
    await fs.promises.mkdir(path.dirname(full), { recursive: true });
    const tmp = `${full}.${crypto.randomBytes(6).toString('hex')}.part`;
    await fs.promises.writeFile(tmp, data, { flag: 'wx', mode: 0o600 });
    await fs.promises.rename(tmp, full); // atomic: a reader never sees half a file
  }

  async get(key: string): Promise<Buffer> {
    return fs.promises.readFile(this.resolve(key));
  }

  async delete(key: string): Promise<void> {
    await fs.promises.rm(this.resolve(key), { force: true });
  }

  async exists(key: string): Promise<boolean> {
    try { await fs.promises.access(this.resolve(key)); return true; } catch { return false; }
  }

  async withLocalFile<T>(key: string, fn: (localPath: string) => Promise<T>): Promise<T> {
    return fn(this.resolve(key));
  }
}
