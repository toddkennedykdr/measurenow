/** MN-06 editor: thin fetch wrappers for the gable routes. Errors keep the server's short code so the editor can show the spec copy. */

export class GableApiError extends Error {
  constructor(public readonly status: number, public readonly code: string, public readonly body: any) { super(code); }
}
/** The request never reached the server (offline, dropped). */
export class GableNetworkError extends Error {}

export type Xyz = [number, number, number];
export interface StatusItem { code: string; shot?: number; [k: string]: unknown }
export interface Provenance { source: string; graphVersion?: number; reason?: string | null; previous?: unknown; at?: string }
export interface SketchLine { edge: string; class: string; from: [number, number]; to: [number, number]; length_ft?: number; label?: string }
export interface Facet { id: string; area_sqft: number; plan_area_sqft?: number; pitch_x12: number | null; pitch_degrees?: number | null }
export interface EdgeRow { key: string; class: string; length_ft: number; label: string; reference?: { role: string; value_in: number } }
export interface AttachedRef { id: string; role: string; edgeKey: string; edgeClass: string; value: number; unit: string; method: string }
export interface PendingRef { role: string; shotNo: number | null; edgeTag: string | null; note: string | null; method: string; value: number; unit: string; reason?: string }
export interface GableReport {
  sessionId: string; status: 'complete' | 'provisional' | string; verified: boolean; graphVersion: number | null; input?: string;
  missing: (string | StatusItem)[]; blocking: (string | StatusItem)[]; warnings: (string | StatusItem)[];
  facets: Facet[]; lf: Record<string, number> | null; lf_total?: number | null; squares: number | null;
  total_area_sqft?: number | null; total_plan_area_sqft?: number | null; edges: EdgeRow[];
  vertices?: Record<string, { xyz: Xyz; provenance: Provenance }>; manuallyAdjusted?: boolean;
  sketch?: { lines: SketchLine[]; facets: { id: string; centroid: [number, number] }[] };
  references?: { attached: AttachedRef[]; pending: PendingRef[] };
  editCount?: number;
}
export interface SessionRefs { id: string; status: string; references: PendingRef[] }
export interface PlanLine { edgeClass: 'eave' | 'rake' | 'ridge'; side?: 'front' | 'back'; points: [number, number][] }

async function call<T>(method: string, path: string, json?: unknown): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`/api/capture${path}`, {
      method, credentials: 'include',
      headers: json !== undefined ? { 'Content-Type': 'application/json' } : {},
      body: json !== undefined ? JSON.stringify(json) : undefined,
    });
  } catch {
    throw new GableNetworkError('network');
  }
  let data: any = null;
  try { data = await res.json(); } catch { /* empty body */ }
  if (!res.ok) throw new GableApiError(res.status, (data && typeof data.error === 'string') ? data.error : '', data);
  return data as T;
}

const s = (id: string) => `/sessions/${encodeURIComponent(id)}`;
export const getGable = (id: string) => call<GableReport>('GET', `${s(id)}/gable`);
export const buildGable = (id: string, polylines: PlanLine[]) => call<GableReport>('POST', `${s(id)}/gable`, { input: 'plan', plan: { polylines } });
export const editVertices = (id: string, baseVersion: number, moves: Record<string, Xyz>, reason?: string) =>
  call<GableReport>('PATCH', `${s(id)}/gable/vertices`, { baseVersion, moves, ...(reason ? { reason } : {}) });
export const getExport = (id: string) => call<{ traceSet?: { inputKind: string; traces: { plan?: { polylines?: PlanLine[] } } } }>('GET', `${s(id)}/gable/export`);
export const exportUrl = (id: string) => `/api/capture${s(id)}/gable/export`;
export const getSessionRefs = (id: string) => call<SessionRefs>('GET', s(id));
export const putReferences = (id: string, items: unknown[]) => call<SessionRefs>('PUT', `${s(id)}/references`, { items });
