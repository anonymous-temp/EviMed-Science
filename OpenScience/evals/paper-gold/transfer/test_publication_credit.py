import itertools
from fractions import Fraction
import unittest

from publication_credit import country_credit


def row(key, addresses, authors):
    return dict(publication=key, affiliations=list(addresses), correspondents=list(authors))


class CountryCredit(unittest.TestCase):
    def test_affiliation_repetition_and_author_repetition_have_different_units(self):
        data = country_credit([row("paper", "AAB", "AAB")])
        self.assertEqual(data["participation"]["A"], {"credit":"1", "rank":1})
        self.assertEqual(data["countryFraction"]["A"], {"credit":"1/2", "rank":1})
        self.assertEqual(data["correspondentFraction"]["A"], {"credit":"2/3", "rank":1})
        self.assertEqual(data["correspondentFraction"]["B"], {"credit":"1/3", "rank":2})

    def test_ranking_can_reverse_on_a_fully_observed_fixed_corpus(self):
        data = country_credit([row("p1", "ABC", "B"), row("p2", "ACD", "D"),
                               row("p3", "ADE", "E"), row("p4", "B", "B")])
        self.assertEqual(data["participation"]["A"]["rank"], 1)
        self.assertGreater(data["participation"]["B"]["rank"], 1)
        self.assertEqual(data["countryFraction"]["B"]["rank"], 1)
        self.assertEqual(data["countryFraction"]["A"]["credit"], "1")
        self.assertEqual(data["correspondentFraction"]["A"]["credit"], "0")

    def test_same_complete_case_subset_across_all_three_definitions(self):
        rows = [row("p", "ABC", "AA"), row("p", "AC", "A"),
                row("q", "B", ""), row("r", "", ""), row("s", "B", "B")]
        data = country_credit(rows)
        self.assertEqual(data["included"], ["s"])
        self.assertEqual(data["excluded"], {"p":"conflicting-records","q":"missing-correspondents",
                                             "r":"missing-affiliations"})
        for key in ("participation","countryFraction","correspondentFraction"):
            self.assertEqual(data[key], {"B":{"credit":"1","rank":1}})
        self.assertEqual(country_credit(rows[:-1])["status"], "no-data")
        self.assertEqual(country_credit([])["status"], "no-data")
        with self.assertRaisesRegex(ValueError, "outside-affiliations"):
            country_credit([row("p","A","B")])

    def test_all_small_multisets_conserve_credit_and_ignore_order_and_exact_replays(self):
        for size in range(1,6):
            for letters in itertools.product("ABC", repeat=size):
                one = row("a",letters,letters)
                two = row("a",reversed(letters),reversed(letters))
                data = country_credit([one,two])
                self.assertEqual(data["publications"],1)
                self.assertEqual(data,country_credit([two,one]))
                self.assertEqual(len(data["participation"]),len(set(letters)))
                for column in ("countryFraction","correspondentFraction"):
                    self.assertEqual(sum(Fraction(i["credit"]) for i in data[column].values()),1)
                for country in letters:
                    self.assertEqual(Fraction(data["correspondentFraction"][country]["credit"]),
                                     Fraction(letters.count(country),size))
