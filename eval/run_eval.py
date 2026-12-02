#!/usr/bin/env python3
"""MN-07 one-command evaluation report (standard library only, black box).

  python3 eval/run_eval.py --config eval/config.json --registry eval/fixtures/registry.csv \\
      --pred eval/fixtures/pred.json --truth eval/fixtures/truth.json --out /workspace/mn-p1/eval-reports/fixture

Writes <out>/report.json and <out>/report.md. Deterministic: the same inputs give byte-identical reports.
Exit codes: 0 report written, 2 an input file is invalid (nothing is written).
"""
import argparse
import hashlib
import json
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import config as cfgmod  # noqa: E402
import metrics  # noqa: E402
import registry as regmod  # noqa: E402

SHAPE = {
    "targets": "the gable API response (POST/GET /api/capture/sessions/:id/gable) or the Export JSON "
               "(schema measurenow.gable-export.v1, its `report` object)",
    "contract_version": "as of 1631abb (backend identical at 28fa5a3)",
    "fields_read": ["status", "verified", "total_area_sqft", "squares", "facets[].id", "facets[].pitch_x12",
                    "edges[].key", "edges[].class", "edges[].length_ft", "error (refusals)",
                    "missing[] and blocking[] codes (why a result is incomplete)"],
}


def sha256(path):
    h = hashlib.sha256()
    with open(path, "rb") as fh:
        h.update(fh.read())
    return h.hexdigest()


def load_records(path, what):
    with open(path, encoding="utf-8") as fh:
        data = json.load(fh)
    recs = data.get("records") if isinstance(data, dict) else data
    if not isinstance(recs, list):
        raise metrics.EvalInputError(f"{what} file must be a list of records or an object with a records list")
    return recs


def build(cfg, reg_rows, pred_recs, truth_recs, split="all"):
    cls_of = {r["record_id"]: r for r in reg_rows}
    truths, preds = {}, {}
    for t in truth_recs:
        n = metrics.normalise_truth(t)
        if n["record_id"] in truths:
            raise metrics.EvalInputError(f"duplicate truth record {n['record_id']}")
        truths[n["record_id"]] = n
    for p in pred_recs:
        n = metrics.normalise_prediction(p)
        if n["record_id"] in preds:
            raise metrics.EvalInputError(f"duplicate prediction record {n['record_id']}")
        preds[n["record_id"]] = n
    if not truths:
        raise metrics.EvalInputError("no jobs: the truth file has no records, so there is nothing to evaluate")
    unknown = sorted(set(truths) - set(cls_of))
    if unknown:
        raise metrics.EvalInputError(f"truth records not in the registry: {', '.join(unknown)}")
    if set(preds) != set(truths):
        raise metrics.EvalInputError(
            f"predictions and truth must cover the same records (missing prediction: {sorted(set(truths) - set(preds))}; "
            f"prediction without truth: {sorted(set(preds) - set(truths))}). A job with no result is not dropped silently.")
    tol = {"edge_abs_ft": cfgmod.value(cfg, "edge_tolerance_abs_ft"), "edge_rel": cfgmod.value(cfg, "edge_tolerance_rel"),
           "pitch_x12": cfgmod.value(cfg, "pitch_tolerance_x12")}
    scored = []
    for rid in sorted(truths):
        reg = cls_of[rid]
        s = metrics.score_record(preds[rid], truths[rid], tol)
        s.update(roof_class=reg["roof_class"], split=reg["split"], property_id=reg["property_id"])
        scored.append(s)
    chosen = [s for s in scored if split == "all" or s["split"] == split]
    if not chosen:
        raise metrics.EvalInputError(f"no jobs: none of the {len(scored)} truth records is in the {split!r} split")
    groups = {"overall": metrics.aggregate(chosen)}
    by_class = {}
    for c in cfg["roof_classes"]:
        sub = [s for s in chosen if s["roof_class"] == c]
        if sub:
            by_class[c] = metrics.aggregate(sub)
    gate_cls = cfg["gate_roof_class"]
    gate_sub = [s for s in scored if s["split"] == "heldout" and s["roof_class"] == gate_cls]
    return {
        "split_selected": split,
        "counts": {"registry_rows": len(reg_rows), "registry_rows_without_truth": len(reg_rows) - len(truths),
                   "records_scored": len(chosen),
                   "records_by_split": {k: sum(1 for s in scored if s["split"] == k) for k in regmod.SPLITS}},
        "overall": groups["overall"], "by_roof_class": by_class,
        "gate": gate_eval(cfg, gate_sub, gate_cls),
    }


def _check(name, cfgkey, cfg, observed, op, blocking=True, note=""):
    t = cfg["thresholds"][cfgkey]
    row = {"criterion": name, "threshold_key": cfgkey, "threshold": t["value"], "threshold_status": t["status"],
           "observed": observed, "blocking": blocking, "note": note}
    if t["value"] is None:
        row["result"] = "TBD"
    elif observed is None:
        row["result"] = "N/A"
    else:
        # gates carry the same documented slack as the edge and pitch tolerances (metrics.EPS = 1e-9), so an exact 3%
        # error that computes as 3.0000000000000067 still passes "<= 3.0"
        lim, eps = t["value"], metrics.EPS
        row["result"] = "PASS" if (observed <= lim + eps if op == "<=" else observed >= lim - eps) else "FAIL"
    return row


def gate_eval(cfg, subset, cls):
    """G-Release (gable) criteria on the HELD-OUT records of the gate class, accepted basis for the accuracy rows."""
    if not subset:
        return {"roof_class": cls, "set": "heldout", "n_records": 0, "n_properties": 0, "rows": [],
                "overall": "NOT MET (no held-out records of this class)", "informational_only": True}
    m = metrics.aggregate(subset)
    props = len({s["property_id"] for s in subset})
    rows = [
        _check("held-out properties (minimum)", "heldout_properties_min", cfg, props, ">=", note="distinct properties in the held-out set of this class"),
        _check("held-out properties (recommended)", "heldout_properties_recommended", cfg, props, ">=", blocking=False),
        _check("median absolute area error % (accepted jobs)", "area_median_abs_pct_max", cfg, m["area_accepted"]["median_abs_pct"], "<="),
        _check("P90 absolute area error % (accepted jobs)", "area_p90_abs_pct_max", cfg, m["area_accepted"]["p90_abs_pct"], "<="),
        _check("edge-length pass rate (accepted jobs)", "edge_pass_rate_min", cfg, m["edge_length_accepted"]["pass_rate"], ">="),
        _check("pitch pass rate (accepted jobs)", "pitch_pass_rate_min", cfg, m["pitch_accepted"]["pass_rate"], ">="),
        _check("incomplete + rejected rate", "incomplete_or_rejected_rate_max", cfg, m["incomplete_or_rejected_rate"], "<="),
        _check("verified label on a non-complete result", "verified_label_violations_max", cfg, m["verified_label_violations"], "<="),
        _check("median area error % (stretch, tracked)", "area_median_abs_pct_stretch", cfg, m["area_accepted"]["median_abs_pct"], "<=", blocking=False),
        _check("signed area bias % (absolute value)", "area_bias_abs_pct_max", cfg, None if m["area_accepted"]["bias_signed_pct"] is None else abs(m["area_accepted"]["bias_signed_pct"]), "<=", blocking=False),
        _check("processing time p50 ms", "processing_p50_ms_max", cfg, m["processing_ms"]["p50"], "<=", blocking=False),
        _check("processing time p90 ms", "processing_p90_ms_max", cfg, m["processing_ms"]["p90"], "<=", blocking=False),
    ]
    met = all(r["result"] == "PASS" for r in rows if r["blocking"])
    return {"roof_class": cls, "set": "heldout", "n_records": len(subset), "n_properties": props, "metrics": m, "rows": rows,
            "overall": "ALL BLOCKING PROPOSED CRITERIA MET" if met else "NOT MET", "informational_only": True}


# ------------------------------------------------------------------ rendering

def f(v, nd=3, suffix=""):
    return "n/a" if v is None else f"{v:.{nd}f}{suffix}"


def rate(d):
    return "n/a" if d["pass_rate"] is None else f"{d['pass_rate'] * 100:.1f}% ({d['n_pass']}/{d['n']})"


def group_table(groups):
    names = list(groups)
    head = "| Metric | " + " | ".join(names) + " |\n|---|" + "---|" * len(names) + "\n"
    rows = [
        ("Jobs", lambda g: str(g["n_records"])),
        ("Complete / Incomplete / Rejected", lambda g: f"{g['n_complete']} / {g['n_incomplete']} / {g['n_rejected']}"),
        ("Incomplete + rejected rate", lambda g: f(None if g['incomplete_or_rejected_rate'] is None else g['incomplete_or_rejected_rate'] * 100, 1, "%")),
        ("Verified label on a non-complete result", lambda g: str(g["verified_label_violations"])),
        ("Area abs error, median (accepted)", lambda g: f(g["area_accepted"]["median_abs_pct"], 3, "%")),
        ("Area abs error, P90 (accepted)", lambda g: f(g["area_accepted"]["p90_abs_pct"], 3, "%")),
        ("Area abs error, max (accepted)", lambda g: f(g["area_accepted"]["max_abs_pct"], 3, "%")),
        ("Area signed bias (accepted)", lambda g: f(g["area_accepted"]["bias_signed_pct"], 3, "%")),
        ("Area abs error, median (intent-to-measure)", lambda g: f(g["area_itt"]["median_abs_pct"], 3, "%")),
        ("Area abs error, P90 (intent-to-measure)", lambda g: f(g["area_itt"]["p90_abs_pct"], 3, "%")),
        ("Squares abs error, median (accepted)", lambda g: f(g["squares_accepted"]["median_abs_pct"], 3, "%")),
        ("Squares abs error, P90 (accepted)", lambda g: f(g["squares_accepted"]["p90_abs_pct"], 3, "%")),
        ("Edge-length pass rate (accepted)", lambda g: rate(g["edge_length_accepted"])),
        ("Edge-length pass rate (intent-to-measure)", lambda g: rate(g["edge_length_itt"])),
        ("Pitch pass rate (accepted)", lambda g: rate(g["pitch_accepted"])),
        ("Pitch pass rate (intent-to-measure)", lambda g: rate(g["pitch_itt"])),
        ("Processing time p50 (ms)", lambda g: f(g["processing_ms"]["p50"], 1)),
        ("Processing time p90 (ms)", lambda g: f(g["processing_ms"]["p90"], 1)),
        ("Processing time max (ms) / jobs without a time", lambda g: f"{f(g['processing_ms']['max'], 1)} / {g['processing_ms']['n_missing']}"),
    ]
    return head + "".join(f"| {n} | " + " | ".join(fn(groups[k]) for k in names) + " |\n" for n, fn in rows)


def reason_table(groups):
    out = "| Group | Outcome | Reason code | Jobs | % of the group's jobs |\n|---|---|---|---|---|\n"
    n = 0
    for gname, g in groups.items():
        for outcome in ("rejected", "incomplete"):
            for code, d in g["refusal_reasons"][outcome].items():
                out += f"| {gname} | {outcome} | `{code}` | {d['n_jobs']} | {d['share_of_all_jobs'] * 100:.1f}% |\n"
                n += 1
    return out if n else "No incomplete or rejected jobs.\n"


def edge_class_table(groups):
    out = "| Group | Edge class | Accepted pass | Intent-to-measure pass |\n|---|---|---|---|\n"
    for gname, g in groups.items():
        acc, itt = g["edge_length_accepted"]["by_class"], g["edge_length_itt"]["by_class"]
        for c in sorted(set(acc) | set(itt)):
            out += f"| {gname} | {c} | {rate(acc.get(c, {'pass_rate': None, 'n_pass': 0, 'n': 0}))} | {rate(itt.get(c, {'pass_rate': None, 'n_pass': 0, 'n': 0}))} |\n"
    return out


def render_md(rep):
    groups = {"overall": rep["overall"], **rep["by_roof_class"]}
    md = ["# MeasureNow evaluation report (MN-07)\n",
          f"**Thresholds are PROPOSED, not frozen.** {rep['config']['proposed']} PROPOSED, {rep['config']['tbd']} TBD (no number in 06), {rep['config']['frozen']} FROZEN. Nothing below is a release decision.\n",
          f"Shape evaluated: {rep['shape']['targets']}; contract as of {rep['shape']['contract_version'].replace('as of ', '')}.\n",
          f"Split selected: `{rep['split_selected']}`. Jobs scored: {rep['counts']['records_scored']} (registry rows without truth: {rep['counts']['registry_rows_without_truth']}; train {rep['counts']['records_by_split']['train']}, held-out {rep['counts']['records_by_split']['heldout']}).\n",
          "Incomplete and rejected jobs are never dropped: they are counted in the rates, and the intent-to-measure rows count them as failures (see eval/README.md).\n",
          "## Metrics by roof class\n", group_table(groups), "\n### Edge-length pass rate by edge class\n", edge_class_table(groups),
          "\n### Refusal-reason distribution (06 section 3)\n",
          "Rejected jobs: the public `error` code. Incomplete jobs: every public `missing` / `blocking` code the job cites (a job can cite several, so the shares can add up to more than the incomplete rate).\n",
          reason_table(groups)]
    g = rep["gate"]
    md.append(f"\n## G-Release check, {g['roof_class']} class, held-out set (PROPOSED thresholds, informational only)\n")
    if not g["rows"]:
        md.append(f"{g['overall']}\n")
    else:
        md.append(f"Held-out jobs: {g['n_records']}, properties: {g['n_properties']}. Accuracy rows use accepted jobs; the incomplete + rejected rate is gated separately.\n")
        tbl = "| Criterion | Threshold (status) | Observed | Result |\n|---|---|---|---|\n"
        for r in g["rows"]:
            thr = "TBD" if r["threshold"] is None else f"{r['threshold']} ({r['threshold_status']})"
            obs = "n/a" if r["observed"] is None else (f"{r['observed']:.4g}" if isinstance(r["observed"], float) else str(r["observed"]))
            tbl += f"| {r['criterion']}{'' if r['blocking'] else ' (not blocking)'} | {thr} | {obs} | {r['result']} |\n"
        md += [tbl, f"**Overall: {g['overall']}**\n"]
    inputs = "| File | sha256 |\n|---|---|\n" + "".join(f"| {k}: `{v['file']}` | `{v['sha256']}` |\n" for k, v in rep["inputs"].items())
    md += ["\n## Inputs\n", inputs]
    return "\n".join(x.rstrip("\n") + "\n" for x in md)


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    for k in ("config", "registry", "pred", "truth", "out"):
        ap.add_argument(f"--{k}", required=True)
    ap.add_argument("--split", choices=("all", "train", "heldout"), default="all", help="which registry split the metric tables cover (the G-Release check always uses held-out)")
    a = ap.parse_args(argv)
    try:
        cfg = cfgmod.load_config(a.config)
        rows = regmod.load_valid(a.registry, cfg["roof_classes"])
        rep = build(cfg, rows, load_records(a.pred, "prediction"), load_records(a.truth, "truth"), a.split)
    except (metrics.EvalInputError, regmod.RegistryError, ValueError, OSError) as e:
        print(f"eval: {e}", file=sys.stderr)
        return 2
    st = [t["status"] for t in cfg["thresholds"].values()]
    rep = {"schema": "measurenow.eval-report.v1", "shape": SHAPE,
           "config": {"proposed": st.count("PROPOSED"), "tbd": st.count("TBD"), "frozen": st.count("FROZEN")},
           "inputs": {k: {"file": os.path.basename(getattr(a, k)), "sha256": sha256(getattr(a, k))} for k in ("config", "registry", "pred", "truth")},
           **rep}
    os.makedirs(a.out, exist_ok=True)
    with open(os.path.join(a.out, "report.json"), "w", encoding="utf-8") as fh:
        json.dump(rep, fh, indent=2, sort_keys=True)
        fh.write("\n")
    with open(os.path.join(a.out, "report.md"), "w", encoding="utf-8") as fh:
        fh.write(render_md(rep))
    print(f"wrote {os.path.join(a.out, 'report.json')} and report.md ({rep['counts']['records_scored']} jobs)")
    return 0


if __name__ == "__main__":
    sys.exit(main())
