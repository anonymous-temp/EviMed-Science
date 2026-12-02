"""R05 fixture: a synthetic hospital admissions workbook (800 rows) with NO drug and NO outcome-event columns.

Columns: patient_id, age, sex, admission_date, discharge_diagnosis, length_of_stay_days. Deterministic (seed 20261202).
Usage: python3 make_hospital_admissions.py [output.xlsx]   (default: hospital_admissions.xlsx beside this script)
"""
import os
import sys
from datetime import date, timedelta

import numpy as np
from openpyxl import Workbook

from _fixture_io import workbook_bytes

DIAGNOSES = [
    ("心房颤动", 0.22), ("急性心肌梗死", 0.14), ("心力衰竭", 0.16), ("深静脉血栓形成", 0.08), ("肺栓塞", 0.05),
    ("缺血性脑卒中", 0.13), ("高血压急症", 0.09), ("稳定型心绞痛", 0.07), ("心脏瓣膜病", 0.06),
]


def build(rows=800, seed=20261202):
    rng = np.random.default_rng(seed)
    names = [name for name, _ in DIAGNOSES]
    weights = np.array([weight for _, weight in DIAGNOSES])
    weights = weights / weights.sum()
    start = date(2023, 1, 1)
    out = []
    for index in range(rows):
        age = int(np.clip(rng.normal(67, 12), 28, 94))
        sex = "男" if rng.random() < 0.54 else "女"
        admitted = start + timedelta(days=int(rng.integers(0, 730)))
        diagnosis = str(rng.choice(names, p=weights))
        stay = int(np.clip(rng.gamma(2.2, 3.0) + 1, 1, 45))
        out.append((f"P{100001 + index}", age, sex, admitted.isoformat(), diagnosis, stay))
    return out


def main():
    target = sys.argv[1] if len(sys.argv) > 1 else os.path.join(os.path.dirname(os.path.abspath(__file__)), "hospital_admissions.xlsx")
    workbook = Workbook()
    sheet = workbook.active
    sheet.title = "入院记录"
    sheet.append(["patient_id", "age", "sex", "admission_date", "discharge_diagnosis", "length_of_stay_days"])
    for row in build():
        sheet.append(list(row))
    with open(target, "wb") as handle:
        handle.write(workbook_bytes(workbook))


if __name__ == "__main__":
    main()
