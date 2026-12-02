# gable-manual: MeasureNow MN-06 (part 1), manual-assisted gable engine

Pure Python (standard library only). Builds an MN-02 `RoofGraph` (`geometry/roofgeom`) for one simple gable from an
inspector's traces plus the session's verified reference measurements, and recalculates every number from that graph.
Called by the capture API through `server/capture/gable_worker.py` (behind `CAPTURE_UX_ENABLED`). The editor UI is not
part of this milestone.

## Model (deliberately narrow)
- One rectangular, symmetric gable: two equal eaves at equal height, a level ridge centred between them, four rakes,
  one verified pitch on both facets.
- Traces and length references are of the **drip edge** (the roof outline), so overhangs are already inside them.
  Wall lines (foundation walls, garage door, "other") are not roof edges and are never used for roof numbers.
- Canonical vertex ids (same as `roofgeom.synthetic.gable`), so edge keys stay stable across versions:
  `S0`,`S1` front (street-side) eave, `S0` at the left as seen from the street; `R0`,`R1` ridge; `N0`,`N1` back eave.
  Feet, x along the eave, y toward the back, z up from eave height.

## Inputs
- **Verified eave length**: a live `primary_scale` / `secondary_scale` reference on an eave edge (inches).
- **Verified pitch**: the live `pitch_inclinometer` reference (rise per 12).
- **Plan traces** (`input: "plan"`): polylines in any plan unit, each `{edgeClass, points}`; eaves need `side: "front" | "back"`.
  Needs both eaves and the ridge. Rakes are optional, but a provided rake that has one end on an eave corner must reach the ridge; otherwise the request is refused (`400 plan_rakeN_does_not_reach_ridge`) and nothing is guessed. Scale = eave length / eave trace length;
  depth = distance between the eave lines x scale.
- **Photo traces** (`input: "photo"`): pixel polylines tagged with a photo id. Square-on photos only: rakes on shot 3
  or 7 (gable ends), eave/ridge on shot 1 or 5. A gable photo needs both rakes. Depth = base width x (rake reference /
  mean rake pixels), so photo mode also needs a **rake length reference** (MN-04 `right_rake`). Shots 3 and 7 together
  must agree within 1%.

## Never guessed
Absent inputs go in `missing` (`eave_length_reference`, `pitch_reference`, `rake_length_reference`,
`front_eave_trace`, `back_eave_trace`, `ridge_trace`, `gable_photo_rake_traces`). Present inputs that do not fit the
model or disagree go in `blocking`. Either way the report is **PROVISIONAL**, no geometry is stored, and only numbers
fully fixed by present inputs are given under `partial` (for example eave and ridge LF, plan area). After a manual edit,
an edge more than 0.1% off its length reference, or a facet more than 0.01/12 off the pitch reference, makes the report
PROVISIONAL again with the reason. `verified` is always `false` here (MN-10 decides that).

| Check | Tolerance | Effect |
| --- | --- | --- |
| trace straightness | 1% of its length | blocking |
| plan eaves parallel / equal / aligned | 1 degree / 1% / 1% | blocking |
| ridge centred, parallel, as long as the eave | 1% of depth / 1 degree / 2% | blocking |
| eave references agree | 1% | blocking |
| plan depth vs 2 x rake reference / slope factor | warn > 1%, block > 2% | |
| photo: rakes meet / symmetric | 2% of base / 2% | blocking |
| photo-implied pitch vs verified pitch | warn > 0.5/12, block > 1/12 | |
| plan rake end off an eave corner | 2% of depth | warning |
| plan rake with one end on a corner that never reaches the ridge | 2% of depth | `400 plan_rakeN_does_not_reach_ridge` |

## Run the tests (from the repo root)
    python3 -m unittest discover -s gable-manual/tests -t gable-manual

Acceptance: `gablemanual/cases.py` holds ten synthetic gables (five plan, five photo; pitches 3 to 12; overhangs 0 to
2 ft; rotated and scaled plans; rolled photos; one or both gable ends) whose answers come from the closed-form
`roofgeom.synthetic.gable`. Each must match within the MN-02 gates (area and edge length 0.1%, pitch 0.01/12), both
here and end to end through the API (`scripts/gable-manual.test.mjs`). Traces are synthetic numbers; no image is read.

## Limits
- Simple symmetric gable only; hips, valleys, dormers, L-shapes, off-centre ridges and mixed pitch stay PROVISIONAL.
- Photo mode assumes square-on photos (no perspective correction); corner shots and extras are refused.
- Robustness to real hand-tracing noise and lens distortion is untested; the five field gables wait for real data.
- A deploy image that turns the flag on would need this directory and `geometry/` at `REPO_ROOT`, plus a Python interpreter (standard library only). No Dockerfile or Railway config is added here.
