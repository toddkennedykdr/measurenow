"""Bridge between the Node capture API and the MN-06 gable engine (gable-manual/, which uses MN-02 geometry/).

    python gable_worker.py         # reads one JSON request on stdin, writes one JSON response on stdout

Request:  {"repo_root": "/abs/repo", "op": "build" | "edit" | "report", ...op fields}
Response: {"ok": true, "result": {...}}  or  {"ok": false, "error": "<code>", "input_error": true|false}

Pure computation: no files, no network, no database. Standard library only.
"""
import json
import math
import os
import sys


def _finite(o):
    """JSON cannot carry NaN or infinity; the engine never produces them, but refuse to emit them if it did."""
    if isinstance(o, float) and not math.isfinite(o):
        raise ValueError("non_finite_output")
    if isinstance(o, dict):
        for v in o.values():
            _finite(v)
    elif isinstance(o, list):
        for v in o:
            _finite(v)


def main() -> int:
    try:
        req = json.load(sys.stdin)
        root = req["repo_root"]
        sys.path[:0] = [os.path.join(root, "gable-manual"), os.path.join(root, "geometry")]
        from gablemanual import InputError, build, edit, report  # noqa: E402
    except Exception as exc:  # pragma: no cover - environment problem
        print(json.dumps({"ok": False, "error": f"worker_setup_failed:{type(exc).__name__}"}))
        return 0
    op = req.get("op")
    try:
        if op == "build":
            b = build(req)
            rep = report({"build": b, "graph": b["graph"], "graphVersion": None, "references": req.get("references", [])})
            result = {"build": b, "report": rep}
        elif op == "edit":
            e = edit(req)
            rep = report({"build": req.get("build") or {}, "graph": e["graph"], "graphVersion": None,
                          "references": req.get("references", [])})
            result = {"edit": e, "report": rep}
        elif op == "report":
            result = report(req)
        else:
            raise InputError("op_invalid")
        _finite(result)
    except InputError as exc:
        print(json.dumps({"ok": False, "error": str(exc)[:60], "input_error": True}))
        return 0
    except Exception as exc:  # never leak a traceback or paths
        print(json.dumps({"ok": False, "error": f"engine_failed:{type(exc).__name__}", "input_error": False}))
        return 0
    print(json.dumps({"ok": True, "result": result}, allow_nan=False))
    return 0


if __name__ == "__main__":
    sys.exit(main())
