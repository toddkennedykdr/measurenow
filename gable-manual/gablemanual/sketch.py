"""Dimensioned plan-view sketch of the gable, as JSON and as a self-contained SVG (no scripts, no external refs)."""
from __future__ import annotations

from html import escape
from typing import Any, Dict, List, Optional

SVG_W = 640
PAD = 70


def _ft_in(ft: float) -> str:
    total = round(ft * 12)
    f, i = divmod(total, 12)
    return f"{f}' {i}\""


def sketch_json(g, m, rep: Dict[str, Any]) -> Dict[str, Any]:
    sk: Dict[str, Any] = {"view": "plan", "units": "ft", "status": rep["status"],
                          "missing": list(rep.get("missing") or []),
                          "blocking": [b.get("code") for b in rep.get("blocking") or []],
                          "lines": [], "facets": [], "notes": []}
    if g is None:
        p = rep.get("partial") or {}
        if "eave_length_ft" in p:
            sk["notes"].append(f"Eave length {_ft_in(p['eave_length_ft'])} (measured)")
        if "depth_ft" in p:
            sk["notes"].append(f"Depth {_ft_in(p['depth_ft'])} (from traces)")
        return sk
    for e in g.edges:
        a, b = g.vertex(e.a), g.vertex(e.b)
        key = f"{e.key[0]}|{e.key[1]}"
        ln = m.edge_lengths[key]
        sk["lines"].append({"edge": key, "class": e.cls, "from": [a[0], a[1]], "to": [b[0], b[1]],
                            "length_ft": ln, "label": _ft_in(ln)})
    for fid in sorted(m.facets):
        f = m.facets[fid]
        pts = g.facet_points(fid)
        cx = sum(p[0] for p in pts) / len(pts)
        cy = sum(p[1] for p in pts) / len(pts)
        pitch = "vertical" if f.pitch is None else f"{f.pitch:.2f}/12"
        sk["facets"].append({"id": fid, "centroid": [cx, cy], "area_sqft": f.area, "pitch_x12": f.pitch,
                             "label": f"{fid}: {f.area:,.1f} sq ft, {pitch}"})
    sk["totals"] = {"area_sqft": m.total_area, "squares": m.squares, "lf": dict(m.lf)}
    return sk


def sketch_svg(sk: Dict[str, Any]) -> str:
    title = "PROVISIONAL" if sk["status"] != "complete" else "Measured from traces and verified references"
    out: List[str] = []
    lines = sk["lines"]
    if not lines:
        h = 220
        out.append(f'<svg xmlns="http://www.w3.org/2000/svg" width="{SVG_W}" height="{h}" viewBox="0 0 {SVG_W} {h}" role="img" aria-label="{escape(title)}">')
        out.append('<rect width="100%" height="100%" fill="#ffffff"/>')
        out.append(f'<text x="20" y="40" font-family="sans-serif" font-size="22" font-weight="700" fill="#9a3412">{escape(title)}</text>')
        y = 75
        for code in sk["missing"]:
            out.append(f'<text x="20" y="{y}" font-family="sans-serif" font-size="15" fill="#111827">Missing: {escape(code)}</text>')
            y += 22
        for code in sk["blocking"]:
            out.append(f'<text x="20" y="{y}" font-family="sans-serif" font-size="15" fill="#111827">Does not fit: {escape(str(code))}</text>')
            y += 22
        for n in sk["notes"]:
            out.append(f'<text x="20" y="{y}" font-family="sans-serif" font-size="15" fill="#374151">{escape(n)}</text>')
            y += 22
        out.append("</svg>")
        return "".join(out)
    xs = [c for ln in lines for c in (ln["from"][0], ln["to"][0])]
    ys = [c for ln in lines for c in (ln["from"][1], ln["to"][1])]
    minx, maxx, miny, maxy = min(xs), max(xs), min(ys), max(ys)
    span = max(maxx - minx, maxy - miny, 1e-9)
    k = (SVG_W - 2 * PAD) / span
    H = int((maxy - miny) * k + 2 * PAD + 90)

    def X(x: float) -> float:
        return round(PAD + (x - minx) * k, 2)

    def Y(y: float) -> float:  # front eave (y = 0) at the bottom, as seen from the street
        return round(PAD + 40 + (maxy - y) * k, 2)

    colour = {"eave": "#1d4ed8", "rake": "#047857", "ridge": "#b91c1c"}
    out.append(f'<svg xmlns="http://www.w3.org/2000/svg" width="{SVG_W}" height="{H}" viewBox="0 0 {SVG_W} {H}" role="img" aria-label="{escape(title)}">')
    out.append('<rect width="100%" height="100%" fill="#ffffff"/>')
    out.append(f'<text x="20" y="32" font-family="sans-serif" font-size="18" font-weight="700" fill="{"#9a3412" if sk["status"] != "complete" else "#111827"}">{escape(title)}</text>')
    cx, cy = (minx + maxx) / 2, (miny + maxy) / 2
    for ln in lines:
        (x1, y1), (x2, y2) = ln["from"], ln["to"]
        out.append(f'<line x1="{X(x1)}" y1="{Y(y1)}" x2="{X(x2)}" y2="{Y(y2)}" stroke="{colour.get(ln["class"], "#111827")}" stroke-width="3" data-edge="{escape(ln["edge"])}" data-class="{escape(ln["class"])}"/>')
        mx, my = (x1 + x2) / 2, (y1 + y2) / 2
        # nudge labels away from the centre so they do not sit on the lines
        dx, dy = mx - cx, my - cy
        nx, ny = X(mx) + (14 if dx > 0 else -14 if dx < 0 else 0), Y(my) + (-8 if dy > 0 else 18 if dy < 0 else -8)
        anchor = "start" if dx > 0 else "end" if dx < 0 else "middle"
        out.append(f'<text x="{round(nx, 2)}" y="{round(ny, 2)}" text-anchor="{anchor}" font-family="sans-serif" font-size="13" fill="#111827" data-edge="{escape(ln["edge"])}">{escape(ln["class"])} {escape(ln["label"])}</text>')
    for f in sk["facets"]:
        fx, fy = f["centroid"]
        out.append(f'<text x="{X(fx)}" y="{Y(fy)}" text-anchor="middle" font-family="sans-serif" font-size="13" fill="#374151" data-facet="{escape(f["id"])}">{escape(f["label"])}</text>')
    t = sk["totals"]
    out.append(f'<text x="20" y="{H - 20}" font-family="sans-serif" font-size="14" fill="#111827">Total {t["area_sqft"]:,.1f} sq ft ({t["squares"]:.2f} squares, no waste). Front (street side) at the bottom.</text>')
    out.append("</svg>")
    return "".join(out)
