import { PoolClient } from 'pg';
import { inTransaction } from './db';
import { GableInputError, GableRunner, GableUnavailable, pythonGableRunner } from './gable-engine';
import { PendingReference } from './refs';
import { Actor, actorRef, CaptureError, Deps, isUuid, loadSession, SessionRow, withSessionLock } from './service';

/**
 * MN-06 part 1: manual-assisted gable. The inspector traces eave / rake / ridge on a plan or on square-on photos; the
 * verified eave length and pitch come from the session's reference measurements (MN-03 rows, attached here from the
 * MN-04 pending references). The engine builds the MN-02 roof graph and every number is recalculated from that graph
 * on every read. Missing or conflicting inputs leave the report PROVISIONAL with the reasons listed; nothing is
 * guessed or defaulted. "verified" is never set here (MN-10).
 */

const GABLE_STATUSES = new Set(['capturing', 'submitted', 'manual_review']);
const MAX_TRACE_JSON = 256 * 1024;

function runner(d: Deps): GableRunner {
  return d.gable ?? pythonGableRunner(d.cfg.python, d.cfg.qcTimeoutMs);
}

async function engine(d: Deps, op: 'build' | 'edit' | 'report', payload: Record<string, unknown>) {
  try {
    return await runner(d)(op, payload);
  } catch (err) {
    if (err instanceof GableInputError) throw new CaptureError(400, err.code);
    if (err instanceof GableUnavailable) throw new CaptureError(503, 'gable_engine_unavailable');
    throw err;
  }
}

function assertGableAllowed(s: SessionRow): void {
  if (s.status === 'withdrawn' || s.consent_withdrawn_at) throw new CaptureError(409, 'session_withdrawn');
  if (s.status === 'draft' || !s.consent_given) throw new CaptureError(409, 'consent_required');
  if (!GABLE_STATUSES.has(s.status)) throw new CaptureError(409, 'session_closed');
}

// ------------------------------------------------------------------ reference attachment (MN-04 pending -> MN-03 rows)

/** Canonical gable edges (see gable-manual/gablemanual/engine.py). "Right" is as seen from the street, facing the front. */
const TAG_EDGE: Record<string, { a: string; b: string; cls: 'eave' | 'rake' } | undefined> = {
  front_eave: { a: 'S0', b: 'S1', cls: 'eave' },
  right_rake: { a: 'R1', b: 'S1', cls: 'rake' },   // the front-side rake at the right gable end
};
/** Pitch is read on a gable end: shot 3 (right side) or shot 7 (left side); it is recorded against that end's front rake. */
const PITCH_EDGE: Record<number, { a: string; b: string; cls: 'rake' } | undefined> = {
  3: { a: 'R1', b: 'S1', cls: 'rake' },
  7: { a: 'R0', b: 'S0', cls: 'rake' },
};

interface LiveRef { id: string; role: string; edge_key: string; edge_class: string; value: number; unit: 'in' | 'x12'; method: string; photo_id: string; graph_version: number | null; measured_at: string; measured_by_ref: string; notes: string | null }
interface Attach { pending: PendingReference; edge: { a: string; b: string; cls: string }; photoId: string }
interface Unattached { pending: PendingReference; reason: string }

async function currentStandardPhotos(q: Pick<PoolClient, 'query'>, sessionId: string): Promise<Map<number, string>> {
  const r = await q.query(
    `SELECT id, shot_no FROM capture.photos WHERE session_id = $1 AND shot_kind = 'standard' AND is_current AND purged_at IS NULL`, [sessionId]);
  return new Map(r.rows.map((x: { id: string; shot_no: number }) => [x.shot_no, x.id]));
}

async function liveRefs(q: Pick<PoolClient, 'query'>, sessionId: string): Promise<LiveRef[]> {
  const r = await q.query(
    `SELECT id, role, edge_key, edge_class::text AS edge_class, value::float8 AS value, unit, method, photo_id, graph_version,
            measured_at, measured_by_ref, notes
       FROM capture.reference_measurements WHERE session_id = $1 AND superseded_at IS NULL ORDER BY measured_at, id`, [sessionId]);
  return r.rows;
}

export function planAttachments(pending: PendingReference[], photos: Map<number, string>): { attach: Attach[]; left: Unattached[] } {
  const attach: Attach[] = [];
  const left: Unattached[] = [];
  for (const p of pending) {
    let edge: { a: string; b: string; cls: string } | undefined;
    if (p.role === 'overhang') { left.push({ pending: p, reason: 'overhang_not_used_drip_edge_traced' }); continue; }
    if (p.role === 'pitch_inclinometer') {
      edge = p.shotNo != null ? PITCH_EDGE[p.shotNo] : undefined;
      if (!edge) { left.push({ pending: p, reason: p.shotNo == null ? 'no_photo_for_shot' : 'pitch_shot_not_a_gable_end' }); continue; }
    } else {
      edge = p.edgeTag ? TAG_EDGE[p.edgeTag] : undefined;
      if (!edge) { left.push({ pending: p, reason: 'not_a_roof_edge' }); continue; } // wall lines, garage door, other
    }
    const photoId = p.shotNo != null ? photos.get(p.shotNo) : undefined;
    if (!photoId) { left.push({ pending: p, reason: 'no_photo_for_shot' }); continue; }
    attach.push({ pending: p, edge, photoId });
  }
  return { attach, left };
}

const keyOf = (e: { a: string; b: string }) => `${e.a}|${e.b}`;

/** Which live rows the new attachments replace: same role, or (for lengths) the same edge. Newer measurements win. */
function superseded(live: LiveRef[], attach: Attach[]): Set<string> {
  const out = new Set<string>();
  for (const a of attach) {
    const unit = a.pending.role === 'pitch_inclinometer' ? 'x12' : 'in';
    for (const r of live) {
      if (r.role === a.pending.role) out.add(r.id);
      else if (unit === 'in' && r.unit === 'in' && r.edge_key === keyOf(a.edge)) out.add(r.id);
    }
  }
  return out;
}

const engineRef = (r: { edge_key: string; role: string; unit: string; value: number; id?: string }) =>
  ({ edge_key: r.edge_key, role: r.role, unit: r.unit, value: Number(r.value), id: r.id ?? null });

// ------------------------------------------------------------------ build

export interface GableBuildInput { input?: unknown; plan?: unknown; traces?: unknown }

function shapeCheck(body: GableBuildInput): { kind: 'plan' | 'photo'; traces: Record<string, unknown> } {
  if (body.input !== 'plan' && body.input !== 'photo') throw new CaptureError(400, 'input_kind_invalid');
  const traces = body.input === 'plan' ? { plan: body.plan } : { traces: body.traces };
  if (body.input === 'plan' && (!body.plan || typeof body.plan !== 'object' || Array.isArray(body.plan))) throw new CaptureError(400, 'plan_invalid');
  if (body.input === 'photo' && !Array.isArray(body.traces)) throw new CaptureError(400, 'traces_invalid');
  if (Buffer.byteLength(JSON.stringify(traces)) > MAX_TRACE_JSON) throw new CaptureError(413, 'traces_too_large');
  return { kind: body.input, traces };
}

export async function buildGable(d: Deps, actor: Actor, sessionId: string, body: GableBuildInput) {
  const { kind, traces } = shapeCheck(body ?? {});
  return withSessionLock(sessionId, async () => {
    const s = await loadSession(d.pool, sessionId, actor);
    assertGableAllowed(s);
    const photos = await currentStandardPhotos(d.pool, sessionId);
    const pending = (Array.isArray(s.capture_conditions?.pending_references) ? s.capture_conditions.pending_references : []) as PendingReference[];
    const live = await liveRefs(d.pool, sessionId);
    const { attach, left } = planAttachments(pending, photos);
    const gone = superseded(live, attach);
    const refs = [
      ...live.filter(r => !gone.has(r.id)).map(engineRef),
      ...attach.map(a => engineRef({ edge_key: keyOf(a.edge), role: a.pending.role, unit: a.pending.role === 'pitch_inclinometer' ? 'x12' : 'in', value: a.pending.value })),
    ];
    let photoTraces = traces;
    if (kind === 'photo') {
      for (const t of traces.traces as unknown[]) {
        const pid = (t as { photoId?: unknown })?.photoId;
        if (!isUuid(pid)) throw new CaptureError(400, 'trace_photo_unknown');
      }
      photoTraces = { traces: traces.traces };
    }
    const shots: Record<string, number> = {};
    for (const [shot, id] of photos) shots[id] = shot;
    const res = await engine(d, 'build', { input: kind, ...photoTraces, shots, references: refs });
    const b = res.build;
    const rep = res.report;

    await inTransaction(d.pool, async c => {
      const locked = await loadSession(c, sessionId, actor, true);
      assertGableAllowed(locked);
      let version: number | null = null;
      if (b.graph) {
        const mx = await c.query(`SELECT COALESCE(max(version), 0) AS v FROM capture.roof_graph_versions WHERE session_id = $1`, [sessionId]);
        version = Number(mx.rows[0].v) + 1;
        await c.query(
          `INSERT INTO capture.roof_graph_versions (session_id, version, graph, measurements, source, created_by_ref)
           VALUES ($1, $2, $3::jsonb, $4::jsonb, 'manual_inspector', $5)`,
          [sessionId, version, JSON.stringify(b.graph), JSON.stringify(rep.measurements), actorRef(actor)]);
      }
      if (gone.size) {
        await c.query(`UPDATE capture.reference_measurements SET superseded_at = clock_timestamp()
                        WHERE session_id = $1 AND id = ANY($2::uuid[]) AND superseded_at IS NULL`, [sessionId, [...gone]]);
      }
      for (const a of attach) {
        const pitch = a.pending.role === 'pitch_inclinometer';
        await c.query(
          `INSERT INTO capture.reference_measurements
             (session_id, photo_id, edge_a, edge_b, edge_class, role, value, unit, method, measured_by_ref, graph_version, notes)
           VALUES ($1, $2, $3, $4, $5::capture.edge_class, $6, $7, $8, $9, $10, $11, $12)`,
          [sessionId, a.photoId, a.edge.a, a.edge.b, a.edge.cls, a.pending.role, a.pending.value, pitch ? 'x12' : 'in',
            a.pending.method, actorRef(actor), version, a.pending.note]);
      }
      const outcome = { input: kind, missing: b.missing, blocking: b.blocking, warnings: b.warnings, derived: b.derived, partial: b.partial ?? null };
      await c.query(
        `INSERT INTO capture.roof_trace_sets (session_id, graph_version, input_kind, traces, status, missing, outcome, engine_version, created_by_ref)
         VALUES ($1, $2, $3, $4::jsonb, $5, $6::text[], $7::jsonb, $8, $9)`,
        [sessionId, version, kind, JSON.stringify(traces), b.status, b.missing, JSON.stringify(outcome), b.engine, actorRef(actor)]);
      if (attach.length) {
        await c.query(
          `UPDATE capture.capture_sessions SET capture_conditions = jsonb_set(capture_conditions, '{pending_references}', $2::jsonb) WHERE id = $1`,
          [sessionId, JSON.stringify(left.map(x => x.pending))]);
      }
    });
    return getGable(d, actor, sessionId);
  });
}

// ------------------------------------------------------------------ read / recalculate

interface TraceSetRow { id: string; graph_version: number | null; input_kind: string; traces: any; status: string; missing: string[]; outcome: any; engine_version: string; created_by_ref: string; created_at: Date }

async function latestTraceSet(q: Pick<PoolClient, 'query'>, sessionId: string): Promise<TraceSetRow | null> {
  const r = await q.query(`SELECT * FROM capture.roof_trace_sets WHERE session_id = $1 ORDER BY created_at DESC, id DESC LIMIT 1`, [sessionId]);
  return r.rows[0] ?? null;
}

async function latestGraph(q: Pick<PoolClient, 'query'>, sessionId: string, from: number) {
  const r = await q.query(
    `SELECT version, graph, source, created_by_ref, created_at FROM capture.roof_graph_versions
      WHERE session_id = $1 AND version >= $2 ORDER BY version DESC LIMIT 1`, [sessionId, from]);
  return r.rows[0] ?? null;
}

async function editsSince(q: Pick<PoolClient, 'query'>, sessionId: string, fromVersion: number) {
  const r = await q.query(
    `SELECT graph_version, edit_kind, target_key, before_value, after_value, source, actor_ref, photo_id, reason, created_at
       FROM capture.roof_edits WHERE session_id = $1 AND graph_version > $2 ORDER BY graph_version, created_at, id`, [sessionId, fromVersion]);
  return r.rows;
}

async function assemble(d: Deps, actor: Actor, sessionId: string) {
  const s = await loadSession(d.pool, sessionId, actor);
  if (s.status === 'withdrawn' || s.consent_withdrawn_at) throw new CaptureError(409, 'session_withdrawn');
  const ts = await latestTraceSet(d.pool, sessionId);
  if (!ts) throw new CaptureError(404, 'gable_not_built');
  const g = ts.graph_version != null ? await latestGraph(d.pool, sessionId, ts.graph_version) : null;
  const edits = ts.graph_version != null ? await editsSince(d.pool, sessionId, ts.graph_version) : [];
  const prov: Record<string, unknown> = {};
  for (const e of edits) {
    if (e.edit_kind !== 'vertex_move' || (g && e.graph_version > g.version)) continue;
    prov[e.target_key] = { source: e.source, actorRef: e.actor_ref, graphVersion: e.graph_version, at: e.created_at.toISOString(), reason: e.reason ?? null, previous: e.before_value };
  }
  const live = await liveRefs(d.pool, sessionId);
  const photos = await currentStandardPhotos(d.pool, sessionId);
  const pending = (Array.isArray(s.capture_conditions?.pending_references) ? s.capture_conditions.pending_references : []) as PendingReference[];
  const plan = planAttachments(pending, photos);
  const rep = await engine(d, 'report', {
    build: { ...ts.outcome, input: ts.input_kind }, graph: g?.graph ?? null, graphVersion: g?.version ?? null,
    references: live.map(engineRef), provenance: prov,
  });
  return { s, ts, g, edits, live, plan, rep };
}

function referencesView(a: Awaited<ReturnType<typeof assemble>>) {
  return {
    attached: a.live.map(r => ({ id: r.id, role: r.role, edgeKey: r.edge_key, edgeClass: r.edge_class, value: Number(r.value), unit: r.unit, method: r.method, photoId: r.photo_id, graphVersion: r.graph_version, measuredByRef: r.measured_by_ref })),
    // still held on the session: a new build will try again (e.g. once the photo for that shot exists)
    pending: [...a.plan.left.map(x => ({ ...x.pending, reason: x.reason })), ...a.plan.attach.map(x => ({ ...x.pending, reason: 'attaches_on_next_build' }))],
  };
}

export async function getGable(d: Deps, actor: Actor, sessionId: string) {
  const a = await assemble(d, actor, sessionId);
  const { svg, ...report } = a.rep;
  void svg;
  return {
    sessionId, traceSetId: a.ts.id, builtAt: a.ts.created_at.toISOString(), builtByRef: a.ts.created_by_ref,
    sketchUrl: `/api/capture/sessions/${sessionId}/gable/sketch.svg`,
    ...report,
    references: referencesView(a),
    editCount: a.edits.length,
  };
}

export async function gableSketch(d: Deps, actor: Actor, sessionId: string): Promise<string> {
  return (await assemble(d, actor, sessionId)).rep.svg as string;
}

export async function gableExport(d: Deps, actor: Actor, sessionId: string) {
  const a = await assemble(d, actor, sessionId);
  const versions = await d.pool.query(
    `SELECT version, source, created_by_ref, created_at FROM capture.roof_graph_versions WHERE session_id = $1 ORDER BY version`, [sessionId]);
  const { svg, ...report } = a.rep;
  void svg;
  return {
    schema: 'measurenow.gable-export.v1',
    exportedAt: new Date().toISOString(),
    session: { id: sessionId, status: a.s.status }, // no address: the session holds only a salted property key
    report,
    references: referencesView(a),
    traceSet: { id: a.ts.id, inputKind: a.ts.input_kind, traces: a.ts.traces, status: a.ts.status, missing: a.ts.missing, outcome: a.ts.outcome, engineVersion: a.ts.engine_version, createdByRef: a.ts.created_by_ref, createdAt: a.ts.created_at.toISOString() },
    graphVersions: versions.rows.map((v: any) => ({ version: v.version, source: v.source, createdByRef: v.created_by_ref, createdAt: v.created_at.toISOString() })),
    edits: a.edits.map((e: any) => ({ graphVersion: e.graph_version, kind: e.edit_kind, target: e.target_key, before: e.before_value, after: e.after_value, source: e.source, actorRef: e.actor_ref, photoId: e.photo_id, reason: e.reason, at: e.created_at.toISOString() })),
  };
}

// ------------------------------------------------------------------ edits

export interface VertexEditInput { baseVersion?: unknown; moves?: unknown; reason?: unknown; photoId?: unknown }

export async function editGableVertices(d: Deps, actor: Actor, sessionId: string, body: VertexEditInput) {
  const base = body?.baseVersion;
  if (!Number.isInteger(base) || (base as number) < 1) throw new CaptureError(400, 'base_version_required');
  const moves = body?.moves;
  if (!moves || typeof moves !== 'object' || Array.isArray(moves)) throw new CaptureError(400, 'moves_invalid');
  let reason: string | null = null;
  if (body.reason != null) {
    if (typeof body.reason !== 'string' || body.reason.length > 500) throw new CaptureError(400, 'reason_invalid');
    reason = body.reason.trim() || null;
  }
  let photoId: string | null = null;
  if (body.photoId != null) {
    if (!isUuid(body.photoId)) throw new CaptureError(400, 'photo_not_found');
    photoId = body.photoId;
  }
  return withSessionLock(sessionId, async () => {
    const s = await loadSession(d.pool, sessionId, actor);
    assertGableAllowed(s);
    const ts = await latestTraceSet(d.pool, sessionId);
    if (!ts) throw new CaptureError(404, 'gable_not_built');
    if (ts.graph_version == null) throw new CaptureError(409, 'gable_provisional_no_geometry', { missing: ts.missing });
    const g = await latestGraph(d.pool, sessionId, ts.graph_version);
    if (!g || g.version !== base) throw new CaptureError(409, 'graph_version_conflict', { currentVersion: g?.version ?? null });
    if (photoId) {
      const p = await d.pool.query(`SELECT 1 FROM capture.photos WHERE id = $1 AND session_id = $2`, [photoId, sessionId]);
      if (!p.rowCount) throw new CaptureError(400, 'photo_not_found');
    }
    const live = await liveRefs(d.pool, sessionId);
    const res = await engine(d, 'edit', { graph: g.graph, moves, build: { ...ts.outcome, input: ts.input_kind }, references: live.map(engineRef) });
    await inTransaction(d.pool, async c => {
      const locked = await loadSession(c, sessionId, actor, true);
      assertGableAllowed(locked);
      const mx = await c.query(`SELECT max(version) AS v FROM capture.roof_graph_versions WHERE session_id = $1`, [sessionId]);
      if (Number(mx.rows[0].v) !== base) throw new CaptureError(409, 'graph_version_conflict', { currentVersion: Number(mx.rows[0].v) });
      const v = (base as number) + 1;
      await c.query(
        `INSERT INTO capture.roof_graph_versions (session_id, version, graph, measurements, source, created_by_ref)
         VALUES ($1, $2, $3::jsonb, $4::jsonb, 'manual_inspector', $5)`,
        [sessionId, v, JSON.stringify(res.edit.graph), JSON.stringify(res.report.measurements), actorRef(actor)]);
      const edits = (res.edit.edits as { vertex: string; before: number[]; after: number[] }[])
        .filter(e => e.before.length !== 3 || e.after.length !== 3 || e.before.some((n, i) => n !== e.after[i]));
      if (edits.length === 0) throw new CaptureError(400, 'moves_unchanged');
      for (const e of edits) {
        await c.query(
          `INSERT INTO capture.roof_edits (session_id, graph_version, edit_kind, target_key, before_value, after_value, source, actor_ref, photo_id, reason)
           VALUES ($1, $2, 'vertex_move', $3, $4::jsonb, $5::jsonb, 'inspector_manual', $6, $7, $8)`,
          [sessionId, v, e.vertex, JSON.stringify(e.before), JSON.stringify(e.after), actorRef(actor), photoId, reason]);
      }
    });
    return getGable(d, actor, sessionId);
  });
}
