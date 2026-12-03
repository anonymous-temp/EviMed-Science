"""Generate the synthetic R14 and R15 fixtures with the Python standard library."""
import random
import sys
from pathlib import Path

from _fixture_io import write_csv


def dose_response(seed=20261213):
    """Eight treated concentrations and a vehicle control in each independent experiment."""
    rng = random.Random(seed)
    doses = [0, 0.125, 0.25, 0.5, 1, 2.5, 5, 10, 40]
    for replicate in range(1, 4):
        ic50 = 2.5 * rng.uniform(0.95, 1.05)
        for dose in doses:
            viability_pct = 8 + 92 / (1 + (dose / ic50) ** 1.2)
            yield dose, replicate, round(viability_pct + rng.gauss(0, 1.2), 2)


def diagnostic_accuracy(seed=20261214):
    """Seven cohorts with heterogeneous accuracy for the same index test."""
    rng = random.Random(seed)
    for study in range(1, 8):
        cases = rng.randint(45, 130)
        noncases = rng.randint(75, 230)
        sensitivity = rng.uniform(0.70, 0.94)
        specificity = rng.uniform(0.73, 0.97)
        tp = sum(rng.random() < sensitivity for _ in range(cases))
        tn = sum(rng.random() < specificity for _ in range(noncases))
        yield f"S{study:02}", tp, noncases - tn, cases - tp, tn


if __name__ == "__main__":
    folder = Path(sys.argv[1]) if len(sys.argv) > 1 else Path(__file__).resolve().parent
    write_csv(folder / "cck8_dose_response.csv", ["concentration_uM", "biological_replicate", "viability_pct"], dose_response())
    write_csv(folder / "diagnostic_accuracy.csv", ["study_id", "TP", "FP", "FN", "TN"], diagnostic_accuracy())
