import { ApiError, NetworkError, uploadOriginal, UploadResult } from './api';
import { sha256Hex } from './jpegInfo';

/** Serial upload queue. Originals stay on the phone (in memory, and in IndexedDB when the browser allows it) until the server has them. */

export interface Target { shot?: number; kind?: 'extra'; forShot?: number; replaces?: string }
export interface QueueItem {
  id: string;
  sessionId: string;
  file: Blob;
  target: Target;
  state: 'queued' | 'sending' | 'failed';
  attempts: number;
  previewUrl: string;
}

/** How much this phone holds before sending: 24 photos or 250 MiB, whichever comes first (MN-04 review, the queue cap). */
export const MAX_QUEUE_PHOTOS = 24;
export const MAX_QUEUE_BYTES = 250 * 1024 * 1024;
export type QueueFullReason = 'count' | 'bytes';
export class QueueFullError extends Error {
  constructor(public readonly reason: QueueFullReason) { super(`queue_full_${reason}`); }
}
/** Pure check used by add(): would one more photo of `newBytes` fit? Returns why not, or null. */
export function queueFullReason(heldSizes: number[], newBytes: number): QueueFullReason | null {
  if (heldSizes.length + 1 > MAX_QUEUE_PHOTOS) return 'count';
  if (heldSizes.reduce((a, b) => a + b, 0) + newBytes > MAX_QUEUE_BYTES) return 'bytes';
  return null;
}

export interface QueueEvents {
  onResult(item: QueueItem, result: UploadResult): void;
  /** A refusal that retrying will not fix (HEIC, duplicate, withdrawn...). The item is dropped from the queue. */
  onRefused(item: QueueItem, err: ApiError): void;
  onChange(items: QueueItem[], online: boolean): void;
}

const DB = 'mn04-capture-queue';
function openDb(): Promise<IDBDatabase | null> {
  return new Promise(resolve => {
    try {
      if (typeof indexedDB === 'undefined') return resolve(null);
      const r = indexedDB.open(DB, 1);
      r.onupgradeneeded = () => r.result.createObjectStore('items', { keyPath: 'id' });
      r.onsuccess = () => resolve(r.result);
      r.onerror = () => resolve(null);
    } catch { resolve(null); }
  });
}
async function idb<T>(mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T>): Promise<T | null> {
  const db = await openDb();
  if (!db) return null;
  return new Promise(resolve => {
    try {
      const tx = db.transaction('items', mode);
      const req = fn(tx.objectStore('items'));
      req.onsuccess = () => { resolve(req.result); db.close(); };
      req.onerror = () => { resolve(null); db.close(); };
    } catch { resolve(null); }
  });
}

let counter = 0;
export class UploadQueue {
  private items: QueueItem[] = [];
  private running = false;
  private timer: ReturnType<typeof setTimeout> | null = null;
  online = typeof navigator === 'undefined' ? true : navigator.onLine;
  private stopped = false;

  constructor(private sessionId: string, private ev: QueueEvents) {
    if (typeof window !== 'undefined') {
      window.addEventListener('online', this.goOnline);
      window.addEventListener('offline', this.goOffline);
    }
  }
  private goOnline = () => { this.online = true; this.emit(); this.kick(0); };
  private goOffline = () => { this.online = false; this.emit(); };
  dispose() {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
    if (typeof window !== 'undefined') { window.removeEventListener('online', this.goOnline); window.removeEventListener('offline', this.goOffline); }
    for (const i of this.items) URL.revokeObjectURL(i.previewUrl);
  }
  list(): QueueItem[] { return this.items.slice(); }
  pending(): number { return this.items.length; }
  private emit() { this.ev.onChange(this.list(), this.online); }

  /** Photos saved on this phone by an earlier visit to the same session. */
  async restore() {
    const all = (await idb<any[]>('readonly', s => s.getAll())) ?? [];
    for (const r of all.filter(x => x.sessionId === this.sessionId && !this.items.some(i => i.id === x.id))) {
      this.items.push({ id: r.id, sessionId: r.sessionId, file: r.file, target: r.target, state: 'queued', attempts: 0, previewUrl: URL.createObjectURL(r.file) });
    }
    this.emit();
    if (this.items.length) this.kick(0);
  }

  /** Throws QueueFullError when the phone already holds the limit (nothing is added, nothing is lost: the held photos keep sending). */
  add(file: Blob, target: Target): QueueItem {
    const full = queueFullReason(this.items.map(i => i.file.size), file.size);
    if (full) throw new QueueFullError(full);
    const item: QueueItem = { id: `${Date.now()}-${++counter}`, sessionId: this.sessionId, file, target, state: 'queued', attempts: 0, previewUrl: URL.createObjectURL(file) };
    this.items.push(item);
    void idb('readwrite', s => s.put({ id: item.id, sessionId: item.sessionId, file, target }));
    this.emit();
    this.kick(0);
    return item;
  }

  retry(id?: string) {
    for (const i of this.items) if (!id || i.id === id) if (i.state === 'failed') i.state = 'queued';
    this.emit();
    this.kick(0);
  }

  private kick(delay: number) {
    if (this.stopped) return;
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.timer = null;
      this.online = typeof navigator === 'undefined' ? true : navigator.onLine; // re-probe: a dropped request is retried
      void this.run();
    }, delay);
  }

  private async drop(item: QueueItem) {
    this.items = this.items.filter(i => i !== item);
    await idb('readwrite', s => s.delete(item.id));
  }

  private async run() {
    if (this.running || this.stopped) return;
    this.running = true;
    try {
      for (;;) {
        const item = this.items.find(i => i.state === 'queued');
        if (!item || !this.online) break;
        item.state = 'sending';
        item.attempts++;
        this.emit();
        try {
          const sha = await sha256Hex(await item.file.arrayBuffer());
          const result = await uploadOriginal(item.sessionId, item.file, item.target, sha);
          await this.drop(item);
          this.ev.onResult(item, result);
          // the preview stays valid for the review screens until the page is left; revoked in dispose()
        } catch (err) {
          if (err instanceof NetworkError) {
            item.state = 'queued';
            this.online = false; // treat a dropped request as offline until the browser says otherwise or the retry works
            this.emit();
            this.kick(Math.min(30_000, 2000 * 2 ** Math.min(item.attempts, 4)));
            break;
          }
          if (err instanceof ApiError && err.status >= 400 && err.status < 500) {
            await this.drop(item);
            this.ev.onRefused(item, err);
          } else {
            item.state = 'failed'; // server trouble: keep the file, ask the person to try again
            this.emit();
          }
        }
        this.emit();
      }
    } finally {
      this.running = false;
    }
  }
}
