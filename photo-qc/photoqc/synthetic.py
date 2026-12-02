"""SYNTHETIC labeled photo set, generated in code (deterministic, seeded). No real or customer photos.

Every image is rendered from random shapes and textures with numpy, degraded in a known way, and saved to
an in-memory JPEG. The expected result of each check is known by construction, which is what the
accuracy report scores against. This measures whether the checks implement their rules; it does NOT
show how they perform on real house photos (that needs the pilot set and a separate OK).

Expected labels per check: True = the check should pass, False = it should flag, None = not scored
(either the label is ambiguous for that image, or the check should be skipped).
"""
from __future__ import annotations

import io
from dataclasses import dataclass, field
from typing import Dict, List, Optional, Tuple

import numpy as np
from PIL import ExifTags, Image, ImageFilter
from scipy.ndimage import uniform_filter1d

W, H = 3200, 2400          # base "phone" frame: long edge >= 3000 so a good photo passes the resolution rule
CHECKS = ("blur", "exposure", "resolution", "lens", "exif", "overlap")


@dataclass
class ExifSpec:
    write: bool = True
    focal_length_mm: Optional[float] = 6.86
    focal_35mm: Optional[float] = 26.0
    zoom: Optional[float] = 1.0
    dimensions: bool = True
    datetime: bool = True
    gps: bool = False


@dataclass
class LabeledImage:
    id: str
    group: str                       # good, blur_gauss, blur_motion, under, over, lowres, zoom, lens, exif_missing, exif_partial, overlap_*
    data: bytes
    expected: Dict[str, Optional[bool]]
    prev_id: Optional[str] = None    # overlap pairs: id of the previous shot
    notes: str = ""
    size: Tuple[int, int] = (W, H)


# ---- rendering ----------------------------------------------------------------------------
def render_scene(seed: int, width: int = W, height: int = H) -> np.ndarray:
    """A roof-ish textured scene as uint8 HxWx3. Values stay in 25..200 so gain 1.2 never clips."""
    rng = np.random.default_rng(seed)
    cell = 40
    low = rng.random((height // cell + 2, width // cell + 2, 3), dtype=np.float32)
    base = np.asarray(
        Image.fromarray((low * 255).astype(np.uint8)).resize((width, height), Image.Resampling.BICUBIC),
        dtype=np.float32) / 255.0 * 80.0 + 60.0
    canvas = base
    sky_h = height // 5
    canvas[:sky_h] = np.linspace(185, 150, sky_h, dtype=np.float32)[:, None, None] + np.array([0, 5, 15], np.float32)
    # shingle courses: horizontal bands with per-block brightness jitter
    row = 18
    for y in range(sky_h + row, height, row):
        canvas[y:y + 3] -= 25
    for _ in range((width * height) // 4500):
        x, y = int(rng.integers(0, width - 8)), int(rng.integers(sky_h, height - 8))
        w, h = int(rng.integers(6, 140)), int(rng.integers(6, 120))
        canvas[y:y + h, x:x + w] = rng.integers(30, 190, 3).astype(np.float32)
    return np.clip(canvas, 25, 200).astype(np.uint8)


_NOISE_TILE: Dict[int, np.ndarray] = {}


def _noise_like(shape, seed: int, sigma: float) -> np.ndarray:
    """Gaussian noise of `shape`: one fixed 512x512x3 tile tiled with a seed-dependent offset (fast, deterministic)."""
    if 0 not in _NOISE_TILE:
        _NOISE_TILE[0] = np.random.default_rng(424242).normal(0.0, 1.0, (512, 512, 3)).astype(np.float32)
    rng = np.random.default_rng(seed)
    dy, dx = int(rng.integers(0, 512)), int(rng.integers(0, 512))
    t = np.roll(_NOISE_TILE[0], (dy, dx), axis=(0, 1))
    reps = (-(-shape[0] // 512), -(-shape[1] // 512), 1)
    return (np.tile(t, reps)[: shape[0], : shape[1]] * np.float32(sigma)).astype(np.float32, copy=False)


def to_jpeg(arr: np.ndarray, exif: ExifSpec, noise_seed: int, noise_sigma: float = 1.5, quality: int = 90) -> bytes:
    """Add sensor-like noise, quantise, and encode with the requested EXIF."""
    a = arr.astype(np.float32) + _noise_like(arr.shape, noise_seed, noise_sigma)
    im = Image.fromarray(np.clip(a, 0, 255).astype(np.uint8))
    kw = {"quality": quality}
    if exif.write:
        ex = Image.Exif()
        ex[0x010F], ex[0x0110] = "SyntheticCam", "SC-1"
        ifd = ex.get_ifd(ExifTags.IFD.Exif)
        if exif.focal_length_mm is not None:
            ifd[0x920A] = exif.focal_length_mm
        if exif.focal_35mm is not None:
            ifd[0xA405] = int(exif.focal_35mm)
        if exif.zoom is not None:
            ifd[0xA404] = exif.zoom
        if exif.dimensions:
            ifd[0xA002], ifd[0xA003] = im.size
        if exif.datetime:
            ifd[0x9003] = "2026:11:21 10:15:00"
        if exif.gps:
            gps = ex.get_ifd(ExifTags.IFD.GPSInfo)
            gps[1], gps[2], gps[3], gps[4] = "N", (35.0, 47.0, 0.0), "W", (78.0, 38.0, 0.0)
        kw["exif"] = ex
    buf = io.BytesIO()
    im.save(buf, "JPEG", **kw)
    return buf.getvalue()


def gaussian_blur(arr: np.ndarray, sigma: float) -> np.ndarray:
    return np.asarray(Image.fromarray(arr).filter(ImageFilter.GaussianBlur(radius=sigma)))


def motion_blur(arr: np.ndarray, length: int) -> np.ndarray:
    return uniform_filter1d(arr.astype(np.float32), size=length, axis=1, mode="nearest")


def _expected(**kw) -> Dict[str, Optional[bool]]:
    e: Dict[str, Optional[bool]] = {c: True for c in CHECKS}
    e["overlap"] = None            # singles have no previous shot: the check must be skipped
    e.update(kw)
    return e


# ---- the labeled set ----------------------------------------------------------------------
def build_labeled_set(seed: int = 20261201) -> List[LabeledImage]:
    """>= 40 (here 69) labeled images: singles first, then overlap pairs. Deterministic for a given seed."""
    out: List[LabeledImage] = []
    n_scenes = 12
    scenes = [render_scene(seed + i) for i in range(n_scenes)]
    ctr = [0]

    def noise() -> int:
        ctr[0] += 1
        return seed * 1000 + ctr[0]

    def add(id_, group, arr, exif=None, expected=None, **kw):
        out.append(LabeledImage(id_, group, to_jpeg(arr, exif or ExifSpec(), noise()),
                                expected or _expected(), size=(arr.shape[1], arr.shape[0]), **kw))

    # good: 12 scenes, mild exposure variation inside the allowed band
    for i, s in enumerate(scenes):
        gain = (0.85, 1.0, 1.15, 0.9, 1.0, 1.1, 0.95, 1.0, 1.2, 0.8, 1.05, 1.0)[i]
        add(f"good_{i:02d}", "good", np.clip(s.astype(np.float32) * gain, 0, 255).astype(np.uint8))
    # blur: clearly out of focus (gaussian) and motion; exposure/other checks unaffected
    for i, sg in enumerate((3, 4, 5, 6, 8, 10)):
        add(f"blur_gauss_{sg:02d}", "blur_gauss", gaussian_blur(scenes[i % n_scenes], sg),
            expected=_expected(blur=False), notes=f"gaussian sigma {sg}px at {W}px wide")
    for i, ln in enumerate((30, 45, 60, 80)):
        add(f"blur_motion_{ln:02d}", "blur_motion", motion_blur(scenes[(i + 3) % n_scenes], ln).astype(np.uint8),
            expected=_expected(blur=False), notes=f"horizontal motion blur {ln}px")
    # exposure: blur label not scored (a washed-out or near-black image has no reliable sharpness label)
    for i, g in enumerate((0.12, 0.15, 0.18, 0.20, 0.22)):
        add(f"under_{int(g * 100):02d}", "under",
            np.clip(scenes[(i + 5) % n_scenes].astype(np.float32) * g, 0, 255).astype(np.uint8),
            expected=_expected(exposure=False, blur=None), notes=f"gain {g}")
    for i, g in enumerate((2.3, 2.6, 3.0, 3.5, 4.0)):
        add(f"over_{int(g * 10):02d}", "over",
            np.clip(scenes[(i + 7) % n_scenes].astype(np.float32) * g, 0, 255).astype(np.uint8),
            expected=_expected(exposure=False, blur=None), notes=f"gain {g}")
    # resolution: sharp, correctly exposed, EXIF dims match the file
    for i, le in enumerate((1600, 1800, 2000, 2200, 2400, 2800)):
        im = Image.fromarray(scenes[(i + 2) % n_scenes]).resize((le, le * H // W), Image.Resampling.LANCZOS)
        add(f"lowres_{le}", "lowres", np.asarray(im), expected=_expected(resolution=False), notes=f"{le}px long edge")
    # digital zoom reported in EXIF (image itself full size) and wrong lens by focal length
    for i, z in enumerate((2.0, 2.5, 4.0)):
        add(f"zoom_{int(z * 10):02d}", "zoom", scenes[(i + 4) % n_scenes], ExifSpec(zoom=z),
            _expected(resolution=False), notes=f"DigitalZoomRatio {z}")
    for i, f35 in enumerate((13, 14, 52, 77)):
        add(f"lens_{f35:02d}mm", "lens", scenes[(i + 6) % n_scenes], ExifSpec(focal_35mm=f35, focal_length_mm=f35 / 3.8),
            _expected(lens=False), notes=f"35mm-equivalent {f35}")
    # EXIF problems (the image data is fine): missing entirely, or partial
    for i in range(4):
        add(f"exif_missing_{i}", "exif_missing", scenes[(i + 1) % n_scenes], ExifSpec(write=False),
            _expected(exif=False, lens=None))
    for i in range(3):
        spec = (ExifSpec(focal_length_mm=None, focal_35mm=None, zoom=None),          # no focal length
                ExifSpec(dimensions=False),                                           # no pixel dimensions
                ExifSpec(focal_length_mm=None, focal_35mm=None, dimensions=False))[i]  # neither
        add(f"exif_partial_{i}", "exif_partial", scenes[(i + 8) % n_scenes], spec,
            _expected(exif=False, lens=None if spec.focal_35mm is None else True))

    # ---- overlap pairs: photo A, then photo B of the same wide scene shifted sideways ----------
    pair_defs = [  # (shift as fraction of frame width, expected overlap pass, tag)
        (0.20, True, "good"), (0.25, True, "good"), (0.30, True, "good"), (0.30, True, "good"), (0.35, True, "good"),
        (0.35, True, "good"), (0.40, True, "good"), (0.40, True, "good"), (0.22, True, "good"), (0.28, True, "good"),
        (0.88, False, "low"), (0.92, False, "low"),
        (1.05, False, "none"), (1.15, False, "none"),
    ]
    rng = np.random.default_rng(seed + 777)
    for k, (shift, ok, tag) in enumerate(pair_defs):
        canvas = render_scene(seed + 100 + k, int(W * 2.25), H)
        x0 = 100
        a = canvas[:, x0:x0 + W]
        b_im = Image.fromarray(canvas[:, x0 + int(shift * W):x0 + int(shift * W) + W])
        ang, sc = float(rng.uniform(-3, 3)), float(rng.uniform(0.96, 1.04))
        b_im = b_im.rotate(ang, resample=Image.Resampling.BICUBIC, fillcolor=(110, 110, 110)).resize(
            (int(W * sc), int(H * sc)), Image.Resampling.BICUBIC)
        b = np.asarray(b_im)
        gain = float(rng.uniform(0.9, 1.1))
        b = np.clip(b.astype(np.float32) * gain, 0, 255).astype(np.uint8)
        a_id, b_id = f"pair_{tag}_{k:02d}_a", f"pair_{tag}_{k:02d}_b"
        add(a_id, "pair_first", a, expected=_expected())
        add(b_id, f"overlap_{tag}", b, expected=_expected(overlap=ok, resolution=None if b.shape[1] < 3000 else True),
            prev_id=a_id, notes=f"B shifted {shift:.2f} of frame width (~{max(0.0, 1 - shift) * 100:.0f}% overlap), "
                                f"rot {ang:+.1f} deg, scale {sc:.2f}")
    # pairs of unrelated scenes (no common content at all)
    for k in range(4):
        a = render_scene(seed + 500 + 2 * k)
        b = render_scene(seed + 501 + 2 * k)
        a_id, b_id = f"pair_unrelated_{k}_a", f"pair_unrelated_{k}_b"
        add(a_id, "pair_first", a, expected=_expected())
        add(b_id, "overlap_none", b, expected=_expected(overlap=False), prev_id=a_id, notes="unrelated scene")
    return out


_CACHE: Dict[int, List[LabeledImage]] = {}


def labeled_set(seed: int = 20261201) -> List[LabeledImage]:
    if seed not in _CACHE:
        _CACHE[seed] = build_labeled_set(seed)
    return _CACHE[seed]
