import importlib.util
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

FILE = Path(__file__).resolve().parents[1] / "sidecar.py"
CATALOGUE_FILE = FILE.parents[2] / "apps/server/src/toolUniverseCatalogue.json"
spec = importlib.util.spec_from_file_location("sidecar", FILE)
sidecar = importlib.util.module_from_spec(spec)
spec.loader.exec_module(sidecar)


class SidecarTests(unittest.TestCase):
    def test_credential_is_bounded_regular_and_never_accepts_newlines(self):
        with tempfile.TemporaryDirectory() as temporary:
            file = Path(temporary) / "token"
            file.write_text("x" * 64)
            self.assertEqual(sidecar.read_token(file), "x" * 64)
            file.write_text("x" * 64 + "\nspoof")
            with self.assertRaises(ValueError):
                sidecar.read_token(file)
            file.write_text("x" * 64 + " " * 500)
            with self.assertRaises(ValueError):
                sidecar.read_token(file)
            file.unlink()
            file.symlink_to(FILE)
            with self.assertRaises(OSError):
                sidecar.read_token(file)

    def test_selected_sources_never_inherit_provider_credentials(self):
        with patch.dict(sidecar.os.environ, {"NCBI_API_KEY": "fake-provider-key", "FDA_API_KEY": "fake-fda-key", "OPENFDA_API_KEY": "fake-openfda-key"}):
            sidecar.remove_provider_credentials()
            self.assertTrue(all(name not in sidecar.os.environ for name in sidecar.KEYLESS_PROVIDER_ENV))

    def test_protocol_parser_requires_matching_json_rpc_reply(self):
        reply = {"jsonrpc": "2.0", "id": 1, "result": {"tools": []}}
        self.assertEqual(sidecar.parse_reply(json.dumps(reply).encode(), 1), reply["result"])
        body = f'event: message\ndata: {json.dumps(reply)}\n\n'.encode()
        self.assertEqual(sidecar.parse_reply(body, 1), reply["result"])
        with self.assertRaises(ValueError):
            sidecar.parse_reply(body, 2)
        with self.assertRaises(ValueError):
            sidecar.parse_reply(b'{"jsonrpc":"2.0","id":1,"error":{"code":-1}}', 1)

    def test_readiness_checks_protocol_and_actual_restricted_catalogue(self):
        replies = [({"protocolVersion": "2024-11-05"}, "session"), (None, None),
                   ({"tools": [{"name": name} for name in sidecar.MCP_TOOLS]}, None),
                   ({"content": [{"type": "text", "text": json.dumps(sidecar.CATALOGUE)}]}, None), (None, None)]
        with patch.object(sidecar, "request", side_effect=replies) as send:
            self.assertEqual(sidecar.check("test-token", full=True), {
                "ready": True, "tools": 4, "catalogue": sidecar.CATALOGUE["total_tools"],
            })
            self.assertEqual(send.call_count, 5)
            self.assertEqual(send.call_args.kwargs, {"method": "DELETE"})
        wrong = [*replies[:3], ({"content": [{"type": "text", "text": json.dumps({**sidecar.CATALOGUE, "total_tools": 2602})}]}, None)]
        with patch.object(sidecar, "request", side_effect=wrong), self.assertRaises(ValueError):
            sidecar.check("test-token", full=True)

    def test_profile_gateway_sidecar_and_probe_agree(self):
        catalogue = json.loads(CATALOGUE_FILE.read_text())
        profile = json.loads(FILE.with_name("profile.yaml").read_text())
        self.assertEqual(profile["tools"]["categories"], list(catalogue["categories"]))
        self.assertEqual(set(profile["tools"]["exclude_tools"]), catalogue["excludedTools"].keys())
        counts = {category: len(names) for category, names in catalogue["categories"].items()}
        self.assertEqual(sidecar.CATALOGUE, {
            "categories": counts, "total_categories": len(counts), "total_tools": sum(counts.values()),
        })
        with patch.dict(sys.modules, {"sidecar": sidecar}):
            probe_spec = importlib.util.spec_from_file_location("probe_catalogue", FILE.with_name("probe_catalogue.py"))
            probe = importlib.util.module_from_spec(probe_spec)
            probe_spec.loader.exec_module(probe)
        self.assertEqual(probe.PROBES.keys(), counts.keys() - {"compact_mode"})
        for category, (name, arguments) in probe.PROBES.items():
            with self.subTest(category=category):
                self.assertIn(name, catalogue["categories"][category])
                self.assertLessEqual(arguments.keys(), set(catalogue["parameters"][name]))

    def test_image_installs_what_the_catalogued_calculators_import(self):
        # From 1.5 scipy and networkx left ToolUniverse's base requirements for its `stats` extra;
        # the survival, dose-response and Enrichr tools in this catalogue import them.
        catalogue = json.loads(CATALOGUE_FILE.read_text())
        self.assertTrue({"Survival_kaplan_meier", "DoseResponse_fit_curve", "enrichr_gene_enrichment_analysis"}
                        <= {name for names in catalogue["categories"].values() for name in names})
        self.assertIn('"tooluniverse[stats]==${TOOLUNIVERSE_VERSION}"', FILE.with_name("Dockerfile").read_text())
        pins = {line.split("==")[0] for line in FILE.with_name("constraints.txt").read_text().splitlines() if "==" in line}
        self.assertLessEqual({"scipy", "networkx", "numpy"}, pins)

    @unittest.skipUnless(os.environ.get("TOOLUNIVERSE_WHEEL"), "Set TOOLUNIVERSE_WHEEL to check the pinned wheel")
    def test_checked_in_catalogue_matches_generator(self):
        subprocess.run([sys.executable, str(FILE.with_name("catalogue.py")),
                        os.environ["TOOLUNIVERSE_WHEEL"], "--check"], check=True)


if __name__ == "__main__":
    unittest.main()
