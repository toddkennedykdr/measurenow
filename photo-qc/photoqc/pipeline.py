"""Run all checks for a photo (and a shot sequence). Pure computation: no DB, no network, no app wiring."""
from __future__ import annotations

import time
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Dict, List, Optional, Sequence

from . import checks, config as cfgmod, image_io, overlap
from .checks import CheckResult

CHECK_ORDER = ("blur", "exposure", "resolution", "lens", "exif", "overlap")


@dataclass
class Prepared:
    """A decoded photo plus its overlap features, reusable as 'previous shot' for the next photo."""
    photo: image_io.Photo
    features: Optional[overlap.Features]
    prepare_ms: float


@dataclass
class QCResult:
    thresholds_version: str
    overall_status: str                    # pass | warn | fail
    fail_reasons: List[str]
    checks: Dict[str, CheckResult]
    processing_ms: float
    error: Optional[str] = None

    def passed(self, name: str) -> Optional[bool]:
        return self.checks[name].passed

    def to_dict(self) -> Dict[str, Any]:
        return {
            "thresholds_version": self.thresholds_version,
            "overall_status": self.overall_status,
            "fail_reasons": self.fail_reasons,
            "processing_ms": round(self.processing_ms, 1),
            "error": self.error,
            "checks": {k: {"status": v.status, "reasons": v.reasons, "metrics": v.metrics}
                       for k, v in self.checks.items()},
        }

    def to_db_row(self) -> Dict[str, Any]:
        """Values for capture.photo_quality_checks (migration 0002). NULL = not evaluated.

        roof_edge_sides, sky_above_ridge and visibility_pass are left unset: roof visibility is not
        implemented in this milestone (needs a roof detector).
        """
        c = self.checks
        res_m, bl, ex = c["resolution"].metrics, c["blur"].metrics, c["exposure"].metrics
        # resolution_pass covers the long-edge and digital-zoom rules; the lens band is focal_length_ok
        return {
            "thresholds_version": self.thresholds_version,
            "blur_laplacian_var": bl.get("blur_laplacian_var"),
            "blur_pass": c["blur"].passed,
            "clipped_highlight_pct": ex.get("clipped_highlight_pct"),
            "exposure_pass": c["exposure"].passed,
            "long_edge_px": res_m.get("long_edge_px"),
            "resolution_pass": c["resolution"].passed,
            "focal_length_ok": c["lens"].passed,
            "exif_pass": c["exif"].passed,
            "overlap_prev_matches": c["overlap"].metrics.get("overlap_prev_matches"),
            "overlap_pass": c["overlap"].passed,
            "overall_status": self.overall_status,
            "fail_reasons": self.fail_reasons,
            "processing_ms": int(round(self.processing_ms)),
        }


def _skip(name: str) -> CheckResult:
    return CheckResult(name, "skip", [], {})


class PhotoQC:
    def __init__(self, config: cfgmod.Config | None = None):
        self.config = config or cfgmod.load()

    def prepare(self, src: image_io.Source) -> Prepared:
        t0 = time.perf_counter()
        a = self.config["analysis"]
        photo = image_io.load_photo(src, a["long_edge_px"], a["max_pixels"])
        feats = overlap.extract_features(photo.gray, a["overlap_long_edge_px"], self.config["overlap"])
        return Prepared(photo, feats, (time.perf_counter() - t0) * 1000.0)

    def evaluate(self, cur: Prepared, prev: Optional[Prepared] = None) -> QCResult:
        t0 = time.perf_counter()
        cfg, p = self.config, cur.photo
        res = {
            "blur": checks.check_blur(p.gray, cfg["blur"]),
            "exposure": checks.check_exposure(p.gray, cfg["exposure"]),
            "resolution": checks.check_resolution(p.width, p.height, p.exif, cfg["resolution"]),
            "lens": checks.check_lens(p.exif, cfg["lens"]),
            "exif": checks.check_exif(p.exif, cfg["exif"]),
            "overlap": overlap.check_overlap(prev.features if prev else None, cur.features, cfg["overlap"]),
        }
        return self._finish(res, cur.prepare_ms + (time.perf_counter() - t0) * 1000.0)

    def _finish(self, res: Dict[str, CheckResult], ms: float, error: Optional[str] = None) -> QCResult:
        statuses = {r.status for r in res.values()}
        overall = "fail" if "fail" in statuses else "warn" if "warn" in statuses else "pass"
        reasons = [x for name in CHECK_ORDER for x in res[name].reasons]
        return QCResult(self.config.version, overall, reasons, res, ms, error)

    def check(self, src: image_io.Source, previous: Optional[Prepared] = None) -> QCResult:
        """Convenience: prepare + evaluate one photo. An undecodable file is a fail, not an exception."""
        try:
            return self.evaluate(self.prepare(src), previous)
        except image_io.UnreadableImage as exc:
            res = {n: _skip(n) for n in CHECK_ORDER}
            res["resolution"] = CheckResult("resolution", "fail", ["unreadable_image"], {})
            return self._finish(res, 0.0, str(exc))

    def check_sequence(self, sources: Sequence[image_io.Source]) -> List[QCResult]:
        """Check shots in order; each photo's overlap is measured against the previous readable one."""
        out: List[QCResult] = []
        prev: Optional[Prepared] = None
        for src in sources:
            try:
                cur = self.prepare(src)
            except image_io.UnreadableImage as exc:
                res = {n: _skip(n) for n in CHECK_ORDER}
                res["resolution"] = CheckResult("resolution", "fail", ["unreadable_image"], {})
                out.append(self._finish(res, 0.0, str(exc)))
                continue
            out.append(self.evaluate(cur, prev))
            prev = cur
        return out
