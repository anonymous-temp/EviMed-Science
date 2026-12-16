"""Regression controls from two independently transcribed forest plots.

No replication corpus entry, transfer question or promotion credit. Only aggregate
counts, shown precisions and source locations are recorded. Images stay off Git.
Both plots use [events, participants, control events, control participants].
"""
import unittest
from itertools import permutations

import numpy as np
from scipy.stats import norm, t
from statsmodels.stats.contingency_tables import StratifiedTable
from statsmodels.stats.meta_analysis import combine_effects

# https://doi.org/10.1371/journal.pone.0294475 Fig 5, PMC10947693.1, CC BY.
# SHA-256 359ad5e4c7a6022680057ea0a5686c0df9ddb1af3849b7b40b8aab08159aa290
MANTEL_HAENSZEL = [(1112, 2196, 1283, 2594), (26, 79, 17, 237)]
# https://doi.org/10.1007/s00464-024-11303-x Fig 3, PMC11525329.1, CC BY.
# SHA-256 a5d3d57802cfa3012f6e2d6d96dc7cbf748526476cbd47d5e7785a158410d610
ZERO_CONTROL = [(0, 26, 0, 28), (1, 41, 0, 32), (7, 98, 0, 95), (9, 101, 0, 104), (23, 288, 0, 280)]


def cells(rows):
    a, n, c, m = np.asarray(rows, dtype=float).T
    return np.array([a, n-a, c, m-c])


def log_effects(table):
    a, b, c, d = table
    return np.log(a*d/(b*c)), (1/table).sum(axis=0)


def hk_reconstruction(rows):
    # One numerical reconstruction. Every row has a zero, so a conditional
    # and an unconditional correction cannot be distinguished by this example.
    effect, variance = log_effects(cells(rows) + 0.5)
    return combine_effects(effect, variance, method_re='chi2', use_t=True)


class ForestPlotReview(unittest.TestCase):
    def test_source_counts_reproduce_both_estimate_and_heterogeneity_in_either_order(self):
        for rows in permutations(MANTEL_HAENSZEL):
            table = cells(rows)
            mh = StratifiedTable(table.reshape(2, 2, -1))
            theta = mh.oddsratio_pooled
            np.testing.assert_array_equal(np.round([theta, *mh.oddsratio_pooled_confint()], 2), [1.10, 0.98, 1.23])
            log_or, variance = log_effects(table)
            q = np.sum((log_or-np.log(theta))**2/variance)
            self.assertEqual(round(q, 2), 26.15)
            self.assertEqual(round(100*(1-1/q)), 96)
            # The study effects mentioned in the narrative are a different input.
            self.assertTrue(np.all(np.exp(log_or) > 1))
            self.assertGreater(theta, 1)

    def test_plot_denominators_and_double_zero_row_change_the_reproduction(self):
        np.testing.assert_array_equal(np.sum(ZERO_CONTROL, axis=0), [40, 554, 0, 539])
        for rows in (ZERO_CONTROL, ZERO_CONTROL[::-1]):
            fit = hk_reconstruction(rows)
            interval = fit.conf_int(use_t=True)[2]
            np.testing.assert_array_equal(np.round(np.exp([fit.mean_effect_fe, *interval]), 2), [11.47, 1.83, 71.69])
            self.assertEqual(round(fit.q, 2), 3.55)
            statistic = fit.mean_effect_fe / np.sqrt(fit.var_hksj_fe)
            self.assertEqual(round(statistic, 2), 3.70)
            self.assertEqual(round(2*t.sf(statistic, 4), 2), 0.02)
            self.assertLess(2*norm.sf(statistic), 0.001)
            self.assertLess(fit.var_hksj_fe, fit.var_eff_w_fe)
        self.assertEqual(round(np.exp(hk_reconstruction(ZERO_CONTROL[1:]).mean_effect_fe), 2), 15.86)
