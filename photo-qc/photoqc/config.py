"""Threshold config loading and validation (JSON; standard library only)."""
from __future__ import annotations

import json
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Dict

DEFAULT_PATH = Path(__file__).resolve().parent.parent / "config" / "thresholds.json"

SEVERITIES = ("warn", "fail")

# section -> {key: type}; unknown keys are rejected so typos cannot silently disable a check.
SCHEMA: Dict[str, Dict[str, Any]] = {
    "analysis": {"long_edge_px": int, "overlap_long_edge_px": int, "max_pixels": int},
    "blur": {"severity": str, "min_laplacian_var": float, "min_directional_var": float,
             "normalize_mean_luma_to": float},
    "exposure": {"severity": str, "roi": dict, "highlight_level": int, "max_clipped_highlight_pct": float,
                 "shadow_level": int, "max_shadow_pct": float, "min_mean_luma": float},
    "resolution": {"severity": str, "min_long_edge_px": int, "max_digital_zoom_ratio": float},
    "lens": {"severity": str, "main_lens_35mm_equiv_mm_min": float, "main_lens_35mm_equiv_mm_max": float},
    "exif": {"severity": str, "required": list},
    "overlap": {"severity": str, "min_inliers": int, "min_hull_fraction": float, "orb_keypoints": int, "orb_fast_threshold": float,
                "match_max_ratio": float, "ransac_residual_px": float, "ransac_max_trials": int,
                "random_seed": int},
}
EXIF_REQUIRED_CHOICES = {"focal_length", "image_dimensions", "datetime", "gps"}


class ConfigError(ValueError):
    pass


@dataclass(frozen=True)
class Config:
    version: str
    raw: Dict[str, Any]

    def __getitem__(self, section: str) -> Dict[str, Any]:
        return self.raw[section]


def _coerce(section: str, key: str, value: Any, typ: type) -> Any:
    if typ is float and isinstance(value, (int, float)) and not isinstance(value, bool):
        return float(value)
    if typ is int and isinstance(value, int) and not isinstance(value, bool):
        return value
    if typ in (str, dict, list) and isinstance(value, typ):
        return value
    raise ConfigError(f"{section}.{key}: expected {typ.__name__}, got {value!r}")


def validate(raw: Dict[str, Any]) -> Config:
    if not isinstance(raw.get("thresholds_version"), str) or not raw["thresholds_version"]:
        raise ConfigError("thresholds_version (non-empty string) is required")
    out: Dict[str, Any] = {}
    for section, keys in SCHEMA.items():
        if section not in raw or not isinstance(raw[section], dict):
            raise ConfigError(f"missing section {section!r}")
        extra = set(raw[section]) - set(keys)
        if extra:
            raise ConfigError(f"{section}: unknown keys {sorted(extra)}")
        missing = set(keys) - set(raw[section])
        if missing:
            raise ConfigError(f"{section}: missing keys {sorted(missing)}")
        out[section] = {k: _coerce(section, k, raw[section][k], t) for k, t in keys.items()}
        if "severity" in keys and out[section]["severity"] not in SEVERITIES:
            raise ConfigError(f"{section}.severity must be one of {SEVERITIES}")
    unknown_sections = set(raw) - set(SCHEMA) - {"thresholds_version", "_notes"}
    if unknown_sections:
        raise ConfigError(f"unknown sections {sorted(unknown_sections)}")
    roi = out["exposure"]["roi"]
    if set(roi) != {"x0", "x1", "y0", "y1"} or not all(isinstance(v, (int, float)) for v in roi.values()):
        raise ConfigError("exposure.roi needs numeric x0, x1, y0, y1")
    if not (0 <= roi["x0"] < roi["x1"] <= 1 and 0 <= roi["y0"] < roi["y1"] <= 1):
        raise ConfigError("exposure.roi fractions must satisfy 0 <= a0 < a1 <= 1")
    bad = set(out["exif"]["required"]) - EXIF_REQUIRED_CHOICES
    if bad:
        raise ConfigError(f"exif.required: unknown fields {sorted(bad)}")
    for sec, key in (("blur", "min_laplacian_var"), ("resolution", "min_long_edge_px"),
                     ("overlap", "min_inliers"), ("overlap", "min_hull_fraction"), ("analysis", "long_edge_px"),
                     ("analysis", "overlap_long_edge_px")):
        if out[sec][key] <= 0:
            raise ConfigError(f"{sec}.{key} must be > 0")
    if out["lens"]["main_lens_35mm_equiv_mm_min"] >= out["lens"]["main_lens_35mm_equiv_mm_max"]:
        raise ConfigError("lens range min must be < max")
    return Config(raw["thresholds_version"], out)


def load(path: Path | str | None = None) -> Config:
    p = Path(path) if path else DEFAULT_PATH
    with open(p, "r", encoding="utf-8") as fh:
        return validate(json.load(fh))
