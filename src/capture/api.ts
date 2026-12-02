/** Thin fetch wrappers for /api/capture. Errors keep the server's short code so the screens can show the spec's copy. */

export class ApiError extends Error {
  constructor(public readonly status: number, public readonly code: string, public readonly body: any) { super(code); }
}
/** The request never reached the server (offline, dropped). The file is still on the phone. */
export class NetworkError extends Error {}

export interface ShotView {
  shotNo: number; code: string; label: string;
  photo: PhotoView | null;
}
export interface QcView { overall: 'pass' | 'warn' | 'fail'; reasons: string[]; thresholdsVersion: string; processingMs: number | null }
export interface PhotoView {
  id: string; kind: string; shotNo: number | null; attempt: number; isCurrent: boolean; byteSize: number;
  width: number | null; height: number | null; landscape: boolean | null; forShot: number | null; qc: QcView | null;
  /** The person on site chose "Use this photo anyway" for the latest check. */
  override: { at: string; failedReasons: string[] } | null;
}
export interface RecaptureItem { photoId: string; shotNo: number | null; label: string; severity: 'fail' | 'warn'; reasons: string[]; offerInBetween: boolean; userOverridden: boolean }
export interface PendingReference { role: string; shotNo: number | null; edgeTag: string | null; note: string | null; method: string; value: number; unit: string }
export interface SessionView {
  id: string; status: string; consent: { given: boolean }; groundAckAt: string | null; reportLabel: string | null;
  shots: ShotView[]; extras: PhotoView[]; references: PendingReference[]; recapture: RecaptureItem[];
  standardCurrent: number; canFinish: boolean;
}
export interface CaptureConfig { enabled: boolean; consentTextVersion: string; consentDraft: boolean; maxBytes: number; withdrawalEnabled: boolean }

async function call<T>(method: string, path: string, init: { json?: unknown; body?: BodyInit; headers?: Record<string, string> } = {}): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`/api/capture${path}`, {
      method, credentials: 'include',
      headers: { ...(init.json !== undefined ? { 'Content-Type': 'application/json' } : {}), ...init.headers },
      body: init.json !== undefined ? JSON.stringify(init.json) : init.body,
    });
  } catch {
    throw new NetworkError('network');
  }
  let data: any = null;
  try { data = await res.json(); } catch { /* empty body */ }
  if (!res.ok) throw new ApiError(res.status, (data && data.error) || 'error', data);
  return data as T;
}

export const getConfig = () => call<CaptureConfig>('GET', '/config');
export const getSession = (id: string) => call<SessionView>('GET', `/sessions/${id}`);
export const createSession = (b: { address: string; consentGiven: true; groundAck: true; consentSource: string; consentTextVersion: string }) =>
  call<{ id: string; session: SessionView }>('POST', '/sessions', { json: b });
export interface UploadResult { photoId: string; attempt: number; qcRan: boolean; qcError: string | null; refreshed: string[]; session: SessionView }
export const uploadOriginal = (sessionId: string, file: Blob, q: { shot?: number; kind?: 'extra'; forShot?: number; replaces?: string }, sha256: string | null) => {
  const p = new URLSearchParams();
  if (q.shot) p.set('shot', String(q.shot));
  if (q.kind) p.set('kind', q.kind);
  if (q.forShot) p.set('forShot', String(q.forShot));
  if (q.replaces) p.set('replaces', q.replaces);
  // the File itself is the body: the original bytes, no canvas, no re-encode
  return call<UploadResult>('PUT', `/sessions/${sessionId}/photos?${p}`, { body: file, headers: { 'Content-Type': 'image/jpeg', ...(sha256 ? { 'X-Capture-Sha256': sha256 } : {}) } });
};
export const rerunQc = (sessionId: string, photoId: string) => call<SessionView>('POST', `/sessions/${sessionId}/photos/${photoId}/qc`);
export const overridePhoto = (sessionId: string, photoId: string) => call<SessionView>('POST', `/sessions/${sessionId}/photos/${photoId}/override`);
export const saveReferences = (sessionId: string, items: unknown[]) => call<SessionView>('PUT', `/sessions/${sessionId}/references`, { json: { items } });
export const snapshotRecapture = (sessionId: string) => call<SessionView>('POST', `/sessions/${sessionId}/recapture`);
export const finish = (sessionId: string, confirmProvisional: boolean) =>
  call<SessionView & { provisionalReasons: string[]; missingPitch: boolean }>('POST', `/sessions/${sessionId}/finish`, { json: { confirmProvisional } });
export const photoUrl = (sessionId: string, photoId: string) => `/api/capture/sessions/${sessionId}/photos/${photoId}/file`;
