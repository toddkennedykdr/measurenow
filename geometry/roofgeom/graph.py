"""Roof graph: 3D vertices, classified edges, planar facets.

Conventions
-----------
* Coordinates are (x, y, z) in one consistent length unit (feet in MeasureNow).
  +z is up. Facet pitch is measured against the horizontal (x/y) plane.
* An edge is stored exactly once per unordered vertex pair, so an edge shared by
  two facets (ridge, hip, valley) is counted once in linear-foot totals.
* A facet is an ordered loop of vertex ids (either winding). Every consecutive
  vertex pair of the loop must be a registered edge.
"""
from __future__ import annotations

import copy
from dataclasses import dataclass, field
from typing import Any, Dict, Iterable, List, Mapping, Optional, Sequence, Tuple

from .errors import GeometryError
from .vec import Vec3

EDGE_CLASSES = ("eave", "rake", "ridge", "hip", "valley", "flashing")

# Facets an edge of each class normally borders. Used for warnings only.
EXPECTED_FACETS = {
    "eave": (1,),
    "rake": (1,),
    "ridge": (2,),
    "hip": (2,),
    "valley": (2,),
    "flashing": (1, 2),
}


def _pair(a: str, b: str) -> Tuple[str, str]:
    return (a, b) if a <= b else (b, a)


@dataclass(frozen=True)
class Edge:
    a: str
    b: str
    cls: str

    @property
    def key(self) -> Tuple[str, str]:
        return _pair(self.a, self.b)


@dataclass(frozen=True)
class Facet:
    id: str
    vertices: Tuple[str, ...]


@dataclass(frozen=True)
class VertexEdit:
    """One recorded vertex move (provenance for manual edits)."""
    vertex: str
    old: Vec3
    new: Vec3
    source: str


class RoofGraph:
    """Mutable roof graph with a version counter used for recalculation."""

    def __init__(self) -> None:
        self._vertices: Dict[str, Vec3] = {}
        self._edges: Dict[Tuple[str, str], Edge] = {}
        self._facets: Dict[str, Facet] = {}
        self.version = 0
        self.edit_log: List[VertexEdit] = []

    # ---- construction ---------------------------------------------------
    def add_vertex(self, vid: str, xyz: Sequence[float]) -> None:
        if vid in self._vertices:
            raise GeometryError(f"duplicate vertex id {vid!r}")
        self._vertices[vid] = _as_vec(xyz)
        self.version += 1

    def add_edge(self, a: str, b: str, cls: str) -> None:
        if cls not in EDGE_CLASSES:
            raise GeometryError(f"unknown edge class {cls!r}; expected one of {EDGE_CLASSES}")
        if a == b:
            raise GeometryError("edge endpoints must differ")
        for v in (a, b):
            if v not in self._vertices:
                raise GeometryError(f"edge references unknown vertex {v!r}")
        e = Edge(a, b, cls)
        if e.key in self._edges:
            raise GeometryError(f"duplicate edge {e.key}; each edge is stored once")
        self._edges[e.key] = e
        self.version += 1

    def add_facet(self, fid: str, vertex_ids: Iterable[str]) -> None:
        if fid in self._facets:
            raise GeometryError(f"duplicate facet id {fid!r}")
        vs = tuple(vertex_ids)
        if len(vs) < 3:
            raise GeometryError("a facet needs at least 3 vertices")
        if len(set(vs)) != len(vs):
            raise GeometryError("a facet may not repeat a vertex")
        for v in vs:
            if v not in self._vertices:
                raise GeometryError(f"facet references unknown vertex {v!r}")
        self._facets[fid] = Facet(fid, vs)
        self.version += 1

    # ---- access ---------------------------------------------------------
    @property
    def vertices(self) -> Mapping[str, Vec3]:
        return dict(self._vertices)

    @property
    def edges(self) -> Tuple[Edge, ...]:
        return tuple(self._edges.values())

    @property
    def facets(self) -> Tuple[Facet, ...]:
        return tuple(self._facets.values())

    def vertex(self, vid: str) -> Vec3:
        try:
            return self._vertices[vid]
        except KeyError:
            raise GeometryError(f"unknown vertex {vid!r}") from None

    def facet_points(self, fid: str) -> List[Vec3]:
        return [self._vertices[v] for v in self._facets[fid].vertices]

    def edge_length(self, e: Edge) -> float:
        from . import vec
        return vec.dist(self._vertices[e.a], self._vertices[e.b])

    def facet_edge_keys(self, fid: str) -> List[Tuple[str, str]]:
        vs = self._facets[fid].vertices
        return [_pair(vs[i], vs[(i + 1) % len(vs)]) for i in range(len(vs))]

    # ---- edits ----------------------------------------------------------
    def move_vertex(self, vid: str, xyz: Sequence[float], source: str = "manual") -> None:
        """Move one vertex. Dependents recalculate on the next measure() call."""
        self.edit_vertices({vid: xyz}, source=source)

    def edit_vertices(self, moves: Mapping[str, Sequence[float]], source: str = "manual") -> None:
        """Atomically move several vertices (all-or-nothing)."""
        new: Dict[str, Vec3] = {}
        for vid, xyz in moves.items():
            if vid not in self._vertices:
                raise GeometryError(f"unknown vertex {vid!r}")
            new[vid] = _as_vec(xyz)
        for vid, xyz in new.items():
            self.edit_log.append(VertexEdit(vid, self._vertices[vid], xyz, source))
            self._vertices[vid] = xyz
        self.version += 1

    def copy(self) -> "RoofGraph":
        return copy.deepcopy(self)

    # ---- (de)serialisation ---------------------------------------------
    def to_dict(self) -> Dict[str, Any]:
        return {
            "vertices": {k: list(v) for k, v in self._vertices.items()},
            "edges": [{"a": e.a, "b": e.b, "class": e.cls} for e in self._edges.values()],
            "facets": [{"id": f.id, "vertices": list(f.vertices)} for f in self._facets.values()],
        }

    @classmethod
    def from_dict(cls, d: Mapping[str, Any]) -> "RoofGraph":
        g = cls()
        for k, v in d["vertices"].items():
            g.add_vertex(k, v)
        for e in d["edges"]:
            g.add_edge(e["a"], e["b"], e["class"])
        for f in d["facets"]:
            g.add_facet(f["id"], f["vertices"])
        return g


def _as_vec(xyz: Sequence[float]) -> Vec3:
    if len(xyz) != 3:
        raise GeometryError("a vertex needs exactly 3 coordinates")
    out = (float(xyz[0]), float(xyz[1]), float(xyz[2]))
    for c in out:
        if c != c or c in (float("inf"), float("-inf")):
            raise GeometryError("vertex coordinates must be finite")
    return out
