"""Image + EXIF reading (Pillow only; local files or bytes; no network)."""
from __future__ import annotations

import io
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Dict, Optional, Tuple, Union

import numpy as np
from PIL import ExifTags, Image

Source = Union[str, Path, bytes]

_TAGS = {
    "make": 0x010F, "model": 0x0110, "orientation": 0x0112, "datetime": 0x0132,
}
_EXIF_IFD = {
    "exposure_time_s": 0x829A, "f_number": 0x829D, "iso": 0x8827, "datetime_original": 0x9003,
    "focal_length_mm": 0x920A, "pixel_x": 0xA002, "pixel_y": 0xA003, "digital_zoom_ratio": 0xA404,
    "focal_length_35mm": 0xA405, "lens_model": 0xA434,
}


class UnreadableImage(ValueError):
    """The file could not be opened or decoded as an image."""


@dataclass
class ExifInfo:
    readable: bool = True
    present: bool = False           # any EXIF tag at all
    make: Optional[str] = None
    model: Optional[str] = None
    lens_model: Optional[str] = None
    orientation: Optional[int] = None
    focal_length_mm: Optional[float] = None
    focal_length_35mm: Optional[float] = None
    digital_zoom_ratio: Optional[float] = None
    pixel_x: Optional[int] = None
    pixel_y: Optional[int] = None
    datetime_original: Optional[str] = None
    has_gps: bool = False
    f_number: Optional[float] = None
    exposure_time_s: Optional[float] = None
    iso: Optional[int] = None

    @property
    def has_dimensions(self) -> bool:
        return bool(self.pixel_x and self.pixel_y)


@dataclass
class Photo:
    width: int
    height: int
    exif: ExifInfo
    gray: np.ndarray            # float32, 0..255, long edge <= analysis size, EXIF-orientation upright
    analysis_scale: float       # gray.shape long edge / true long edge

    @property
    def long_edge(self) -> int:
        return max(self.width, self.height)


def _num(v: Any) -> Optional[float]:
    try:
        f = float(v)
    except (TypeError, ValueError, ZeroDivisionError):
        return None
    return f if np.isfinite(f) else None


def _str(v: Any) -> Optional[str]:
    if isinstance(v, bytes):
        v = v.decode("utf-8", "ignore")
    if isinstance(v, str):
        v = v.strip("\x00 ").strip()
        return v[:128] or None
    return None


def read_exif(img: Image.Image) -> ExifInfo:
    info = ExifInfo()
    try:
        exif = img.getexif()
        info.present = len(exif) > 0
        if not info.present:
            return info
        info.make = _str(exif.get(_TAGS["make"]))
        info.model = _str(exif.get(_TAGS["model"]))
        o = _num(exif.get(_TAGS["orientation"]))
        info.orientation = int(o) if o in (1, 2, 3, 4, 5, 6, 7, 8) else None
        ifd = exif.get_ifd(ExifTags.IFD.Exif)
        info.focal_length_mm = _num(ifd.get(_EXIF_IFD["focal_length_mm"]))
        info.focal_length_35mm = _num(ifd.get(_EXIF_IFD["focal_length_35mm"]))
        zoom = _num(ifd.get(_EXIF_IFD["digital_zoom_ratio"]))
        info.digital_zoom_ratio = zoom if zoom and zoom > 0 else None   # 0 means "not used" in EXIF
        px, py = _num(ifd.get(_EXIF_IFD["pixel_x"])), _num(ifd.get(_EXIF_IFD["pixel_y"]))
        info.pixel_x = int(px) if px and px > 0 else None
        info.pixel_y = int(py) if py and py > 0 else None
        info.datetime_original = _str(ifd.get(_EXIF_IFD["datetime_original"]))
        info.lens_model = _str(ifd.get(_EXIF_IFD["lens_model"]))
        info.f_number = _num(ifd.get(_EXIF_IFD["f_number"]))
        info.exposure_time_s = _num(ifd.get(_EXIF_IFD["exposure_time_s"]))
        iso = _num(ifd.get(_EXIF_IFD["iso"]))
        info.iso = int(iso) if iso and iso > 0 else None
        gps = exif.get_ifd(ExifTags.IFD.GPSInfo)
        info.has_gps = bool(gps) and 2 in gps and 4 in gps
    except Exception:  # corrupt EXIF must not crash the check; it is reported as unreadable
        info = ExifInfo(readable=False)
    return info


_ORIENT = {2: Image.Transpose.FLIP_LEFT_RIGHT, 3: Image.Transpose.ROTATE_180, 4: Image.Transpose.FLIP_TOP_BOTTOM,
           5: Image.Transpose.TRANSPOSE, 6: Image.Transpose.ROTATE_270, 7: Image.Transpose.TRANSVERSE,
           8: Image.Transpose.ROTATE_90}


def load_photo(src: Source, analysis_long_edge: int, max_pixels: int) -> Photo:
    """Open a JPEG/PNG, read size + EXIF from the header, and decode a reduced grayscale copy.

    JPEG draft mode lets the decoder scale by 1/2, 1/4 or 1/8 in the DCT domain, which is what
    keeps a 12 MP photo well under the 2 s budget. The true size is always taken from the header.
    """
    try:
        img = Image.open(io.BytesIO(src) if isinstance(src, bytes) else str(src))
        w, h = img.size
        if w * h > max_pixels:
            raise UnreadableImage(f"image too large ({w}x{h})")
        exif = read_exif(img)
        long_edge = max(w, h)
        if img.format == "JPEG" and long_edge > analysis_long_edge:
            img.draft("L", (max(1, w * analysis_long_edge // long_edge), max(1, h * analysis_long_edge // long_edge)))
        g = img.convert("L")
        if max(g.size) > analysis_long_edge:
            k = analysis_long_edge / max(g.size)
            g = g.resize((max(1, round(g.size[0] * k)), max(1, round(g.size[1] * k))), Image.Resampling.BILINEAR,
                         reducing_gap=2.0)
        if exif.orientation in _ORIENT:
            g = g.transpose(_ORIENT[exif.orientation])
        arr = np.asarray(g, dtype=np.float32)
    except UnreadableImage:
        raise
    except Exception as exc:  # Pillow raises many types for truncated/corrupt files
        raise UnreadableImage(f"cannot decode image: {type(exc).__name__}") from exc
    if exif.orientation in (5, 6, 7, 8):
        w, h = h, w
    return Photo(width=w, height=h, exif=exif, gray=arr, analysis_scale=max(arr.shape) / max(w, h))
