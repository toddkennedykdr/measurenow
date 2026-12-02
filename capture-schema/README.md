# capture-schema: MeasureNow MN-03 capture-session data schema

Versioned **up/down SQL migrations** (Postgres) and a design doc for capture sessions:
original-photo object-storage pointers, EXIF, per-shot protocol and quality fields, reference
measurements tagged to a photo and a roof-graph edge, consent, roof class, and provenance of
manual edits. **Draft for review. Nothing here runs against any real database and nothing is wired into the Node app.**

## Where the migrations live, and why they are not auto-run
`capture-schema/migrations/NNNN_name.{up,down}.sql`.

The existing app has no migration folder or runner. `server/db/index.ts` `initDb()` (called from
`server/index.ts` at startup) runs inline `CREATE TABLE IF NOT EXISTS ... / ALTER TABLE ... IF NOT EXISTS`
statements, and there is no `drizzle/` folder, no `readdir`/glob of `.sql` anywhere in `server/` or
`scripts/`, and no `migrate`, `db:*` or `drizzle-kit` script in `package.json`
(drizzle-kit is only a devDependency). So no folder is conventional, and nothing in the app
reads this directory. I used a separate top-level directory so that it can never be picked up by startup,
by a future glob such as `server/db/migrations/*.sql`, or by `npm run build`/Railway (the Node build
only compiles `src/` and `server/`). Applying these migrations is a manual, explicit step done by `migrate.py`
(local databases only) until Tech and Todd approve a production rollout, at which point the SQL can be
moved or ported into whatever runner MN-06 chooses.

Everything is created inside a dedicated Postgres schema `capture`, so it cannot collide with the app's
`public` tables, and no table has a foreign key into the app's tables. Opaque actor refs (`user:123`)
are loose references; a real FK to `users` can be added when this is wired in.

## Run the tests (one command, from the repo root)
```
python3 -m unittest discover -s capture-schema/tests -t capture-schema
```
Needs a local Postgres **server** binary set (`initdb`, `pg_ctl`, `postgres`) plus `psql`. It looks in
`$CAPTURE_SCHEMA_PG_BIN`, then `PATH`, then `/usr/lib/postgresql/*/bin`, and **fails loudly** if none is found (no silent skip).
The tests start a brand-new throwaway cluster in a temp dir, unix-socket only (`listen_addresses=''`), and delete it at the end.
Debian/Ubuntu: `apt install postgresql` (the extra system service can stay stopped), or extract the `.deb` into a temp dir and
point `CAPTURE_SCHEMA_PG_BIN` at its `usr/lib/postgresql/<n>/bin`.

Safety: the runner and the test harness never use `DATABASE_URL` or any `PG*` variable (they are stripped from every child process);
`migrate.py` refuses any host that is not a unix-socket directory, `localhost`, `127.0.0.1` or `::1`; and both refuse to start at all if the
environment names a non-local database. There is no password option.

Manual use against a *local* database only:
```
python3 capture-schema/migrate.py status --host /path/to/socket-dir --dbname scratch
python3 capture-schema/migrate.py up     --host localhost --port 5432 --dbname scratch
python3 capture-schema/migrate.py down   --host localhost --port 5432 --dbname scratch --to 2   # roll back to version 2
```

What the tests cover: up, down, up again (identical schema fingerprint, nothing left behind after down), each step down then up, failed migration rolls back,
only the `capture` schema is touched, the runner refuses non-local hosts, and the schema assertions (consent, base64/overlong keys and files, EXIF size caps,
shot numbering, FK RESTRICT/CASCADE behavior, same-session photo tags, unique live primary/secondary references, append-only edit log, MN-02 edge-class parity).

## Migrations
| # | Name | Adds |
|---|---|---|
| 0001 | capture_sessions | `capture_sessions`; enums `roof_class`, `edge_class`, `session_status`, `report_label`; consent columns; property-level split trigger; `touch_updated_at` |
| 0002 | photos_exif_quality | `photos`, `photo_exif`, `photo_quality_checks`, `recapture_requests`; enum `shot_kind`; consent-required trigger |
| 0003 | roof_graphs_references | `roof_graph_versions` (MN-02 graph JSON), `reference_measurements` |
| 0004 | manual_edit_provenance | `roof_edits` (append-only) |
| 0005 | consent_update_and_truncate_guards | closes Tester LOW-A/B/C: consent trigger also covers UPDATE (photo moves; clearing or changing consent while photos exist), and a `BEFORE TRUNCATE` guard on `roof_edits` |
| 0006 | photo_qc_overrides | MN-04: `photo_qc_overrides`, the record of "Use this photo anyway" (who, when, which checks had failed); `UNIQUE (photo_id, id)` on `photo_quality_checks` |
| 0007 | photo_qc_overrides_append_only | LOW-1 at 3ff97c4: `photo_qc_overrides` refuses DELETE (row trigger) and TRUNCATE (statement trigger, also via CASCADE). Foreign keys are ON DELETE RESTRICT on purpose, like `roof_edits`; a future purge job gets its own approved path and is not built now |
| 0008 | roof_trace_sets | MN-06: the inspector's traces (plan units or photo pixels, tagged by edge class) behind each manual gable build, with status, missing inputs and the outcome; append-only (UPDATE, DELETE, TRUNCATE refused); a PROVISIONAL row never points at a graph version |

## ER summary
```
capture_sessions 1 ──< photos 1 ── 0..1 photo_exif
      │  │               │  └──< photo_quality_checks
      │  │               └──<  reference_measurements  (photo_id + edge tag, same session enforced by composite FK)
      │  ├──< roof_graph_versions (session_id, version) ──< roof_edits (session_id, graph_version [, photo_id])
      │  └──< recapture_requests
      └── session-level: roof_class, consent_*, dataset_split, property_key (hashed)
```
Child records use `ON DELETE RESTRICT` against sessions/photos (originals and provenance are never silently dropped);
`photo_exif` and `photo_quality_checks` are derived from a photo and `CASCADE` with it.

### capture_sessions
`property_key` is a sha256 hex of the normalised address plus a server-side salt (doc 06: "property ID (hashed)"); the address is never stored here.
`roof_class` enum (gable, hip, l_gable, cross_gable, gambrel, shed, flat, complex, other, unknown) with `roof_class_source`
(unset / inspector / ai_suggested / derived). `dataset_split` (unassigned/train/dev/heldout) is enforced **per property**: a trigger rejects two different assigned
splits for one `property_key`. Status flow `draft -> capturing -> submitted -> manual_review|complete`, or `withdrawn`. `report_label` (provisional/verified) only after submit.
Constraints: no session leaves `draft` without consent and the ground-only safety acknowledgement (doc 04 rule 1).
Consent: `consent_given`, `consent_at`, `consent_source` (in_app_checkbox / signed_form / verbal_recorded / staff_attested), `consent_text_version`, `consent_withdrawn_at`;
a CHECK requires all of the first four together, withdrawal forces status `withdrawn`, and a trigger blocks new photos on a session without consent or after withdrawal, and also blocks moving a photo (UPDATE of `session_id`) onto such a session. While a session has photos its consent is frozen: clearing or changing it is rejected, and the only allowed change is the withdrawal path (`consent_withdrawn_at` + status `withdrawn`), which cannot be undone. A new consent needs a new session.
Also: `capture_mode`, `capture_device_model`, capped `capture_conditions` JSON, `started_at`/`submitted_at` (for the 3-5 minute target), `protocol_version`.

### photos, EXIF, quality (doc 04)
- `photos`: pointer only: `storage_bucket`, `storage_key`, `sha256`, `byte_size` (1 byte to 100 MiB), `content_type` (jpeg/heic/heif), pixel size. No bytea, no base64, no blobs anywhere (a test asserts it).
  Protocol: `shot_kind`, `shot_no` 1-8 with `shot_code` fixed to the doc 04 order (front, front_right_corner, right, rear_right_corner, rear, rear_left_corner, left, front_left_corner),
  `attempt`/`is_current` for retakes (originals kept; one current photo per standard shot), `lens_used`, `orientation_landscape`, `camera_height_ft`, `subject_distance_ft`, `roof_width_frame_pct`.
  Extras are unlimited (tested up to 100 in the protocol). The same file cannot be added twice to a session (`sha256`).
- `photo_exif`: structured key fields (make, model, lens, focal length and 35mm, digital zoom ratio, f-number, exposure, ISO, orientation, size, `datetime_original`, GPS) plus `raw` JSON capped at 64 KiB.
  `exif_present=false` forces everything empty (doc 04: "EXIF present" check).
- `photo_quality_checks`: one row per run with the doc 04 table's fields (blur variance, clipped highlight %, long edge, focal length OK, EXIF OK, roof edge sides, sky above ridge, overlap matches), each pass flag (NULL = not evaluated),
  `thresholds_version` (thresholds are pilot-tuned config, MN-05), `overall_status`, `fail_reasons`.
- `recapture_requests`: the single consolidated recapture list.

### Photo overrides (0006)
`photo_qc_overrides` records that the person on site chose to keep a photo that failed an automatic check: `photo_id`, the `quality_check_id` they were looking at
(same photo, enforced by a composite FK; NULL only for a failure that is not a photo-qc row, such as portrait orientation), `failed_reasons` (the photo-qc codes at that moment, 1 to 20),
`overridden_by_ref` (opaque `user:42`, pattern-checked so names cannot be stored) and `overridden_at`. One override per photo and check. Append-only (0007): UPDATE, DELETE and TRUNCATE raise, and a photo or check run with an override cannot be deleted. The foreign keys are ON DELETE RESTRICT on purpose (matching `roof_edits`): a future retention purge gets its own approved path and is not built now.
It does not change the quality-check row, and it does not decide whether an overridden photo may support a final report (MN-04 Q10 is open).

### Object storage key layout (design)
One private S3-compatible bucket per environment (name stored per photo, e.g. `measurenow-captures`; needs Todd's approval as a new paid resource, see doc 02).
```
captures/{env}/{yyyy}/{session_uuid}/orig/{photo_uuid}.{jpg|jpeg|heic|heif}      original upload, immutable, never edited
captures/{env}/{yyyy}/{session_uuid}/derived/{photo_uuid}/{kind}.{ext}            thumbnails, SfM inputs (future, not in this schema)
```
`env` is `dev|test|prod`; `yyyy` is the session creation year. A CHECK makes the key exactly this shape **and** contain the row's own `session_id` and `id`,
so a key can never point at another session's object, and base64, `data:` URIs, absolute URLs, `..` and over-256-character strings cannot be stored.
Originals are write-once (no overwrite, versioning on); `sha256` is verified after upload. Access is by short-lived presigned URLs from the server; the bucket is never public. No image bytes pass through Postgres.

### Reference measurements (doc 04 "scale and pitch references")
`reference_measurements` ties each reference to a photo (`photo_id`, same session guaranteed by a composite FK) and a roof-graph edge (`edge_a`, `edge_b`, `edge_class`).
`role`: primary_scale, secondary_scale, pitch_inclinometer, overhang, other. `value` + `unit` (`in` for inches, `x12` for pitch rise per 12), `method` (tape/laser/inclinometer/other_measured: measured, never assumed),
`measured_by_ref`, `measured_at`, optional `graph_version`. Rules: at most one live primary and one live secondary per session, and the second reference must be a different edge (independent check).
Corrections set `superseded_at` and add a new row, so history is kept. Missing primary reference means the report can only be provisional; that rule is evaluated in the app (MN-10), not by the DB.

### Provenance of manual edits
`roof_edits` is an **append-only** audit log (UPDATE/DELETE row triggers raise, and a statement-level `BEFORE TRUNCATE` trigger raises, including for `TRUNCATE ... CASCADE` from a parent table): `edit_kind` (vertex_move, edge_class_change, edge_add, edge_remove, facet_change, value_override), `target_key`, `before_value`/`after_value` JSON,
`source` (inspector_manual, ai_suggestion_accepted, sfm_fit, import, system), `actor_ref` (opaque `user:42`/`service:name`, validated by pattern so names cannot be stored), `reason`, optional `photo_id`, `created_at`, tied to the `graph_version` the edit produced.
Test seed data uses only synthetic ids such as `user:1001`.

## How this maps to MN-02 (`geometry/roofgeom`)
- `roof_graph_versions.graph` stores `RoofGraph.to_dict()` unchanged (vertices, edges, facets); `measurements` may hold `Measurements.to_dict()`. A test round-trips an L-gable through it.
- `capture.edge_class` equals `roofgeom.EDGE_CLASSES` exactly (test-asserted; change both together).
- An edge is the unordered vertex-id pair sorted (`edge_a < edge_b`, `COLLATE "C"`, same as MN-02 `_pair`). `reference_measurements.edge_key` (`a|b`, generated) equals the keys of `Measurements.edge_lengths`.
- `roof_edits` mirrors `VertexEdit(vertex, old, new, source)`: `vertex_move` carries `[x,y,z]` arrays; MN-02's default source `manual` is stored as `inspector_manual`.
- Edge/vertex ids inside the JSON graph are soft references (the graph is a JSON snapshot). Whether a tagged edge exists in a given graph version is checked in the app with MN-02 `validate()`, not by an FK.

## Retention and consent notes
These are **proposals for Todd's decision**, not enforced by the schema beyond the columns that support them:
1. Consent comes first: no photos are accepted without recorded consent (timestamp, source, wording version). The consent wording itself is still to be approved by Todd (README open question 4).
2. Photos and EXIF GPS locate a customer's home: treat as personal data. Restrict bucket and DB access to the capture API and the Tester's evaluation role; keep GPS out of any export or report.
3. Proposed retention (needs a decision): keep originals for the life of the pilot plus a fixed window, e.g. 24 months after the session; then delete objects, set `photos.purged_at`, and keep the hash and metadata so evaluation results stay reproducible. Not decided.
4. Withdrawal: set `consent_withdrawn_at` and status `withdrawn` (new photos blocked). A purge job then deletes the objects and EXIF rows (raw EXIF and GPS), sets `purged_at`, and removes the session from any dataset registry export. Because `roof_edits` is append-only, a hard purge of a session needs a deliberate admin step (disable the triggers in a maintenance transaction as a superuser); that is intentional friction.
5. Held-out integrity: `dataset_split` is per property and the trigger refuses a property in two splits. Held-out photos never train anything; the Tester holds the split keys (doc 06).
6. Homeowner-supplied photos, if ever allowed, are `capture_mode='homeowner_ground'` and ground-level only; drone captures need the Part 107 rules in doc 04.
7. No address, name, phone or email is stored in these tables. The property id is a salted hash; actors are opaque refs.

## Deferred / not in this branch
- No wiring: no server routes, no `initDb` change, no ORM (drizzle) schema, no upload endpoint, no presigned URL code, no bucket creation. (MN-06 and MN-04 will consume this.)
- No SQLite variant: Postgres is the app's database, and the tests use a real Postgres.
- Cross-table "verified requires a primary scale reference" rule is app-layer (MN-10).
- Retention numbers and the consent wording await Todd. No production migration, no real data.
