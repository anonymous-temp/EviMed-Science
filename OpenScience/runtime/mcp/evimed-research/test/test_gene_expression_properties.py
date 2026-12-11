"""W3-20: a probe is tested only with at least three values in each group, and the ones that are not are counted."""

import pathlib
import sys
import unittest

from hypothesis import example, given, settings, strategies as st

ROOT = pathlib.Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
import gene_expression as engine

import numpy as np


class ProbeMinimumW320(unittest.TestCase):
    def test_W3_20_the_probe_minimum_is_the_group_minimum(self):
        self.assertEqual(engine.MIN_VALUES_PER_GROUP, engine.MIN_GROUP_SIZE)

    @settings(max_examples=200, deadline=None)
    @given(st.lists(st.tuples(st.integers(0, 6), st.integers(0, 6), st.booleans()), min_size=1, max_size=12), st.integers(0, 10_000))
    @example([(2, 2, False), (3, 3, False), (6, 6, True)], 1)
    def test_W3_20_a_probe_below_three_values_in_a_group_is_counted_and_never_tested(self, probes, seed):
        rng = np.random.default_rng(seed)
        width = 6
        matrix = np.full((len(probes), 2 * width), np.nan)
        for row, (n_a, n_b, flat) in enumerate(probes):
            matrix[row, :n_a] = rng.normal(5, 1, n_a) if not flat else 4.0
            matrix[row, width:width + n_b] = rng.normal(6, 1, n_b) if not flat else 4.0
        result = engine.welch(matrix, list(range(width)), list(range(width, 2 * width)))
        short = [n_a < 3 or n_b < 3 for n_a, n_b, _ in probes]
        self.assertEqual(result["too_few"], sum(short))
        for row, (n_a, n_b, flat) in enumerate(probes):
            if short[row]:
                self.assertFalse(result["tested"][row])
                self.assertTrue(np.isnan(result["p"][row]), "a probe with too few values never gets a p-value")
            elif not flat:
                self.assertTrue(result["tested"][row] and 0 <= result["p"][row] <= 1)
        self.assertEqual(result["too_few"] + result["zero_variance"] + int(result["tested"].sum()), len(probes))


if __name__ == "__main__":
    unittest.main()
