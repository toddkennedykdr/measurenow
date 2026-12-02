# eval/ - MN-07 evaluation harness and dataset registry

A black-box scorer for the manual-assisted gable output. Standard library only (Python 3.13 here); nothing to install.
It is not part of the app: no file under `server/`, `src/`, `scripts/`, `gable-manual/`, `geometry/`, no migration, flag
or environment variable is touched, and nothing here talks to the network, a database or JobNimbus.

## Run it (one command)

    python3 eval/run_eval.py --config eval/config.json --registry eval/fixtures/registry.csv \
        --pred eval/fixtures/pred.json --truth eval/fixtures/truth.json --out /workspace/mn-p1/eval-reports/fixture

Writes `<out>/report.md` and `<out>/report.json`. Same inputs give byte-identical reports (no clock, no randomness).
`--split all|train|heldout` picks which registry split the metric tables cover (default `all`); the G-Release check
always uses the held-out set. Exit code 2 and nothing written if an input is invalid. Validate a registry alone:

    python3 eval/validate_registry.py eval/registry.csv

Tests (from the repo root): `python3 -m unittest discover -s eval/tests -t eval`

## Which shape is evaluated

The **public** gable output, as of commit `1631abb` (the backend is identical at `28fa5a3`): either the API response of
`POST`/`GET /api/capture/sessions/:id/gable`, or the Export JSON (`schema: "measurenow.gable-export.v1"`, the harness
reads its `report` object). Only these fields are read: `status`, `verified`, `total_area_sqft`, `squares`,
`facets[].id`, `facets[].pitch_x12`, `edges[].key`, `edges[].class`, `edges[].length_ft`, `error` on a refusal, and the `missing` / `blocking` reason codes of an incomplete result.
An incomplete result's other numbers (`partial`, stray totals, edges) are **never read**. Nothing is imported from the
engine, `geometry/` or server code. `test_eval.py` scans `eval/` for that and for internal field names, but the guard is **static only**: it reads import statements and string constants, so a dynamic `__import__`, `importlib` call or `exec` would not be caught. Review, not the test, covers those. If the public
shape changes, bump the contract note in `run_eval.py` (`SHAPE`) and this paragraph.

## File formats

**Prediction file** (`measurenow.eval-pred.v1`): a list, or `{"records": [...]}`, of
`{"record_id", "response", "http_status"?, "processing_ms"?}`. `response` is the API response or the Export JSON as
received. `http_status` and `processing_ms` are measured by whoever calls the API, because the response itself carries
no timing.

**Truth file** (`measurenow.eval-truth.v1`): a list, or `{"records": [...]}`, of
`{"record_id", "total_area_sqft", "squares"?, "facets": [{"id", "pitch_x12"}], "edges": [{"key", "class", "length_ft"}]}`.
Truth edges and facets are matched to the prediction by the public `edges[].key` (`"A|B"`, direction ignored) and
`facets[].id`. The measurer maps field measurements onto those keys; a truth edge with no predicted edge of that key is
a miss. (Matching by key is the one assumption about the public shape beyond field names: the keys are the output's own
edge identifiers.) **A real truth file must map field measurements onto the public `edges[].key` and `facets[].id`**; the harness
does not guess a mapping, and an unmapped truth edge or facet counts as a miss. `facets` and `edges` are required and must be
non-empty in every truth record; a missing or empty list is an error (exit 2), never an empty default.

**Roof class** always comes from the registry row of the record, never from the prediction or the truth file.

An empty run is an error: no truth records, or none in the selected split, exits 2 with "no jobs".

Every record in the truth file must have a prediction and a registry row, and the reverse: a job with no result is an
error, never silently dropped. Registry rows with no truth are ignored (counted in the report).

## Outcomes

| Outcome | When |
|---|---|
| `complete` | response `status` is `complete` |
| `incomplete` | response `status` is `provisional` (the UI's "Incomplete") |
| `rejected` | `http_status` >= 400, or an `error` body with no `status` |

Anything else is a malformed input and raises (exit 2). A `complete` response without a positive `total_area_sqft`,
`facets` and `edges` also raises.

## Metric definitions

All metrics are computed per group: **overall** and each **roof class** present. "Accepted basis" uses only `complete`
jobs. "Intent-to-measure (ITT)" uses every job in the group and treats a refused job as a failure (06 section 3 asks for
both, so refusals are never dropped silently).

- **Percentile**: linear interpolation between closest ranks (type 7, the NumPy default). Sort n values ascending,
  `h = (n-1) x p/100`, `result = x[floor h] + (h - floor h) x (x[floor h + 1] - x[floor h])`. Median is p50; P90 is p90.
  Empty -> null. For n = 3, P90 sits 80% of the way from the 2nd to the 3rd value; with n = 30 it rests on about 3 roofs
  (06 says the same).
- **Area error**: `signed % = (predicted total_area_sqft - truth) x 100 / truth` on total *sloped* area. `abs %` is its
  absolute value.
  - *Median, P90, max* (abs %): accepted basis over complete jobs. Incomplete and rejected jobs are **excluded** from
    these and appear in the rates instead.
  - *Signed bias*: mean of the signed % over complete jobs (positive = over-measures). Not defined on the ITT basis.
  - *ITT median / P90 / max*: every job counts; an incomplete or rejected job's abs error is `+infinity`. If the
    percentile falls on (or between) refused jobs the value is **null** ("not reachable"), which is deliberate: more than
    half the jobs refused means no median exists.
- **Squares error**: same as area on `squares` when both prediction and truth have it (accepted basis only).
- **Edge-length pass rate**: per truth edge, pass when `|pred length - truth length| <= max(edge_tolerance_abs_ft,
  edge_tolerance_rel x truth length)` (defaults 1 ft and 5%, inclusive; `1e-9` of float slack). Rate = passes / truth edges,
  also split by edge class. Accepted basis counts the truth edges of complete jobs; ITT counts every truth edge, and the
  edges of an incomplete or rejected job are failures. A truth edge with no predicted edge of the same key fails.
- **Pitch pass rate**: per truth facet, pass when `|pred pitch_x12 - truth pitch_x12| <= pitch_tolerance_x12` (default
  0.5 rise per 12, inclusive). Same accepted / ITT bases and the same missing-facet rule.
- **Refusal-reason distribution** (06 section 3), overall and by roof class, from public codes only: a rejected job's `error` code
  (`http_<status>` if the body has none), and for an incomplete job every code in `missing` and `blocking` (each counts once
  for that job, so a job citing two codes appears twice and the shares can exceed the incomplete rate). Reported as counts and
  as a share of all jobs in the group. Codes that are not plain identifiers are bucketed as `unrecognized_code`.
- **Incomplete / rejection rate**: `incomplete / jobs`, `rejected / jobs`, and `(incomplete + rejected) / jobs`. The
  combined rate is the one the proposed cap applies to.
- **Verified label violations**: count of jobs whose `verified` is `true` on a result that is not complete (the only
  "unsupported verified" case visible from the public output; the engine always sends `false`).
- **Processing time**: from the envelope's `processing_ms`, over every job that has one (any outcome); p50, p90 (same
  percentile rule), max, and the number of jobs without a time.
- **Not built**: 95% bootstrap CIs, peak memory, capture time, recapture prompts, correction minutes, API cost (06
  lists them; they need data this harness does not yet receive).

## G-Release check

The report ends with the 06 G-Release (gable) criteria on the **held-out** records of `gate_roof_class`, using the
config thresholds: median and P90 area error, edge and pitch pass rates (accepted basis), the incomplete + rejected cap,
zero verified-label violations, and the held-out property count. Gate comparisons carry the same `1e-9` slack as the edge and
pitch tolerances (`<=` becomes `<= limit + 1e-9`, `>=` becomes `>= limit - 1e-9`), so an exact 3% error computed as
3.0000000000000067 passes `<= 3.0`. It is **informational**: thresholds are PROPOSED, and a
row whose threshold is TBD shows `TBD` and is not evaluated. An undefined metric (for example no accepted jobs) is `N/A`
and counts as not met.

## Thresholds: `config.json`

Every threshold has `value`, `status`, `unit` and `source`. All are **PROPOSED, not frozen**: the numbers come from 06
(area median 3%, P90 5%, edge `max(1 ft, 5%)` and 90%, pitch 0.5/12 and 90%, rejection cap 20%, held-out 30 properties).
Where 06 gives no number (area bias limit, processing time p50 and p90) the value is `null` with status `TBD`; none was
invented. The owner has said a few percent of area error is acceptable; that is context, not a threshold, and nothing
reads it. Moving a status to `FROZEN` is the owner's decision. The loader rejects a TBD with a value, or a value without
a status.

## Dataset registry: `registry.csv`

One row per record, columns: `record_id, property_id, roof_class, capture_device, photo_count, capture_conditions,
consent_flag, ground_truth_method, measurer, date, split, stress_subset, synthetic` (the 06 section 1 record fields; the
property id is a synthetic stand-in for the hashed id).

The validator is an **allowlist**, so free text cannot get in. Exactly what it enforces:

- the header is exactly those columns; no empty cell; no cell over 40 characters;
- `record_id` is `SYN-` plus 4 to 6 digits, `property_id` is `SYN-P` plus 4 to 6 digits, `record_id` is unique;
- `roof_class` is one of `config.json`'s `roof_classes`;
- `capture_device` (`none_synthetic`), `capture_conditions` (`synthetic` or one of the 06 stress conditions written as
  `synthetic_trees`, `_shade`, `_low_sun`, `_dark_shingles`, `_two_story`, `_addition`), `consent_flag`
  (`not_applicable_synthetic`), `ground_truth_method` (`analytic`), `measurer` (`analytic_generator`), `synthetic` (`yes`),
  `split` (`train` or `heldout`) and `stress_subset` (`yes` or `no`) are fixed enums in `registry.py`. A person name, an
  address or a phone number is rejected simply because it is not in the enum; adding a value is a reviewed code change;
- `photo_count` is 1 to 3 digits and `date` is a real calendar date `YYYY-MM-DD`;
- **split is by property**: one `property_id` on both sides is an error (both line numbers are named); the same property
  twice on one side is fine;
- before the allowlist, every cell except `date` is screened so the error says why: a run of 7 or more digits (digits
  split by spaces, dots, dashes, underscores, slashes or brackets still count, so `919-555-0100` and `919 555 0100`
  fail), an e-mail or web address, a job-system or measurement-vendor name (any case, with or without spaces or underscores:
  `Job Nimbus`, `job_nimbus`, `Quick Measure`, `Eagle View`, `CompanyCam`, `Xactimate`, `Hover`, `Nearmap`, `Pictometry`,
  `Roofr`, `GAF`, `JN`), or a street / PO-box pattern (a house number followed by a word, or a street word such as
  Street, Circle, Way, Place, Terrace, Pkwy, Hwy, PO Box). The date column is exempt from the digit-run screen only.
- an empty registry (header only) is an error.

**Every row is SYNTHETIC.** No real address, name, customer, JobNimbus or QuickMeasure/Hover/EagleView data is here. Real
rows need the owner's explicit OK first. `eval/registry.csv` holds 12 illustrative synthetic records (two properties have two records each, to exercise the property-level rule); `fixtures/registry.csv` is the 5-row acceptance fixture.

## Acceptance fixture

`fixtures/HAND_MATH.md` computes every metric of the 5-row fixture by hand; `tests/test_eval.py` asserts the harness
reproduces them (within 1e-9). The fixture exercises the API shape, the Export JSON shape, an incomplete job carrying stray
numbers, a refusal, two roof classes, an edge key sent in reverse, and tolerances hit exactly.
