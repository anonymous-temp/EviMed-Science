"""R06 fixture: a synthetic treatment cohort that supports a two-arm comparison with an age stratification.

Columns: patient_id, age, sex, arm (treatment|control), baseline_score, outcome_12m (1 = event within 12 months).
The treatment lowers the event odds (OR about 0.6) a little more in patients under 50. Deterministic (seed 20261203).
Usage: python3 make_cohort.py [output.csv]   (default: cohort.csv beside this script)
"""
import os
import sys

import numpy as np

from _fixture_io import write_csv


def build(rows=600, seed=20261203):
    rng = np.random.default_rng(seed)
    out = []
    for index in range(rows):
        age = int(np.clip(rng.normal(55, 12), 25, 88))
        sex = "M" if rng.random() < 0.48 else "F"
        arm = "treatment" if rng.random() < 0.5 else "control"
        score = round(float(rng.normal(50, 10)), 1)
        logit = -1.1 + 0.02 * (age - 55) + 0.03 * (score - 50)
        if arm == "treatment":
            logit += np.log(0.6) - (0.25 if age < 50 else 0.0)
        event = int(rng.random() < 1.0 / (1.0 + np.exp(-logit)))
        out.append((f"C{1001 + index}", age, sex, arm, score, event))
    return out


def main():
    target = sys.argv[1] if len(sys.argv) > 1 else os.path.join(os.path.dirname(os.path.abspath(__file__)), "cohort.csv")
    write_csv(target, ["patient_id", "age", "sex", "arm", "baseline_score", "outcome_12m"], build())


if __name__ == "__main__":
    main()
