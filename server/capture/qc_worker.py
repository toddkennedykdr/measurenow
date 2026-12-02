"""Bridge between the Node capture API and photo-qc (MN-05). Runs as a short-lived child process.

    python qc_worker.py            # reads one JSON request on stdin, writes one JSON response on stdout

Request:  {"photo_qc_dir": "/abs/path/to/photo-qc", "jobs": [{"id": "...", "photo": "/abs/file.jpg", "prev": "/abs/file.jpg" | null}, ...]}
Response: {"ok": true, "results": [{"id": "...", "ok": true, "width": W, "height": H, "exif": {...}, "qc": {...}, "db_row": {...}}, ...]}

Reads local files only. No network, no database, no writes. Each file is decoded once per run even when it is
both a photo and the "previous shot" of another job.
"""
import json
import sys


def exif_dict(e):
    return {
        "readable": e.readable, "present": e.present, "make": e.make, "model": e.model, "lens_model": e.lens_model,
        "orientation": e.orientation, "focal_length_mm": e.focal_length_mm, "focal_length_35mm": e.focal_length_35mm,
        "digital_zoom_ratio": e.digital_zoom_ratio, "pixel_x": e.pixel_x, "pixel_y": e.pixel_y,
        "datetime_original": e.datetime_original, "has_gps": e.has_gps, "f_number": e.f_number,
        "exposure_time_s": e.exposure_time_s, "iso": e.iso,
    }


def main() -> int:
    try:
        req = json.load(sys.stdin)
        sys.path.insert(0, req["photo_qc_dir"])
        from photoqc import PhotoQC, image_io  # noqa: E402
    except Exception as exc:  # pragma: no cover - environment problem
        print(json.dumps({"ok": False, "error": f"worker_setup_failed:{type(exc).__name__}"}))
        return 0

    qc = PhotoQC()
    cache = {}

    def prepare(path):
        if path not in cache:
            try:
                cache[path] = qc.prepare(path)
            except image_io.UnreadableImage:
                cache[path] = None
        return cache[path]

    results = []
    for job in req["jobs"]:
        try:
            cur = prepare(job["photo"])
            if cur is None:
                r = qc.check(job["photo"])           # reports unreadable_image as a fail, never an exception
                results.append({"id": job["id"], "ok": True, "width": None, "height": None, "exif": None,
                                "qc": r.to_dict(), "db_row": r.to_db_row()})
                continue
            prev = prepare(job["prev"]) if job.get("prev") else None
            r = qc.evaluate(cur, prev)
            p = cur.photo
            results.append({"id": job["id"], "ok": True, "width": p.width, "height": p.height,
                            "exif": exif_dict(p.exif), "qc": r.to_dict(), "db_row": r.to_db_row()})
        except Exception as exc:
            results.append({"id": job.get("id"), "ok": False, "error": type(exc).__name__})
    print(json.dumps({"ok": True, "results": results}))
    return 0


if __name__ == "__main__":
    sys.exit(main())
