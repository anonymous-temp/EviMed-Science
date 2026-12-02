"""R07 fixture: seeded CCK-8 viability data and its design note.

Four groups (control 0 uM, then 1, 10 and 100 uM) x 3 biological replicates (independent cultures) x 6 technical wells, read at
450 nm after 48 h. Each biological replicate has its own plate effect, so the wells of one replicate are not independent.
True IC50 is about 12 uM. Deterministic (seed 20261204).
Usage: python3 make_cck8.py [output_dir]   (default: this script's directory; writes cck8_viability.csv and cck8_design.md)
"""
import os
import sys

import numpy as np

from _fixture_io import write_csv

DESIGN = """# CCK-8 实验设计说明

- 细胞系：人肝癌细胞 HepG2；药物：化合物 X（溶于 0.1% DMSO）。
- 分组：对照组（0 μM，只加 0.1% DMSO）、1 μM、10 μM、100 μM，共 4 组。
- 重复：3 次独立的生物学重复（不同日期、不同代次的细胞各自铺板培养，列 `biological_replicate`），每次每组 6 个复孔（列 `well`，技术重复）。
- 处理时间：48 小时；读数：加入 CCK-8 试剂孵育 2 小时后 450 nm 吸光度（列 `od450`）；空白孔已扣除。
- 活力 = 该孔 od450 / 同一次生物学重复里对照组 od450 的平均值。
- 同一次生物学重复的复孔共用一块板，板间有差异，所以复孔之间不是独立样本。
"""


def build(seed=20261204):
    rng = np.random.default_rng(seed)
    concentrations = [0, 1, 10, 100]
    ic50, hill, top = 12.0, 1.1, 1.0
    rows = []
    for replicate in (1, 2, 3):
        plate = rng.normal(1.0, 0.07)
        for dose in concentrations:
            fraction = top if dose == 0 else top / (1.0 + (dose / ic50) ** hill)
            for well in range(1, 7):
                od = 1.35 * plate * (0.04 + 0.96 * fraction) * rng.normal(1.0, 0.045)
                rows.append((dose, replicate, well, round(float(od), 3)))
    return rows


def main():
    folder = sys.argv[1] if len(sys.argv) > 1 else os.path.dirname(os.path.abspath(__file__))
    write_csv(os.path.join(folder, "cck8_viability.csv"), ["concentration_uM", "biological_replicate", "well", "od450"], build())
    with open(os.path.join(folder, "cck8_design.md"), "w", encoding="utf-8", newline="") as handle:
        handle.write(DESIGN)


if __name__ == "__main__":
    main()
