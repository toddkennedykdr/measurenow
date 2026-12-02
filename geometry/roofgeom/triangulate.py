"""Triangulation of a planar (or nearly planar) 3D polygon.

The polygon is projected onto the plane of its area-weighted (Newell) normal,
ear-clipped in 2D (handles non-convex outlines such as the notched main slope
of an L-shaped roof), and the area of every triangle is then measured in 3D.
"""
from __future__ import annotations

from typing import List, Sequence, Tuple

from . import vec
from .errors import GeometryError


def newell_vector(points: Sequence[vec.Vec3]) -> vec.Vec3:
    """Newell vector: normal direction with magnitude = 2 x polygon area."""
    nx = ny = nz = 0.0
    n = len(points)
    # Work relative to the first point to keep the sums well conditioned for
    # roofs placed far from the coordinate origin.
    o = points[0]
    for i in range(n):
        a = vec.sub(points[i], o)
        b = vec.sub(points[(i + 1) % n], o)
        c = vec.cross(a, b)
        nx += c[0]
        ny += c[1]
        nz += c[2]
    return (nx, ny, nz)


def _basis(normal: vec.Vec3) -> Tuple[vec.Vec3, vec.Vec3]:
    n = vec.unit(normal)
    # pick the axis least aligned with n to build a stable orthonormal basis
    ax = min(range(3), key=lambda i: abs(n[i]))
    helper = [0.0, 0.0, 0.0]
    helper[ax] = 1.0
    u = vec.unit(vec.cross(n, helper))
    v = vec.cross(n, u)
    return u, v


def _cross2(o, a, b) -> float:
    return (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0])


def _in_triangle(p, a, b, c, eps: float) -> bool:
    d1 = _cross2(a, b, p)
    d2 = _cross2(b, c, p)
    d3 = _cross2(c, a, p)
    neg = d1 < -eps or d2 < -eps or d3 < -eps
    pos = d1 > eps or d2 > eps or d3 > eps
    return not (neg and pos)


def triangulate(points: Sequence[vec.Vec3]) -> List[Tuple[int, int, int]]:
    """Return triangles as index triples into `points` (ear clipping)."""
    n = len(points)
    if n < 3:
        raise GeometryError("a facet needs at least 3 vertices")
    normal = newell_vector(points)
    if vec.norm(normal) == 0.0:
        raise GeometryError("degenerate facet (zero area)")
    u, v = _basis(normal)
    o = points[0]
    pts2 = [(vec.dot(vec.sub(p, o), u), vec.dot(vec.sub(p, o), v)) for p in points]
    # make the 2D polygon counter-clockwise
    area2 = sum(
        pts2[i][0] * pts2[(i + 1) % n][1] - pts2[(i + 1) % n][0] * pts2[i][1]
        for i in range(n)
    )
    idx = list(range(n))
    if area2 < 0:
        idx.reverse()
    extent = max(max(abs(p[0]), abs(p[1])) for p in pts2) or 1.0
    eps = 1e-12 * extent * extent
    tris: List[Tuple[int, int, int]] = []
    guard = 0
    while len(idx) > 3:
        guard += 1
        if guard > n * n + 10:
            raise GeometryError("could not triangulate facet (self-intersecting outline?)")
        m = len(idx)
        clipped = False
        for k in range(m):
            i0, i1, i2 = idx[(k - 1) % m], idx[k], idx[(k + 1) % m]
            a, b, c = pts2[i0], pts2[i1], pts2[i2]
            cr = _cross2(a, b, c)
            if abs(cr) <= eps:
                # collinear vertex (e.g. a mid-eave vertex): zero-area ear, drop it
                tris.append((i0, i1, i2))
                del idx[k]
                clipped = True
                break
            if cr < 0:
                continue  # reflex corner
            if any(
                j not in (i0, i1, i2) and _in_triangle(pts2[j], a, b, c, eps)
                and pts2[j] not in (a, b, c)
                for j in idx
            ):
                continue
            tris.append((i0, i1, i2))
            del idx[k]
            clipped = True
            break
        if not clipped:
            raise GeometryError("could not triangulate facet (self-intersecting outline?)")
    tris.append((idx[0], idx[1], idx[2]))
    return tris


def triangle_area(a: vec.Vec3, b: vec.Vec3, c: vec.Vec3) -> float:
    return 0.5 * vec.norm(vec.cross(vec.sub(b, a), vec.sub(c, a)))
