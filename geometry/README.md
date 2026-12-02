# geometry: MeasureNow MN-02 deterministic roof geometry library

Pure Python (standard library only, no network, no I/O). Separate from the Node app: only the MN-06 gable worker (`server/capture/gable_worker.py`, behind `CAPTURE_UX_ENABLED`) imports it; nothing in `src/`, `package.json`, pricing, lead or JobNimbus code uses it.

## Model
- `RoofGraph`: 3D vertices (feet, +z up), edges classed `eave | rake | ridge | hip | valley | flashing`, planar facets (ordered vertex loops).
- Each edge is stored once per vertex pair, so an edge shared by two facets is counted once in LF.
- `measure(graph)` returns `Measurements`:
  - per facet: true (sloped) area by 3D ear-clip triangulation, plan area, pitch as rise per 12 (`x/12`), degrees, planarity deviation;
  - totals: sloped area, plan area, **squares = area / 100 (measured only; waste and steep add-ons belong to the quote layer)**;
  - LF by edge class and per edge;
  - `issues` (error/warning): unclassified or orphan edges, non-planar or vertical facets, class/adjacency mismatches. `strict=True` (default) raises `GeometryError` on errors; `strict=False` returns numbers plus issues for interactive editing.
- Recalculation after edits: `graph.move_vertex(id, xyz, source="manual")` or atomic `graph.edit_vertices({...})`; call `measure()` again. Every edit is recorded in `graph.edit_log` (old, new, source) for provenance.
- `to_dict()` / `from_dict()` for JSON round trips.
- `roofgeom.synthetic`: gable, hip, L-gable and shed-with-wall-flashing builders, each returning the closed-form expected answers; `roofgeom.cases` is the fixed 64-roof acceptance catalogue (varied dims, pitches, rotations, offsets).

## Run the tests (one command, from the repo root)
```
python3 -m unittest discover -s geometry/tests -t geometry
```
(or `cd geometry && python3 -m unittest`). Max observed errors over the catalogue: `python3 geometry/scripts/accuracy_report.py`.

## Limits (deliberate, for later milestones)
- Facets must be simple polygons; holes (chimneys, skylights) are not modeled yet.
- Pitch is per facet from the plane normal; mixed-pitch analytic roofs are covered only through vertex-edit tests.
- No CI workflow is added here (the repo has none); the command above is what CI should run.
