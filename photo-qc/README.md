# photo-qc (MN-05): per-photo quality checks

Server-side Python that decides, per roof photo, whether it is good enough to measure from: blur, exposure, resolution and zoom,
EXIF presence, and overlap with the previous shot. Pure computation: no database, no network, no app wiring, no model downloads.

> **Everything measured here is on SYNTHETIC images generated in code.** The accuracy numbers show that each check implements its rule and
> where it flips. They are **not** evidence of accuracy on real house photos. All thresholds are PROPOSED starting points (doc 04 draft
> v0.1) and must be re-tuned on a labeled real pilot set. That needs a separate OK (no customer or JN photos were used or touched).

## Setup and run (one command each)

```bash
python3 -m venv /workspace/mn-p1/.venv
/workspace/mn-p1/.venv/bin/pip install -r photo-qc/requirements.txt      # exact pins, all permissive, see LICENSES.md

# tests (from the repo root; about 80 s: generates two synthetic labeled sets and a 12 MP timing run)
/workspace/mn-p1/.venv/bin/python -m unittest discover -s photo-qc/tests -t photo-qc

# accuracy + timing report (calibration set, held-out set, sensitivity sweeps, 12 MP timing); about 4 min
/workspace/mn-p1/.venv/bin/python photo-qc/scripts/accuracy_report.py [--json out.json] [--skip-timing] [--skip-sweeps] [--runs N]
```

Timing caveat: the synthetic 12 MP JPEGs are about 1.7 MB (real phone JPEGs are 2-5 MB), so real decode may be a little slower; ORB dominates (about 400 ms of about 470 ms).

```python
from photoqc import PhotoQC
qc = PhotoQC()                                   # thresholds from config/thresholds.json
results = qc.check_sequence([path1, path2, ...])  # shots in order; overlap is vs the previous readable shot
results[0].overall_status                         # "pass" | "warn" | "fail"
results[0].to_dict(); results[0].to_db_row()
```

## Checks (thresholds: `config/thresholds.json`, validated strictly; unknown keys are rejected)

| Check | Rule | Severity |
|---|---|---|
| blur | Laplacian variance of the 1600 px analysis image (mean luma normalised to 128) >= `min_laplacian_var`, and a directional guard `2*min(var_xx, var_yy)` >= `min_directional_var` (catches motion blur, which the plain variance misses) | fail |
| exposure | on a roof-region ROI (x 0.10-0.90, y 0.25-0.95 of the frame): clipped highlights (>=250) < 5%, mean luma >= 40, shadow pixels (<= 15, `shadow_level`) <= 40% | fail |
| resolution | long edge >= 3000 px and EXIF DigitalZoomRatio <= 1.01 | fail |
| lens | 35 mm-equivalent focal length within 22-30 mm (main lens); skipped when absent | fail |
| exif | focal length and pixel dimensions present | warn |
| overlap | vs previous shot: ORB features, ratio test + cross-check, RANSAC homography; needs >= 20 inliers **and** the inliers' convex hull must cover >= 20% of the frame | fail |

Overall status is `fail` if any check fails, else `warn` if any warns, else `pass`. An undecodable file is a `fail`, never an exception.
Photos are decoded once (JPEG draft mode, EXIF orientation applied) to a fixed 1600 px analysis image so scores do not depend on phone resolution.

## Design notes and caveats

- **ROI is a stand-in.** There is no roof segmenter yet; the exposure ROI is a fixed central-lower window. Sky above the ridge is mostly excluded.
- **Overlap uses a homography.** A roof is near-planar, so this is reasonable, but a fundamental-matrix model would be more robust for
  strongly 3-D scenes. The hull fraction is roughly 0.5-0.6x the true overlap on the synthetic pairs (features sit on the roof, not the sky), so
  `min_hull_fraction` 0.2 flips at roughly 40-50% real overlap in the sweep (40% flagged, 50% passes), a floor below doc 04's ~60% target, not the target itself. Inlier count
  alone cannot tell a small textured overlap from a large one, which is why the hull fraction was added.
- **Honest validation history.** The thresholds were set against calibration seed 20261201. A first held-out seed (777001) exposed two
  defects: a mislabeled borderline over-exposure image (gain 1.9 clipped 4.94%, under the 5% rule, so the generator now uses gains >= 2.3)
  and an overlap rule based on inlier count only (a ~8% overlap pair scored 27 inliers). The overlap fix changed the method (hull fraction);
  because that seed influenced the design it is no longer clean, so the reported and tested held-out set is a fresh seed (4242017) that was
  not looked at while designing. Sweeps in the report show where each check flips.
- **Determinism.** Synthetic sets are seeded (numpy `default_rng`); RANSAC uses a fixed seed. Images are generated at test time; no binaries are committed.
- **No OpenCV, no HEIC.** See `LICENSES.md`.

## `to_db_row()` -> `capture.photo_quality_checks`

Maps blur/exposure/resolution/lens/exif/overlap metrics and pass flags, `overall_status`, `fail_reasons`, `thresholds_version`, `processing_ms`.
NULL means not evaluated. `roof_edge_sides`, `sky_above_ridge`, `visibility_pass` are not implemented (see below). Nothing writes to the DB.

## Deferred

- HEIC/HEIF decode (needs pillow-heif/libheif, LGPL; JPEG and PNG only today). iPhone originals may need conversion or a licensing decision.
- Roof-visibility / coverage checks (`roof_edge_sides`, `sky_above_ridge`, `visibility_pass`) and a real roof-region segmenter.
- Real-photo threshold calibration on a labeled pilot set (needs a separate OK for the JN/QuickMeasure set); the accuracy figures are synthetic only.
- Fundamental-matrix overlap model; per-photo-type (ridge / eave / detail) thresholds.
- Wiring `to_db_row()` into the app or DB, and CI. This directory has no workflow.
