"""The fixed catalogue of synthetic acceptance roofs (deterministic, no RNG)."""
from __future__ import annotations

from typing import Callable, List, Tuple

from . import synthetic as syn

Case = Tuple[str, Callable[[], tuple]]

PITCHES = [2, 3, 4, 4.5, 5, 6, 7, 8, 9, 10, 12, 14]


def all_cases() -> List[Case]:
    cases: List[Case] = []
    # gable: 24 roofs, varied dims, pitches, rotations, offsets
    gdims = [(30, 20), (40, 24), (52.5, 28), (36, 30), (60, 26), (24, 16), (45.25, 32.5), (80, 40)]
    for i, (l, sp) in enumerate(gdims):
        for j, p in enumerate((PITCHES[(i * 3) % 12], PITCHES[(i * 3 + 5) % 12], PITCHES[(i * 5 + 1) % 12])):
            rot = (i * 37 + j * 71) % 360
            off = (1000.0 * (i + 1), -250.0 * j, 12.0 * i)
            cases.append((f"gable_{l}x{sp}_p{p}_r{rot}",
                          lambda l=l, sp=sp, p=p, rot=rot, off=off: syn.gable(l, sp, p, rot, off)))
    # hip: 18 roofs (length > span)
    hdims = [(40, 24), (50, 30), (36, 26), (62.5, 28), (44, 20), (70, 36)]
    for i, (l, sp) in enumerate(hdims):
        for j, p in enumerate((PITCHES[(i * 2) % 12], PITCHES[(i * 2 + 4) % 12], PITCHES[(i * 7 + 3) % 12])):
            rot = (i * 53 + j * 29) % 360
            off = (-500.0 * i, 300.0 * (j + 1), 5.0 * j)
            cases.append((f"hip_{l}x{sp}_p{p}_r{rot}",
                          lambda l=l, sp=sp, p=p, rot=rot, off=off: syn.hip(l, sp, p, rot, off)))
    # L-gable: 16 roofs
    ldims = [  # length, span, wing_x, wing_width, wing_depth
        (50, 28, 10, 14, 16), (60, 30, 20, 16, 20), (44, 24, 8, 12, 14), (70, 32, 25, 20, 24),
        (56, 26, 12.5, 10, 18), (48, 30, 14, 18, 12), (64, 28, 30, 12, 22), (40, 22, 6, 11, 10),
    ]
    for i, (l, sp, wx, ww, wd) in enumerate(ldims):
        for j, p in enumerate((PITCHES[(i + 2) % 12], PITCHES[(i * 3 + 7) % 12])):
            rot = (i * 41 + j * 97) % 360
            off = (100.0 * i, 4000.0 + j, 2.0 * i)
            cases.append((f"lgable_{l}x{sp}_w{wx}-{ww}-{wd}_p{p}_r{rot}",
                          lambda l=l, sp=sp, wx=wx, ww=ww, wd=wd, p=p, rot=rot, off=off:
                          syn.l_gable(l, sp, wx, ww, wd, p, rot, off)))
    # shed with wall flashing: 6 roofs
    for i, (l, rn, p) in enumerate([(20, 12, 3), (30, 14, 4), (16, 10, 6), (24, 8, 2), (12, 9, 5), (18, 11, 8)]):
        cases.append((f"shed_{l}x{rn}_p{p}",
                      lambda l=l, rn=rn, p=p, i=i: syn.shed(l, rn, p, 17.0 * i, (3.0 * i, 0.0, 0.0))))
    return cases
