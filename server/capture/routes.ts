import express, { NextFunction, Request, Response, Router } from 'express';
import { requireAuth, asyncRoute } from '../middleware/security';
import { CaptureConfigError, CONSENT_TEXT_VERSION, loadCaptureConfig, MAX_ORIGINAL_BYTES, CaptureConfig } from './config';
import { capturePool, schemaIsReady } from './db';
import { LocalFsStorage } from './storage';
import { pythonQcRunner, QcRunner } from './qc';
import {
  Actor, assertSessionAcceptsPhotos, CaptureError, createSession, Deps, finishSession, getSessionView, readOriginal, rerunQc, overridePhoto, saveReferences,
  snapshotRecapture, uploadPhoto,
} from './service';
import { SHOTS } from './shots';
import { buildGable, editGableVertices, gableExport, gableSketch, getGable } from './gable';

/**
 * /api/capture/*  (MN-04). Mounted by server/index.ts ONLY when CAPTURE_UX_ENABLED is on; with the flag off none of this is loaded
 * and every path below falls through to the existing JSON 404. Staff only.
 */
export interface RouterOptions { qc?: QcRunner; config?: CaptureConfig; deps?: Deps }

let cachedDeps: Deps | null = null;

async function getDeps(opts: RouterOptions): Promise<Deps> {
  if (opts.deps) return opts.deps;
  if (cachedDeps) return cachedDeps;
  const cfg = opts.config ?? loadCaptureConfig();
  const pool = capturePool(cfg.databaseUrl); // refuses a non-local database
  if (!(await schemaIsReady(pool))) throw new CaptureConfigError('capture_schema_not_migrated');
  cachedDeps = { cfg, pool, storage: new LocalFsStorage(cfg.storageDir, 'local-fs'), qc: opts.qc ?? pythonQcRunner(cfg.python, cfg.qcTimeoutMs) };
  return cachedDeps;
}

function actorOf(req: Request): Actor {
  const u = (req as any).currentUser as { id: number; role: string };
  return { id: u.id, admin: u.role === 'admin' };
}

export function createCaptureRouter(opts: RouterOptions = {}): Router {
  const r = Router();
  r.use((_req, res, next) => { res.setHeader('Cache-Control', 'no-store'); next(); });
  r.use(requireAuth);

  const withDeps = (fn: (d: Deps, actor: Actor, req: Request, res: Response) => Promise<unknown>) =>
    asyncRoute(async (req, res) => {
      const d = await getDeps(opts);
      await fn(d, actorOf(req), req, res);
    });

  r.get('/config', asyncRoute(async (_req, res) => {
    // Does not need the database: the client uses this to learn that the feature is on and what to show.
    const cfg = opts.config ?? opts.deps?.cfg ?? loadCaptureConfig();
    res.json({
      enabled: true,
      consentTextVersion: CONSENT_TEXT_VERSION,
      consentDraft: cfg.consentDraft,
      maxBytes: MAX_ORIGINAL_BYTES,
      shots: SHOTS,
      withdrawalEnabled: false, // no purge job exists yet: the withdrawal confirm is not offered
    });
  }));

  r.post('/sessions', express.json({ limit: '16kb' }), withDeps(async (d, actor, req, res) => {
    const b = req.body ?? {};
    const out = await createSession(d, actor, {
      address: b.address, consentSource: b.consentSource, consentTextVersion: b.consentTextVersion, groundAck: b.groundAck, consentGiven: b.consentGiven,
    });
    res.status(201).json({ id: out.id, session: await getSessionView(d, actor, out.id) });
  }));

  r.get('/sessions/:id', withDeps(async (d, actor, req, res) => {
    res.json(await getSessionView(d, actor, req.params.id));
  }));

  // Raw original bytes. Order matters: auth (above), then the consent gate, THEN the body is read.
  r.put('/sessions/:id/photos',
    asyncRoute(async (req, _res, next) => {
      const d = await getDeps(opts);
      await assertSessionAcceptsPhotos(d, actorOf(req), req.params.id);
      next();
    }),
    express.raw({ type: () => true, limit: MAX_ORIGINAL_BYTES + 1024 }),
    withDeps(async (d, actor, req, res) => {
      const q = req.query;
      const kind = q.kind === 'extra' ? 'extra' : 'standard';
      const int = (v: unknown) => (typeof v === 'string' && /^[0-9]{1,2}$/.test(v) ? parseInt(v, 10) : null);
      const sha = req.header('x-capture-sha256');
      const out = await uploadPhoto(d, actor, req.params.id, {
        kind, shotNo: int(q.shot), forShot: int(q.forShot), replaces: typeof q.replaces === 'string' ? q.replaces : null,
        sha256Header: sha && /^[0-9a-fA-F]{64}$/.test(sha) ? sha : null,
      }, Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0));
      res.status(201).json(out);
    }));

  r.post('/sessions/:id/photos/:photoId/qc', withDeps(async (d, actor, req, res) => {
    res.json(await rerunQc(d, actor, req.params.id, req.params.photoId));
  }));

  r.post('/sessions/:id/photos/:photoId/override', withDeps(async (d, actor, req, res) => {
    res.json(await overridePhoto(d, actor, req.params.id, req.params.photoId));
  }));

  r.get('/sessions/:id/photos/:photoId/file', withDeps(async (d, actor, req, res) => {
    const buf = await readOriginal(d, actor, req.params.id, req.params.photoId);
    res.type('image/jpeg').setHeader('Cache-Control', 'private, no-store');
    res.send(buf);
  }));

  r.put('/sessions/:id/references', express.json({ limit: '16kb' }), withDeps(async (d, actor, req, res) => {
    res.json(await saveReferences(d, actor, req.params.id, req.body));
  }));

  r.post('/sessions/:id/recapture', withDeps(async (d, actor, req, res) => {
    res.json(await snapshotRecapture(d, actor, req.params.id));
  }));

  r.post('/sessions/:id/finish', express.json({ limit: '4kb' }), withDeps(async (d, actor, req, res) => {
    res.json(await finishSession(d, actor, req.params.id, { confirmProvisional: req.body?.confirmProvisional }));
  }));

  // MN-06 part 1: manual-assisted gable (engine and API only; the editor UI comes later).
  r.post('/sessions/:id/gable', express.json({ limit: '512kb' }), withDeps(async (d, actor, req, res) => {
    res.status(201).json(await buildGable(d, actor, req.params.id, req.body ?? {}));
  }));

  r.get('/sessions/:id/gable', withDeps(async (d, actor, req, res) => {
    res.json(await getGable(d, actor, req.params.id));
  }));

  r.patch('/sessions/:id/gable/vertices', express.json({ limit: '16kb' }), withDeps(async (d, actor, req, res) => {
    res.json(await editGableVertices(d, actor, req.params.id, req.body ?? {}));
  }));

  r.get('/sessions/:id/gable/export', withDeps(async (d, actor, req, res) => {
    const out = await gableExport(d, actor, req.params.id);
    res.setHeader('Content-Disposition', `attachment; filename="gable-${out.session.id}.json"`);
    res.json(out);
  }));

  r.get('/sessions/:id/gable/sketch.svg', withDeps(async (d, actor, req, res) => {
    const svg = await gableSketch(d, actor, req.params.id);
    res.setHeader('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'");
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.type('image/svg+xml').send(svg);
  }));

  // Typed errors become small JSON bodies the client maps to the spec's copy. No paths, no SQL, no stack.
  r.use((err: unknown, _req: Request, res: Response, next: NextFunction) => {
    if (res.headersSent) return next(err);
    if (err instanceof CaptureError) {
      res.status(err.status).json({ error: err.code, ...(err.detail ?? {}) });
      return;
    }
    if (err instanceof CaptureConfigError) {
      res.status(503).json({ error: err.code });
      return;
    }
    const status = (err as { status?: number; statusCode?: number })?.status ?? (err as { statusCode?: number })?.statusCode;
    if (status === 413) { res.status(413).json({ error: 'file_too_large' }); return; }
    next(err);
  });
  return r;
}

export const captureRouter = createCaptureRouter();
