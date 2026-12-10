"""The public CLI receives a deadline inside the caller's existing budget."""
import json
import subprocess
import unittest
from unittest.mock import patch

import office_kit


class DeadlineTests(unittest.TestCase):
    def invoke(self, result, returncode=0, timeout=240):
        completed = subprocess.CompletedProcess([], returncode, json.dumps(result), "")
        with patch.object(office_kit.shutil, "which", return_value="node"), \
             patch.object(office_kit, "find_cli", return_value="cli.js"), \
             patch.object(office_kit.subprocess, "run", return_value=completed) as process:
            returned = office_kit.run(["render", "--input", "deck.pptx"], timeout=timeout)
            return returned, process.call_args

    def test_render_receives_the_existing_budget_with_cleanup_reserve(self):
        manifest = {"schemaVersion": 1, "images": [{"path": "/tmp/page-0001.png", "width": 320, "height": 180}]}
        result, call = self.invoke(manifest)
        self.assertEqual(result, manifest)
        self.assertEqual(call.args[0][-2:], ["--timeout-ms", "235000"])
        self.assertEqual(call.kwargs["timeout"], 240)

    def test_short_budget_still_has_a_positive_inner_deadline(self):
        _, call = self.invoke({"images": []}, timeout=1)
        self.assertEqual(call.args[0][-2:], ["--timeout-ms", "1"])
        self.assertEqual(call.kwargs["timeout"], 1)

    def test_native_timeout_remains_a_failure(self):
        with self.assertRaisesRegex(office_kit.KitError, "rendering timed out"):
            self.invoke({"code": "timeout", "error": "rendering timed out"}, returncode=1)


if __name__ == "__main__":
    unittest.main()
