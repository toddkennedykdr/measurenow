# Hand-computed metrics for the 5-row synthetic fixture

Files: `registry.csv`, `truth.json`, `pred.json` in this folder. All rows are SYNTHETIC. The test
`eval/tests/test_eval.py::HandMath` asserts every number below to within 1e-9 (it hard-codes the values from this page;
it does not recompute them). Tolerances are the PROPOSED defaults in `eval/config.json`: edge `max(1 ft, 5% of truth)`,
pitch `0.5` rise per 12, both inclusive (`<=`).

## The five jobs

| Job | Class | Split | What the prediction is | Time |
|---|---|---|---|---|
| SYN-0001 | gable | heldout | complete (API shape) | 1200 ms |
| SYN-0002 | gable | heldout | complete (API shape) | 800 ms |
| SYN-0003 | hip | train | complete (Export JSON shape, numbers are in `report`) | 2000 ms |
| SYN-0004 | gable | heldout | **incomplete** (`provisional`) citing two public reason codes: `missing: ["pitch_reference"]` and `blocking: [{"code": "ridge_not_centered"}]`. It also carries stray numbers (area 99999, a facet, an edge, a `partial` block) that must be ignored | 1500 ms |
| SYN-0005 | gable | heldout | **rejected** (HTTP 400, body `{"error": "plan_rake1_does_not_reach_ridge"}`) | 100 ms |

## 1. Area error (signed % = (pred - truth) x 100 / truth)

| Job | truth | pred | signed % | abs % |
|---|---|---|---|---|
| SYN-0001 | 2000 | 2040 | (40 x 100)/2000 = **+2.0** | 2.0 |
| SYN-0002 | 1600 | 1552 | (-48 x 100)/1600 = **-3.0** | 3.0 |
| SYN-0003 | 3000 | 3150 | (150 x 100)/3000 = **+5.0** | 5.0 |
| SYN-0004 | 1800 | not read (incomplete) | none | none |
| SYN-0005 | 2200 | not read (rejected) | none | none |

Squares are `area / 100` here, so the squares errors equal the area errors.

Percentile rule (type 7): sort, `h = (n-1) x p/100`, interpolate between `x[floor h]` and `x[floor h + 1]`.

**Accepted basis** (complete jobs only):

- overall, n = 3, abs sorted `[2, 3, 5]`: median h = 1 -> **3.0**; P90 h = 1.8 -> 3 + 0.8 x (5 - 3) = **4.6**; max **5.0**; bias = (2 - 3 + 5)/3 = **1.333333...**
- gable, n = 2, abs `[2, 3]`: median h = 0.5 -> **2.5**; P90 h = 0.9 -> 2 + 0.9 x 1 = **2.9**; max **3.0**; bias = (2 - 3)/2 = **-0.5**
- hip, n = 1, abs `[5]`: median **5.0**, P90 **5.0**, max **5.0**, bias **+5.0**

**Intent-to-measure basis** (every job counts; a refused job's error is infinite):

- overall, n = 5, `[2, 3, 5, inf, inf]`: median h = 2 -> **5.0**; P90 h = 3.6 sits between two infinite values -> **null**
- gable, n = 4, `[2, 3, inf, inf]`: median h = 1.5 -> between 3 and inf -> **null**; P90 h = 2.7 -> **null**
- hip, n = 1: **5.0** and **5.0**

## 2. Rates

| Group | jobs | complete | incomplete | rejected | incomplete rate | rejected rate | incomplete + rejected |
|---|---|---|---|---|---|---|---|
| overall | 5 | 3 | 1 | 1 | 1/5 = 0.2 | 1/5 = 0.2 | 2/5 = **0.4** |
| gable | 4 | 2 | 1 | 1 | 0.25 | 0.25 | 2/4 = **0.5** |
| hip | 1 | 1 | 0 | 0 | 0 | 0 | **0** |

Verified label on a non-complete result: 0 in every group.

## 3. Edge-length pass rate (pass when |pred - truth| <= max(1, 0.05 x truth))

| Job | edge (class) | truth | tolerance | pred | error | pass |
|---|---|---|---|---|---|---|
| 0001 | S0\|S1 (eave) | 40 | max(1, 2.0) = 2.0 | 41.5 | 1.5 | yes |
| 0001 | S0\|R0 (rake) | 18 | max(1, 0.9) = 1.0 | 19.2 | 1.2 | no |
| 0001 | R0\|R1 (ridge) | 40 | 2.0 | 40.0 | 0 | yes |
| 0002 | S0\|S1 (eave) | 30 | 1.5 | 32.0 | 2.0 | no |
| 0002 | S0\|R0 (rake) | 20 | max(1, 1.0) = 1.0 | 20.5 | 0.5 | yes |
| 0002 | R0\|R1 (ridge) | 30 | 1.5 | 31.5 | 1.5 | yes (exactly on the limit, inclusive) |
| 0003 | A\|B (eave) | 50 | 2.5 | 50.4 (key sent as `B\|A`) | 0.4 | yes |
| 0003 | B\|C (hip) | 20 | 1.0 | 21.5 | 1.5 | no |
| 0003 | C\|D (ridge) | 25 | 1.25 | 25.0 | 0 | yes |
| 0004, 0005 | 3 edges each | | | none (not complete) | | no x 6 |

- Accepted, overall: passes 2 + 2 + 2 = 6 of 9 -> **0.6667**. By class: eave 2/3, rake 1/2, ridge 3/3, hip 0/1.
- Accepted, gable (0001, 0002): 4 of 6 -> **0.6667**. Eave 1/2, rake 1/2, ridge 2/2.
- Accepted, hip (0003): 2 of 3 -> **0.6667**.
- Intent-to-measure, overall: 6 pass of 15 edges -> **0.4**. Gable: 4 of 12 -> **0.3333**. Hip: 2 of 3.

## 4. Pitch pass rate (truth: 6/12 on both gable facets, 8/12 on each hip facet; pass when |error| <= 0.5)

| Job | facet | pred | error | pass |
|---|---|---|---|---|
| 0001 | south | 6.3 | 0.3 | yes |
| 0001 | north | 5.6 | 0.4 | yes |
| 0002 | south | 6.5 | 0.5 | yes (on the limit) |
| 0002 | north | 7.0 | 1.0 | no |
| 0003 | f1 | 8.0 | 0 | yes |
| 0003 | f2 | 8.4 | 0.4 | yes |
| 0003 | f3 | 7.4 | 0.6 | no |
| 0003 | f4 | 8.5 | 0.5 | yes (on the limit) |
| 0004, 0005 | 2 facets each | none | | no x 4 |

- Accepted, overall: 2 + 1 + 3 = 6 of 8 -> **0.75**. Gable: 3 of 4 = **0.75**. Hip: 3 of 4 = **0.75**.
- Intent-to-measure, overall: 6 of 12 -> **0.5**. Gable: 3 of 8 -> **0.375**. Hip: **0.75**.

## 5. Processing time (all jobs that report a time, any outcome; same percentile rule)

- overall `[100, 800, 1200, 1500, 2000]`: p50 h = 2 -> **1200**; p90 h = 3.6 -> 1500 + 0.6 x 500 = **1800**; max **2000**
- gable `[100, 800, 1200, 1500]`: p50 h = 1.5 -> 800 + 0.5 x 400 = **1000**; p90 h = 2.7 -> 1200 + 0.7 x 300 = **1410**; max **1500**
- hip `[2000]`: p50 = p90 = max = **2000**

## 6. Refusal-reason distribution (06 section 3)

Only the public codes are read: a rejected job's `error`, an incomplete job's `missing` and `blocking` codes. A job that
cites two codes counts once under each, so the shares can add up to more than the incomplete rate.

| Group | Outcome | Reason code | Jobs | Share of the group's jobs |
|---|---|---|---|---|
| overall (5 jobs) | rejected | `plan_rake1_does_not_reach_ridge` | 1 | 1/5 = **20%** |
| overall | incomplete | `pitch_reference` | 1 | 1/5 = **20%** |
| overall | incomplete | `ridge_not_centered` | 1 | 1/5 = **20%** |
| gable (4 jobs) | rejected | `plan_rake1_does_not_reach_ridge` | 1 | 1/4 = **25%** |
| gable | incomplete | `pitch_reference` | 1 | 1/4 = **25%** |
| gable | incomplete | `ridge_not_centered` | 1 | 1/4 = **25%** |
| hip (1 job) | none | | 0 | 0 |

Check: overall incomplete 1 job (0.2) and rejected 1 job (0.2), as in section 2; the two incomplete codes belong to the
same single job.

## 7. G-Release check (gable class, held-out jobs = 0001, 0002, 0004, 0005; same numbers as the gable column)

Gates compare with a 1e-9 slack (an exact 3% error passes `<= 3.0`). Median 2.5 <= 3.0 PASS; P90 2.9 <= 5.0 PASS; edge pass 0.6667 >= 0.9 FAIL; pitch pass 0.75 >= 0.9 FAIL;
incomplete + rejected 0.5 <= 0.2 FAIL; verified-label count 0 <= 0 PASS; held-out properties 4 >= 30 FAIL;
overall **NOT MET**. Bias and processing-time limits are TBD in `config.json` (06 gives none) and are not evaluated.
