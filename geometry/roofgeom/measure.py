"""Deterministic measurements from a RoofGraph. No randomness, no I/O."""
from __future__ import annotations

import math
from dataclasses import dataclass, field
from typing import Any, Dict, List, Optional, Sequence

from . import vec
from .errors import GeometryError
from .graph import EDGE_CLASSES, EXPECTED_FACETS, RoofGraph
from .triangulate import newell_vector, triangle_area, triangulate

# Facets steeper than this (nz/|n|) are treated as vertical: no defined pitch.
_VERTICAL_EPS = 1e-9

DEFAULT_PLANAR_TOL = 0.02  # length units (feet): about 1/4 inch


@dataclass
class Issue:
    level: str  # "error" or "warning"
    code: str
    message: str

    def to_dict(self) -> Dict[str, str]:
        return {"level": self.level, "code": self.code, "message": self.message}


@dataclass
class FacetMeasure:
    id: str
    area: float             # true (sloped) area, from 3D triangulation
    plan_area: float        # area projected onto the horizontal plane
    pitch: Optional[float]  # rise per 12 of run (x/12); None if vertical
    pitch_degrees: Optional[float]
    planarity_deviation: float  # max vertex distance from the facet plane

    def to_dict(self) -> Dict[str, Any]:
        return dict(self.__dict__)


@dataclass
class Measurements:
    facets: Dict[str, FacetMeasure]
    total_area: float
    total_plan_area: float
    squares: float                 # total_area / 100 (measured only; no waste)
    lf: Dict[str, float]           # linear feet by edge class (every class present)
    lf_total: float
    edge_lengths: Dict[str, float]  # "a|b" -> length, one entry per edge
    issues: List[Issue] = field(default_factory=list)
    graph_version: int = 0

    @property
    def errors(self) -> List[Issue]:
        return [i for i in self.issues if i.level == "error"]

    def to_dict(self) -> Dict[str, Any]:
        return {
            "facets": {k: v.to_dict() for k, v in self.facets.items()},
            "total_area": self.total_area,
            "total_plan_area": self.total_plan_area,
            "squares": self.squares,
            "lf": dict(self.lf),
            "lf_total": self.lf_total,
            "edge_lengths": dict(self.edge_lengths),
            "issues": [i.to_dict() for i in self.issues],
            "graph_version": self.graph_version,
        }


def facet_pitch(normal: vec.Vec3) -> Optional[float]:
    """Rise per 12 of run for a facet with the given (non-unit) normal.

    slope = |horizontal part of n| / |vertical part of n| = rise / run.
    """
    n = vec.norm(normal)
    if n == 0.0:
        return None
    nz = abs(normal[2]) / n
    if nz < _VERTICAL_EPS:
        return None
    return 12.0 * math.hypot(normal[0], normal[1]) / abs(normal[2])


def planarity_deviation(points: Sequence[vec.Vec3]) -> Optional[float]:
    """Max distance of the points from the facet's best (Newell) plane through the
    centroid. None when the polygon has no defined normal (zero area)."""
    normal = newell_vector(points)
    if vec.norm(normal) == 0.0:
        return None
    un = vec.unit(normal)
    centroid = tuple(sum(p[i] for p in points) / len(points) for i in range(3))
    return max(abs(vec.dot(vec.sub(p, centroid), un)) for p in points)


def validate(graph: RoofGraph, planar_tol: float = DEFAULT_PLANAR_TOL) -> List[Issue]:
    """Structural, planarity and vertical-facet checks.

    Errors make the totals untrustworthy. A facet whose vertices deviate more than
    `planar_tol` (length units) from its best-fit plane is a `non_planar` error; a
    vertical facet (pitch undefined) is a `vertical_facet` error. Degenerate or
    self-intersecting outlines are reported by measure() (`bad_facet`), which needs
    the triangulation.
    """
    issues: List[Issue] = []
    if not graph.facets:
        issues.append(Issue("error", "no_facets", "roof has no facets"))
    edges = {e.key: e for e in graph.edges}
    use: Dict[tuple, int] = {k: 0 for k in edges}
    for f in graph.facets:
        for key in graph.facet_edge_keys(f.id):
            if key not in edges:
                issues.append(Issue(
                    "error", "unclassified_edge",
                    f"facet {f.id} boundary {key[0]}-{key[1]} is not a classified edge"))
            else:
                use[key] += 1
    for key, n in use.items():
        cls = edges[key].cls
        if n == 0:
            issues.append(Issue("error", "orphan_edge",
                                f"edge {key[0]}-{key[1]} ({cls}) borders no facet"))
        elif n > 2:
            issues.append(Issue("error", "edge_over_shared",
                                f"edge {key[0]}-{key[1]} borders {n} facets"))
        elif n not in EXPECTED_FACETS[cls]:
            issues.append(Issue("warning", "edge_class_mismatch",
                                f"{cls} edge {key[0]}-{key[1]} borders {n} facet(s)"))
    for key, e in edges.items():
        if graph.edge_length(e) == 0.0:
            issues.append(Issue("error", "zero_length_edge",
                                f"edge {key[0]}-{key[1]} has zero length"))
    for f in graph.facets:
        pts = graph.facet_points(f.id)
        dev = planarity_deviation(pts)
        if dev is None:
            continue
        if dev > planar_tol:
            issues.append(Issue("error", "non_planar",
                                f"facet {f.id} deviates {dev:.4f} from a plane (tol {planar_tol})"))
        if facet_pitch(newell_vector(pts)) is None:
            issues.append(Issue("error", "vertical_facet",
                                f"facet {f.id} is vertical; pitch undefined"))
    return issues


def measure(graph: RoofGraph, strict: bool = True,
            planar_tol: float = DEFAULT_PLANAR_TOL) -> Measurements:
    """Compute areas, pitches, LF and squares for the current vertex positions.

    strict=True raises GeometryError if any error-level issue exists
    (unclassified/orphan edges, vertical or degenerate or non-planar facets).
    strict=False returns the numbers plus the issues, for interactive editing.
    """
    issues = validate(graph, planar_tol)
    fm: Dict[str, FacetMeasure] = {}
    for f in graph.facets:
        pts = graph.facet_points(f.id)
        try:
            tris = triangulate(pts)
        except GeometryError as exc:
            issues.append(Issue("error", "bad_facet", f"facet {f.id}: {exc}"))
            continue
        area = sum(triangle_area(pts[i], pts[j], pts[k]) for i, j, k in tris)
        normal = newell_vector(pts)
        un = vec.unit(normal)
        dev = planarity_deviation(pts) or 0.0
        pitch = facet_pitch(normal)
        deg = None if pitch is None else math.degrees(math.atan(pitch / 12.0))
        fm[f.id] = FacetMeasure(f.id, area, area * abs(un[2]), pitch, deg, dev)

    if strict:
        errs = [i for i in issues if i.level == "error"]
        if errs:
            raise GeometryError("; ".join(i.message for i in errs))

    parts: Dict[str, List[float]] = {c: [] for c in EDGE_CLASSES}
    lengths: Dict[str, float] = {}
    for e in graph.edges:  # one entry per unordered vertex pair: shared edges count once
        ln = graph.edge_length(e)
        parts[e.cls].append(ln)
        lengths[f"{e.key[0]}|{e.key[1]}"] = ln
    lf = {c: math.fsum(v) for c, v in parts.items()}
    total = math.fsum(m.area for m in fm.values())
    return Measurements(
        facets=fm,
        total_area=total,
        total_plan_area=math.fsum(m.plan_area for m in fm.values()),
        squares=total / 100.0,
        lf=lf,
        lf_total=math.fsum(lf.values()),
        edge_lengths=lengths,
        issues=issues,
        graph_version=graph.version,
    )
