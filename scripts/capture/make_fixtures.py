"""Write SYNTHETIC test photos for the MN-04 capture tests and screenshots.

    /workspace/mn-p1/.venv/bin/python scripts/capture/make_fixtures.py OUTDIR

Uses photo-qc's seeded generator (roof-like scenes drawn in numpy). No real, customer or JobNimbus photos, no network.
Nothing here is committed: the files are generated at test time.
"""
import json
import os
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(HERE, "..", "..", "photo-qc"))

import numpy as np  # noqa: E402
from PIL import Image  # noqa: E402

from photoqc import synthetic as S  # noqa: E402

SEED = 4104
W, H = S.W, S.H


def window(canvas, x):
    x0 = int(round(x * W))
    return canvas[:, x0:x0 + W]


def jpeg(arr, ex=None, noise=1):
    return S.to_jpeg(arr, ex or S.ExifSpec(), noise)


def main(out):
    os.makedirs(out, exist_ok=True)
    manifest = {}

    def save(name, data):
        with open(os.path.join(out, name), "wb") as fh:
            fh.write(data)
        manifest[name] = len(data)

    canvas = S.render_scene(SEED, int(W * 3.1), H)
    # a smooth walk: each shot moves 20% of the frame (about 80% overlap with the one before)
    for i in range(8):
        save(f"walk_{i + 1}.jpg", jpeg(window(canvas, 0.2 * i), noise=10 + i))
    # a gap: shot 4 is 85% of a frame away from shot 3 (about 15% overlap), then the walk continues from there
    save("gap_4.jpg", jpeg(window(canvas, 0.4 + 0.85), noise=30))
    save("gap_5.jpg", jpeg(window(canvas, 0.4 + 1.05), noise=31))
    save("between.jpg", jpeg(window(canvas, 0.4 + 0.42), noise=32))   # halfway between shot 3 and gap_4
    # single-fault photos (taken from the first window)
    base = window(canvas, 0.0)
    save("blurry.jpg", jpeg(S.gaussian_blur(base, 4.0), noise=40))
    save("blurry_2.jpg", jpeg(S.gaussian_blur(window(canvas, 1.2), 5.0), noise=47))
    save("dark.jpg", jpeg(np.clip(base.astype(np.float32) * 0.15, 0, 255).astype(np.uint8), noise=41))
    save("bright.jpg", jpeg(np.clip(base.astype(np.float32) * 3.0, 0, 255).astype(np.uint8), noise=42))
    small = Image.fromarray(base).resize((1600, 1200), Image.Resampling.LANCZOS)
    save("lowres.jpg", jpeg(np.asarray(small), noise=43))
    save("no_exif.jpg", jpeg(base, S.ExifSpec(write=False), noise=44))
    portrait = S.render_scene(SEED + 7, 2400, 3200)               # upright 2400x3200 file, no rotation tag
    save("portrait.jpg", jpeg(portrait, noise=45))
    save("unrelated.jpg", jpeg(S.render_scene(SEED + 99, W, H), noise=46))
    save("garbage.jpg", b"\xff\xd8\xff" + os.urandom(2000))       # starts like a JPEG but cannot be decoded
    save("fake.heic", b"\x00\x00\x00\x18ftypheic\x00\x00\x00\x00mif1heic" + os.urandom(4000))   # HEIC container header, not a real image
    save("not_an_image.bin", b"hello, this is not a photo" * 20)
    with open(os.path.join(out, "manifest.json"), "w") as fh:
        json.dump(manifest, fh, indent=1)


if __name__ == "__main__":
    main(sys.argv[1])
