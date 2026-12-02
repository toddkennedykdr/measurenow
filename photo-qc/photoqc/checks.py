"""The per-photo checks. Each takes plain arrays/values plus its config section and returns a CheckResult.

Statuses: "pass", "warn", "fail" (severity comes from the config), or "skip" (not evaluated, e.g. no
previous shot, or the EXIF value needed is absent). Reason codes are stable strings stored in
photo_quality_checks.fail_reasons.
"""
from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any, Dict, List, Optional, Tuple

import numpy as np

from .image_io import ExifInfo


@dataclass
class CheckResult:
    name: str
    status: str                     # pass | warn | fail | skip
    reasons: List[str] = field(default_factory=list)
    metrics: Dict[str, Any] = field(default_factory=dict)

    @property
    def passed(self) -> Optional[bool]:
        """True/False once evaluated (a warn counts as not passed); None when skipped."""
        if self.status == "skip":
            return None
        return self.status == "pass"


def _bad(cfg: Dict[str, Any]) -> str:
    return cfg["severity"]


# ---- blur ---------------------------------------------------------------------------------
def laplacian_variance(gray: np.ndarray) -> float:
    g = gray.astype(np.float32, copy=False)
    lap = (g[:-2, 1:-1] + g[2:, 1:-1] + g[1:-1, :-2] + g[1:-1, 2:]) - 4.0 * g[1:-1, 1:-1]
    return float(lap.var())


def directional_variance(gray: np.ndarray) -> float:
    """2 x min(var of d2/dx2, var of d2/dy2). Equals the Laplacian variance scale for isotropic detail but
    collapses when detail is lost along one axis, which is what motion blur does (a plain Laplacian
    variance still looks healthy because the other axis keeps its detail)."""
    g = gray.astype(np.float32, copy=False)
    dxx = g[1:-1, :-2] - 2.0 * g[1:-1, 1:-1] + g[1:-1, 2:]
    dyy = g[:-2, 1:-1] - 2.0 * g[1:-1, 1:-1] + g[2:, 1:-1]
    return 2.0 * float(min(dxx.var(), dyy.var()))


def check_blur(gray: np.ndarray, cfg: Dict[str, Any]) -> CheckResult:
    """Variance of the Laplacian (doc 04) plus a directional guard for motion blur.

    The image is first scaled so its mean luma equals `normalize_mean_luma_to` (the scores are then
    independent of overall gain, so a dark but sharp photo is not reported as blurry). The analysis
    image has a fixed size so one threshold is meaningful for any capture resolution.
    Flags when either score is under its threshold.
    """
    mean = float(gray.mean())
    k = cfg["normalize_mean_luma_to"] / mean if mean > 1.0 else 1.0
    g = gray * np.float32(k)
    lap, directional = laplacian_variance(g), directional_variance(g)
    ok = lap >= cfg["min_laplacian_var"] and directional >= cfg["min_directional_var"]
    return CheckResult("blur", "pass" if ok else _bad(cfg), [] if ok else ["blur"],
                       {"blur_laplacian_var": round(lap, 3), "directional_var": round(directional, 3),
                        "min": cfg["min_laplacian_var"], "min_directional": cfg["min_directional_var"]})


# ---- exposure -----------------------------------------------------------------------------
def check_exposure(gray: np.ndarray, cfg: Dict[str, Any]) -> CheckResult:
    """Clipped highlights and silhouetting on a fixed region of interest.

    The region is a stand-in for "the roof region" (doc 04): there is no roof segmenter yet, so the
    default ROI is the central band that excludes most sky and ground. Sky above the ridge is expected
    to be bright and is therefore mostly outside it.
    """
    h, w = gray.shape
    r = cfg["roi"]
    roi = gray[int(r["y0"] * h):max(int(r["y1"] * h), int(r["y0"] * h) + 1),
               int(r["x0"] * w):max(int(r["x1"] * w), int(r["x0"] * w) + 1)]
    n = roi.size
    clipped = 100.0 * float(np.count_nonzero(roi >= cfg["highlight_level"])) / n
    shadow = 100.0 * float(np.count_nonzero(roi <= cfg["shadow_level"])) / n
    mean = float(roi.mean())
    reasons = []
    if clipped >= cfg["max_clipped_highlight_pct"]:
        reasons.append("overexposed")
    if mean < cfg["min_mean_luma"] or shadow > cfg["max_shadow_pct"]:
        reasons.append("underexposed")
    return CheckResult("exposure", "pass" if not reasons else _bad(cfg), reasons,
                       {"clipped_highlight_pct": round(clipped, 2), "shadow_pct": round(shadow, 2),
                        "roi_mean_luma": round(mean, 2)})


# ---- resolution / zoom / lens -------------------------------------------------------------
def check_resolution(width: int, height: int, exif: ExifInfo, cfg: Dict[str, Any]) -> CheckResult:
    """Long edge >= min, and EXIF digital zoom ratio absent or 1 (doc 04). Size comes from the file header."""
    long_edge = max(width, height)
    reasons = []
    if long_edge < cfg["min_long_edge_px"]:
        reasons.append("low_resolution")
    zoom = exif.digital_zoom_ratio
    if zoom is not None and zoom > cfg["max_digital_zoom_ratio"]:
        reasons.append("digital_zoom")
    return CheckResult("resolution", "pass" if not reasons else _bad(cfg), reasons,
                       {"long_edge_px": long_edge, "digital_zoom_ratio": zoom, "min_long_edge_px": cfg["min_long_edge_px"]})


def check_lens(exif: ExifInfo, cfg: Dict[str, Any]) -> CheckResult:
    """Focal length (35 mm equivalent) must fall inside the main-lens band. Skipped when EXIF has none."""
    f = exif.focal_length_35mm
    if f is None:
        return CheckResult("lens", "skip", [], {"focal_length_35mm": None})
    ok = cfg["main_lens_35mm_equiv_mm_min"] <= f <= cfg["main_lens_35mm_equiv_mm_max"]
    return CheckResult("lens", "pass" if ok else _bad(cfg), [] if ok else ["wrong_lens"],
                       {"focal_length_35mm": f})


# ---- EXIF ---------------------------------------------------------------------------------
def check_exif(exif: ExifInfo, cfg: Dict[str, Any]) -> CheckResult:
    """Required key fields present (doc 04: focal length + dimensions). Missing fields warn (lower confidence)."""
    have = {
        "focal_length": exif.focal_length_mm is not None or exif.focal_length_35mm is not None,
        "image_dimensions": exif.has_dimensions,
        "datetime": exif.datetime_original is not None,
        "gps": exif.has_gps,
    }
    missing = [k for k in cfg["required"] if not have[k]]
    reasons: List[str] = []
    if not exif.readable:
        reasons.append("exif_unreadable")
    elif not exif.present:
        reasons.append("exif_missing")
    elif missing:
        reasons.append("exif_partial")
    return CheckResult("exif", "pass" if not reasons else _bad(cfg), reasons,
                       {"exif_present": exif.present, "missing": missing})
