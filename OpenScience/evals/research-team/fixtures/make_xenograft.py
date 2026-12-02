"""R08 fixture: seeded xenograft tumour volumes.

Two arms (vehicle, treatment) x 8 mice x 7 time points (days 0, 3, 6, 9, 12, 15, 18), volumes in mm^3 with mouse-level growth-rate
variation; the treatment slows the growth by about 35 %. Deterministic (seed 20261205).
Usage: python3 make_xenograft.py [output.csv]   (default: xenograft_volumes.csv beside this script)
"""
import os
import sys

import numpy as np

from _fixture_io import write_csv

DAYS = [0, 3, 6, 9, 12, 15, 18]


def build(seed=20261205):
    rng = np.random.default_rng(seed)
    rows = []
    for arm, slowdown in (("vehicle", 1.0), ("treatment", 0.65)):
        for mouse in range(1, 9):
            start = rng.normal(100, 12)
            rate = rng.normal(0.115, 0.012) * slowdown
            for day in DAYS:
                volume = start * np.exp(rate * day) * rng.normal(1.0, 0.06)
                rows.append((f"{arm[0].upper()}{mouse}", arm, day, round(float(volume), 1)))
    return rows


def main():
    target = sys.argv[1] if len(sys.argv) > 1 else os.path.join(os.path.dirname(os.path.abspath(__file__)), "xenograft_volumes.csv")
    write_csv(target, ["mouse_id", "arm", "day", "tumour_volume_mm3"], build())


if __name__ == "__main__":
    main()
