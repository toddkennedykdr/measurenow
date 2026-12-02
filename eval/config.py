"""Config loader for the evaluation harness (JSON, standard library only)."""
import json

STATUSES = ("PROPOSED", "FROZEN", "TBD")
REQUIRED = ("area_median_abs_pct_max", "area_median_abs_pct_stretch", "area_p90_abs_pct_max", "edge_tolerance_abs_ft",
            "edge_tolerance_rel", "edge_pass_rate_min", "pitch_tolerance_x12", "pitch_pass_rate_min",
            "incomplete_or_rejected_rate_max", "verified_label_violations_max", "heldout_properties_min",
            "heldout_properties_recommended", "area_bias_abs_pct_max", "processing_p50_ms_max", "processing_p90_ms_max")


def load_config(path):
    with open(path, encoding="utf-8") as fh:
        cfg = json.load(fh)
    th = cfg.get("thresholds")
    if not isinstance(th, dict):
        raise ValueError("config needs a thresholds object")
    for k in REQUIRED:
        if k not in th:
            raise ValueError(f"config is missing threshold {k}")
    for k, t in th.items():
        if not isinstance(t, dict) or t.get("status") not in STATUSES:
            raise ValueError(f"threshold {k}: status must be one of {STATUSES}")
        if (t.get("value") is None) != (t["status"] == "TBD"):
            raise ValueError(f"threshold {k}: value must be null exactly when status is TBD")
        if t["value"] is not None and (isinstance(t["value"], bool) or not isinstance(t["value"], (int, float)) or t["value"] < 0):
            raise ValueError(f"threshold {k}: value must be a number >= 0")
        if not isinstance(t.get("source"), str) or not t["source"]:
            raise ValueError(f"threshold {k}: needs a source")
    if not isinstance(cfg.get("roof_classes"), list) or not cfg["roof_classes"]:
        raise ValueError("config needs roof_classes")
    if cfg.get("gate_roof_class") not in cfg["roof_classes"]:
        raise ValueError("gate_roof_class must be one of roof_classes")
    return cfg


def value(cfg, name):
    return cfg["thresholds"][name]["value"]
