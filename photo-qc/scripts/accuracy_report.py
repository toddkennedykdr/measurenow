"""Accuracy + timing report for the MN-05 photo checks. ALL IMAGES ARE SYNTHETIC (generated in code).

    python photo-qc/scripts/accuracy_report.py [--json out.json] [--skip-timing] [--runs N]

Sections: (1) confusion matrices on the calibration set (the seed the thresholds were set against),
(2) the same on a held-out synthetic set (different seed; same generator, so still only synthetic),
(3) sensitivity sweeps that show where each check flips, (4) per-photo timing at 12 MP.
Nothing is downloaded, nothing leaves the machine, no real or customer photos are used.
"""
from __future__ import annotations

import argparse
import json
import os
import statistics
import sys
import time

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), ".."))

import numpy as np  # noqa: E402

from photoqc import PhotoQC, image_io, overlap as ov, checks  # noqa: E402
from photoqc import synthetic as S  # noqa: E402
from photoqc.evaluate import evaluate  # noqa: E402

CAL_SEED = 20261201
HELD_SEED = 4242017


def fmt(x):
    return "n/a" if x is None else f"{x:.3f}"


def confusion_table(ev, title):
    print(f"\n### {title}  (SYNTHETIC)")
    print(f"images: {ev.overall_total}   overall verdict correct: {ev.overall_correct}/{ev.overall_total} "
          f"({100 * ev.overall_accuracy:.1f}%)")
    print("\n| check | TP | FP | FN | TN | precision | recall | accuracy | skip ok/bad |")
    print("|---|---|---|---|---|---|---|---|---|")
    out = {}
    for c, cm in ev.confusion.items():
        print(f"| {c} | {cm.tp} | {cm.fp} | {cm.fn} | {cm.tn} | {fmt(cm.precision)} | {fmt(cm.recall)} | "
              f"{fmt(cm.accuracy)} | {cm.skipped_ok}/{cm.skipped_bad} |")
        out[c] = dict(tp=cm.tp, fp=cm.fp, fn=cm.fn, tn=cm.tn, precision=cm.precision, recall=cm.recall,
                      accuracy=cm.accuracy, skipped_ok=cm.skipped_ok, skipped_bad=cm.skipped_bad)
    print("\n(positive = the check flagged a problem; TP = flagged a truly bad image; FP = flagged a good one)")
    if ev.mismatches:
        print("\nmismatches:")
        for m in ev.mismatches[:20]:
            print("  -", m)
    return out


def sweeps(qc):
    print("\n### Sensitivity sweeps (SYNTHETIC) - where each check flips")
    res = {}
    scenes = [S.render_scene(CAL_SEED + i) for i in range(3)]
    print("\nblur: fraction of 3 scenes flagged by gaussian sigma (px at 3200 wide)")
    row = {}
    for sg in (0.0, 0.5, 1.0, 1.5, 2.0, 2.5, 3.0, 4.0):
        flagged, scores = 0, []
        for i, sc in enumerate(scenes):
            arr = sc if sg == 0 else S.gaussian_blur(sc, sg)
            r = qc.check(S.to_jpeg(arr, S.ExifSpec(), 5000 + i))
            flagged += r.checks["blur"].status != "pass"
            scores.append(r.checks["blur"].metrics["blur_laplacian_var"])
        row[sg] = (flagged, [round(x, 1) for x in scores])
        print(f"  sigma {sg:>3}: flagged {flagged}/3   laplacian var {row[sg][1]}")
    res["blur_sigma"] = {str(k): v for k, v in row.items()}
    print("\nexposure: gain applied to a mid-exposed scene -> flagged?")
    row = {}
    for g in (0.2, 0.3, 0.4, 0.5, 0.7, 1.0, 1.3, 1.5, 1.7, 2.0, 2.5):
        arr = np.clip(scenes[0].astype(np.float32) * g, 0, 255).astype(np.uint8)
        r = qc.check(S.to_jpeg(arr, S.ExifSpec(), 6000))
        m = r.checks["exposure"].metrics
        row[g] = (r.checks["exposure"].status, r.checks["exposure"].reasons, m)
        print(f"  gain {g:>4}: {r.checks['exposure'].status:<5} {r.checks['exposure'].reasons}  "
              f"roi_mean {m['roi_mean_luma']}  clipped% {m['clipped_highlight_pct']}")
    res["exposure_gain"] = {str(k): [v[0], v[1]] for k, v in row.items()}
    print("\noverlap: shift of the second shot (fraction of frame width) -> RANSAC inliers and the share of the frame they span")
    canvas = S.render_scene(CAL_SEED + 4242, int(S.W * 2.25), S.H)
    a = canvas[:, 100:100 + S.W]
    fa = ov.extract_features(image_io_gray(a), qc.config["analysis"]["overlap_long_edge_px"], qc.config["overlap"])
    row = {}
    for shift in (0.2, 0.4, 0.5, 0.6, 0.7, 0.8, 0.85, 0.9, 1.0):
        b = canvas[:, 100 + int(shift * S.W):100 + int(shift * S.W) + S.W]
        fb = ov.extract_features(image_io_gray(b), qc.config["analysis"]["overlap_long_edge_px"], qc.config["overlap"])
        r = ov.match_inliers(fa, fb, qc.config["overlap"])
        row[shift] = [r["inliers"], min(r["hull_fraction_a"], r["hull_fraction_b"])]
        frac = row[shift][1]
        ok = r["inliers"] >= qc.config["overlap"]["min_inliers"] and frac >= qc.config["overlap"]["min_hull_fraction"]
        print(f"  shift {shift:.2f} (~{max(0, 1 - shift) * 100:3.0f}% overlap): inliers {r['inliers']:>3}  "
              f"inlier-hull {frac:.2f} of frame -> {'pass' if ok else 'flag'}")
    res["overlap_shift"] = {str(k): v for k, v in row.items()}
    return res


def image_io_gray(arr):
    """uint8 RGB -> the float32 gray the checks use (same fixed analysis size)."""
    from PIL import Image
    im = Image.fromarray(arr).convert("L")
    k = 1600 / max(im.size)
    im = im.resize((round(im.size[0] * k), round(im.size[1] * k)), Image.Resampling.BILINEAR, reducing_gap=2.0)
    return np.asarray(im, dtype=np.float32)


def timing(qc, runs):
    print(f"\n### Timing at 12 MP (4032x3024 JPEG, SYNTHETIC), {runs} runs, one photo + overlap vs previous shot")
    W, H = 4032, 3024
    scene = S.render_scene(CAL_SEED + 9, W * 2, H)         # one wide canvas -> two overlapping 12 MP shots
    jpg_a = S.to_jpeg(scene[:, :W], S.ExifSpec(), 1)
    jpg_b = S.to_jpeg(scene[:, int(0.3 * W):int(0.3 * W) + W], S.ExifSpec(), 2)
    print(f"file sizes: {len(jpg_a) / 1e6:.1f} MB and {len(jpg_b) / 1e6:.1f} MB; "
          f"{W * H / 1e6:.1f} MP; cpu count {os.cpu_count()}")
    prev = qc.prepare(jpg_a)
    totals = []
    for _ in range(runs):
        t0 = time.perf_counter()
        r = qc.check(jpg_b, previous=prev)
        totals.append((time.perf_counter() - t0) * 1000.0)
        assert r.checks["overlap"].status == "pass" and r.checks["resolution"].status == "pass", r.to_dict()
    # breakdown of one run
    a = qc.config["analysis"]
    t = time.perf_counter(); ph = image_io.load_photo(jpg_b, a["long_edge_px"], a["max_pixels"]); t_load = (time.perf_counter() - t) * 1000
    t = time.perf_counter(); checks.check_blur(ph.gray, qc.config["blur"]); t_blur = (time.perf_counter() - t) * 1000
    t = time.perf_counter(); checks.check_exposure(ph.gray, qc.config["exposure"]); t_exp = (time.perf_counter() - t) * 1000
    t = time.perf_counter(); f = ov.extract_features(ph.gray, a["overlap_long_edge_px"], qc.config["overlap"]); t_orb = (time.perf_counter() - t) * 1000
    t = time.perf_counter(); ov.match_inliers(prev.features, f, qc.config["overlap"]); t_match = (time.perf_counter() - t) * 1000
    s = sorted(totals)
    stats = {"runs": runs, "mean_ms": statistics.mean(totals), "median_ms": statistics.median(totals),
             "p95_ms": s[min(len(s) - 1, int(round(0.95 * (len(s) - 1))))], "max_ms": max(totals),
             "budget_ms": 2000, "breakdown_ms": {"decode+exif": t_load, "blur": t_blur, "exposure": t_exp,
                                                  "orb_features": t_orb, "match+ransac": t_match}}
    print(f"\nper photo (decode + EXIF + blur + exposure + resolution + EXIF check + ORB + match): "
          f"mean {stats['mean_ms']:.0f} ms, median {stats['median_ms']:.0f} ms, p95 {stats['p95_ms']:.0f} ms, "
          f"max {stats['max_ms']:.0f} ms   (budget 2000 ms: {'MET' if stats['max_ms'] <= 2000 else 'NOT MET'})")
    print("breakdown (one run): " + ", ".join(f"{k} {v:.0f} ms" for k, v in stats["breakdown_ms"].items()))
    return stats


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--json")
    ap.add_argument("--skip-timing", action="store_true")
    ap.add_argument("--runs", type=int, default=10)
    ap.add_argument("--skip-sweeps", action="store_true")
    a = ap.parse_args()
    qc = PhotoQC()
    print("# MN-05 photo quality checks: accuracy and timing report (ALL IMAGES SYNTHETIC)")
    print(f"thresholds_version: {qc.config.version}")
    report = {"thresholds_version": qc.config.version, "synthetic": True}
    t = time.time()
    ev = evaluate(qc, S.labeled_set(CAL_SEED))
    report["calibration_set"] = confusion_table(ev, f"Calibration set (seed {CAL_SEED}; thresholds were set against this)")
    ev2 = evaluate(qc, S.labeled_set(HELD_SEED))
    report["held_out_set"] = confusion_table(ev2, f"Held-out synthetic set (seed {HELD_SEED}; not used to set thresholds)")
    ms = ev2.per_photo_ms
    report["held_out_per_photo_ms"] = {"mean": statistics.mean(ms), "max": max(ms)}
    print(f"\nlabeled-set run: {time.time() - t:.0f}s total; per-photo processing at ~7.7 MP: "
          f"mean {statistics.mean(ms):.0f} ms, max {max(ms):.0f} ms")
    if not a.skip_sweeps:
        report["sweeps"] = sweeps(qc)
    if not a.skip_timing:
        report["timing_12mp"] = timing(qc, a.runs)
    print("\nREMINDER: synthetic images only. This shows the checks implement their rules and how they flip; it is not")
    print("evidence of accuracy on real house photos. Thresholds must be re-tuned on the pilot set (needs a separate OK).")
    if a.json:
        with open(a.json, "w") as fh:
            json.dump(report, fh, indent=2, default=str)
    return 0


if __name__ == "__main__":
    sys.exit(main())
