"""Overlap with the previous shot: ORB features, ratio-test matches, RANSAC homography inliers.

scikit-image (BSD-3) provides ORB; there is no OpenCV dependency, which avoids the LGPL FFmpeg libraries
its wheels bundle. The inlier count is the "feature matches with the previous shot" number from doc 04.
A homography is an approximation for a 3D roof (good per plane, weaker across planes); enough to
separate "same scene, shifted view" from "unrelated view". A fundamental-matrix model is a later option.
"""
from __future__ import annotations

import warnings
from dataclasses import dataclass
from typing import Any, Dict, Optional, Tuple

import numpy as np
from PIL import Image
from scipy.spatial import ConvexHull, QhullError
from skimage.feature import ORB, match_descriptors
from skimage.measure import ransac
from skimage.transform import ProjectiveTransform

from .checks import CheckResult


@dataclass
class Features:
    keypoints: np.ndarray      # (N, 2) as (x, y) in the overlap-analysis frame
    descriptors: np.ndarray    # (N, 256) bool
    scale: float               # overlap-analysis px per analysis-gray px (for reporting only)
    frame: Tuple[int, int] = (0, 0)   # (width, height) of the overlap-analysis frame


def extract_features(gray: np.ndarray, long_edge: int, cfg: Dict[str, Any]) -> Features:
    h, w = gray.shape
    k = long_edge / max(h, w)
    if k < 1.0:
        im = Image.fromarray(np.clip(gray, 0, 255).astype(np.uint8)).resize(
            (max(8, round(w * k)), max(8, round(h * k))), Image.Resampling.BILINEAR, reducing_gap=2.0)
        g = np.asarray(im, dtype=np.float32) / 255.0
    else:
        k = 1.0
        g = gray / 255.0
    orb = ORB(n_keypoints=cfg["orb_keypoints"], fast_threshold=cfg["orb_fast_threshold"])
    try:
        with warnings.catch_warnings():
            warnings.simplefilter("ignore")
            orb.detect_and_extract(g)
        kp = orb.keypoints[:, ::-1].astype(np.float64)   # (row, col) -> (x, y)
        desc = orb.descriptors
    except (RuntimeError, ValueError):                    # too few / no keypoints (blank image)
        return Features(np.zeros((0, 2)), np.zeros((0, 256), bool), k, (g.shape[1], g.shape[0]))
    return Features(kp, desc, k, (g.shape[1], g.shape[0]))


def _hull_fraction(points: np.ndarray, frame: Tuple[int, int]) -> float:
    """Fraction of the frame covered by the convex hull of the inlier points (0 if < 3 or collinear)."""
    if len(points) < 3 or frame[0] * frame[1] == 0:
        return 0.0
    try:
        return float(min(1.0, ConvexHull(points).volume / (frame[0] * frame[1])))   # 2-D "volume" = area
    except QhullError:
        return 0.0


def match_inliers(a: Features, b: Features, cfg: Dict[str, Any]) -> Dict[str, Any]:
    """Return keypoint counts, ratio-test matches, RANSAC inliers and how much of each frame the inliers span.

    `hull_fraction_a/b`: area of the convex hull of the inlier points over the frame area. It is a
    conservative measure of how much of each photo actually overlaps the other (a count alone cannot
    tell a small textured overlap from a large one). Deterministic: fixed RANSAC seed.
    """
    out: Dict[str, Any] = {"keypoints_a": len(a.keypoints), "keypoints_b": len(b.keypoints), "matches": 0,
                           "inliers": 0, "hull_fraction_a": 0.0, "hull_fraction_b": 0.0}
    if len(a.keypoints) < 5 or len(b.keypoints) < 5:
        return out
    m = match_descriptors(a.descriptors, b.descriptors, cross_check=True, max_ratio=cfg["match_max_ratio"])
    out["matches"] = int(len(m))
    if len(m) < 4:
        return out
    src, dst = a.keypoints[m[:, 0]], b.keypoints[m[:, 1]]
    try:
        with warnings.catch_warnings():
            warnings.simplefilter("ignore")
            model, inl = ransac((src, dst), ProjectiveTransform, min_samples=4,
                                residual_threshold=cfg["ransac_residual_px"],
                                max_trials=cfg["ransac_max_trials"], rng=cfg["random_seed"])
    except Exception:
        return out
    if inl is None:
        return out
    out["inliers"] = int(inl.sum())
    out["hull_fraction_a"] = round(_hull_fraction(src[inl], a.frame), 3)
    out["hull_fraction_b"] = round(_hull_fraction(dst[inl], b.frame), 3)
    return out


def check_overlap(prev: Optional[Features], cur: Features, cfg: Dict[str, Any]) -> CheckResult:
    """Pass when there are enough geometrically consistent matches AND they span enough of the frame."""
    if prev is None:
        return CheckResult("overlap", "skip", [], {"overlap_prev_matches": None})
    r = match_inliers(prev, cur, cfg)
    frac = min(r["hull_fraction_a"], r["hull_fraction_b"])
    ok = r["inliers"] >= cfg["min_inliers"] and frac >= cfg["min_hull_fraction"]
    return CheckResult("overlap", "pass" if ok else cfg["severity"], [] if ok else ["low_overlap"],
                       {"overlap_prev_matches": r["inliers"], "ratio_matches": r["matches"],
                        "overlap_fraction_est": frac, "keypoints": [r["keypoints_a"], r["keypoints_b"]],
                        "min_inliers": cfg["min_inliers"], "min_hull_fraction": cfg["min_hull_fraction"]})
