# MN-04 capture UX: server side

The guided 8-shot capture flow. Spec: `design/MN-04-capture-ux-spec.md` (sha256 `e7c3a37a395546a051f20cfdf1a28e7eb5acbb1c13a7b2e8f5a9157fc5f47c45`).
Built on the MN-03 capture schema (`capture-schema/`) and the MN-05 photo checks (`photo-qc/`).

## The flag

Everything is behind `CAPTURE_UX_ENABLED` (`1` or `true`; anything else, or unset, is OFF).

With the flag OFF:

* `server/index.ts` never `require`s `./capture/routes`, so no module loads. `/api/capture/*` falls through to the existing
  `404 {"error":"Not found"}`, byte-identical to any unknown `/api/...` path, for anonymous and logged-in callers alike.
* No migration runs, no database connection is opened, no Python is spawned, nothing is written to the storage directory.
* The client has no new entry point. The staff nav only probes `GET /api/capture/config` after login; a 404 means "show nothing". The
  capture screens are a lazy chunk that is only fetched when the route is opened and the probe said yes.

The flag is read per process start. Do not add it to a committed `.env`, and do not set it on Railway until owner approval for a rollout.

## Environment variables (all read lazily, only when the flag is ON)

| Variable | Meaning |
| --- | --- |
| `CAPTURE_UX_ENABLED` | The flag. Default OFF. |
| `CAPTURE_DATABASE_URL` | Capture database. **Not** `DATABASE_URL`. Must be local: a unix-socket `host=` directory, `localhost`, `127.0.0.1` or `::1`. Anything else is refused the first time a capture route needs the database. |
| `CAPTURE_PROPERTY_SALT` | At least 16 characters. Salts the sha256 property key (the address itself is never stored). |
| `CAPTURE_STORAGE_DIR` | Directory for original files (local filesystem adapter). Default `./data/capture-originals`. |
| `CAPTURE_STORAGE_ENV` | `dev` (default), `test` or `prod`: only the `captures/{env}/...` key prefix. |
| `PHOTO_QC_PYTHON` | Python interpreter that has the photo-qc dependencies (the venv). Default `python3`. |
| `PHOTO_QC_TIMEOUT_MS` | Hard timeout for one photo-qc run. Default 30000, minimum 1000. |
| `CAPTURE_CONSENT_APPROVED_VERSION` | The consent text version the owner approved. Until it equals the shipped version id, the screens show the "DRAFT, not approved" marker. In non-production the marker always shows. |

## Migrations

The app never runs capture migrations, and `initDb` is untouched. The capture schema is created beforehand, against a local or throwaway
database only, with the existing guarded runner:

    python3 capture-schema/migrate.py up --host <socket dir> --port <port> --dbname <db> --user <user>

The routes check that the schema is at version 8 or later (0006 adds the override table, 0007 makes it append-only, 0008 adds the MN-06 trace sets) and answer `503` (`capture_schema_not_migrated`) if not.

## Node calls photo-qc through a child process

Decision: **one short-lived child process per request, to the venv Python, with a hard timeout.**

* `server/capture/qc.ts` spawns `PHOTO_QC_PYTHON server/capture/qc_worker.py` with a minimal environment
  (`PATH`, `HOME`, `LANG`, `LC_ALL`, `TMPDIR`; no `DATABASE_URL`, no keys, no `PG*`).
* Node writes one JSON array of jobs on stdin: `[{"photo": "<path>", "prev": "<path or null>"}]`. The worker reads each file, runs the
  photo-qc checks (`photo-qc/photoqc`), and writes one JSON array on stdout: `width`, `height`, `exif`, `qc` (the photo-qc result, with
  `overall_status`, `fail_reasons`, `thresholds_version`) and `db_row` (the exact shape of `capture.photo_quality_checks`).
* The worker caches prepared photos per path inside one run, so checking a photo and its successor does not decode the same JPEG twice.
* Timeout (default 30 s), a non-zero exit, bad JSON, or more than 4 MiB of output all become `QcUnavailable`. The upload is **still
  stored** (the file and its sha256 are the record); the response says `qcRan:false`, and the screen shows "We could not check this photo"
  with "Try the check again" (`POST .../photos/:id/qc`). A photo that was never checked is never shown as a pass; it appears in the
  recapture list as "not checked yet".
* Why a child process and not a service: no new paid or cloud resource, no port, no queue; photo-qc stays a plain Python package; a
  crash or a timeout cannot take the Node server down. The cost is Python start-up (about a second) per upload. If volume ever needs
  it, the same JSON contract can move behind a long-lived worker or a service without touching the routes (`QcRunner` is an interface).

### Overlap between photos

The walk order is, for N = 1 to 8: any in-between photos declared for shot N, then standard shot N. A photo is compared with the
previous **readable** photo in that order (unreadable ones are skipped). After an upload or a retake, the successor is checked again
against the new photo, so replacing shot 3 re-checks shot 4. The overlap floor is whatever is in `photo-qc/photoqc/thresholds.json`
(unchanged by MN-04).

## Storage

`storage.ts` defines a small `CaptureStorage` interface (`put`, `get`, `delete`, `exists`, `withLocalFile`) and one adapter, `LocalFsStorage`, which writes under
`CAPTURE_STORAGE_DIR` using the schema's key layout `captures/{dev|test|prod}/{yyyy}/{session}/orig/{photo}.jpg`. Keys are validated
(no `..`, no absolute paths). No bucket, no cloud. A bucket adapter would implement the same methods.

**The adapter never follows a symlink under its root.** Every directory below the root and the file itself are `lstat`'ed (a link, or
anything that is not a plain directory/file, is refused with `StorageRefused('symlink' | 'not_a_file')`), the real path of the parent must stay
inside the real root, new directories are created one level at a time (mode 0700), and files are written (0600, `O_EXCL`) and read with
`O_NOFOLLOW`. The configured root itself may be a symlink (an operator's choice). Residual risk: a swap of a parent directory between the
check and the open; `O_NOFOLLOW` narrows this for the file, not for the directories above it. The guard is against planted links and
mis-linked folders, not against a hostile local root user.

## Uploads

* `PUT /api/capture/sessions/:id/photos?shot=N` (or `?kind=extra[&forShot=N][&replaces=<photoId>]`) with the **raw file bytes** as the
  body and an optional `x-capture-sha256` header from the client. The server always hashes the bytes it received itself, and refuses a mismatch with the header when one is sent. The client never
  re-encodes or resizes: the `File` object is the request body.
* JPEG only. HEIC is recognised by its magic bytes and answered with `415 heic_not_supported`, and is never stored (spec section 12.10).
* One in-flight write per session (a lock), and an orphan file is removed if the database write fails.
* Duplicate bytes in a session (same sha256) are refused (`duplicate_file`).

## Routes (all under `/api/capture`, all 404 when the flag is OFF; all need a staff login)

| Route | Purpose |
| --- | --- |
| `GET /config` | Is the feature on, upload limits, whether the consent text is still a draft. `withdrawalEnabled` is always `false`. |
| `POST /sessions` | Creates the session **and** records consent in one step. Declining creates nothing. |
| `GET /sessions/:id` | Session view: shots, extras, recapture list, references, `canFinish`. |
| `PUT /sessions/:id/photos` | Upload one original (see above). |
| `POST /sessions/:id/photos/:photoId/qc` | Re-run the checks for one photo. |
| `POST /sessions/:id/photos/:photoId/override` | "Use this photo anyway". Only for a current photo whose latest check failed (or that is portrait). Records who (opaque `user:<id>`), when and which failed codes in `capture.photo_qc_overrides` (migration 0006), once per check. The photo stays on the recapture list, marked `userOverridden`; whether it may support a final report is still open (MN-04 Q10). |
| `GET /sessions/:id/photos/:photoId/file` | The stored original, for the review thumbnails. |
| `PUT /sessions/:id/references` | Measured lengths and pitch. Lengths are measured values only: the method must be `tape` or `laser`. |
| `POST /sessions/:id/recapture` | Snapshot the recapture list (`recapture_requests`). |
| `POST /sessions/:id/finish` | Submit. Needs 8 current standard shots; asks for confirmation if fails or references are missing. |
| `POST /sessions/:id/gable` | MN-06: build a manual-assisted gable from traces (`{input:"plan", plan:{polylines}}` or `{input:"photo", traces:[{photoId, edgeClass, points}]}`). Attaches the session's pending references to graph edges, stores a trace set (0008) and, when nothing is missing, graph version N+1. `201` with the report. |
| `GET /sessions/:id/gable` | The report, recalculated from the latest graph on every read: status, missing, blocking, warnings, per-facet area and pitch, LF by edge type, squares, per-edge lengths with their reference, vertex provenance, sketch JSON. |
| `PATCH /sessions/:id/gable/vertices` | `{baseVersion, moves:{S1:[x,y,z]}, reason?, photoId?}`: new graph version plus one `roof_edits` row per moved vertex (`inspector_manual`, `user:<id>`). `409 graph_version_conflict` on a stale base. |
| `GET /sessions/:id/gable/export` | JSON export (`measurenow.gable-export.v1`): report, references, traces, all graph versions and edits. No address. |
| `GET /sessions/:id/gable/sketch.svg` | Dimensioned plan-view sketch. Self-contained SVG, served with `default-src 'none'`. |

The gable routes are limited to the session creator or an admin (the same rule as `loadSession`; anyone else gets `404 session_not_found`), refuse withdrawn sessions, and also work after submission (office tracing).

The inspector editor for these routes (MN-06 part 2, plan mode only) is part of the lazy capture chunk and opens at `/capture?session=<id>&view=gable`. It draws the sketch from the report's `sketch` JSON (never `sketch.svg`) and shows area, squares and per-plane numbers only when `status` is `complete`. The §14 analytics events from the editor spec are not built, because the app has no analytics layer.

## Node calls the gable engine through a child process (MN-06)

`server/capture/gable-engine.ts` spawns `PHOTO_QC_PYTHON server/capture/gable_worker.py` (same minimal environment and
timeout as photo-qc), which imports `gable-manual/` and `geometry/` (MN-02). Pure computation: no files, network or
database in Python. Engine input errors become `400 <code>`; a broken worker becomes `503 gable_engine_unavailable`.
See `gable-manual/README.md` for the model, the tolerances and what stays PROVISIONAL.

A deploy image that turns the flag on would need `gable-manual/` and `geometry/` at `REPO_ROOT` (next to `server/`),
plus a Python interpreter with the standard library (the engine has no third-party Python dependencies). This tree
does not add a Dockerfile or Railway config.

## Withdrawal

There is no withdrawal endpoint, and the "customer wants these photos deleted" path is switched off in the client
(`src/capture/features.ts`, `WITHDRAWAL_UI_ENABLED = false`). Its confirm says "We will start deleting the photo files", which would be a
promise nothing keeps until a purge job exists. A test checks the string is neither rendered nor in the built bundle.

## Tests

    npm run build
    CAPTURE_SCHEMA_PG_BIN=<dir with initdb/pg_ctl> PHOTO_QC_VENV_PYTHON=<venv>/bin/python node scripts/capture-ux.test.mjs      # API
    node scripts/capture-client.test.mjs                                                                                    # screens, copy rules, bundle
    CAPTURE_SCHEMA_PG_BIN=... PHOTO_QC_VENV_PYTHON=... PLAYWRIGHT_CORE=<playwright-core dir> CAP_SCREENS=<dir> node scripts/capture-e2e.mjs   # browser, 390px

    CAPTURE_SCHEMA_PG_BIN=... PHOTO_QC_VENV_PYTHON=... node scripts/gable-manual.test.mjs                                    # MN-06 API
    python3 -m unittest discover -s gable-manual/tests -t gable-manual                                                      # MN-06 engine

All API and browser tests use a throwaway local Postgres on a unix socket and synthetic photos only (`scripts/capture/make_fixtures.py`).
