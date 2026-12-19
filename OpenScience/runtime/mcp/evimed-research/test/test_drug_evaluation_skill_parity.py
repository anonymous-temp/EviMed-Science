"""The comprehensive-drug-evaluation skill names every guidance domain the compiler reads (W2-5).

The skill told the model to record 适宜性 "under `other` titled 适宜性", while the compiler reads it from the
`suitability` domain (`GUIDANCE_DIMENSIONS`): a run that followed the skill was told its assessed dimension was a gap.
The sentence is now held to the compiler's own table, so the two cannot drift again.
"""

import importlib.util
import pathlib
import re
import unittest

ROOT = pathlib.Path(__file__).resolve().parents[1]
SKILL = ROOT.parents[2] / "capability-skills" / "comprehensive-drug-evaluation" / "SKILL.md"


def load_server():
    spec = importlib.util.spec_from_file_location("evimed_research_cde_parity_test", ROOT / "server.py")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


SERVER = load_server()
import drug_assessment  # noqa: E402  (server.py put the module directory on the path)


def source():
    return {"id": "e1", "title": "Observed", "url": "https://evidence.test/e1", "source": "test",
            "retrievedAt": "2026-07-20T00:00:00Z", "evidenceAccess": "full_text"}


def row(domain, **extra):
    return {"domain": domain, "status": "favorable", "evidenceIds": ["e1"], "rationale": "Observed.", **extra}


def compile_rows(rows):
    return SERVER.call_tool("comprehensive_drug_evaluation", {
        "action": "compile", "drug": "observed", "indication": "observed",
        "evaluationDomains": sorted({item["domain"] for item in rows}),
        "sourceInventory": [source()], "domainAssessments": rows,
    })


class SkillNamesTheCompilersDomains(unittest.TestCase):
    def test_every_guidance_domain_is_named_in_the_skill_as_a_domain_id(self):
        text = SKILL.read_text(encoding="utf-8")
        named = set(re.findall(r"`([a-z_]+)`", text))
        for dimension, domain in drug_assessment.GUIDANCE_DIMENSIONS.items():
            self.assertIn(domain, named, f"the skill does not name the {dimension} domain `{domain}`")
            self.assertIn(domain, drug_assessment.COMPREHENSIVE_DOMAINS)
        self.assertNotRegex(text, r"under `other` titled 适宜性", "适宜性 is read from `suitability`, never from `other`")

    def test_a_skill_conformant_suitability_row_is_assessed_and_an_other_row_is_not(self):
        core = [row("effectiveness"), row("safety"), row("applicability")]
        conformant = compile_rows([*core, row("suitability")])["data"]["guidanceDimensionCoverage"]
        self.assertEqual(conformant["suitability"], "assessed")
        # Counterexample: the row the old sentence asked for is not the dimension the compiler reads.
        old = compile_rows([*core, row("other", rationale="适宜性: dosage form, storage and administration observed.")])["data"]["guidanceDimensionCoverage"]
        self.assertEqual(old["suitability"], "missing")


if __name__ == "__main__":
    unittest.main()
