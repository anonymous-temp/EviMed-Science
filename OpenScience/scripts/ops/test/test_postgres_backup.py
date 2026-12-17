import importlib.util
import hashlib
import io
import json
import os
import shutil
import tempfile
import time
import unittest
import uuid
from urllib.parse import urlsplit
from unittest.mock import patch
from pathlib import Path


SPEC = importlib.util.spec_from_file_location("postgres_backup", Path(__file__).parents[1] / "postgres-backup.py")
MODULE = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(MODULE)


def invoked_tool(args):
    """Locate the tool executed by `command(args)`, skipping `docker exec` options,
    the VCR managed-capture admission wrapper, and a leading `nice -n 19`."""
    if len(args) >= 2 and args[0] == "docker" and args[1] == "exec":
        index = 2
        while index < len(args) and args[index].startswith("-"):
            flag = args[index]
            index += 2 if flag in {"--user", "-u", "--env", "-e"} else 1
        index += 1  # container name
        if args[index:index + 2] == ["sh", "-c"] and index + 5 < len(args) and args[index + 3] == "evimed-managed-capture":
            index += 6
        if args[index:index + 3] == ["nice", "-n", "19"]:
            index += 3
        return args[index]
    return args[0]


class PostgresBackupTests(unittest.TestCase):
    @unittest.skipUnless(os.environ.get("OPEN_SCIENCE_TEST_POSTGRES_URL"), "owned PostgreSQL fixture not configured")
    def test_clone_marker_preserves_restore_name_across_real_connections(self):
        url = os.environ["OPEN_SCIENCE_TEST_POSTGRES_URL"]
        parsed = urlsplit(url)
        self.assertIn(parsed.hostname, {"localhost", "127.0.0.1", "::1"})
        self.assertTrue(parsed.path.startswith("/evimed_test"))
        psql = shutil.which("psql")
        if not psql:
            self.skipTest("PostgreSQL client not available")
        sql = [psql, url, "-X", "-qAt", "-v", "ON_ERROR_STOP=1", "-c"]
        target = "evimed_restore_20261003T120000Z_" + uuid.uuid4().hex[:12]
        marker = "evimed-recovery-owner:" + uuid.uuid4().hex
        created = False
        try:
            MODULE.command(sql + [f'CREATE DATABASE "{target}";'])
            created = True
            MODULE.write_clone_marker(sql, target, marker)
            # Separate psql processes prove the write committed and the exact
            # mixed-case database, rather than a folded sibling, owns the bond.
            self.assertEqual(MODULE.clone_marker(sql, target), marker)
            self.assertEqual(MODULE.clone_oid(sql, target).isdigit(), True)
        finally:
            if created:
                MODULE.command(sql + [f'DROP DATABASE "{target}";'])

    def test_managed_capture_pins_container_and_admits_tools_under_one_nonce(self):
        with tempfile.TemporaryDirectory() as value:
            environment = self.recovery_environment(value)
            environment.update({"EVIMED_POSTGRES_CONTAINER": "1" * 64, "EVIMED_POSTGRES_CAPTURE_OPERATION_ID": "a" * 32})
            calls = []
            def run(arguments, **_kwargs):
                calls.append(arguments)
                return "tool (PostgreSQL) 16.14" if arguments[-1] == "--version" else ""
            with patch.dict(os.environ, environment, clear=False), patch.object(MODULE, "command", side_effect=run):
                base, _database, _role, _phrase, _crypto = MODULE.recovery_config()
            self.assertIn("PGAPPNAME=evimed_vcr_capture_" + "a" * 32, base)
            self.assertIn("evimed-managed-capture", base)
            self.assertIn("flock", base[base.index("-c") + 1])
            self.assertIn("canceled", base[base.index("-c") + 1])
            self.assertEqual(calls[0][-1], "a" * 32)

    def test_fence_cli_only_accepts_an_immutable_container_and_owned_operation_nonce(self):
        mode, values = MODULE.parse_cli(["fence-capture", "--container", "1" * 64, "--operation", "a" * 32])
        self.assertEqual(mode, "fence-capture")
        self.assertEqual(values, {"container": "1" * 64, "operation": "a" * 32})
        for container, operation in [("production-name", "a" * 32), ("1" * 64, "other;kill"), ("1" * 64, "")]:
            with self.assertRaises(MODULE.BackupError):
                MODULE.parse_cli(["fence-capture", "--container", container, "--operation", operation])

    def test_restore_takes_recovery_lock_before_checking_receipt_absence(self):
        events = []

        class Root:
            def lock(self):
                events.append("lock")
                return os.open(os.devnull, os.O_RDONLY)

            def parent_for(self, _path, *, new=False):
                events.append("receipt")
                self.assert_new(new)

            def assert_new(self, new):
                if not new:
                    raise AssertionError("receipt must use no-replace mode")
                raise MODULE.BackupError("synthetic_stop")

            def close(self):
                pass

        with patch.object(MODULE, "RecoveryRoot", return_value=Root()), \
                patch.object(MODULE, "recovery_config", return_value=([], "evimed", "evimed", Path("/unused"), [])), \
                self.assertRaises(MODULE.BackupError) as raised:
            MODULE.restore_clone(Path("/staging/archive"),
                                 "evimed_restore_20260907T120000Z_0123456789ab",
                                 Path("/staging/receipt.json"))
        self.assertEqual(raised.exception.code, "synthetic_stop")
        self.assertEqual(events, ["lock", "receipt"])

    def test_initial_receipt_creation_never_replaces_another_operation(self):
        with tempfile.TemporaryDirectory() as value:
            path = Path(value).resolve()
            with patch.dict(os.environ, {"EVIMED_RECOVERY_SET_STAGING_ROOT": str(path)}, clear=False):
                root = MODULE.RecoveryRoot()
                directory = root.directory(path)
                try:
                    first = {"operationId": "11111111111111111111111111111111", "targetDatabase": "first"}
                    second = {"operationId": "22222222222222222222222222222222", "targetDatabase": "second"}
                    MODULE.atomic_new_receipt(directory, "restore.json", first)
                    with self.assertRaises(MODULE.BackupError):
                        MODULE.atomic_new_receipt(directory, "restore.json", second)
                    self.assertEqual(json.loads((path / "restore.json").read_text()), first)
                finally:
                    directory.close()
                    root.close()

    def recovery_environment(self, root):
        directory = Path(root).resolve()
        passphrase = directory / "passphrase"
        passphrase.write_text("synthetic-recovery-passphrase\n")
        passphrase.chmod(0o400)
        return {
            "EVIMED_RECOVERY_SET_STAGING_ROOT": str(directory),
            "EVIMED_POSTGRES_PASSPHRASE_FILE": str(passphrase),
            "EVIMED_POSTGRES_CONTAINER": "synthetic-postgres",
            "EVIMED_POSTGRES_DATABASE": "evimed",
            "EVIMED_POSTGRES_USER": "evimed",
        }

    def fake_snapshot_session(self, commands, references=None):
        identity = {"database": "evimed", "databaseOid": "16384", "systemIdentifier": "12345"}
        count = json.dumps({"schema": "public", "table": "memo", "rows": "2"})
        # `None`: this database has no VCR schema, so the dump names no data-plane file.
        named = references

        class Session:
            def __init__(self, _base, _role, database):
                self.database = database

            def query(self, sql):
                if sql.startswith("BEGIN"):
                    return []
                if sql == MODULE.SOURCE_IDENTITY_SQL:
                    return [json.dumps(identity)]
                if "pg_export_snapshot" in sql:
                    return ["0001-0001-1"]
                if sql == MODULE.COUNTS_SQL:
                    return [count]
                if sql == MODULE.VCR_REFERENCES_PRESENT_SQL:
                    return ["f" if named is None else "t"]
                if sql == MODULE.VCR_REFERENCES_SQL:
                    return [json.dumps(row) for row in named]
                raise AssertionError(sql)

            def close(self):
                pass

        def command(args, *, source=None, target=None, timeout=900, capture=False):
            commands.append(args)
            tool = invoked_tool(args)
            if tool == "sh" and "evimed-managed-capture-init" in args:
                return ""
            if args[-1:] == ["--version"]:
                return f"{tool} (PostgreSQL) 16.14"
            if tool == "pg_dump":
                target.write(b"synthetic custom-format dump")
                return ""
            if tool == "pg_restore" and "--list" in args:
                return ""
            if tool == "openssl":
                shutil.copyfileobj(source, target)
                return ""
            raise AssertionError(args)

        return Session, command, identity

    def test_capture_member_writes_one_verified_snapshot_without_creating_a_drill_database(self):
        with tempfile.TemporaryDirectory() as root:
            output = Path(root).resolve() / "member"
            output.mkdir()
            commands = []
            session, command, identity = self.fake_snapshot_session(commands)
            with patch.dict(os.environ, self.recovery_environment(root), clear=False), \
                    patch.object(MODULE, "PsqlSession", session), patch.object(MODULE, "command", side_effect=command):
                result = MODULE.capture_member(output)

            archive = output / "postgres.dump.enc"
            capture_receipt = output / "postgres.dump.enc.capture.json"
            self.assertEqual(result["archive"], str(archive))
            self.assertTrue(archive.is_file())
            self.assertTrue(archive.with_name(archive.name + ".sha256").is_file())
            receipt = json.loads(capture_receipt.read_text())
            self.assertEqual(receipt["sourceIdentity"], identity)
            self.assertEqual(receipt["tables"], [{"schema": "public", "table": "memo", "rows": "2"}])
            flattened = [value for call in commands for value in call]
            self.assertNotIn("createdb", flattened)
            self.assertNotIn("dropdb", flattened)
            self.assertFalse(any("restoreVerified" in key for key in receipt))

    def test_capture_member_records_the_data_plane_files_its_snapshot_names(self):
        sha = "a" * 64
        named = [{"location": f"studies/s1/sources/x/{sha}.csv", "sha256": sha},
                 {"location": "studies/s1/.pseudonym-key", "sha256": None}]
        with tempfile.TemporaryDirectory() as root:
            output = Path(root).resolve() / "member"
            output.mkdir()
            environment = self.recovery_environment(root)
            session, command, _identity = self.fake_snapshot_session([], references=named)
            with patch.dict(os.environ, environment, clear=False), \
                    patch.object(MODULE, "PsqlSession", session), patch.object(MODULE, "command", side_effect=command):
                MODULE.capture_member(output)
            receipt = json.loads((output / "postgres.dump.enc.capture.json").read_text())
            self.assertEqual(receipt["fileReferences"], named)
            # A deployment with no VCR schema names no file, and that is a list, not a missing key.
            other = Path(root).resolve() / "plain"
            other.mkdir()
            session, command, _identity = self.fake_snapshot_session([])
            with patch.dict(os.environ, environment, clear=False), \
                    patch.object(MODULE, "PsqlSession", session), patch.object(MODULE, "command", side_effect=command):
                MODULE.capture_member(other)
            self.assertEqual(json.loads((other / "postgres.dump.enc.capture.json").read_text())["fileReferences"], [])

    def test_capture_member_refuses_a_reference_that_could_leave_the_data_plane(self):
        for bad in [{"location": "../escape", "sha256": None}, {"location": "/absolute", "sha256": None},
                    {"location": "studies/a/../../b", "sha256": None}, {"location": "studies/a/f", "sha256": "xyz"}]:
            with self.subTest(bad=bad), tempfile.TemporaryDirectory() as root:
                output = Path(root).resolve() / "member"
                output.mkdir()
                session, command, _identity = self.fake_snapshot_session([], references=[bad])
                with patch.dict(os.environ, self.recovery_environment(root), clear=False), \
                        patch.object(MODULE, "PsqlSession", session), patch.object(MODULE, "command", side_effect=command):
                    with self.assertRaises(MODULE.BackupError) as refused:
                        MODULE.capture_member(output)
                self.assertEqual(refused.exception.code, "postgres_references_invalid")
                self.assertEqual(list(output.iterdir()), [])

    def test_restore_clone_creates_only_the_validated_absent_target_and_keeps_it_for_semantic_probes(self):
        with tempfile.TemporaryDirectory() as root:
            directory = Path(root).resolve()
            output = directory / "member"
            output.mkdir()
            archive = output / "postgres.dump.enc"
            archive.write_bytes(b"synthetic encrypted archive")
            archive.with_name(archive.name + ".sha256").write_text(f"{MODULE.digest(archive)}  {archive.name}\n")
            expected = [{"schema": "public", "table": "memo", "rows": "2"}]
            identity = {"database": "evimed", "databaseOid": "16384", "systemIdentifier": "12345"}
            archive.with_name(archive.name + ".capture.json").write_text(json.dumps({
                "schemaVersion": 1,
                "status": "captured",
                "archive": archive.name,
                "archiveSha256": MODULE.digest(archive),
                "database": "evimed",
                "encryption": "aes-256-cbc-pbkdf2-sha256-250000",
                "snapshotId": "0001-0001-1",
                "sourceIdentity": identity,
                "tables": expected,
                "tablesSha256": MODULE.table_digest(expected),
            }))
            restore_receipt = directory / "restore.json"
            target = "evimed_restore_20260907T120000Z_0123456789ab"
            commands = []
            ownership_marker = {"value": ""}

            class Session:
                def __init__(self, _base, _role, database):
                    self.database = database

                def query(self, sql):
                    self.assert_target()
                    return [json.dumps(expected[0])]

                def assert_target(self):
                    if self.database != target:
                        raise AssertionError(self.database)

                def close(self):
                    pass

            def command(args, *, source=None, target=None, timeout=900, capture=False):
                commands.append(args)
                tool = invoked_tool(args)
                if args[-1:] == ["--version"]:
                    return f"{tool} (PostgreSQL) 16.14"
                if tool == "psql":
                    sql = args[-1]
                    if "count(*) FROM pg_database" in sql:
                        return "0\n"
                    if sql == MODULE.SOURCE_IDENTITY_SQL:
                        return json.dumps(identity)
                    if "SELECT oid::text" in sql:
                        return "24680\n"
                    if sql.startswith("COMMENT ON DATABASE"):
                        self.assertEqual(sql.split(" IS '", 1)[0], 'COMMENT ON DATABASE "evimed_restore_20260907T120000Z_0123456789ab"')
                        ownership_marker["value"] = sql.split(" IS '", 1)[1][:-2]
                        return ""
                    if "shobj_description" in sql:
                        return ownership_marker["value"]
                if tool == "openssl":
                    target.write(b"synthetic plain dump")
                    return ""
                if tool in {"createdb", "pg_restore"}:
                    return ""
                raise AssertionError(args)

            with patch.dict(os.environ, self.recovery_environment(root), clear=False), \
                    patch.object(MODULE, "PsqlSession", Session), patch.object(MODULE, "command", side_effect=command):
                result = MODULE.restore_clone(archive, target, restore_receipt)

            self.assertEqual(result["status"], "verified")
            self.assertEqual(json.loads(restore_receipt.read_text())["targetDatabase"], target)
            tools = [invoked_tool(call) for call in commands if "exec" in call]
            self.assertIn("createdb", tools)
            self.assertIn("pg_restore", tools)
            self.assertNotIn("dropdb", tools)

    def test_recovery_member_paths_and_cli_are_closed_before_any_database_mutation(self):
        with tempfile.TemporaryDirectory() as root:
            directory = Path(root).resolve()
            output = directory / "member"
            output.mkdir()
            (output / "already-here").write_text("do not replace")
            calls = []
            with patch.dict(os.environ, self.recovery_environment(root), clear=False), \
                    patch.object(MODULE, "command", side_effect=lambda *args, **kwargs: calls.append(args)):
                with self.assertRaises(MODULE.BackupError):
                    MODULE.capture_member(output)
            self.assertEqual(calls, [])
            for arguments in [
                ["capture-member", "--output-dir", "relative"],
                ["capture-member", "--output-dir", str(directory), "--container", "other"],
                ["restore-clone", "--archive", str(directory / "missing"), "--target-database", "evimed", "--receipt", str(directory / "new.json")],
            ]:
                with self.subTest(arguments=arguments), self.assertRaises(MODULE.BackupError):
                    MODULE.parse_cli(arguments)

    def test_capture_member_keeps_writing_to_the_pinned_directory_when_its_name_is_replaced(self):
        with tempfile.TemporaryDirectory() as root:
            directory = Path(root).resolve()
            output = directory / "member"
            output.mkdir()
            attacker = directory / "attacker"
            attacker.mkdir()
            saved = directory / "saved-member"
            commands = []
            session, command, _identity = self.fake_snapshot_session(commands)

            def swap_after_open():
                output.rename(saved)
                output.symlink_to(attacker, target_is_directory=True)
                return ["docker", "exec", "-i", "synthetic-postgres"], "evimed", "evimed", directory / "passphrase", ["openssl"]

            with patch.dict(os.environ, self.recovery_environment(root), clear=False), \
                    patch.object(MODULE, "PsqlSession", session), patch.object(MODULE, "command", side_effect=command), \
                    patch.object(MODULE, "recovery_config", side_effect=swap_after_open):
                result = MODULE.capture_member(output)

            self.assertEqual(sorted(path.name for path in saved.iterdir()),
                             ["postgres.dump.enc", "postgres.dump.enc.capture.json", "postgres.dump.enc.sha256"])
            self.assertEqual(list(attacker.iterdir()), [])
            self.assertEqual(result["archive"], str(output / "postgres.dump.enc"))

    def test_createdb_collision_never_drops_a_clone_the_attempt_did_not_mark_as_owned(self):
        with tempfile.TemporaryDirectory() as root:
            directory = Path(root).resolve()
            output = directory / "member"
            output.mkdir()
            archive = output / "postgres.dump.enc"
            archive.write_bytes(b"synthetic encrypted archive")
            archive.with_name(archive.name + ".sha256").write_text(f"{MODULE.digest(archive)}  {archive.name}\n")
            expected = [{"schema": "public", "table": "memo", "rows": "2"}]
            identity = {"database": "evimed", "databaseOid": "16384", "systemIdentifier": "12345"}
            archive.with_name(archive.name + ".capture.json").write_text(json.dumps({
                "schemaVersion": 1, "status": "captured", "archive": archive.name,
                "archiveSha256": MODULE.digest(archive), "database": "evimed",
                "encryption": "aes-256-cbc-pbkdf2-sha256-250000", "snapshotId": "0001-0001-1",
                "sourceIdentity": identity, "tables": expected, "tablesSha256": MODULE.table_digest(expected),
            }))
            receipt = directory / "restore.json"
            target = "evimed_restore_20260907T120000Z_abcdef012345"
            tools = []

            def command(args, *, source=None, target=None, timeout=900, capture=False):
                tool = invoked_tool(args)
                tools.append(tool)
                if args[-1:] == ["--version"]:
                    return f"{tool} (PostgreSQL) 16.14"
                if tool == "psql":
                    if args[-1] == MODULE.SOURCE_IDENTITY_SQL:
                        return json.dumps(identity)
                    return "0\n"
                if tool == "openssl":
                    target.write(b"plain")
                    return ""
                if tool == "pg_restore" and "--list" in args:
                    return ""
                if tool == "createdb":
                    raise MODULE.BackupError("postgres_command_failed")
                if tool == "dropdb":
                    raise AssertionError("must not drop a database without a matching ownership marker")
                raise AssertionError(args)

            with patch.dict(os.environ, self.recovery_environment(root), clear=False), \
                    patch.object(MODULE, "command", side_effect=command):
                with self.assertRaises(MODULE.BackupError) as raised:
                    MODULE.restore_clone(archive, target, receipt)
            self.assertEqual(raised.exception.code, "postgres_restore_cleanup_required")
            self.assertNotIn("dropdb", tools)
            durable = json.loads(receipt.read_text())
            self.assertEqual(durable["status"], "cleanup_required")
            self.assertEqual(durable["targetDatabase"], target)
            self.assertIsNone(durable["targetDatabaseOid"])
            self.assertEqual(durable["markerState"], "creation-unconfirmed")

    def test_marker_failure_reports_orphan_without_non_atomic_name_drop(self):
        for marker_mode in ["comment-failure", "marker-mismatch", "interrupted", "post-marker-interrupted"]:
            with self.subTest(marker_mode=marker_mode), tempfile.TemporaryDirectory() as root:
                directory = Path(root).resolve()
                output = directory / "member"
                output.mkdir()
                archive = output / "postgres.dump.enc"
                archive.write_bytes(b"synthetic encrypted archive")
                archive.with_name(archive.name + ".sha256").write_text(
                    f"{MODULE.digest(archive)}  {archive.name}\n"
                )
                expected = [{"schema": "public", "table": "memo", "rows": "2"}]
                identity = {"database": "evimed", "databaseOid": "16384", "systemIdentifier": "12345"}
                archive.with_name(archive.name + ".capture.json").write_text(json.dumps({
                    "schemaVersion": 1, "status": "captured", "archive": archive.name,
                    "archiveSha256": MODULE.digest(archive), "database": "evimed",
                    "encryption": "aes-256-cbc-pbkdf2-sha256-250000", "snapshotId": "0001-0001-1",
                    "sourceIdentity": identity, "tables": expected,
                    "tablesSha256": MODULE.table_digest(expected),
                }))
                receipt = directory / "restore.json"
                target_database = "evimed_restore_20260907T120000Z_123456abcdef"
                tools = []
                queries = []
                ownership_marker = {"value": ""}

                def command(args, *, source=None, target=None, timeout=900, capture=False):
                    tool = invoked_tool(args)
                    tools.append(tool)
                    if args[-1:] == ["--version"]:
                        return f"{tool} (PostgreSQL) 16.14"
                    if tool == "openssl":
                        target.write(b"plain")
                        return ""
                    if tool == "pg_restore":
                        if "--list" in args:
                            return ""
                        if marker_mode == "post-marker-interrupted":
                            raise MODULE.BackupError("postgres_backup_interrupted")
                        return ""
                    if tool == "createdb":
                        return ""
                    if tool == "dropdb":
                        raise AssertionError("orphan reporting must not perform a non-atomic name-based drop")
                    if tool == "psql":
                        sql = args[-1]
                        queries.append(sql)
                        if sql == MODULE.SOURCE_IDENTITY_SQL:
                            return json.dumps(identity)
                        if "SELECT oid::text" in sql:
                            return "24680\n"
                        if sql.startswith("COMMENT ON DATABASE"):
                            if marker_mode in {"comment-failure", "interrupted"}:
                                code = "postgres_backup_interrupted" if marker_mode == "interrupted" else "postgres_command_failed"
                                raise MODULE.BackupError(code)
                            ownership_marker["value"] = sql.split(" IS '", 1)[1][:-2]
                            return ""
                        if "shobj_description" in sql:
                            if marker_mode == "marker-mismatch":
                                return "evimed-recovery-owner:another-attempt\n"
                            return ownership_marker["value"] + "\n"
                        if "count(*) FROM pg_database" in sql:
                            return "0\n"
                    raise AssertionError(args)

                with patch.dict(os.environ, self.recovery_environment(root), clear=False), \
                        patch.object(MODULE, "command", side_effect=command):
                    with self.assertRaises(MODULE.BackupError) as raised:
                        MODULE.restore_clone(archive, target_database, receipt)
                self.assertEqual(raised.exception.code, "postgres_restore_cleanup_required")
                self.assertEqual(raised.exception.details, {
                    "cleanupRequired": {
                        "targetDatabase": target_database,
                        "targetDatabaseOid": "24680",
                    },
                    "operationErrorCode": "postgres_backup_interrupted" if marker_mode in {"interrupted", "post-marker-interrupted"}
                    else ("postgres_command_failed" if marker_mode == "comment-failure"
                          else "postgres_restore_ownership_unverified"),
                })
                self.assertNotIn("dropdb", tools)
                self.assertEqual(sum(query.startswith("SELECT oid::text FROM pg_database") for query in queries), 1)
                durable = json.loads(receipt.read_text())
                self.assertEqual(durable["status"], "cleanup_required")
                self.assertEqual(durable["targetDatabase"], target_database)
                self.assertEqual(durable["targetDatabaseOid"], "24680")
                self.assertEqual(durable["archive"], archive.name)
                self.assertEqual(durable["archiveSha256"], MODULE.digest(archive))
                self.assertEqual(durable["sourceIdentity"], identity)
                self.assertEqual(durable["operationErrorCode"], raised.exception.details["operationErrorCode"])
                expected_marker_state = ("mismatch" if marker_mode == "marker-mismatch" else
                                         ("established" if marker_mode == "post-marker-interrupted" else "not-established"))
                self.assertEqual(durable["markerState"], expected_marker_state)
                self.assertNotIn("ownershipToken", durable)
                if marker_mode == "post-marker-interrupted":
                    expected_digest = hashlib.sha256(ownership_marker["value"].encode()).hexdigest()
                    self.assertEqual(durable["ownershipMarkerSha256"], expected_digest)
                    self.assertEqual(MODULE.validate_cleanup_authority(durable, ownership_marker["value"]),
                                     (target_database, "24680"))
                    with self.assertRaises(MODULE.BackupError):
                        MODULE.validate_cleanup_authority(durable, "evimed-recovery-owner:wrong")
                self.assertFalse(any(path.name.startswith(".restore-receipt-") for path in directory.iterdir()))

    def test_main_fallback_preserves_the_current_persisted_drill_intent(self):
        with tempfile.TemporaryDirectory() as root:
            directory = Path(root).resolve()
            drill = "evimed_restore_20260906T023000Z_0123456789ab"
            identity = {"database": "evimed", "databaseOid": "16384", "systemIdentifier": "12345"}
            def interrupted_backup(_backups, state_file, _previous):
                MODULE.atomic_json(state_file, {"schemaVersion": 1, "status": "running",
                                               "drillDatabase": drill, "sourceIdentity": identity})
                raise MODULE.BackupError("synthetic_failed_status_write")
            with patch.dict(os.environ, {"EVIMED_POSTGRES_BACKUP_DIR": str(directory)}), \
                    patch.object(MODULE, "backup", side_effect=interrupted_backup), \
                    self.assertRaises(MODULE.BackupError):
                MODULE.main()
            receipt = json.loads((directory / "status/state.json").read_text())
            self.assertEqual(receipt["status"], "failed")
            self.assertEqual(receipt["drillDatabase"], drill)
            self.assertEqual(receipt["sourceIdentity"], identity)
            self.assertTrue(receipt["cleanupFailed"])

    def test_passphrase_checks_the_single_line_openssl_reads(self):
        with tempfile.TemporaryDirectory() as root:
            target = Path(root).resolve() / "passphrase"
            for value in [b"\n" + b"x" * 32, b"short\n" + b"x" * 32, b"x" * 16 + b"\0hidden", b"x" * 24 + b"\nsecond"]:
                if target.exists():
                    target.chmod(0o600)
                target.write_bytes(value)
                target.chmod(0o400)
                with self.subTest(value_length=len(value)), self.assertRaises(MODULE.BackupError):
                    MODULE.validate_passphrase(target)
            target.chmod(0o600)
            target.write_bytes(b"synthetic-valid-passphrase\n")
            target.chmod(0o400)
            MODULE.validate_passphrase(target)

    def test_partial_publication_removes_only_this_attempt_files(self):
        with tempfile.TemporaryDirectory() as root:
            directory = Path(root)
            candidate, checksum_candidate = directory / ".candidate", directory / ".checksum"
            archive, checksum = directory / "new.dump.enc", directory / "new.dump.enc.sha256"
            prior = directory / "previous.dump.enc"
            prior.write_bytes(b"preserve verified previous backup")
            candidate.write_bytes(b"synthetic ciphertext")
            checksum_candidate.write_text("synthetic checksum")
            real_link = os.link
            def link(source, destination):
                if destination == checksum:
                    raise OSError("synthetic second-link failure")
                return real_link(source, destination)
            with patch.object(MODULE.os, "link", side_effect=link), self.assertRaises(OSError):
                MODULE.publish_archive(candidate, checksum_candidate, archive, checksum)
            self.assertEqual(sorted(p.name for p in directory.iterdir()), [prior.name])

    def test_descriptor_publication_rejects_a_source_name_replaced_before_link(self):
        with tempfile.TemporaryDirectory() as value:
            root_path = Path(value).resolve()
            source_path = root_path / "source"
            destination_path = root_path / "destination"
            source_path.mkdir()
            destination_path.mkdir()
            (source_path / "member").write_bytes(b"held source bytes")
            (source_path / "replacement").write_bytes(b"attacker replacement")
            with patch.dict(os.environ, {"EVIMED_RECOVERY_SET_STAGING_ROOT": str(root_path)}, clear=False):
                root = MODULE.RecoveryRoot()
                source = root.directory(source_path)
                destination = root.directory(destination_path, empty=True)
                real_link = os.link

                def replace_then_link(source_name, destination_name, **kwargs):
                    os.rename(source_name, "original", src_dir_fd=source.descriptor,
                              dst_dir_fd=source.descriptor)
                    os.rename("replacement", source_name, src_dir_fd=source.descriptor,
                              dst_dir_fd=source.descriptor)
                    return real_link(source_name, destination_name, **kwargs)

                try:
                    with patch.object(MODULE.os, "link", side_effect=replace_then_link), \
                            self.assertRaises(MODULE.BackupError):
                        MODULE.publish_recovery_files(source, [("member", "member")], destination)
                    self.assertEqual(os.listdir(destination.descriptor), [])
                finally:
                    source.close()
                    destination.close()
                    root.close()

    def test_restore_target_never_accepts_source_or_unowned_database(self):
        for target in ["evimed", "postgres", "evimed_restore_other", "another_customer"]:
            with self.subTest(target=target), self.assertRaises(MODULE.BackupError):
                MODULE.validate_restore_database("evimed", target)
        valid = "evimed_restore_20260906T023000Z_0123456789ab"
        MODULE.validate_restore_database("evimed", valid)
        with self.assertRaises(MODULE.BackupError):
            MODULE.validate_restore_database(valid, valid)

    def test_atomic_status_is_readable_by_the_read_only_web_mount(self):
        with tempfile.TemporaryDirectory() as root:
            target = Path(root).resolve() / "status/state.json"
            previous = os.umask(0o077)
            try:
                MODULE.atomic_json(target, {"schemaVersion": 1, "status": "failed"})
            finally:
                os.umask(previous)
            self.assertEqual(target.parent.stat().st_mode & 0o777, 0o755)
            self.assertEqual(target.stat().st_mode & 0o777, 0o644)
            self.assertEqual(json.loads(target.read_text())["status"], "failed")
            self.assertEqual([p.name for p in target.parent.iterdir()], ["state.json"])

    # --- Derived tables: rows left out of the dump, expected empty after restore.
    #
    # Plan section 10.4.6 and review item 1: the frontier feed's vectors are
    # rebuilt rather than backed up, and the drill that compares row counts
    # before and after a restore must read that as the zero it is, while every
    # other difference still fails the backup and turns readiness red.

    USERS = {"schema": "evimed_control", "table": "users", "rows": "2"}
    VECTORS = {"schema": "evimed_frontier", "table": "item_vectors", "rows": "12"}

    def run_timer_backup(self, root, source_rows, restored_rows, *, commands=None):
        """Run the timer's `backup()` with every external tool faked, and return
        what it produced, the pg_dump arguments it used and the state file."""
        directory = Path(root).resolve()
        backups = directory / "backups"
        backups.mkdir()
        passphrase = directory / "passphrase"
        passphrase.write_text("synthetic-timer-passphrase\n")
        passphrase.chmod(0o400)
        identity = {"database": "evimed", "databaseOid": "16384", "systemIdentifier": "12345"}
        dumps = []

        class Session:
            def __init__(self, _base, _role, database):
                self.database = database

            def query(self, sql):
                if sql.startswith("BEGIN"):
                    return []
                if sql == MODULE.SOURCE_IDENTITY_SQL:
                    return [json.dumps(identity)]
                if "pg_export_snapshot" in sql:
                    return ["0001-0001-1"]
                if sql == MODULE.COUNTS_SQL:
                    rows = source_rows if self.database == "evimed" else restored_rows
                    return [json.dumps(row) for row in rows]
                raise AssertionError(sql)

            def close(self):
                pass

        def command(args, *, source=None, target=None, timeout=900, capture=False):
            if commands is not None:
                commands.append(args)
            tool = invoked_tool(args)
            if args[-1:] == ["--version"]:
                return f"{tool} (PostgreSQL) 16.14"
            if tool == "pg_dump":
                dumps.append(args)
                target.write(b"synthetic custom-format dump")
                return ""
            if tool == "openssl":
                shutil.copyfile(args[args.index("-in") + 1], args[args.index("-out") + 1])
                return ""
            if tool in {"pg_restore", "createdb", "dropdb"}:
                return ""
            if tool == "psql":
                sql = args[-1]
                if sql == MODULE.SOURCE_IDENTITY_SQL:
                    return json.dumps(identity)
                if "count(*) FROM pg_database" in sql:
                    return "0\n"
            raise AssertionError(args)

        state_file = backups / "status/state.json"
        environment = {"EVIMED_POSTGRES_PASSPHRASE_FILE": str(passphrase), "EVIMED_POSTGRES_CONTAINER": "synthetic-postgres",
                       "EVIMED_POSTGRES_DATABASE": "evimed", "EVIMED_POSTGRES_USER": "evimed"}
        with patch.dict(os.environ, environment, clear=False), \
                patch.object(MODULE, "PsqlSession", Session), patch.object(MODULE, "command", side_effect=command):
            try:
                result = MODULE.backup(backups, state_file, {})
            except MODULE.BackupError as error:
                result = error
        return result, dumps, json.loads(state_file.read_text())

    def test_a_drill_with_an_excluded_derived_table_passes_and_names_what_to_rebuild(self):
        with tempfile.TemporaryDirectory() as root:
            restored = [self.USERS, {**self.VECTORS, "rows": "0"}]
            result, dumps, state = self.run_timer_backup(root, [self.USERS, self.VECTORS], restored)
            self.assertNotIsInstance(result, MODULE.BackupError)
            self.assertEqual(state["status"], "healthy")
            self.assertTrue(state["restoreVerified"])
            self.assertIn("--exclude-table-data=evimed_frontier.item_vectors", dumps[0])
            # The inventory is what the archive holds: the vectors at zero, the
            # source count beside the command that brings them back.
            self.assertEqual(state["tables"], [self.USERS, {**self.VECTORS, "rows": "0"}])
            self.assertEqual(state["excludedTableData"], [{"schema": "evimed_frontier", "table": "item_vectors",
                                                           "sourceRows": "12", "rebuild": "pnpm rebuild:frontier-index"}])
            self.assertEqual(state["expectedTablesSha256"], state["restoredTablesSha256"])
            self.assertEqual(state["expectedTablesSha256"], MODULE.table_digest(state["tables"]))

    def test_a_real_mismatch_still_fails_beside_an_excluded_table(self):
        for label, restored in [
            ("an application table lost a row", [{**self.USERS, "rows": "1"}, {**self.VECTORS, "rows": "0"}]),
            # Rows in the excluded table after a restore mean the exclusion did
            # not happen: the zero is a check, not a waiver.
            ("the excluded table came back with rows", [self.USERS, self.VECTORS]),
            ("the excluded table is missing from the restore", [self.USERS]),
        ]:
            with self.subTest(label), tempfile.TemporaryDirectory() as root:
                result, _dumps, state = self.run_timer_backup(root, [self.USERS, self.VECTORS], restored)
                self.assertIsInstance(result, MODULE.BackupError)
                self.assertEqual(result.code, "restore_application_mismatch")
                self.assertEqual(state["status"], "failed")
                self.assertEqual(state["errorCode"], "restore_application_mismatch")
                self.assertFalse(any(path.name.endswith(".dump.enc") for path in (Path(root) / "backups").iterdir()))

    def test_a_database_without_the_frontier_schema_is_backed_up_exactly_as_before(self):
        with tempfile.TemporaryDirectory() as root:
            result, dumps, state = self.run_timer_backup(root, [self.USERS], [self.USERS])
            self.assertNotIsInstance(result, MODULE.BackupError)
            self.assertEqual(state["status"], "healthy")
            self.assertEqual(dumps[0][dumps[0].index("pg_dump"):], [
                "pg_dump", "--format=custom", "--compress=9", "--no-owner", "--no-acl", "--lock-wait-timeout=30000",
                "--snapshot=0001-0001-1", "-U", "evimed", "-d", "evimed"])
            self.assertEqual(state["tables"], [self.USERS])
            self.assertEqual(state["excludedTableData"], [])

    def test_receipt_exclusions_are_a_closed_list_held_at_zero_rows(self):
        tables = [self.USERS, {**self.VECTORS, "rows": "0"}]
        valid = {"schema": "evimed_frontier", "table": "item_vectors", "sourceRows": "12", "rebuild": "pnpm rebuild:frontier-index"}
        self.assertEqual(MODULE.validate_exclusions([valid], tables), [valid])
        self.assertEqual(MODULE.validate_exclusions(None, [self.USERS]), [], "a receipt from before exclusions excluded nothing")
        self.assertEqual(MODULE.validate_exclusions([], tables), [])
        for label, value, inventory in [
            ("a table that is not derived", [{**valid, "schema": "evimed_control", "table": "users"}], [{**self.USERS, "rows": "0"}]),
            ("rows restored for an excluded table", [valid], [self.USERS, self.VECTORS]),
            ("an excluded table missing from the inventory", [valid], [self.USERS]),
            ("the same table twice", [valid, valid], tables),
            ("another rebuild command", [{**valid, "rebuild": "rm -rf /"}], tables),
            ("a count that is not a count", [{**valid, "sourceRows": "-1"}], tables),
            ("a unicode digit", [{**valid, "sourceRows": "²"}], tables),
            ("an unknown member", [{**valid, "note": "x"}], tables),
            ("not a list", {"schema": "evimed_frontier"}, tables),
        ]:
            with self.subTest(label), self.assertRaises((ValueError, TypeError, KeyError)):
                MODULE.validate_exclusions(value, inventory)

    def test_restore_clone_verifies_the_empty_derived_table_and_tells_the_operator_to_rebuild(self):
        with tempfile.TemporaryDirectory() as root:
            directory = Path(root).resolve()
            output = directory / "member"
            output.mkdir()
            archive = output / "postgres.dump.enc"
            archive.write_bytes(b"synthetic encrypted archive")
            archive.with_name(archive.name + ".sha256").write_text(f"{MODULE.digest(archive)}  {archive.name}\n")
            expected = [self.USERS, {**self.VECTORS, "rows": "0"}]
            excluded = [{"schema": "evimed_frontier", "table": "item_vectors", "sourceRows": "12",
                         "rebuild": "pnpm rebuild:frontier-index"}]
            identity = {"database": "evimed", "databaseOid": "16384", "systemIdentifier": "12345"}
            capture = {"schemaVersion": 1, "status": "captured", "archive": archive.name,
                       "archiveSha256": MODULE.digest(archive), "database": "evimed",
                       "encryption": "aes-256-cbc-pbkdf2-sha256-250000", "snapshotId": "0001-0001-1",
                       "sourceIdentity": identity, "tables": expected, "tablesSha256": MODULE.table_digest(expected),
                       "excludedTableData": excluded}
            receipt_path = archive.with_name(archive.name + ".capture.json")
            target = "evimed_restore_20260922T120000Z_0123456789ab"
            ownership_marker = {"value": ""}

            class Session:
                def __init__(self, _base, _role, database):
                    if database != target:
                        raise AssertionError(database)

                def query(self, _sql):
                    return [json.dumps(row) for row in expected]

                def close(self):
                    pass

            def command(args, *, source=None, target=None, timeout=900, capture=False):
                tool = invoked_tool(args)
                if args[-1:] == ["--version"]:
                    return f"{tool} (PostgreSQL) 16.14"
                if tool == "psql":
                    sql = args[-1]
                    if "count(*) FROM pg_database" in sql:
                        return "0\n"
                    if sql == MODULE.SOURCE_IDENTITY_SQL:
                        return json.dumps(identity)
                    if "SELECT oid::text" in sql:
                        return "24680\n"
                    if sql.startswith("COMMENT ON DATABASE"):
                        ownership_marker["value"] = sql.split(" IS '", 1)[1][:-2]
                        return ""
                    if "shobj_description" in sql:
                        return ownership_marker["value"]
                if tool == "openssl":
                    target.write(b"synthetic plain dump")
                    return ""
                if tool in {"createdb", "pg_restore"}:
                    return ""
                raise AssertionError(args)

            arguments = ["restore-clone", "--archive", str(archive), "--target-database", target,
                         "--receipt", str(directory / "restore.json")]
            with patch.dict(os.environ, self.recovery_environment(root), clear=False), \
                    patch.object(MODULE, "PsqlSession", Session), patch.object(MODULE, "command", side_effect=command):
                receipt_path.write_text(json.dumps({**capture, "excludedTableData": [{**excluded[0], "table": "items"}]}))
                with self.assertRaises(MODULE.BackupError) as refused:
                    MODULE.restore_clone(archive, target, directory / "refused.json")
                self.assertEqual(refused.exception.code, "postgres_capture_receipt_invalid",
                                 "a receipt that left out a table the list does not name restores nothing")
                receipt_path.write_text(json.dumps(capture))
                with patch("sys.stdout", new_callable=io.StringIO) as printed:
                    self.assertEqual(MODULE.main(arguments), 0)
            summary = json.loads(printed.getvalue())
            self.assertEqual(summary["status"], "verified")
            self.assertEqual(summary["rebuildAfterRestore"], ["pnpm rebuild:frontier-index"])
            durable = json.loads((directory / "restore.json").read_text())
            self.assertEqual(durable["excludedTableData"], excluded)
            self.assertEqual(durable["rebuildAfterRestore"], ["pnpm rebuild:frontier-index"])
            self.assertEqual(durable["expectedTablesSha256"], durable["restoredTablesSha256"])

    def test_capture_member_leaves_derived_rows_out_and_records_them(self):
        with tempfile.TemporaryDirectory() as root:
            output = Path(root).resolve() / "member"
            output.mkdir()
            commands = []
            session, command, _identity = self.fake_snapshot_session(commands)

            class WithVectors(session):
                def query(self, sql):
                    if sql == MODULE.COUNTS_SQL:
                        return [json.dumps(PostgresBackupTests.USERS), json.dumps(PostgresBackupTests.VECTORS)]
                    return super().query(sql)

            with patch.dict(os.environ, self.recovery_environment(root), clear=False), \
                    patch.object(MODULE, "PsqlSession", WithVectors), patch.object(MODULE, "command", side_effect=command):
                MODULE.capture_member(output)
            receipt = json.loads((output / "postgres.dump.enc.capture.json").read_text())
            dump = next(call for call in commands if "pg_dump" in call and "--version" not in call)
            self.assertIn("--exclude-table-data=evimed_frontier.item_vectors", dump)
            self.assertEqual(receipt["tables"], [self.USERS, {**self.VECTORS, "rows": "0"}])
            self.assertEqual(receipt["excludedTableData"][0]["sourceRows"], "12")
            self.assertEqual(receipt["tablesSha256"], MODULE.table_digest(receipt["tables"]))

    def test_inventory_rejects_duplicate_or_non_numeric_counts(self):
        row = json.dumps({"schema": "public", "table": "memo", "rows": "0"})
        self.assertEqual(MODULE.table_rows([row])[0]["rows"], "0")
        for rows in [[row, row], ['{"schema":"public","table":"memo","rows":-1}'], ["not JSON"]]:
            with self.subTest(rows=rows), self.assertRaises(MODULE.BackupError):
                MODULE.table_rows(rows)

    def test_retention_removes_old_pairs_and_keeps_unrelated_files(self):
        with tempfile.TemporaryDirectory() as root:
            directory = Path(root)
            old = directory / "evimed-postgres-20200101T000000Z.dump.enc"
            current = directory / "evimed-postgres-20260906T023000Z-01234567.dump.enc"
            for archive in [old, current]:
                archive.write_bytes(b"synthetic ciphertext")
                archive.with_name(archive.name + ".sha256").write_text("synthetic receipt")
            os.utime(old, (time.time() - 86400 * 60,) * 2)
            other = directory / "customer.txt"
            other.write_text("preserve")
            MODULE.retain(directory, 30, 14)
            self.assertFalse(old.exists())
            self.assertFalse(old.with_name(old.name + ".sha256").exists())
            self.assertTrue(current.exists())
            self.assertTrue(other.exists())

    def test_retention_does_not_follow_a_linked_archive_or_sidecar(self):
        with tempfile.TemporaryDirectory() as root:
            directory = Path(root)
            source = directory / "preserve.txt"
            source.write_text("preserve")
            archive = directory / "evimed-postgres-20200101T000000Z.dump.enc"
            archive.symlink_to(source)
            with self.assertRaises(MODULE.BackupError):
                MODULE.retain(directory, 1, 1)
            self.assertEqual(source.read_text(), "preserve")

    def test_pg_dump_runs_at_lowest_cpu_priority_and_pg_restore_is_not_niced(self):
        # Every pg_dump call site (timer backup and capture_member) and both base
        # commands (plain docker exec and the VCR managed-capture wrapper) must run
        # pg_dump under `nice -n 19` without changing any pg_dump argument; pg_restore
        # stays at normal priority.
        with tempfile.TemporaryDirectory() as root:
            timer_commands = []
            result, dumps, state = self.run_timer_backup(root, [self.USERS], [self.USERS], commands=timer_commands)
            self.assertNotIsInstance(result, MODULE.BackupError)
            self.assertEqual(state["status"], "healthy")
            self.assertEqual(len(dumps), 1)
            dump = dumps[0]
            dump_at = dump.index("pg_dump")
            self.assertEqual(dump[dump_at - 3:dump_at], ["nice", "-n", "19"])
            self.assertEqual(dump[:dump_at - 3], ["docker", "exec", "-i", "synthetic-postgres"])
            self.assertEqual(dump[dump_at:], [
                "pg_dump", "--format=custom", "--compress=9", "--no-owner", "--no-acl", "--lock-wait-timeout=30000",
                "--snapshot=0001-0001-1", "-U", "evimed", "-d", "evimed",
            ])
            restores = [call for call in timer_commands if invoked_tool(call) == "pg_restore"]
            self.assertGreaterEqual(len(restores), 2)
            for call in restores:
                self.assertNotIn("nice", call)

        for label, extra_env, expect_vcr in [
            ("plain docker exec base", {}, False),
            ("VCR managed-capture base", {"EVIMED_POSTGRES_CONTAINER": "1" * 64, "EVIMED_POSTGRES_CAPTURE_OPERATION_ID": "a" * 32}, True),
        ]:
            with self.subTest(label), tempfile.TemporaryDirectory() as root:
                output = Path(root).resolve() / "member"
                output.mkdir()
                commands = []
                session, command, _identity = self.fake_snapshot_session(commands)
                environment = {**self.recovery_environment(root), **extra_env}
                with patch.dict(os.environ, environment, clear=False), \
                        patch.object(MODULE, "PsqlSession", session), patch.object(MODULE, "command", side_effect=command):
                    MODULE.capture_member(output)
                dumps = [call for call in commands if invoked_tool(call) == "pg_dump" and "--version" not in call]
                self.assertEqual(len(dumps), 1)
                dump = dumps[0]
                dump_at = dump.index("pg_dump")
                self.assertEqual(dump[dump_at - 3:dump_at], ["nice", "-n", "19"])
                self.assertIn("--compress=9", dump[dump_at:])
                self.assertEqual("evimed-managed-capture" in dump, expect_vcr)
                if expect_vcr:
                    self.assertEqual(dump[dump_at - 4], MODULE.CAPTURE_SUPERVISOR)
                else:
                    self.assertEqual(dump[:dump_at - 3], ["docker", "exec", "-i", "synthetic-postgres"])
                restores = [call for call in commands if invoked_tool(call) == "pg_restore"]
                self.assertGreaterEqual(len(restores), 1)
                for call in restores:
                    self.assertNotIn("nice", call)


if __name__ == "__main__":
    unittest.main()
