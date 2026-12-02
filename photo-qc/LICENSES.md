# photo-qc dependency licenses (MN-05)

Checked against `02-stack-and-licenses.md` (rule: no AGPL, GPL or non-commercial; permissive only). Versions are the pins in
`requirements.txt`; the license column is read from each installed distribution's metadata (`pip show` / `importlib.metadata`).

| Package | Pinned | License (from metadata) | Role | Verdict |
|---|---|---|---|---|
| numpy | 2.5.5 | BSD-3-Clause AND 0BSD AND MIT AND Zlib AND CC0-1.0 | arrays, all pixel math | OK |
| pillow | 13.0.0 | MIT-CMU (HPND) | JPEG/PNG decode, EXIF, resize | OK |
| scipy | 1.18.1 | BSD-3-Clause | filters, used by scikit-image and the synthetic generator | OK (see bundled-runtime note) |
| scikit-image | 0.26.0 | BSD-3-Clause | ORB features, matching, RANSAC (overlap check) | OK |
| networkx | 3.7 | BSD-3-Clause | scikit-image dependency | OK |
| imageio | 2.38.2 | BSD-2-Clause | scikit-image dependency | OK |
| tifffile | 2026.11.26 | BSD-3-Clause | scikit-image dependency | OK |
| packaging | 26.4 | Apache-2.0 OR BSD-2-Clause | scikit-image dependency | OK |
| lazy-loader | 0.6 | BSD-3-Clause | scikit-image dependency | OK |

Standard library only otherwise (`json`, `io`, `dataclasses`, `time`, `unittest`).

## Deliberately not used
- **OpenCV (`opencv-python-headless`, Apache-2.0 for the library itself).** Doc 02 lists OpenCV as OK, but its PyPI wheels
  bundle FFmpeg (LGPL) and other codec libraries. I installed and inspected the wheel (`libavcodec`, `libavformat`, ... under
  `opencv_python_headless.libs`), then removed it. scikit-image's ORB covers this milestone's need, so the LGPL libraries are never shipped.
- **SuperPoint / SuperGlue / LightGlue weights, Ultralytics (AGPL):** flagged in doc 02; not used.
- **`pillow-heif` / libheif (LGPL):** not added. See "HEIC" in the README: HEIC originals are a deferred item.

## Notes for counsel / review (not blockers)
- The numpy and scipy wheels bundle OpenBLAS (BSD-3) and, for scipy, `libgfortran` (GPL-3.0 **with the GCC Runtime Library Exception**) and
  `libquadmath` (LGPL-2.1). This is how every standard scipy wheel ships and is accepted for commercial use under the runtime exception / dynamic
  linking; it is recorded here so it is a known item, not a surprise. If it is ever a problem, replace scikit-image's ORB with a small numpy
  implementation and drop scipy.
- Pillow's wheel bundles permissively licensed libraries (libjpeg-turbo, libpng, libtiff, libwebp, zstd, lcms2, harfbuzz, freetype under the
  FreeType License option, libavif/dav1d-family BSD).
- No code or model weights are downloaded at runtime; the package makes no network calls (a test enforces it).
