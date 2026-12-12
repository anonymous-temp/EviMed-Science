"""Match the preflight's sole shared credential exception on the open descriptor."""
import os
import pathlib
import stat
import sys
import unittest
from unittest.mock import patch

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[1]))
import public_sources as sources


class EvidenceMount(unittest.TestCase):
    def test_only_the_deployment_mount_and_exact_identity_accept_group_read(self):
        fixed = "/run/secrets/evimed-api-key"
        for profile, name in (("evimed-evidence", "EVIMED_EVIDENCE_SEARCH_KEY_FILE"),
                              ("materials-project", "EVIMED_MATERIALS_PROJECT_KEY_FILE")):
            for path in (fixed, "/other/mount"):
                for uid, gid in ((0, 10002), (1, 10002), (0, 10001)):
                    for mode in (0o400, 0o600, 0o440, 0o640, 0o444, 0o460, 0o1440):
                        info = os.stat_result((stat.S_IFREG | mode, 1, 1, 1, uid, gid, 4, 0, 0, 0))
                        shared = (profile, path, uid, gid, mode) == ("evimed-evidence", fixed, 0, 10002, 0o440)
                        with self.subTest(profile=profile, path=path, uid=uid, gid=gid, mode=mode), \
                             patch.dict(os.environ, {name: path}), patch.object(os, "open", return_value=42), \
                             patch.object(os, "fstat", return_value=info), patch.object(os, "close"), \
                             patch.object(os, "read", return_value=b"demo") as read:
                            if shared or mode in (0o400, 0o600):
                                self.assertEqual(sources._direct_credential(profile), "demo")
                            else:
                                with self.assertRaises(sources.PublicSourceError):
                                    sources._direct_credential(profile)
                                read.assert_not_called()
