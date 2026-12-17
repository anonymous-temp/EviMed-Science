#!/usr/bin/env python3
"""Managed implementation of the existing host PostgreSQL backup timer."""

from __future__ import annotations

import fcntl
import hashlib
import hmac
import json
import os
import re
import selectors
import signal
import stat
import subprocess
import sys
import tempfile
import time
import uuid
from datetime import datetime, timezone
from pathlib import Path


DEFAULT_ROOT = Path("/srv/evimed-science/shared")
ARCHIVES = re.compile(r"^evimed-postgres-\d{8}T\d{6}Z(?:-[a-f0-9]{8})?\.dump\.enc$")
RESTORE_NAME = re.compile(r"^evimed_restore_\d{8}T\d{6}Z_[a-f0-9]{12}$")
SOURCE_IDENTITY_SQL = """SELECT json_build_object(
  'database', current_database(),
  'databaseOid', (SELECT oid::text FROM pg_database WHERE datname=current_database()),
  'systemIdentifier', (SELECT system_identifier::text FROM pg_control_system()));"""
COUNTS_SQL = """
SELECT format('SELECT json_build_object(''schema'', %L, ''table'', %L, ''rows'', count(*)::text) FROM %I.%I;',
  n.nspname, c.relname, n.nspname, c.relname)
FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace
WHERE c.relkind IN ('r','p') AND n.nspname NOT LIKE 'pg\\_%' ESCAPE '\\'
  AND n.nspname <> 'information_schema'
ORDER BY n.nspname,c.relname
\\gexec
"""
# The data-plane files the VCR module's rows name, read inside the capture's own
# exported snapshot so the list is exactly what the dump holds. The recovery set
# is verified against it (`scripts/ops/vcr-backup.mjs`): this is what lets the
# files be copied while the platform is busy, because "every file this dump
# names is in the file archive, with the bytes it names" is checked rather than
# assumed from a quiet window. A file is named by its location and, where the
# row records one, its sha256; the study's pseudonym key and each snapshot's
# identity map are named by location only (they are written once and replaced
# atomically, never named by their hash). A deployment whose VCR schema does not
# exist yet names nothing.
VCR_REFERENCES_PRESENT_SQL = (
    "SELECT to_regclass('evimed_vcr.source_files') IS NOT NULL AND to_regclass('evimed_vcr.analysis_tables') IS NOT NULL;"
)
VCR_REFERENCES_SQL = """
SELECT json_build_object('location', location, 'sha256', sha256) FROM (
  SELECT location, sha256 FROM evimed_vcr.source_files
  UNION SELECT detail->'original'->>'location', detail->'original'->>'sha256' FROM evimed_vcr.source_files
    WHERE detail->'original'->>'location' IS NOT NULL
  UNION SELECT location, sha256 FROM evimed_vcr.analysis_tables
  UNION SELECT 'studies/' || study_id || '/.pseudonym-key', NULL::text FROM evimed_vcr.analysis_tables
  UNION SELECT 'studies/' || study_id || '/identity/' || snapshot_id || '.csv', NULL::text FROM evimed_vcr.analysis_tables
) named ORDER BY location, sha256 NULLS FIRST;
"""
# A bound on what one receipt carries. A deployment past it has said something
# about its data plane that this receipt cannot hold, and the capture refuses.
VCR_REFERENCES_LIMIT = 200_000
# Tables whose rows are derived from other tables of the same database, each
# with the command that regenerates them after a restore. The dump keeps their
# definitions and indexes and leaves their rows out (`pg_dump
# --exclude-table-data`), so the snapshot inventory records zero rows for them
# — the count a restore of that dump must show — and the drill still fails on
# any other difference, including rows in one of these tables that should never
# have reached the archive.
#
# `evimed_frontier.item_vectors` holds the frontier feed's embedding of every
# published item, about 13 KB a row as `vector`: a year of the feed would put
# some 750 MB into each of the thirty retained archives, on a host with 39 GB
# free, for rows `pnpm rebuild:frontier-index` recomputes from the items the
# same dump does carry (plan section 10.4.6).
#
# A closed list, and the readiness check that reads these receipts holds its
# own copy (`POSTGRES_BACKUP_DERIVED_TABLES` in
# `apps/server/src/postgresBackupReadiness.mjs`; a test keeps the two equal): a
# receipt that left out the rows of any table not named here would certify a
# backup that cannot restore that table.
DERIVED_TABLE_DATA = {
    ("evimed_frontier", "item_vectors"): "pnpm rebuild:frontier-index",
}
DIGITS = re.compile(r"[0-9]{1,20}")
CAPTURE_OPERATION = re.compile(r"[a-f0-9]{32}")
CONTAINER_ID = re.compile(r"[a-f0-9]{64}")

# These fixed commands run only in the exact container the caller inspected.
# A tombstone survives an interrupted docker client: a daemon-side exec that
# arrives late can never admit another tool after the fence was established.
CAPTURE_INIT = r"""
set -eu
umask 077
root=/tmp/evimed-vcr-capture-$1
mkdir "$root"
test ! -L "$root"
test "$(stat -c '%u:%a' "$root")" = '0:700'
"""
CAPTURE_ADMIT = r"""
set -eu
operation=$1; supervisor=$2; shift 2
root=/tmp/evimed-vcr-capture-$operation
test -d "$root" && test ! -L "$root"
test "$(stat -c '%u:%a' "$root")" = '0:700'
exec 9>"$root/lock"
flock -w 5 -x 9
test ! -e "$root/canceled"
start=$(awk '{print $22}' /proc/$$/stat)
printf '%s\n' "$start" > "$root/pid-$$"
flock -u 9
exec 9>&-
exec perl -e "$supervisor" "$operation" "$@"
"""
CAPTURE_SUPERVISOR = r"""
use strict;
use warnings;
use Errno qw(ECHILD);
use POSIX qw(uname setsid WNOHANG);
my $stopping = 0;
$SIG{TERM} = sub { $stopping = 1; };
$SIG{INT} = sub { $stopping = 1; };
my $architecture = (uname())[4];
my $prctl = $architecture eq 'x86_64' ? 157 : $architecture eq 'aarch64' ? 167 : -1;
die "subreaper architecture unavailable\n" if $prctl < 0;
# The admission-side ancestor must adopt/reap orphan descendants. PostgreSQL
# is PID1 in the production image; letting it reap an unknown SIGKILL child
# triggers recovery of every database, including unrelated customer work.
die "subreaper unavailable\n" if syscall($prctl, 36, 1, 0, 0, 0) < 0;
my $operation = shift @ARGV;
die "invalid operation\n" unless defined($operation) && $operation =~ /^[a-f0-9]{32}$/ && @ARGV;
exit 125 if $stopping || -e "/tmp/evimed-vcr-capture-$operation/canceled";
my $child = fork();
die "capture fork failed\n" unless defined $child;
if ($child == 0) {
  $SIG{TERM} = 'DEFAULT'; $SIG{INT} = 'DEFAULT';
  delete $ENV{EVIMED_CAPTURE_SUPERVISOR};
  die "capture session failed\n" if setsid() < 0;
  exec @ARGV;
  die "capture exec failed\n";
}
my $main_status;
my $terminating_at;
while (1) {
  my $finished = waitpid(-1, WNOHANG);
  if ($finished > 0) { $main_status = $? if $finished == $child; next; }
  last if $finished == -1 && $! == ECHILD;
  # Signal only the child's owned group. Keep the subreaper alive until every
  # adopted child is waitpid-reaped; the fence never hard-kills this supervisor.
  # At least one child remains unreaped here, so its group identity cannot be
  # recycled between this check and the signal.
  if ($stopping || defined($main_status)) {
    unless (defined $terminating_at) { kill 'TERM', -$child; $terminating_at = time(); }
    kill 'KILL', -$child if time() - $terminating_at >= 1;
  }
  select undef, undef, undef, 0.02;
}
exit 125 if $stopping;
exit !defined($main_status) || ($main_status & 127) ? 1 : ($main_status >> 8);
"""
CAPTURE_FENCE = r"""
set -eu
umask 077
root=/tmp/evimed-vcr-capture-$1
marker=PGAPPNAME=evimed_vcr_capture_$1
if test ! -e "$root"; then mkdir "$root"; fi
test -d "$root" && test ! -L "$root"
test "$(stat -c '%u:%a' "$root")" = '0:700'
exec 9>"$root/lock"
flock -w 5 -x 9
: > "$root/canceled"
flock -u 9
exec 9>&-
"""
CAPTURE_STOP = r"""
use strict;
use warnings;
use Errno qw(ESRCH);
use POSIX qw(uname);
my $architecture = (uname())[4];
die "unsupported pidfd architecture\n" unless $architecture eq 'x86_64' || $architecture eq 'aarch64';
# Linux asm-generic and x86_64 headers agree on these two syscall numbers.
my ($pidfd_open, $pidfd_send_signal) = (434, 424);
my $operation = $ARGV[0];
die "invalid capture operation\n" unless $operation =~ /^[a-f0-9]{32}$/;
my $root = "/tmp/evimed-vcr-capture-$operation";
my $marker = "PGAPPNAME=evimed_vcr_capture_$operation";
sub contents {
  my ($file) = @_;
  open my $source, '<', $file or return undef;
  local $/;
  my $value = <$source>;
  close $source;
  return $value;
}
for my $round (1..50) {
  my $active = 0;
  opendir my $directory, '/proc' or die "proc unavailable\n";
  my @pids = grep { /^[0-9]+$/ } readdir $directory;
  closedir $directory;
  for my $pid (@pids) {
    # Open the stable process handle BEFORE examining scope. Even if that
    # numeric PID exits/reuses afterwards, signaling the handle cannot reach
    # its replacement. Never fall back to a raw PID kill.
    my $descriptor = syscall($pidfd_open, int($pid), 0);
    if ($descriptor < 0) {
      next if $! == ESRCH;
      die "pidfd unavailable\n";
    }
    open my $handle, '<&=', $descriptor or die "pidfd handle unavailable\n";
    my $fdinfo = contents('/proc/self/fdinfo/' . fileno($handle));
    my $fdlink = readlink('/proc/self/fd/' . fileno($handle));
    die "pidfd identity unavailable\n" unless defined($fdinfo) && defined($fdlink) && $fdlink eq 'anon_inode:[pidfd]';
    my ($held_pid) = $fdinfo =~ /^Pid:\s*(-?[0-9]+)$/m;
    if (defined($held_pid) && $held_pid eq '-1') { close $handle; next; }
    die "pidfd identity mismatch\n" unless defined($held_pid) && int($held_pid) == int($pid);
    my $stat = contents("/proc/$pid/stat");
    unless (defined($stat) && $stat =~ /^[0-9]+ \(.*\) (.*)$/s) { close $handle; next; }
    my @fields = split /\s+/, $1;
    if ($fields[0] eq 'Z') { close $handle; next; }
    my $executable = readlink("/proc/$pid/exe");
    unless (defined $executable) { close $handle; next; }
    $executable =~ s{^.*/}{};
    # PostgreSQL server children may carry client-associated text in their
    # environment. OS-signaling even an owned backend with KILL makes the
    # postmaster crash-recover every database. Backends are handled only by
    # the authenticated, scoped pg_terminate_backend operation below.
    if ($executable eq 'postgres' || $executable eq 'postmaster') { close $handle; next; }
    my $recorded = contents("$root/pid-$pid");
    $recorded =~ s/\s+$// if defined $recorded;
    my $owned = defined($recorded) && $recorded eq $fields[19];
    unless ($owned) {
      my $environment = contents("/proc/$pid/environ");
      $owned = defined($environment) && grep { $_ eq $marker } split /\0/, $environment;
    }
    if ($owned) {
      $active = 1;
      my $environment = contents("/proc/$pid/environ");
      my $supervisor = defined($environment) && grep { $_ eq "EVIMED_CAPTURE_SUPERVISOR=$operation" } split /\0/, $environment;
      if ($executable eq 'perl' && $supervisor) {
        # Client descendants are stopped/reaped by their admission-side
        # supervisor. Killing them from this sibling can orphan them to PG.
        my $result = syscall($pidfd_send_signal, fileno($handle), 15, 0, 0);
        die "pidfd signal unavailable\n" if $result < 0 && $! != ESRCH;
      }
    }
    close $handle;
  }
  exit 0 unless $active;
  select undef, undef, undef, 0.1;
}
die "capture still active\n";
"""


class BackupError(Exception):
    """A bounded operational code; command output never becomes a diagnostic."""

    def __init__(self, code: str, details=None):
        super().__init__(code)
        self.code = code
        self.details = details or {}


def now() -> str:
    return datetime.now(timezone.utc).isoformat().replace("+00:00", "Z")


def digest(path: Path) -> str:
    result = hashlib.sha256()
    with path.open("rb") as stream:
        for chunk in iter(lambda: stream.read(1024 * 1024), b""):
            result.update(chunk)
    return result.hexdigest()


def validate_passphrase(path: Path) -> None:
    no_symlink_path(path)
    metadata = path.lstat()
    if not stat.S_ISREG(metadata.st_mode) or stat.S_IMODE(metadata.st_mode) != 0o400 or not 16 <= metadata.st_size <= 8192:
        raise BackupError("postgres_backup_passphrase_invalid")
    raw = path.read_bytes()
    first = raw.removesuffix(b"\n").removesuffix(b"\r")
    # OpenSSL file: reads one line, terminating at NUL. Check those actual
    # bytes instead of allowing padding after a blank or short first line.
    if not 16 <= len(first) <= 8192 or any(value < 32 or value == 127 for value in first):
        raise BackupError("postgres_backup_passphrase_invalid")


def sync_directory(directory: Path) -> None:
    descriptor = os.open(directory, os.O_RDONLY | os.O_DIRECTORY)
    try:
        os.fsync(descriptor)
    finally:
        os.close(descriptor)


def publish_archive(candidate: Path, checksum_candidate: Path, archive: Path, checksum: Path) -> None:
    published = []
    try:
        for temporary, destination in ((candidate, archive), (checksum_candidate, checksum)):
            with temporary.open("rb") as stream:
                os.fsync(stream.fileno())
            os.link(temporary, destination)
            published.append(destination)
        sync_directory(archive.parent)
    except Exception:
        for destination in reversed(published):
            destination.unlink(missing_ok=True)
        raise
    finally:
        candidate.unlink(missing_ok=True)
        checksum_candidate.unlink(missing_ok=True)


def positive_integer(name: str, default: int, maximum: int) -> int:
    value = os.environ.get(name, str(default))
    if not value.isdigit() or not 1 <= int(value) <= maximum:
        raise BackupError("postgres_backup_config_invalid")
    return int(value)


def no_symlink_path(path: Path) -> None:
    current = Path(path.anchor)
    for part in path.parts[1:]:
        current /= part
        try:
            metadata = current.lstat()
        except FileNotFoundError:
            continue
        if stat.S_ISLNK(metadata.st_mode):
            raise BackupError("postgres_backup_path_symlink")


def atomic_json(path: Path, value: dict) -> None:
    path.parent.mkdir(mode=0o755, parents=True, exist_ok=True)
    no_symlink_path(path)
    os.chmod(path.parent, 0o755)
    descriptor, temporary = tempfile.mkstemp(prefix=".state-", dir=path.parent)
    try:
        with os.fdopen(descriptor, "w", encoding="utf-8") as output:
            json.dump(value, output, sort_keys=True, separators=(",", ":"))
            output.write("\n")
            output.flush()
            os.fsync(output.fileno())
        # Status contains counts and hashes, never secrets or customer rows.
        os.chmod(temporary, 0o644)
        os.replace(temporary, path)
        directory = os.open(path.parent, os.O_RDONLY | os.O_DIRECTORY)
        try:
            os.fsync(directory)
        finally:
            os.close(directory)
    finally:
        Path(temporary).unlink(missing_ok=True)


def table_rows(lines: list[str]) -> list[dict]:
    try:
        rows = [json.loads(line) for line in lines if line.strip()]
        if any(set(row) != {"schema", "table", "rows"} or not isinstance(row["schema"], str)
               or not isinstance(row["table"], str) or not isinstance(row["rows"], str)
               or not row["rows"].isdigit() for row in rows):
            raise ValueError()
        keys = [(row["schema"], row["table"]) for row in rows]
        if len(set(keys)) != len(keys):
            raise ValueError()
        return sorted(rows, key=lambda row: (row["schema"], row["table"]))
    except (ValueError, TypeError, KeyError):
        raise BackupError("postgres_inventory_invalid") from None


def table_digest(rows: list[dict]) -> str:
    return hashlib.sha256(json.dumps(rows, ensure_ascii=False, sort_keys=True, separators=(",", ":")).encode()).hexdigest()


def exclude_derived_data(inventory: list[dict]) -> tuple[list[dict], list[dict]]:
    """Split a snapshot inventory into the counts a restore of its dump must
    reproduce and the derived tables whose rows the dump leaves out.

    Only tables the snapshot actually holds are excluded, so a database without
    the frontier schema is dumped with exactly the arguments it was dumped with
    before this list existed. An excluded table stays in the inventory at zero
    rows; its source count moves into the receipt beside the command that
    regenerates it, which is what an operator restoring the archive needs.
    """
    expected = []
    excluded = []
    for row in inventory:
        rebuild = DERIVED_TABLE_DATA.get((row["schema"], row["table"]))
        if rebuild is None:
            expected.append(row)
            continue
        expected.append({"schema": row["schema"], "table": row["table"], "rows": "0"})
        excluded.append({"schema": row["schema"], "table": row["table"], "sourceRows": row["rows"], "rebuild": rebuild})
    return expected, excluded


def exclusion_arguments(excluded: list[dict]) -> list[str]:
    # The names come from DERIVED_TABLE_DATA: fixed lower-case identifiers with
    # none of the characters a pg_dump pattern interprets (`*`, `?`, `"`), so
    # each pattern matches exactly the one table it names.
    return [f"--exclude-table-data={row['schema']}.{row['table']}" for row in excluded]


def rebuild_commands(excluded: list[dict]) -> list[str]:
    return sorted({row["rebuild"] for row in excluded})


def validate_exclusions(value, tables: list[dict]) -> list[dict]:
    """The exclusions a receipt names, or ValueError.

    Only a table DERIVED_TABLE_DATA lists, once, with the rebuild command it is
    listed with, and present in the receipt's own inventory at zero rows — the
    count its restore is verified against. A receipt written before exclusions
    existed carries no list and excluded nothing.
    """
    if value is None:
        return []
    if not isinstance(value, list) or len(value) > len(DERIVED_TABLE_DATA):
        raise ValueError()
    inventory = {(row["schema"], row["table"]): row["rows"] for row in tables}
    seen = set()
    for entry in value:
        if not isinstance(entry, dict) or set(entry) != {"schema", "table", "sourceRows", "rebuild"}:
            raise ValueError()
        key = (entry["schema"], entry["table"])
        if (key not in DERIVED_TABLE_DATA or key in seen or entry["rebuild"] != DERIVED_TABLE_DATA[key]
                or not isinstance(entry["sourceRows"], str) or not DIGITS.fullmatch(entry["sourceRows"])
                or inventory.get(key) != "0"):
            raise ValueError()
        seen.add(key)
    return value


def validate_restore_database(source: str, target: str) -> None:
    if target == source or not RESTORE_NAME.fullmatch(target):
        raise BackupError("postgres_restore_target_forbidden")


def source_identity(value: str, database: str) -> dict:
    try:
        identity = json.loads(value)
        if (set(identity) != {"database", "databaseOid", "systemIdentifier"}
                or identity["database"] != database
                or any(not isinstance(identity[key], str) or not re.fullmatch(r"[0-9]{1,20}", identity[key])
                       for key in ("databaseOid", "systemIdentifier"))):
            raise ValueError()
        return identity
    except (ValueError, TypeError, KeyError):
        raise BackupError("postgres_source_identity_invalid") from None


def clear_drill(base: list[str], role: str, database: str, drill: str, identity: dict) -> None:
    validate_restore_database(database, drill)
    sql = base + ["psql", "-X", "-qAt", "-v", "ON_ERROR_STOP=1", "-U", role, "-d", database, "-c"]
    current = source_identity(command(sql + [SOURCE_IDENTITY_SQL], capture=True, timeout=60), database)
    if current != identity:
        raise BackupError("postgres_restore_cleanup_identity_mismatch")
    command(base + ["dropdb", "--if-exists", "--force", "-U", role, drill], timeout=60)
    # The target is restricted to letters, digits and underscores above.
    absent = command(sql + [f"SELECT count(*) FROM pg_database WHERE datname='{drill}';"], capture=True, timeout=60)
    if absent.strip() != "0":
        raise BackupError("postgres_restore_cleanup_failed")


def settle_previous_drill(base: list[str], role: str, database: str, previous: dict, identity: dict) -> dict:
    """Close the restore-drill database an interrupted earlier run left behind (B1-2b).

    A drill database recorded under this cluster's identity is dropped. One recorded under another identity belongs to
    a cluster this host no longer serves (a dump/restore move, a re-created data directory): it cannot be dropped from
    here, and refusing every later run over it wedged the timer for ever (2026-12-10). It is foreign: say so once on
    stderr with its name, forget it in the state, and carry on. Returns the state with the drill cleared.
    """
    drill = previous.get("drillDatabase")
    if not drill:
        return previous
    if previous.get("sourceIdentity") == identity:
        clear_drill(base, role, database, drill, identity)
    else:
        print(json.dumps({"notice": "postgres_restore_drill_foreign", "drillDatabase": drill,
                          "recordedIdentity": previous.get("sourceIdentity"), "currentIdentity": identity}),
              file=sys.stderr)
    return {**previous, "drillDatabase": None, "cleanupFailed": False, "sourceIdentity": identity}


def long_command_seconds() -> int:
    """The bound on one dump, restore or cipher pass.

    It was a fixed 900 s, sized for the database of 2026-10. The restore drill of a 6 GB database on a busy
    four-core host took 13 minutes on a quiet night and failed the next under load (2026-12-10). The unit's own
    TimeoutStartSec bounds the whole run, so this bound only has to stop one hung command.
    """
    raw = os.environ.get("EVIMED_POSTGRES_COMMAND_TIMEOUT_SECONDS", "").strip()
    if not raw:
        return 2700
    if not re.fullmatch(r"[1-9][0-9]{1,4}", raw) or not 60 <= int(raw) <= 21600:
        raise BackupError("postgres_backup_configuration_invalid")
    return int(raw)


def command(args: list[str], *, source=None, target=None, timeout=None, capture=False) -> str:
    timeout = long_command_seconds() if timeout is None else timeout
    try:
        completed = subprocess.run(args, stdin=source if source is not None else subprocess.DEVNULL,
                                   stdout=target if target is not None else (subprocess.PIPE if capture else subprocess.DEVNULL),
                                   stderr=subprocess.DEVNULL, timeout=timeout, check=False)
    except (OSError, subprocess.TimeoutExpired):
        raise BackupError("postgres_command_unavailable") from None
    if completed.returncode:
        raise BackupError("postgres_command_failed")
    return completed.stdout.decode("utf-8") if capture else ""


class PsqlSession:
    """Keep the exporting transaction alive while pg_dump imports its snapshot."""

    def __init__(self, base: list[str], role: str, database: str):
        self.process = subprocess.Popen(base + ["psql", "-X", "-qAt", "-v", "ON_ERROR_STOP=1", "-U", role, "-d", database],
                                        stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, bufsize=0)
        self.buffer = b""

    def query(self, sql: str) -> list[str]:
        marker = "evimed_" + uuid.uuid4().hex
        self.process.stdin.write((sql + "\n\\echo " + marker + "\n").encode())
        self.process.stdin.flush()
        rows = []
        deadline = time.monotonic() + 900
        with selectors.DefaultSelector() as selector:
            selector.register(self.process.stdout, selectors.EVENT_READ)
            while True:
                if b"\n" not in self.buffer:
                    if not selector.select(max(0, deadline - time.monotonic())):
                        raise BackupError("postgres_snapshot_query_timeout")
                    chunk = os.read(self.process.stdout.fileno(), 65536)
                    if not chunk:
                        raise BackupError("postgres_snapshot_query_failed")
                    self.buffer += chunk
                    if len(self.buffer) > 1024 * 1024:
                        raise BackupError("postgres_inventory_too_large")
                    continue
                line, self.buffer = self.buffer.split(b"\n", 1)
                text = line.decode("utf-8")
                if text == marker:
                    return rows
                rows.append(text)

    def close(self) -> None:
        self.process.stdin.close()
        try:
            self.process.wait(timeout=5)
        except subprocess.TimeoutExpired:
            self.process.kill()
            self.process.wait(timeout=5)
        self.process.stdout.close()


def retain(backups: Path, days: int, maximum: int) -> None:
    archives = []
    for candidate in backups.iterdir():
        if not ARCHIVES.fullmatch(candidate.name):
            continue
        if candidate.is_symlink() or not candidate.is_file():
            raise BackupError("postgres_retention_unsafe_entry")
        archives.append(candidate)
    archives.sort(key=lambda item: (item.stat().st_mtime_ns, item.name), reverse=True)
    cutoff = time.time() - days * 86400
    for index, archive in enumerate(archives):
        if index < maximum and archive.stat().st_mtime >= cutoff:
            continue
        checksum = archive.with_name(archive.name + ".sha256")
        if checksum.is_symlink() or (checksum.exists() and not checksum.is_file()):
            raise BackupError("postgres_retention_unsafe_entry")
        archive.unlink()
        checksum.unlink(missing_ok=True)


def parse_cli(arguments: list[str]) -> tuple[str, dict]:
    if not arguments:
        return "timer", {}
    if (len(arguments) == 5 and arguments[0] == "fence-capture" and arguments[1] == "--container"
            and arguments[3] == "--operation" and CONTAINER_ID.fullmatch(arguments[2])
            and CAPTURE_OPERATION.fullmatch(arguments[4])):
        return "fence-capture", {"container": arguments[2], "operation": arguments[4]}
    if len(arguments) == 3 and arguments[:2] == ["capture-member", "--output-dir"]:
        output = Path(arguments[2])
        if not output.is_absolute():
            raise BackupError("postgres_recovery_cli_invalid")
        return "capture-member", {"output_dir": output}
    if (len(arguments) == 7 and arguments[0] == "restore-clone"
            and arguments[1] == "--archive" and arguments[3] == "--target-database"
            and arguments[5] == "--receipt"):
        archive = Path(arguments[2])
        receipt = Path(arguments[6])
        if not archive.is_absolute() or not receipt.is_absolute():
            raise BackupError("postgres_recovery_cli_invalid")
        source = os.environ.get("EVIMED_POSTGRES_DATABASE", "evimed")
        validate_restore_database(source, arguments[4])
        return "restore-clone", {"archive": archive, "target_database": arguments[4], "receipt": receipt}
    raise BackupError("postgres_recovery_cli_invalid")


def descriptor_identity(metadata) -> tuple:
    return (metadata.st_dev, metadata.st_ino, metadata.st_mode, metadata.st_uid, metadata.st_gid,
            metadata.st_size, metadata.st_mtime_ns, metadata.st_ctime_ns)


def open_directory_chain(base: int, parts: list[str]) -> int:
    current = os.dup(base)
    try:
        for part in parts:
            child = os.open(part, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW, dir_fd=current)
            os.close(current)
            current = child
        return current
    except Exception:
        os.close(current)
        raise


class PinnedDirectory:
    def __init__(self, descriptor: int, display_path: Path, parent=None, name=None):
        self.descriptor = descriptor
        self.display_path = display_path
        self.parent = parent
        self.name = name

    def close(self) -> None:
        if self.descriptor >= 0:
            os.close(self.descriptor)
            self.descriptor = -1

    def open_file(self, name: str, flags: int, mode: int = 0o600) -> int:
        if not re.fullmatch(r"[A-Za-z0-9_.-]{1,160}", name) or name in {".", ".."}:
            raise BackupError("postgres_recovery_path_invalid")
        descriptor = os.open(name, flags | os.O_NOFOLLOW, mode, dir_fd=self.descriptor)
        if not stat.S_ISREG(os.fstat(descriptor).st_mode):
            os.close(descriptor)
            raise BackupError("postgres_recovery_path_invalid")
        return descriptor

    def workspace(self, prefix: str):
        name = prefix + uuid.uuid4().hex
        os.mkdir(name, 0o700, dir_fd=self.descriptor)
        child = os.open(name, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW, dir_fd=self.descriptor)
        return PinnedDirectory(child, self.display_path / name, self, name)

    def cleanup(self) -> None:
        if self.parent is None:
            self.close()
            return
        for name in os.listdir(self.descriptor):
            os.unlink(name, dir_fd=self.descriptor)
        self.close()
        os.rmdir(self.name, dir_fd=self.parent.descriptor)


class RecoveryRoot(PinnedDirectory):
    def __init__(self):
        value = os.environ.get("EVIMED_RECOVERY_SET_STAGING_ROOT", "")
        if not value or not os.path.isabs(value) or os.path.normpath(value) != value:
            raise BackupError("postgres_recovery_path_invalid")
        base = os.open(os.sep, os.O_RDONLY | os.O_DIRECTORY)
        try:
            descriptor = open_directory_chain(base, value.split(os.sep)[1:])
        except Exception:
            raise BackupError("postgres_recovery_path_invalid") from None
        finally:
            os.close(base)
        super().__init__(descriptor, Path(value))
        self.root_value = value

    def parts(self, path: Path) -> list[str]:
        value = str(path)
        if not path.is_absolute() or os.path.normpath(value) != value:
            raise BackupError("postgres_recovery_path_invalid")
        try:
            if os.path.commonpath([self.root_value, value]) != self.root_value:
                raise BackupError("postgres_recovery_path_invalid")
        except ValueError:
            raise BackupError("postgres_recovery_path_invalid") from None
        relative = os.path.relpath(value, self.root_value)
        return [] if relative == "." else relative.split(os.sep)

    def directory(self, path: Path, *, empty=False) -> PinnedDirectory:
        try:
            descriptor = open_directory_chain(self.descriptor, self.parts(path))
        except Exception:
            raise BackupError("postgres_recovery_path_invalid") from None
        directory = PinnedDirectory(descriptor, path)
        if empty and os.listdir(descriptor):
            directory.close()
            raise BackupError("postgres_recovery_output_not_empty")
        return directory

    def parent_for(self, path: Path, *, new=False) -> tuple[PinnedDirectory, str]:
        parts = self.parts(path)
        if not parts or not re.fullmatch(r"[A-Za-z0-9_.-]{1,160}", parts[-1]):
            raise BackupError("postgres_recovery_path_invalid")
        try:
            descriptor = open_directory_chain(self.descriptor, parts[:-1])
        except Exception:
            raise BackupError("postgres_recovery_path_invalid") from None
        parent = PinnedDirectory(descriptor, path.parent)
        if new:
            try:
                os.stat(parts[-1], dir_fd=descriptor, follow_symlinks=False)
            except FileNotFoundError:
                pass
            else:
                parent.close()
                raise BackupError("postgres_recovery_receipt_exists")
        return parent, parts[-1]

    def lock(self) -> int:
        descriptor = os.open(".postgres-restore.lock", os.O_RDWR | os.O_CREAT | os.O_NOFOLLOW,
                             0o600, dir_fd=self.descriptor)
        try:
            fcntl.flock(descriptor, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            os.close(descriptor)
            raise BackupError("postgres_restore_already_running") from None
        return descriptor


def recovery_config() -> tuple[list[str], str, str, Path, list[str]]:
    container = os.environ.get("EVIMED_POSTGRES_CONTAINER", "web-evimed-postgres-1")
    database = os.environ.get("EVIMED_POSTGRES_DATABASE", "evimed")
    role = os.environ.get("EVIMED_POSTGRES_USER", "evimed")
    if (not re.fullmatch(r"[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}", container)
            or any(not re.fullmatch(r"[A-Za-z_][A-Za-z0-9_.-]{0,127}", value) for value in (database, role))):
        raise BackupError("postgres_backup_config_invalid")
    passphrase = Path(os.environ.get(
        "EVIMED_POSTGRES_PASSPHRASE_FILE", str(DEFAULT_ROOT / "secrets/backup-passphrase.txt")
    )).absolute()
    validate_passphrase(passphrase)
    base = ["docker", "exec", "-i", container]
    operation = os.environ.get("EVIMED_POSTGRES_CAPTURE_OPERATION_ID", "")
    if operation:
        if not CAPTURE_OPERATION.fullmatch(operation) or not CONTAINER_ID.fullmatch(container):
            raise BackupError("postgres_backup_config_invalid")
        command(["docker", "exec", "--user", "0:0", container, "sh", "-c", CAPTURE_INIT,
                 "evimed-managed-capture-init", operation], timeout=30)
        base = ["docker", "exec", "-i", "--user", "0:0", "--env", "PGAPPNAME=evimed_vcr_capture_" + operation,
                "--env", "EVIMED_CAPTURE_SUPERVISOR=" + operation,
                container, "sh", "-c", CAPTURE_ADMIT, "evimed-managed-capture", operation, CAPTURE_SUPERVISOR]
    for tool in ("pg_dump", "pg_restore"):
        if not re.search(r"\(PostgreSQL\) 16\.", command(base + [tool, "--version"], timeout=30, capture=True)):
            raise BackupError("postgres_backup_client_version")
    crypto = ["openssl", "enc", "-aes-256-cbc", "-pbkdf2", "-iter", "250000", "-md", "sha256",
              "-pass", "file:" + str(passphrase)]
    return base, database, role, passphrase, crypto


def fence_capture(container: str, operation: str) -> dict:
    if not CONTAINER_ID.fullmatch(container) or not CAPTURE_OPERATION.fullmatch(operation):
        raise BackupError("postgres_capture_fence_invalid")
    role = os.environ.get("EVIMED_POSTGRES_USER", "evimed")
    database = os.environ.get("EVIMED_POSTGRES_DATABASE", "evimed")
    if any(not re.fullmatch(r"[A-Za-z_][A-Za-z0-9_.-]{0,127}", value) for value in (role, database)):
        raise BackupError("postgres_capture_fence_invalid")
    running = command(["docker", "inspect", "--type", "container", "--format", "{{.State.Running}}", container], capture=True, timeout=10).strip()
    if running not in {"true", "false"}:
        raise BackupError("postgres_capture_stop_unconfirmed")
    if running == "false":
        # The process is stopped now, but no durable admission tombstone can
        # be written until the container is available. Do not claim a fence.
        raise BackupError("postgres_capture_stop_unconfirmed")
    if running == "true":
        base = ["docker", "exec", "--user", "0:0", "--env", "PGAPPNAME=evimed_backup_fence", container]
        command(base + ["sh", "-c", CAPTURE_FENCE, "evimed-managed-capture-fence", operation], timeout=30)
        command(base + ["perl", "-e", CAPTURE_STOP, operation], timeout=30)
        app = "evimed_vcr_capture_" + operation
        sql = base + ["psql", "-X", "-qAt", "-v", "ON_ERROR_STOP=1", "-U", role, "-d", database, "-c"]
        selected = f"application_name='{app}' AND datname='{database}' AND usename='{role}' AND backend_type='client backend' AND pid<>pg_backend_pid()"
        command(sql + [f"SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE {selected};"], timeout=10)
        remaining = command(sql + [f"SELECT count(*) FROM pg_stat_activity WHERE {selected};"], capture=True, timeout=10)
        if remaining.strip() != "0":
            raise BackupError("postgres_capture_stop_unconfirmed")
        command(base + ["sh", "-c", CAPTURE_FENCE, "evimed-managed-capture-fence", operation], timeout=30)
        command(base + ["perl", "-e", CAPTURE_STOP, operation], timeout=30)
    return {"status": "stopped", "container": container, "operation": operation, "admissionFenced": True}


def receipt_candidate(directory: PinnedDirectory, value: dict) -> str:
    temporary = ".restore-receipt-" + uuid.uuid4().hex + ".tmp"
    descriptor = directory.open_file(temporary, os.O_WRONLY | os.O_CREAT | os.O_EXCL)
    try:
        with os.fdopen(descriptor, "w", encoding="utf-8") as output:
            json.dump(value, output, sort_keys=True, separators=(",", ":"))
            output.write("\n")
            output.flush()
            os.fsync(output.fileno())
        return temporary
    except Exception:
        try:
            os.unlink(temporary, dir_fd=directory.descriptor)
        except FileNotFoundError:
            pass
        raise


def atomic_new_receipt(directory: PinnedDirectory, name: str, value: dict) -> None:
    temporary = receipt_candidate(directory, value)
    try:
        try:
            os.link(temporary, name, src_dir_fd=directory.descriptor,
                    dst_dir_fd=directory.descriptor, follow_symlinks=False)
        except FileExistsError:
            raise BackupError("postgres_recovery_receipt_exists") from None
        os.fsync(directory.descriptor)
    finally:
        os.unlink(temporary, dir_fd=directory.descriptor)


def atomic_replace_receipt(directory: PinnedDirectory, name: str, value: dict, operation_id: str) -> None:
    if value.get("operationId") != operation_id:
        raise BackupError("postgres_recovery_receipt_owner_mismatch")
    current = directory.open_file(name, os.O_RDONLY)
    try:
        metadata = os.fstat(current)
        with os.fdopen(os.dup(current), "r", encoding="utf-8") as input_stream:
            persisted = json.load(input_stream)
        current_name = os.stat(name, dir_fd=directory.descriptor, follow_symlinks=False)
        if (persisted.get("operationId") != operation_id
                or (metadata.st_dev, metadata.st_ino) != (current_name.st_dev, current_name.st_ino)):
            raise BackupError("postgres_recovery_receipt_owner_mismatch")
        temporary = receipt_candidate(directory, value)
        try:
            if descriptor_identity(os.fstat(current)) != descriptor_identity(metadata):
                raise BackupError("postgres_recovery_receipt_owner_mismatch")
            os.rename(temporary, name, src_dir_fd=directory.descriptor, dst_dir_fd=directory.descriptor)
            os.fsync(directory.descriptor)
        finally:
            try:
                os.unlink(temporary, dir_fd=directory.descriptor)
            except FileNotFoundError:
                pass
    finally:
        os.close(current)


def cleanup_required_receipt(bundle, source: dict, target: str, target_oid, marker_state: str,
                             marker_digest, operation_code: str, operation_id: str) -> dict:
    return {
        "schemaVersion": 1,
        "status": "cleanup_required",
        "operationId": operation_id,
        "archive": bundle.archive_name,
        "archiveSha256": bundle.receipt["archiveSha256"],
        "sourceIdentity": source,
        "targetDatabase": target,
        "targetDatabaseOid": target_oid,
        "markerState": marker_state,
        "ownershipMarkerSha256": marker_digest,
        "operationErrorCode": operation_code,
        "recordedAt": now(),
    }


def validate_cleanup_authority(receipt: dict, marker: str) -> tuple[str, str]:
    target = receipt.get("targetDatabase")
    target_oid = receipt.get("targetDatabaseOid")
    operation_id = receipt.get("operationId")
    expected = receipt.get("ownershipMarkerSha256")
    actual = hashlib.sha256(marker.encode()).hexdigest()
    if (receipt.get("status") != "cleanup_required" or receipt.get("markerState") != "established"
            or not isinstance(target, str) or not RESTORE_NAME.fullmatch(target)
            or not isinstance(target_oid, str) or not re.fullmatch(r"[0-9]{1,20}", target_oid)
            or not isinstance(operation_id, str) or not re.fullmatch(r"[a-f0-9]{32}", operation_id)
            or not isinstance(expected, str) or not hmac.compare_digest(expected, actual)):
        raise BackupError("postgres_restore_cleanup_authority_invalid")
    return target, target_oid


def publish_recovery_files(source: PinnedDirectory, files: list[tuple[str, str]], destination: PinnedDirectory) -> None:
    published = []
    try:
        for source_name, destination_name in files:
            descriptor = source.open_file(source_name, os.O_RDONLY)
            try:
                source_metadata = os.fstat(descriptor)
                os.fsync(descriptor)
                os.link(source_name, destination_name, src_dir_fd=source.descriptor,
                        dst_dir_fd=destination.descriptor, follow_symlinks=False)
                published.append(destination_name)
                destination_descriptor = destination.open_file(destination_name, os.O_RDONLY)
                try:
                    destination_metadata = os.fstat(destination_descriptor)
                    current_source = os.fstat(descriptor)
                    stable_source = (source_metadata.st_dev, source_metadata.st_ino, source_metadata.st_mode,
                                     source_metadata.st_uid, source_metadata.st_gid, source_metadata.st_size,
                                     source_metadata.st_mtime_ns)
                    stable_current = (current_source.st_dev, current_source.st_ino, current_source.st_mode,
                                      current_source.st_uid, current_source.st_gid, current_source.st_size,
                                      current_source.st_mtime_ns)
                    if ((destination_metadata.st_dev, destination_metadata.st_ino)
                            != (source_metadata.st_dev, source_metadata.st_ino)
                            or stable_current != stable_source):
                        raise BackupError("postgres_recovery_publish_identity_changed")
                    os.fsync(destination_descriptor)
                finally:
                    os.close(destination_descriptor)
            finally:
                os.close(descriptor)
        os.fsync(destination.descriptor)
    except Exception:
        for destination_name in reversed(published):
            try:
                os.unlink(destination_name, dir_fd=destination.descriptor)
            except FileNotFoundError:
                pass
        raise


def digest_descriptor(descriptor: int) -> str:
    before = os.fstat(descriptor)
    os.lseek(descriptor, 0, os.SEEK_SET)
    result = hashlib.sha256()
    for chunk in iter(lambda: os.read(descriptor, 1024 * 1024), b""):
        result.update(chunk)
    after = os.fstat(descriptor)
    if descriptor_identity(before) != descriptor_identity(after):
        raise BackupError("postgres_archive_changed")
    return result.hexdigest()


def copy_descriptor(source: int, target: int, expected_digest: str) -> None:
    before = os.fstat(source)
    os.lseek(source, 0, os.SEEK_SET)
    result = hashlib.sha256()
    for chunk in iter(lambda: os.read(source, 1024 * 1024), b""):
        view = memoryview(chunk)
        while view:
            view = view[os.write(target, view):]
        result.update(chunk)
    after = os.fstat(source)
    os.fsync(target)
    if descriptor_identity(before) != descriptor_identity(after) or result.hexdigest() != expected_digest:
        raise BackupError("postgres_archive_changed")


def file_references(session: "PsqlSession") -> list[dict]:
    """The data-plane files the exporting snapshot's VCR rows name (see above)."""
    if session.query(VCR_REFERENCES_PRESENT_SQL) != ["t"]:
        return []
    rows = session.query(VCR_REFERENCES_SQL)
    if len(rows) > VCR_REFERENCES_LIMIT:
        raise BackupError("postgres_references_too_many")
    references = []
    for row in rows:
        try:
            value = json.loads(row)
            location, sha256 = value["location"], value["sha256"]
            if (not isinstance(location, str) or not location or location.startswith("/") or "\\" in location
                    or "\0" in location or ".." in location.split("/")
                    or not (sha256 is None or (isinstance(sha256, str) and re.fullmatch(r"[a-f0-9]{64}", sha256)))):
                raise ValueError()
        except (ValueError, KeyError, TypeError):
            raise BackupError("postgres_references_invalid") from None
        references.append({"location": location, "sha256": sha256})
    return references


def capture_member(output_dir: Path) -> dict:
    root = RecoveryRoot()
    output = None
    temporary = None
    try:
        output = root.directory(output_dir, empty=True)
        base, database, role, _passphrase, crypto = recovery_config()
        archive_name = "postgres.dump.enc"
        checksum_name = archive_name + ".sha256"
        receipt_name = archive_name + ".capture.json"
        started = now()
        temporary = output.workspace(".postgres-capture-")
        session = PsqlSession(base, role, database)
        try:
            session.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;")
            identity = source_identity(session.query(SOURCE_IDENTITY_SQL)[0], database)
            snapshot = session.query("SELECT pg_export_snapshot();")[0]
            if not re.fullmatch(r"[0-9A-Fa-f]+-[0-9A-Fa-f]+-\d+", snapshot):
                raise BackupError("postgres_snapshot_invalid")
            expected = table_rows(session.query(COUNTS_SQL))
            if not expected:
                raise BackupError("postgres_source_application_empty")
            expected, excluded = exclude_derived_data(expected)
            references = file_references(session)
            descriptor = temporary.open_file("snapshot.dump", os.O_WRONLY | os.O_CREAT | os.O_EXCL)
            with os.fdopen(descriptor, "wb") as dump:
                command(base + ["nice", "-n", "19", "pg_dump", "--format=custom", "--compress=9", "--no-owner", "--no-acl",
                                "--lock-wait-timeout=30000", *exclusion_arguments(excluded), "--snapshot=" + snapshot,
                                "-U", role, "-d", database], target=dump)
        finally:
            session.close()
        descriptor = temporary.open_file("snapshot.dump", os.O_RDONLY)
        with os.fdopen(descriptor, "rb") as source:
            command(base + ["pg_restore", "--list"], source=source)
        plain = temporary.open_file("snapshot.dump", os.O_RDONLY)
        candidate = temporary.open_file(archive_name, os.O_WRONLY | os.O_CREAT | os.O_EXCL)
        with os.fdopen(plain, "rb") as source, os.fdopen(candidate, "wb") as target:
            command(crypto + ["-salt"], source=source, target=target)
        candidate = temporary.open_file(archive_name, os.O_RDONLY)
        try:
            encrypted_digest = digest_descriptor(candidate)
        finally:
            os.close(candidate)
        candidate = temporary.open_file(archive_name, os.O_RDONLY)
        decrypted = temporary.open_file("verified.dump", os.O_WRONLY | os.O_CREAT | os.O_EXCL)
        with os.fdopen(candidate, "rb") as source, os.fdopen(decrypted, "wb") as target:
            command(crypto + ["-d"], source=source, target=target)
        plain = temporary.open_file("snapshot.dump", os.O_RDONLY)
        decrypted = temporary.open_file("verified.dump", os.O_RDONLY)
        try:
            plain_digest = digest_descriptor(plain)
            decrypted_digest = digest_descriptor(decrypted)
        finally:
            os.close(plain)
            os.close(decrypted)
        if not encrypted_digest or plain_digest != decrypted_digest:
            raise BackupError("postgres_backup_digest_mismatch")
        checksum = temporary.open_file(checksum_name, os.O_WRONLY | os.O_CREAT | os.O_EXCL)
        with os.fdopen(checksum, "w", encoding="utf-8") as output_stream:
            output_stream.write(f"{encrypted_digest}  {archive_name}\n")
        capture_receipt = {
            "schemaVersion": 1,
            "status": "captured",
            "database": database,
            "sourceIdentity": identity,
            "captureStartedAt": started,
            "captureFinishedAt": now(),
            "atomicAcrossComponents": False,
            "snapshotId": snapshot,
            "encryption": "aes-256-cbc-pbkdf2-sha256-250000",
            "archive": archive_name,
            "archiveSha256": encrypted_digest,
            "tables": expected,
            "tablesSha256": table_digest(expected),
            "excludedTableData": excluded,
            "fileReferences": references,
            "runnerSha256": digest(Path(__file__)),
        }
        receipt = temporary.open_file(receipt_name, os.O_WRONLY | os.O_CREAT | os.O_EXCL)
        with os.fdopen(receipt, "w", encoding="utf-8") as output_stream:
            output_stream.write(json.dumps(capture_receipt, sort_keys=True, separators=(",", ":")) + "\n")
        publish_recovery_files(temporary, [(archive_name, archive_name), (checksum_name, checksum_name),
                                           (receipt_name, receipt_name)], output)
        return {"status": "captured", "archive": str(output_dir / archive_name),
                "receipt": str(output_dir / receipt_name)}
    finally:
        if temporary is not None:
            temporary.cleanup()
        if output is not None:
            output.close()
        root.close()


class CaptureBundle:
    def __init__(self, parent: PinnedDirectory, archive_descriptor: int, archive_name: str,
                 receipt: dict, expected: list[dict], excluded: list[dict]):
        self.parent = parent
        self.archive_descriptor = archive_descriptor
        self.archive_name = archive_name
        self.receipt = receipt
        self.expected = expected
        self.excluded = excluded

    def close(self) -> None:
        os.close(self.archive_descriptor)
        self.parent.close()


def load_capture_receipt(root: RecoveryRoot, archive: Path, database: str) -> CaptureBundle:
    parent, archive_name = root.parent_for(archive)
    descriptors = []
    try:
        archive_descriptor = parent.open_file(archive_name, os.O_RDONLY)
        descriptors.append(archive_descriptor)
        receipt_descriptor = parent.open_file(archive_name + ".capture.json", os.O_RDONLY)
        descriptors.append(receipt_descriptor)
        checksum_descriptor = parent.open_file(archive_name + ".sha256", os.O_RDONLY)
        descriptors.append(checksum_descriptor)
        with os.fdopen(receipt_descriptor, "r", encoding="utf-8") as input_stream:
            receipt = json.load(input_stream)
        descriptors.remove(receipt_descriptor)
        expected = table_rows([json.dumps(row) for row in receipt["tables"]])
        excluded = validate_exclusions(receipt.get("excludedTableData"), expected)
        archive_digest = digest_descriptor(archive_descriptor)
        with os.fdopen(checksum_descriptor, "r", encoding="utf-8") as input_stream:
            checksum_text = input_stream.read(4096)
        descriptors.remove(checksum_descriptor)
        expected_checksum = f"{archive_digest}  {archive_name}\n"
        if (not expected or receipt.get("schemaVersion") != 1 or receipt.get("status") != "captured"
                or receipt.get("database") != database
                or receipt.get("encryption") != "aes-256-cbc-pbkdf2-sha256-250000"
                or not re.fullmatch(r"[0-9A-Fa-f]+-[0-9A-Fa-f]+-\d+", receipt.get("snapshotId", ""))
                or receipt.get("archive") != archive_name
                or receipt.get("archiveSha256") != archive_digest
                or receipt.get("tablesSha256") != table_digest(expected)
                or checksum_text != expected_checksum):
            raise ValueError()
    except (OSError, ValueError, TypeError, KeyError, json.JSONDecodeError):
        for descriptor in descriptors:
            try:
                os.close(descriptor)
            except OSError:
                pass
        parent.close()
        raise BackupError("postgres_capture_receipt_invalid") from None
    return CaptureBundle(parent, archive_descriptor, archive_name, receipt, expected, excluded)


def write_clone_marker(sql: list[str], target: str, marker: str) -> None:
    # Validated restore names contain uppercase T/Z. Preserve the spelling
    # used by createdb rather than letting SQL fold the identifier to lowercase.
    command(sql + [f"COMMENT ON DATABASE \"{target}\" IS '{marker}';"], timeout=60)


def clone_marker(sql: list[str], target: str) -> str:
    query = f"SELECT coalesce(shobj_description(oid,'pg_database'),'') FROM pg_database WHERE datname='{target}';"
    return command(sql + [query], capture=True, timeout=60).strip()


def clone_oid(sql: list[str], target: str) -> str:
    value = command(sql + [f"SELECT oid::text FROM pg_database WHERE datname='{target}';"],
                    capture=True, timeout=60).strip()
    if not re.fullmatch(r"[0-9]{1,20}", value):
        raise BackupError("postgres_restore_target_identity_invalid")
    return value


def restore_clone(archive_path: Path, target_database: str, receipt_path: Path) -> dict:
    root = RecoveryRoot()
    receipt_parent = None
    bundle = None
    temporary = None
    lock = None
    try:
        base, database, role, _passphrase, crypto = recovery_config()
        validate_restore_database(database, target_database)
        lock = root.lock()
        receipt_parent, receipt_name = root.parent_for(receipt_path, new=True)
        bundle = load_capture_receipt(root, archive_path, database)
        capture_receipt, expected = bundle.receipt, bundle.expected
        temporary = receipt_parent.workspace(".postgres-restore-")
        encrypted = temporary.open_file("snapshot.dump.enc", os.O_WRONLY | os.O_CREAT | os.O_EXCL)
        copy_descriptor(bundle.archive_descriptor, encrypted, capture_receipt["archiveSha256"])
        os.close(encrypted)
        encrypted = temporary.open_file("snapshot.dump.enc", os.O_RDONLY)
        plain = temporary.open_file("restore.dump", os.O_WRONLY | os.O_CREAT | os.O_EXCL)
        with os.fdopen(encrypted, "rb") as source, os.fdopen(plain, "wb") as target:
            command(crypto + ["-d"], source=source, target=target)
        plain = temporary.open_file("restore.dump", os.O_RDONLY)
        with os.fdopen(plain, "rb") as source:
            command(base + ["pg_restore", "--list"], source=source)
        identity = source_identity(capture_receipt.get("sourceIdentity")
                                   and json.dumps(capture_receipt["sourceIdentity"]), database)
        sql = base + ["psql", "-X", "-qAt", "-v", "ON_ERROR_STOP=1", "-U", role, "-d", database, "-c"]
        current = source_identity(command(sql + [SOURCE_IDENTITY_SQL], capture=True, timeout=60), database)
        if current != identity:
            raise BackupError("postgres_restore_source_identity_mismatch")
        exists = command(sql + [f"SELECT count(*) FROM pg_database WHERE datname='{target_database}';"],
                         capture=True, timeout=60)
        if exists.strip() != "0":
            raise BackupError("postgres_restore_target_exists")
        marker = "evimed-recovery-owner:" + uuid.uuid4().hex
        marker_digest = None
        operation_id = uuid.uuid4().hex
        creation_confirmed = False
        created_oid = None
        marker_state = "creation-pending"
        atomic_new_receipt(receipt_parent, receipt_name, cleanup_required_receipt(
            bundle, identity, target_database, None, marker_state, marker_digest,
            "postgres_restore_in_progress", operation_id
        ))
        try:
            command(base + ["createdb", "--template=template0", "-U", role, target_database], timeout=60)
            creation_confirmed = True
            created_oid = clone_oid(sql, target_database)
            marker_state = "not-established"
            atomic_replace_receipt(receipt_parent, receipt_name, cleanup_required_receipt(
                bundle, identity, target_database, created_oid, marker_state, marker_digest,
                "postgres_restore_in_progress", operation_id
            ), operation_id)
            write_clone_marker(sql, target_database, marker)
            marker_state = "mismatch"
            if clone_marker(sql, target_database) != marker:
                raise BackupError("postgres_restore_ownership_unverified")
            marker_state = "established"
            marker_digest = hashlib.sha256(marker.encode()).hexdigest()
            atomic_replace_receipt(receipt_parent, receipt_name, cleanup_required_receipt(
                bundle, identity, target_database, created_oid, marker_state, marker_digest,
                "postgres_restore_in_progress", operation_id
            ), operation_id)
            plain = temporary.open_file("restore.dump", os.O_RDONLY)
            with os.fdopen(plain, "rb") as source:
                command(base + ["pg_restore", "--exit-on-error", "--single-transaction", "--no-owner", "--no-acl", "--no-comments",
                                "-U", role, "-d", target_database], source=source)
            verifier = PsqlSession(base, role, target_database)
            try:
                restored = table_rows(verifier.query(COUNTS_SQL))
            finally:
                verifier.close()
            if restored != expected:
                raise BackupError("restore_application_mismatch")
            if clone_marker(sql, target_database) != marker:
                marker_state = "mismatch"
                raise BackupError("postgres_restore_ownership_unverified")
            result = {
                "schemaVersion": 1,
                "status": "verified",
                "operationId": operation_id,
                "archive": bundle.archive_name,
                "archiveSha256": capture_receipt["archiveSha256"],
                "sourceIdentity": identity,
                "targetDatabase": target_database,
                "targetDatabaseOid": created_oid,
                "ownershipMarkerSha256": marker_digest,
                "tables": restored,
                "expectedTablesSha256": table_digest(expected),
                "restoredTablesSha256": table_digest(restored),
                # The clone holds these tables empty; the application reads
                # them only after their rebuild command has run against it.
                "excludedTableData": bundle.excluded,
                "rebuildAfterRestore": rebuild_commands(bundle.excluded),
                "verifiedAt": now(),
            }
            atomic_replace_receipt(receipt_parent, receipt_name, result, operation_id)
            return result
        except Exception as error:
            operation_code = error.code if isinstance(error, BackupError) else "postgres_restore_operation_failed"
            if not creation_confirmed:
                marker_state = "creation-unconfirmed"
            atomic_replace_receipt(receipt_parent, receipt_name, cleanup_required_receipt(
                bundle, identity, target_database, created_oid, marker_state, marker_digest,
                operation_code, operation_id
            ), operation_id)
            raise BackupError("postgres_restore_cleanup_required", {
                "cleanupRequired": {
                    "targetDatabase": target_database,
                    "targetDatabaseOid": created_oid,
                },
                "operationErrorCode": operation_code,
            }) from None
    finally:
        if temporary is not None:
            temporary.cleanup()
        if lock is not None:
            os.close(lock)
        if bundle is not None:
            bundle.close()
        if receipt_parent is not None:
            receipt_parent.close()
        root.close()


def backup(backups: Path, state_file: Path, previous: dict) -> dict:
    container = os.environ.get("EVIMED_POSTGRES_CONTAINER", "web-evimed-postgres-1")
    database = os.environ.get("EVIMED_POSTGRES_DATABASE", "evimed")
    role = os.environ.get("EVIMED_POSTGRES_USER", "evimed")
    if any(not re.fullmatch(r"[A-Za-z_][A-Za-z0-9_.-]{0,127}", value) for value in (container, database, role)):
        raise BackupError("postgres_backup_config_invalid")
    passphrase = Path(os.environ.get("EVIMED_POSTGRES_PASSPHRASE_FILE", str(DEFAULT_ROOT / "secrets/backup-passphrase.txt"))).absolute()
    validate_passphrase(passphrase)
    days = positive_integer("EVIMED_POSTGRES_BACKUP_RETENTION_DAYS", 30, 3650)
    # Keep the existing daily 30-day history; the count cap only bounds an
    # exceptional burst and must not silently shorten that retention policy.
    maximum = positive_integer("EVIMED_POSTGRES_BACKUP_MAX_ARCHIVES", 1000, 1000)
    base = ["docker", "exec", "-i", container]
    for tool in ("pg_dump", "pg_restore"):
        if not re.search(r"\(PostgreSQL\) 16\.", command(base + [tool, "--version"], timeout=30, capture=True)):
            raise BackupError("postgres_backup_client_version")
    timestamp = datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%SZ")
    archive = backups / f"evimed-postgres-{timestamp}-{uuid.uuid4().hex[:8]}.dump.enc"
    checksum = archive.with_name(archive.name + ".sha256")
    candidate = archive.with_name("." + archive.name + ".tmp")
    checksum_candidate = checksum.with_name("." + checksum.name + ".tmp")
    drill = "evimed_restore_" + timestamp + "_" + uuid.uuid4().hex[:12]
    validate_restore_database(database, drill)
    started = now()
    created = False
    identity = None
    stage = "snapshot"
    result = {}
    operation_error = None
    cleanup_failed = False
    try:
        with tempfile.TemporaryDirectory(prefix="evimed-postgres-backup-") as temporary:
            plain = Path(temporary) / "snapshot.dump"
            decrypted = Path(temporary) / "restore.dump"
            session = PsqlSession(base, role, database)
            try:
                session.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;")
                identity = source_identity(session.query(SOURCE_IDENTITY_SQL)[0], database)
                if previous.get("drillDatabase"):
                    stage = "previous-cleanup"
                    previous = settle_previous_drill(base, role, database, previous, identity)
                snapshot = session.query("SELECT pg_export_snapshot();")[0]
                if not re.fullmatch(r"[0-9A-Fa-f]+-[0-9A-Fa-f]+-\d+", snapshot):
                    raise BackupError("postgres_snapshot_invalid")
                expected = table_rows(session.query(COUNTS_SQL))
                if not expected:
                    raise BackupError("postgres_source_application_empty")
                expected, excluded = exclude_derived_data(expected)
                stage = "dump"
                with plain.open("xb") as output:
                    command(base + ["nice", "-n", "19", "pg_dump", "--format=custom", "--compress=9", "--no-owner", "--no-acl",
                                    "--lock-wait-timeout=30000", *exclusion_arguments(excluded), "--snapshot=" + snapshot,
                                    "-U", role, "-d", database], target=output)
            finally:
                session.close()
            snapshot_finished = now()
            with plain.open("rb") as source:
                command(base + ["pg_restore", "--list"], source=source)
            stage = "encrypt"
            crypto = ["openssl", "enc", "-aes-256-cbc", "-pbkdf2", "-iter", "250000", "-md", "sha256", "-pass", "file:" + str(passphrase)]
            command(crypto + ["-salt", "-in", str(plain), "-out", str(candidate)])
            encrypted_digest = digest(candidate)
            checksum_candidate.write_text(f"{encrypted_digest}  {archive.name}\n", encoding="utf-8")
            command(crypto + ["-d", "-in", str(candidate), "-out", str(decrypted)])
            if digest(candidate) != encrypted_digest or digest(plain) != digest(decrypted):
                raise BackupError("postgres_backup_digest_mismatch")
            stage = "restore"
            # Persist ownership before issuing CREATE: the command can succeed
            # while its acknowledgement is lost, or this process can be killed.
            atomic_json(state_file, {"schemaVersion": 1, "status": "running", "stage": stage,
                                    "database": database, "sourceIdentity": identity, "drillDatabase": drill,
                                    "lastAttemptAt": started, "lastSuccessAt": previous.get("lastSuccessAt"),
                                    "lastDrillAt": previous.get("lastDrillAt"), "archive": previous.get("archive"),
                                    "restoreVerified": False, "cleanupVerified": False})
            created = True
            command(base + ["createdb", "--template=template0", "-U", role, drill])
            with decrypted.open("rb") as source:
                command(base + ["pg_restore", "--exit-on-error", "--single-transaction", "--no-owner", "--no-acl", "-U", role, "-d", drill], source=source)
            verifier = PsqlSession(base, role, drill)
            try:
                restored = table_rows(verifier.query(COUNTS_SQL))
            finally:
                verifier.close()
            if expected != restored:
                raise BackupError("restore_application_mismatch")
            result = {"schemaVersion": 1, "status": "healthy", "database": database,
                      "sourceIdentity": identity,
                      "lastAttemptAt": started, "lastSuccessAt": now(), "lastDrillAt": now(),
                      "snapshotStartedAt": started, "snapshotFinishedAt": snapshot_finished,
                      "atomicAcrossComponents": False, "snapshotId": snapshot,
                      "encryption": "aes-256-cbc-pbkdf2-sha256-250000", "archive": archive.name,
                      "archiveSha256": encrypted_digest, "tables": expected,
                      "expectedTablesSha256": table_digest(expected), "restoredTablesSha256": table_digest(restored),
                      "excludedTableData": excluded,
                      "restoreVerified": True, "runnerSha256": digest(Path(__file__))}
    except Exception as error:
        operation_error = error if isinstance(error, BackupError) else BackupError("postgres_backup_operation_failed")
    finally:
        if created:
            try:
                clear_drill(base, role, database, drill, identity)
            except Exception:
                cleanup_failed = True
        if operation_error or cleanup_failed:
            candidate.unlink(missing_ok=True)
            checksum_candidate.unlink(missing_ok=True)
    if operation_error or cleanup_failed:
        code = "postgres_restore_cleanup_failed" if cleanup_failed else operation_error.code
        atomic_json(state_file, {"schemaVersion": 1, "status": "failed", "lastAttemptAt": started,
                                "lastSuccessAt": previous.get("lastSuccessAt"), "lastDrillAt": previous.get("lastDrillAt"),
                                "archive": previous.get("archive"), "restoreVerified": False, "errorCode": code,
                                "stage": stage, "cleanupFailed": cleanup_failed or bool(previous.get("drillDatabase")),
                                "database": database, "sourceIdentity": identity if created else previous.get("sourceIdentity", identity),
                                "drillDatabase": drill if cleanup_failed else previous.get("drillDatabase")})
        raise BackupError(code)
    published = False
    try:
        publish_archive(candidate, checksum_candidate, archive, checksum)
        published = True
        retain(backups, days, maximum)
        sync_directory(backups)
        result["cleanupVerified"] = True
        result["lastSuccessAt"] = now()
        atomic_json(state_file, result)
    except Exception as error:
        code = error.code if isinstance(error, BackupError) else "postgres_backup_publish_failed"
        # A verified, complete pair remains useful if retention/status fails.
        # An incomplete pair is rolled back by publish_archive.
        atomic_json(state_file, {"schemaVersion": 1, "status": "failed", "stage": "publish",
                                "lastAttemptAt": started, "lastSuccessAt": previous.get("lastSuccessAt"),
                                "lastDrillAt": previous.get("lastDrillAt"), "archive": previous.get("archive"),
                                "verifiedArchive": archive.name if published else None,
                                "restoreVerified": False, "cleanupVerified": True, "errorCode": code,
                                "database": database, "sourceIdentity": identity, "drillDatabase": None})
        raise BackupError(code) from None
    finally:
        candidate.unlink(missing_ok=True)
        checksum_candidate.unlink(missing_ok=True)
    return result


def main(arguments=None) -> int:
    os.umask(0o077)
    if arguments is not None:
        mode, values = parse_cli(arguments)
        if mode == "capture-member":
            print(json.dumps(capture_member(values["output_dir"]), sort_keys=True, separators=(",", ":")))
            return 0
        if mode == "fence-capture":
            print(json.dumps(fence_capture(values["container"], values["operation"]), sort_keys=True, separators=(",", ":")))
            return 0
        if mode == "restore-clone":
            result = restore_clone(values["archive"], values["target_database"], values["receipt"])
            summary = {"status": result["status"], "targetDatabase": result["targetDatabase"],
                       "receipt": str(values["receipt"])}
            # Said where the operator reads it, not only in the receipt: a
            # restored database whose derived tables are still empty serves,
            # and serves worse (the frontier search loses its vector leg).
            if result["rebuildAfterRestore"]:
                summary["rebuildAfterRestore"] = result["rebuildAfterRestore"]
            print(json.dumps(summary, sort_keys=True, separators=(",", ":")))
            return 0
    backups = Path(os.environ.get("EVIMED_POSTGRES_BACKUP_DIR", str(DEFAULT_ROOT / "backups/postgres"))).absolute()
    no_symlink_path(backups)
    backups.mkdir(mode=0o700, parents=True, exist_ok=True)
    state_file = backups / "status/state.json"
    lock = os.open(backups / ".backup.lock", os.O_RDWR | os.O_CREAT | os.O_NOFOLLOW, 0o600)
    try:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            raise BackupError("postgres_backup_already_running") from None
        previous = {}
        if state_file.exists():
            no_symlink_path(state_file)
            previous = json.loads(state_file.read_text(encoding="utf-8"))
        try:
            result = backup(backups, state_file, previous)
        except Exception as error:
            code = error.code if isinstance(error, BackupError) else "postgres_backup_operation_failed"
            current = json.loads(state_file.read_text()) if state_file.exists() else {}
            if current.get("status") != "failed":
                atomic_json(state_file, {"schemaVersion": 1, "status": "failed", "lastAttemptAt": now(),
                                        "lastSuccessAt": previous.get("lastSuccessAt"), "lastDrillAt": previous.get("lastDrillAt"),
                                        "restoreVerified": False, "errorCode": code,
                                        "sourceIdentity": current.get("sourceIdentity"),
                                        "drillDatabase": current.get("drillDatabase"),
                                        "cleanupFailed": bool(current.get("drillDatabase"))})
            raise BackupError(code) from None
        summary = {"status": result["status"], "archive": result["archive"], "restoreVerified": True}
        if result.get("excludedTableData"):
            summary["rebuildAfterRestore"] = rebuild_commands(result["excludedTableData"])
        print(json.dumps(summary))
        return 0
    finally:
        os.close(lock)


if __name__ == "__main__":
    def interrupted(_signal, _frame):
        raise BackupError("postgres_backup_interrupted")

    signal.signal(signal.SIGTERM, interrupted)
    signal.signal(signal.SIGINT, interrupted)
    try:
        raise SystemExit(main(sys.argv[1:]))
    except Exception as error:
        code = error.code if isinstance(error, BackupError) else "postgres_backup_operation_failed"
        payload = {"status": "failed", "errorCode": code}
        if isinstance(error, BackupError):
            payload.update(error.details)
        print(json.dumps(payload), file=sys.stderr)
        raise SystemExit(1)
