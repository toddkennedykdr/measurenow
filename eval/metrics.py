"""MN-07 evaluation metrics. Standard library only.

Black box: this module reads ONLY the public gable output (the API response, or the Export JSON's `report`):
`status`, `verified`, `total_area_sqft`, `squares`, `facets[].id/pitch_x12`, `edges[].key/class/length_ft`, and an
`error` string on a refusal. It never imports engine, geometry or server code and never reads internal fields
(partial numbers, vertices, provenance, traces, graph). See README.md for every definition.
"""
import math
import re

INF = float("inf")
EPS = 1e-9  # float dust allowed on the "<= tolerance" comparisons (units: ft, or rise per 12)

OUTCOMES = ("complete", "incomplete", "rejected")
EXPORT_SCHEMA = "measurenow.gable-export.v1"


class EvalInputError(ValueError):
    """A prediction, truth or config file does not match its documented shape."""


# ------------------------------------------------------------------ statistics

def percentile(values, p):
    """Linear interpolation between closest ranks (Hyndman-Fan type 7, the NumPy default).

    h = (n - 1) * p / 100; result = x[floor(h)] + (h - floor(h)) * (x[floor(h) + 1] - x[floor(h)]) on the sorted values.
    Returns None for an empty list. `inf` entries are allowed: if the interpolation needs an `inf` neighbour with a
    non-zero weight the result is None ("the percentile falls on a refused job").
    """
    xs = sorted(values)
    n = len(xs)
    if n == 0:
        return None
    h = (n - 1) * p / 100.0
    lo = int(math.floor(h))
    frac = h - lo
    if frac <= 1e-12 or lo + 1 >= n:
        r = xs[lo]
    else:
        r = xs[lo] + frac * (xs[lo + 1] - xs[lo]) if xs[lo + 1] != INF and xs[lo] != INF else INF
    return None if r == INF else r


def _mean(xs):
    return sum(xs) / len(xs) if xs else None


def signed_pct(pred, truth):
    return (pred - truth) * 100.0 / truth


def _num(v):
    return isinstance(v, (int, float)) and not isinstance(v, bool) and math.isfinite(v)


CODE_RE = re.compile(r"^[A-Za-z0-9_.:\-]{1,80}$")


def _code(v):
    """A public reason code (a string, or an object with a string `code`), or None. Anything odd is bucketed, never echoed."""
    if isinstance(v, dict):
        v = v.get("code")
    if isinstance(v, str):
        return v if CODE_RE.match(v) else "unrecognized_code"
    return None


def refusal_reasons(outcome, report, http):
    """Why a job was not complete, from public fields only, as a sorted list of distinct codes.

    rejected   -> the `error` code of the refusal (or `http_<status>` when the body has none)
    incomplete -> every code in `missing` and in `blocking` (a job can cite several; each counts once for that job)
    complete   -> []
    """
    if outcome == "complete":
        return []
    codes = set()
    if outcome == "rejected":
        e = _code(report.get("error"))
        codes.add(e if e else (f"http_{http}" if isinstance(http, int) and http >= 400 else "no_reason_given"))
    else:
        for key in ("missing", "blocking"):
            items = report.get(key)
            for it in items if isinstance(items, list) else []:
                c = _code(it)
                if c:
                    codes.add(c)
        if not codes:
            codes.add("no_reason_given")
    return sorted(codes)


# ------------------------------------------------------------------ input normalisation

def normalise_prediction(rec):
    """One prediction envelope -> {record_id, outcome, report, processing_ms, verified_violation}.

    Envelope: {"record_id", "response", "http_status"?, "processing_ms"?}. `response` is the gable API response or the
    Export JSON. Outcome: `rejected` (HTTP >= 400, or an `error` body with no status), `incomplete`
    (status "provisional"), `complete` (status "complete"). Anything else is malformed and raises.
    """
    if not isinstance(rec, dict) or not isinstance(rec.get("record_id"), str):
        raise EvalInputError("prediction record needs a string record_id")
    rid = rec["record_id"]
    resp = rec.get("response")
    http = rec.get("http_status")
    if http is not None and not (isinstance(http, int) and not isinstance(http, bool)):
        raise EvalInputError(f"{rid}: http_status must be an integer or null")
    pm = rec.get("processing_ms")
    if pm is not None and not (_num(pm) and pm >= 0):
        raise EvalInputError(f"{rid}: processing_ms must be a number >= 0 or null")
    if not isinstance(resp, dict):
        raise EvalInputError(f"{rid}: response must be a JSON object")
    report = resp.get("report") if resp.get("schema") == EXPORT_SCHEMA else resp
    if not isinstance(report, dict):
        raise EvalInputError(f"{rid}: export response has no report object")
    status = report.get("status")
    if (http is not None and http >= 400) or (status is None and isinstance(report.get("error"), str)):
        outcome = "rejected"
    elif status == "complete":
        outcome = "complete"
    elif status == "provisional":
        outcome = "incomplete"
    else:
        raise EvalInputError(f"{rid}: response has no usable status (expected complete, provisional or an error)")
    if outcome == "complete":
        if not (_num(report.get("total_area_sqft")) and report["total_area_sqft"] > 0):
            raise EvalInputError(f"{rid}: complete response without a positive total_area_sqft")
        if not isinstance(report.get("facets"), list) or not isinstance(report.get("edges"), list):
            raise EvalInputError(f"{rid}: complete response without facets and edges lists")
        if report.get("squares") is not None and not _num(report["squares"]):
            raise EvalInputError(f"{rid}: squares must be a number")
    return {
        "record_id": rid, "outcome": outcome, "report": report, "processing_ms": pm,
        "reasons": refusal_reasons(outcome, report, http),
        # a "verified" label on anything that is not a complete result is unsupported (06 G-Release)
        "verified_violation": bool(report.get("verified") is True and outcome != "complete"),
    }


def edge_key(k):
    """Edge keys are 'A|B'; direction does not matter."""
    if not isinstance(k, str) or k.count("|") != 1 or not all(k.split("|")):
        raise EvalInputError(f"bad edge key {k!r} (expected 'A|B')")
    return "|".join(sorted(k.split("|")))


def normalise_truth(rec):
    """Truth record: {record_id, total_area_sqft, squares?, facets:[{id,pitch_x12}], edges:[{key,class,length_ft}]}.
    `facets` and `edges` are required and non-empty."""
    if not isinstance(rec, dict) or not isinstance(rec.get("record_id"), str):
        raise EvalInputError("truth record needs a string record_id")
    rid = rec["record_id"]
    a = rec.get("total_area_sqft")
    if not (_num(a) and a > 0):
        raise EvalInputError(f"{rid}: truth total_area_sqft must be a positive number")
    sq = rec.get("squares")
    if sq is not None and not (_num(sq) and sq > 0):
        raise EvalInputError(f"{rid}: truth squares must be a positive number")
    for key in ("facets", "edges"):
        if key not in rec:
            raise EvalInputError(f"{rid}: truth record has no {key} (required; it is never defaulted to an empty list)")
    facets, edges = rec["facets"], rec["edges"]
    if not isinstance(facets, list) or not isinstance(edges, list):
        raise EvalInputError(f"{rid}: truth facets and edges must be lists")
    if not facets or not edges:
        raise EvalInputError(f"{rid}: truth needs at least one facet and one edge (an empty list would silently shrink the pass-rate denominators)")
    seen_f, seen_e = set(), set()
    out_f, out_e = [], []
    for f in facets:
        if not (isinstance(f, dict) and isinstance(f.get("id"), str) and _num(f.get("pitch_x12"))):
            raise EvalInputError(f"{rid}: truth facet needs id and numeric pitch_x12")
        if f["id"] in seen_f:
            raise EvalInputError(f"{rid}: duplicate truth facet {f['id']}")
        seen_f.add(f["id"]); out_f.append((f["id"], float(f["pitch_x12"])))
    for e in edges:
        if not (isinstance(e, dict) and isinstance(e.get("class"), str) and _num(e.get("length_ft")) and e["length_ft"] > 0):
            raise EvalInputError(f"{rid}: truth edge needs key, class and positive length_ft")
        k = edge_key(e.get("key"))
        if k in seen_e:
            raise EvalInputError(f"{rid}: duplicate truth edge {k}")
        seen_e.add(k); out_e.append((k, e["class"], float(e["length_ft"])))
    return {"record_id": rid, "area": float(a), "squares": None if sq is None else float(sq), "facets": out_f, "edges": out_e}


# ------------------------------------------------------------------ per-record scoring

def score_record(pred, truth, tol):
    """Everything that is scored for one job. `tol` = {edge_abs_ft, edge_rel, pitch_x12}.

    For a complete job: area/squares error and a pass/fail per truth edge and per truth facet.
    For an incomplete or rejected job: no numbers are read at all (never the response's partial values); its truth
    edges and facets are still listed with pass=False so the intent-to-measure basis can count them as failures.
    """
    done = pred["outcome"] == "complete"
    rep = pred["report"]
    s = {"record_id": pred["record_id"], "outcome": pred["outcome"], "processing_ms": pred["processing_ms"],
         "verified_violation": pred["verified_violation"], "reasons": pred["reasons"], "area_signed_pct": None, "squares_signed_pct": None,
         "edges": [], "facets": []}
    if done:
        s["area_signed_pct"] = signed_pct(float(rep["total_area_sqft"]), truth["area"])
        if truth["squares"] is not None and rep.get("squares") is not None:
            s["squares_signed_pct"] = signed_pct(float(rep["squares"]), truth["squares"])
        pe = {}
        for e in rep["edges"]:
            if isinstance(e, dict) and _num(e.get("length_ft")):
                pe[edge_key(e.get("key"))] = float(e["length_ft"])
        pf = {f["id"]: f["pitch_x12"] for f in rep["facets"] if isinstance(f, dict) and _num(f.get("pitch_x12"))}
    else:
        pe, pf = {}, {}
    for k, cls, tl in truth["edges"]:
        limit = max(tol["edge_abs_ft"], tol["edge_rel"] * tl)
        if k in pe:
            err = pe[k] - tl
            ok = abs(err) <= limit + EPS
        else:
            err, ok = None, False  # no predicted edge with that key: a miss
        s["edges"].append({"key": k, "class": cls, "pass": ok, "error_ft": err, "tolerance_ft": limit})
    for fid, tp in truth["facets"]:
        if fid in pf:
            err = pf[fid] - tp
            ok = abs(err) <= tol["pitch_x12"] + EPS
        else:
            err, ok = None, False
        s["facets"].append({"id": fid, "pass": ok, "error_x12": err})
    return s


# ------------------------------------------------------------------ aggregation

def _rate(n_pass, n):
    return None if n == 0 else n_pass / n


def _err_stats(signed):
    ab = [abs(x) for x in signed]
    return {"n": len(signed), "median_abs_pct": percentile(ab, 50), "p90_abs_pct": percentile(ab, 90),
            "max_abs_pct": max(ab) if ab else None, "bias_signed_pct": _mean(signed)}


def _err_stats_itt(signed, n_total):
    """Intent-to-measure: every job counts; a refused job's error is +infinity. Percentiles that land on one are null."""
    ab = [abs(x) for x in signed] + [INF] * (n_total - len(signed))
    mx = max(ab) if ab else None
    return {"n": n_total, "n_refused_counted_as_infinite": n_total - len(signed),
            "median_abs_pct": percentile(ab, 50), "p90_abs_pct": percentile(ab, 90),
            "max_abs_pct": None if mx == INF else mx}


def _pass_stats(rows, include):
    sel = [r for r in rows if include(r)]
    by = {}
    for r in sel:
        c = by.setdefault(r["class"], [0, 0])
        c[0] += 1 if r["pass"] else 0
        c[1] += 1
    n_pass = sum(1 for r in sel if r["pass"])
    return {"n": len(sel), "n_pass": n_pass, "pass_rate": _rate(n_pass, len(sel)),
            "by_class": {k: {"n": v[1], "n_pass": v[0], "pass_rate": _rate(v[0], v[1])} for k, v in sorted(by.items())}}


def aggregate(scores):
    """Metrics for one group of scored jobs (overall or one roof class)."""
    n = len(scores)
    comp = [s for s in scores if s["outcome"] == "complete"]
    inc = sum(1 for s in scores if s["outcome"] == "incomplete")
    rej = sum(1 for s in scores if s["outcome"] == "rejected")
    area = [s["area_signed_pct"] for s in comp]
    sq = [s["squares_signed_pct"] for s in comp if s["squares_signed_pct"] is not None]
    edge_rows = [dict(e, done=(s["outcome"] == "complete")) for s in scores for e in s["edges"]]
    facet_rows = [dict(f, **{"class": f["id"], "done": (s["outcome"] == "complete")}) for s in scores for f in s["facets"]]
    # pitch has no "class": by_class is by facet id only inside the pass stats; drop it from the output
    times = [s["processing_ms"] for s in scores if s["processing_ms"] is not None]
    pitch_acc, pitch_itt = _pass_stats(facet_rows, lambda r: r["done"]), _pass_stats(facet_rows, lambda r: True)
    for d in (pitch_acc, pitch_itt):
        d.pop("by_class")
    reasons = {"rejected": {}, "incomplete": {}}
    for s_ in scores:
        if s_["outcome"] in reasons:
            for code in s_["reasons"]:
                reasons[s_["outcome"]][code] = reasons[s_["outcome"]].get(code, 0) + 1
    refusal = {o: {c: {"n_jobs": k, "share_of_all_jobs": _rate(k, n)} for c, k in sorted(d.items())} for o, d in reasons.items()}
    return {
        "refusal_reasons": refusal,
        "n_records": n, "n_complete": len(comp), "n_incomplete": inc, "n_rejected": rej,
        "incomplete_rate": _rate(inc, n), "rejected_rate": _rate(rej, n), "incomplete_or_rejected_rate": _rate(inc + rej, n),
        "verified_label_violations": sum(1 for s in scores if s["verified_violation"]),
        "area_accepted": _err_stats(area), "area_itt": _err_stats_itt(area, n),
        "squares_accepted": _err_stats(sq),
        "edge_length_accepted": _pass_stats(edge_rows, lambda r: r["done"]),
        "edge_length_itt": _pass_stats(edge_rows, lambda r: True),
        "pitch_accepted": pitch_acc, "pitch_itt": pitch_itt,
        "processing_ms": {"n": len(times), "n_missing": n - len(times), "p50": percentile(times, 50),
                          "p90": percentile(times, 90), "max": max(times) if times else None},
    }
