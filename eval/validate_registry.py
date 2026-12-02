#!/usr/bin/env python3
"""Validate a dataset registry CSV. Usage: python3 eval/validate_registry.py eval/registry.csv [--config eval/config.json]"""
import argparse
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import registry  # noqa: E402
import config as cfgmod  # noqa: E402


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("registry")
    ap.add_argument("--config", default=os.path.join(os.path.dirname(os.path.abspath(__file__)), "config.json"))
    a = ap.parse_args(argv)
    cfg = cfgmod.load_config(a.config)
    header, rows = registry.load_registry(a.registry)
    problems = registry.validate_rows(header, rows, cfg["roof_classes"])
    if problems:
        print("INVALID registry:", *problems, sep="\n  ")
        return 1
    props = {r["property_id"] for r in rows}
    held = {r["property_id"] for r in rows if r["split"] == "heldout"}
    print(f"OK: {len(rows)} records, {len(props)} properties ({len(held)} held-out, {len(props) - len(held)} train), no property on both sides")
    return 0


if __name__ == "__main__":
    sys.exit(main())
