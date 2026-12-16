"""Intervals below refer to reporting tables, never patient incidence."""
from fractions import Fraction
from itertools import product
from math import exp, sqrt
import unittest

from report_window import window_tables


def metrics(table):
    a,b,c,d = table
    ratio = Fraction(a*d,b*c)
    low = float(ratio)*exp(-1.96*sqrt(sum(1/x for x in table)))
    return ratio,low,a >= 3 and low > 1


class DateResolution(unittest.TestCase):
    def test_two_whole_year_substitutions_can_agree_and_miss_a_feasible_signal(self):
        before = (4,11996,4,10996)
        year = (10,6990,3,6497)
        both = tuple(x+y for x,y in zip(before,year))
        self.assertFalse(metrics(before)[2] or metrics(both)[2])
        bounds = window_tables(before,year)
        self.assertEqual(bounds["status"],"bounded")
        self.assertFalse(metrics(bounds["minimum"])[2])
        self.assertTrue(metrics(bounds["maximum"])[2])
        self.assertEqual(bounds["maximum"], (14,11996,4,17493))

    def test_incomplete_time_precision_does_not_always_change_the_decision(self):
        for pre,expected in [((8,6,1,60),True),((1,10,4,8),False)]:
            bounds = window_tables(pre,[1,1,1,1])
            self.assertTrue(all(metrics(bounds[k])[2] == expected for k in ("minimum","maximum")))
        fixed = window_tables([8,6,1,60],[0]*4)
        self.assertEqual(fixed["status"],"identified")
        self.assertEqual(fixed["minimum"],fixed["maximum"])

    def test_enumeration_attains_both_extremes_for_the_ratio_lower_limit_and_rule(self):
        for pre in product((1,3,8),repeat=4):
            for extra in product((0,1,2),repeat=4):
                bounds = window_tables(pre,extra)
                feasible = [metrics(row) for row in product(*(range(x,x+y+1) for x,y in zip(pre,extra)))]
                for name,op in (("minimum",min),("maximum",max)):
                    self.assertEqual(metrics(bounds[name]),tuple(map(op,zip(*feasible))))

    def test_undefined_tables_do_not_pick_a_correction_or_emit_zero(self):
        for bad in ([1,2,3], [1,True,2,3], [1,-1,2,3]):
            with self.assertRaises(ValueError):
                window_tables([1,2,3,4],bad)
        self.assertEqual(window_tables([0,2,3,4],[1,0,0,0]),
                         {"status":"zero-cell-review","minimum":None,"maximum":None})
