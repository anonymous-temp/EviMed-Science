#!/usr/bin/env python3
"""Verify restored bytes against the archive's bounded versioned inventory."""

import hashlib
import json
import os
import posixpath
import re
import stat
import sys
import tarfile
import uuid


# Shared with backup-archive.mjs; round-trip tests bind writer and reader.
MANIFEST_NAME = ".open-science-backup-manifest.json"
# The byte cap derives from the entry cap; backup-archive.mjs states the same numbers.
MANIFEST_BYTES_PER_ENTRY = 512
MAX_MANIFEST_ENTRIES = 262_144
MAX_MANIFEST_BYTES = MAX_MANIFEST_ENTRIES * MANIFEST_BYTES_PER_ENTRY
MAX_LINK_TARGET_BYTES = 4096
IDENTITY_FIELDS = ("st_dev", "st_ino", "st_mode", "st_uid", "st_gid", "st_size", "st_mtime_ns", "st_ctime_ns", "st_nlink")


class IntegrityError(Exception):
    """A malformed inventory or a restored tree that differs from it."""


def valid_member_name(name):
    return (isinstance(name, str) and bool(name) and "\x00" not in name and not name.startswith("/")
            and posixpath.normpath(name) == name and name != ".." and not name.startswith("../")
            and name.split("/")[0] != MANIFEST_NAME)


def is_workspace_link_path(name):
    """Strictly below a workspace: where the writer records what a run made
    (a link, a special file, an unreadable file, a hard link, a non-UTF-8
    name) instead of refusing the backup."""
    parts = name.split("/")
    return len(parts) > 5 and parts[0] == "users" and parts[2] == "projects" and parts[4] == "workspace"


def workspace_of(name):
    return "/".join(name.split("/")[:5])


OMITTED_KINDS = frozenset((
    "fifo", "socket", "character-device", "block-device", "unreadable", "hardlink", "hardlink-dropped",
    "non-utf8-name",
))
# What a live tree did under the backup, anywhere in the data directory. A
# `changed-during-backup` record names an archived FILE that was not the file the
# inventory saw, or kept changing as it was read: its bytes are in the archive and
# the manifest's digest is of those bytes. A `vanished` record names an entry that
# was gone when it was archived (and everything below it): not a member, not
# restored. Both are verified as records and counted.
CHANGED_KINDS = frozenset(("changed-during-backup", "vanished"))


def identity(metadata):
    return tuple(getattr(metadata, field) for field in IDENTITY_FIELDS)


def unique_object(pairs):
    result = {}
    for key, value in pairs:
        if key in result:
            raise IntegrityError("backup_inventory_invalid")
        result[key] = value
    return result


def check_archive(filename):
    """Check actual tar members, including aliases and duplicates, before tar writes."""
    seen = {}
    with tarfile.open(filename, mode="r|gz") as archive:
        for member in archive:
            name = member.name
            if name.startswith("/") or "\x00" in name:
                raise IntegrityError("Unsafe archive path: backup_inventory_archive_invalid")
            while name.startswith("./"):
                name = name[2:]
            name = name.rstrip("/") or "."
            if posixpath.normpath(name) != name or name == ".." or name.startswith("../"):
                raise IntegrityError("Unsafe archive path: backup_inventory_archive_invalid")
            if member.issym():
                raise IntegrityError("Refusing to restore archive containing symbolic links.")
            if not (member.isfile() or member.isdir()) or (name == "." and not member.isdir()):
                raise IntegrityError("backup_inventory_unsupported_entry")
            if name in seen:
                raise IntegrityError("backup_inventory_duplicate_archive_entry")
            seen[name] = (member.isdir(), member.mode & 0o777)
            if len(seen) > MAX_MANIFEST_ENTRIES + 1:
                raise IntegrityError("backup_inventory_limit_exceeded")
            if name.split("/")[0] == MANIFEST_NAME and (
                    name != MANIFEST_NAME or not member.isfile() or member.size > MAX_MANIFEST_BYTES):
                raise IntegrityError("backup_inventory_invalid")
    return seen


def restore_ordinary_modes(root_fd, filename):
    """Restore archived rwx permissions through held descriptors, never special bits."""
    modes = check_archive(filename)
    modes.pop(MANIFEST_NAME, None)  # verify_tree has already removed this private file.
    root_metadata = os.fstat(root_fd)
    root_mode = modes.get(".", (True, stat.S_IMODE(root_metadata.st_mode) & 0o777))[1]
    # macOS cannot install a directory after it has become owner-read-only.
    # Keep the staging root private and writable until the shell has moved it.
    os.fchmod(root_fd, 0o700)

    def walk(directory, prefix):
        for name in os.listdir(directory):
            relative = f"{prefix}/{name}" if prefix else name
            before = os.stat(name, dir_fd=directory, follow_symlinks=False)
            is_directory = stat.S_ISDIR(before.st_mode)
            if not (is_directory or stat.S_ISREG(before.st_mode)):
                raise IntegrityError("backup_inventory_unsupported_entry")
            flags = os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK
            if is_directory:
                flags |= os.O_DIRECTORY
            child = os.open(name, flags, dir_fd=directory)
            try:
                if identity(os.fstat(child)) != identity(before):
                    raise IntegrityError("backup_inventory_changed")
                if is_directory:
                    walk(child, relative)
                archived = modes.get(relative)
                if archived is not None:
                    if archived[0] != is_directory:
                        raise IntegrityError("backup_inventory_type_mismatch")
                    os.fchmod(child, archived[1])
                else:
                    # Implicit tar parent directories have no recorded mode.
                    # Keep their ordinary permissions, never inherited special bits.
                    os.fchmod(child, stat.S_IMODE(os.fstat(child).st_mode) & 0o777)
            finally:
                os.close(child)

    walk(root_fd, "")
    return {"mode": root_mode, "dev": root_metadata.st_dev, "ino": root_metadata.st_ino}


def finish_root_mode(directory, encoded):
    """Finalize only the installed root whose inode was verified before rename."""
    recorded = json.loads(encoded, object_pairs_hook=unique_object)
    if (not isinstance(recorded, dict) or set(recorded) != {"mode", "dev", "ino"}
            or any(type(value) is not int for value in recorded.values())
            or not 0 <= recorded["mode"] <= 0o777):
        raise IntegrityError("backup_inventory_permissions_invalid")
    root = os.open(directory, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
    try:
        current = os.fstat(root)
        if (current.st_dev, current.st_ino) != (recorded["dev"], recorded["ino"]):
            raise IntegrityError("backup_inventory_changed")
        os.fchmod(root, recorded["mode"])
    finally:
        os.close(root)


def make_staging_writable(directory):
    """Permit cleanup of our owned staging directories without following links."""
    def open_owned(parent, name):
        before = os.stat(name, dir_fd=parent, follow_symlinks=False)
        if not stat.S_ISDIR(before.st_mode) or before.st_uid != os.geteuid():
            raise IntegrityError("backup_inventory_cleanup_unowned")
        flags = os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW
        try:
            child = os.open(name, flags, dir_fd=parent)
        except PermissionError:
            if hasattr(os, "O_PATH"):
                held = os.open(name, os.O_PATH | os.O_DIRECTORY | os.O_NOFOLLOW, dir_fd=parent)
                try:
                    current = os.fstat(held)
                    if (current.st_dev, current.st_ino) != (before.st_dev, before.st_ino):
                        raise IntegrityError("backup_inventory_changed")
                    os.chmod(f"/proc/self/fd/{held}", 0o700)
                finally:
                    os.close(held)
            else:
                os.chmod(name, 0o700, dir_fd=parent, follow_symlinks=False)
            child = os.open(name, flags, dir_fd=parent)
        current = os.fstat(child)
        if (current.st_dev, current.st_ino) != (before.st_dev, before.st_ino):
            os.close(child)
            raise IntegrityError("backup_inventory_changed")
        os.fchmod(child, 0o700)
        return child

    def walk(parent):
        for name in os.listdir(parent):
            if not stat.S_ISDIR(os.stat(name, dir_fd=parent, follow_symlinks=False).st_mode):
                continue
            child = open_owned(parent, name)
            try:
                walk(child)
            finally:
                os.close(child)

    parent = os.open(os.path.dirname(directory), os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
    try:
        root = open_owned(parent, os.path.basename(directory))
        try:
            walk(root)
        finally:
            os.close(root)
    finally:
        os.close(parent)


def read_manifest(root_fd):
    try:
        descriptor = os.open(MANIFEST_NAME, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK, dir_fd=root_fd)
    except FileNotFoundError:
        return None, 0, 0, 0
    try:
        before = os.fstat(descriptor)
        if not stat.S_ISREG(before.st_mode) or before.st_nlink != 1 or before.st_size > MAX_MANIFEST_BYTES:
            raise IntegrityError("backup_inventory_invalid")
        with os.fdopen(os.dup(descriptor), "rb") as source:
            raw = source.read(MAX_MANIFEST_BYTES + 1)
        if len(raw) != before.st_size or identity(before) != identity(os.fstat(descriptor)):
            raise IntegrityError("backup_inventory_changed")
    finally:
        os.close(descriptor)
    try:
        manifest = json.loads(raw, object_pairs_hook=unique_object)
    except (ValueError, UnicodeError, RecursionError):
        raise IntegrityError("backup_inventory_invalid") from None
    if (not isinstance(manifest, dict) or manifest.get("format") != "open-science-backup-inventory"
            or type(manifest.get("version")) is not int or manifest["version"] != 1):
        raise IntegrityError("backup_inventory_version_unsupported")
    entries = manifest.get("entries")
    if not isinstance(entries, list) or not 1 <= len(entries) <= MAX_MANIFEST_ENTRIES:
        raise IntegrityError("backup_inventory_invalid")
    expected = {}
    for entry in entries:
        if not isinstance(entry, dict):
            raise IntegrityError("backup_inventory_invalid")
        name = entry.get("path")
        kind = entry.get("type")
        size = entry.get("size")
        if (not valid_member_name(name) or name in expected
                or kind not in ("file", "directory") or type(size) is not int or not 0 <= size <= 2**53 - 1):
            raise IntegrityError("backup_inventory_invalid")
        if kind == "directory":
            if size != 0 or set(entry) != {"path", "type", "size"}:
                raise IntegrityError("backup_inventory_invalid")
        elif (set(entry) != {"path", "type", "size", "sha256"}
              or not isinstance(entry.get("sha256"), str) or not re.fullmatch("[a-f0-9]{64}", entry["sha256"])):
            raise IntegrityError("backup_inventory_invalid")
        expected[name] = entry
    if expected.get(".") != {"path": ".", "type": "directory", "size": 0}:
        raise IntegrityError("backup_inventory_invalid")
    for name in expected:
        if name != "." and expected.get(posixpath.dirname(name) or ".", {}).get("type") != "directory":
            raise IntegrityError("backup_inventory_invalid")
    # Links a run made inside its own workspace: recorded by path and target
    # text, never archived as members and never restored, so the restored tree
    # must not contain them (an extra entry fails the walk below). Absent in
    # every archive that recorded none.
    links = manifest.get("links", [])
    if not isinstance(links, list) or len(entries) + len(links) > MAX_MANIFEST_ENTRIES:
        raise IntegrityError("backup_inventory_invalid")
    recorded = set()
    for link in links:
        if not isinstance(link, dict) or set(link) != {"path", "target"}:
            raise IntegrityError("backup_inventory_invalid")
        name = link["path"]
        target = link["target"]
        if (not valid_member_name(name) or not is_workspace_link_path(name) or name in expected or name in recorded
                or expected.get(posixpath.dirname(name), {}).get("type") != "directory"
                or not isinstance(target, str) or not target or "\x00" in target
                or len(target.encode("utf-8", "replace")) > MAX_LINK_TARGET_BYTES):
            raise IntegrityError("backup_inventory_invalid")
        recorded.add(name)
    # Everything else a run made in its workspace that the archive left out:
    # special files, unreadable files, the other names of a hard-linked file
    # (`of` names the one archived) and names that are not UTF-8 (by parent
    # and raw bytes). None is a member, none is restored.
    omitted = manifest.get("omitted", [])
    if not isinstance(omitted, list) or len(entries) + len(links) + len(omitted) > MAX_MANIFEST_ENTRIES:
        raise IntegrityError("backup_inventory_invalid")
    keys = set()
    for record in omitted:
        if not isinstance(record, dict) or record.get("kind") not in OMITTED_KINDS:
            raise IntegrityError("backup_inventory_invalid")
        kind = record["kind"]
        if kind == "non-utf8-name":
            parent = record.get("parent")
            name_hex = record.get("nameHex")
            if (set(record) != {"parent", "kind", "nameHex"} or not valid_member_name(parent)
                    or not is_workspace_link_path(f"{parent}/-")
                    or expected.get(parent, {}).get("type") != "directory"
                    or not isinstance(name_hex, str) or not re.fullmatch("(?:[0-9a-f]{2}){1,255}", name_hex)):
                raise IntegrityError("backup_inventory_invalid")
            raw = bytes.fromhex(name_hex)
            if b"/" in raw or b"\x00" in raw:
                raise IntegrityError("backup_inventory_invalid")
            try:
                raw.decode("utf-8")
            except UnicodeDecodeError:
                pass
            else:
                raise IntegrityError("backup_inventory_invalid")
            key = (parent, name_hex)
        else:
            name = record.get("path")
            if (set(record) != ({"path", "kind", "of"} if kind == "hardlink" else {"path", "kind"})
                    or not valid_member_name(name) or not is_workspace_link_path(name)
                    or name in expected or name in recorded
                    or expected.get(posixpath.dirname(name), {}).get("type") != "directory"):
                raise IntegrityError("backup_inventory_invalid")
            if kind == "hardlink":
                of = record["of"]
                if (not isinstance(of, str) or expected.get(of, {}).get("type") != "file"
                        or workspace_of(of) != workspace_of(name)):
                    raise IntegrityError("backup_inventory_invalid")
            key = name
        if key in keys:
            raise IntegrityError("backup_inventory_invalid")
        keys.add(key)
    # What changed or went away while the backup ran. The same record cannot also
    # be a link, a left-out entry or (for `vanished`) an archived member, and a
    # vanished name needs an archived directory to be a child of.
    changed = manifest.get("changed", [])
    if not isinstance(changed, list) or len(entries) + len(links) + len(omitted) + len(changed) > MAX_MANIFEST_ENTRIES:
        raise IntegrityError("backup_inventory_invalid")
    seen = set()
    for record in changed:
        if not isinstance(record, dict) or set(record) != {"path", "kind"} or record.get("kind") not in CHANGED_KINDS:
            raise IntegrityError("backup_inventory_invalid")
        name = record["path"]
        if not valid_member_name(name) or name in seen or name in recorded or name in keys:
            raise IntegrityError("backup_inventory_invalid")
        if record["kind"] == "changed-during-backup":
            if expected.get(name, {}).get("type") != "file":
                raise IntegrityError("backup_inventory_invalid")
        elif name in expected or expected.get(posixpath.dirname(name) or ".", {}).get("type") != "directory":
            raise IntegrityError("backup_inventory_invalid")
        seen.add(name)
    return expected, len(recorded), len(keys), len(seen)


def verify_tree(root_fd, *, remove_manifest=True):
    """Walk pinned directories without following links, then compare exact bytes."""
    expected, links, omitted, changed = read_manifest(root_fd)
    seen = set()
    files = 0
    directories = 0

    def record(entry):
        nonlocal files, directories
        name = entry["path"]
        if len(seen) >= MAX_MANIFEST_ENTRIES:
            raise IntegrityError("backup_inventory_limit_exceeded")
        seen.add(name)
        if expected is not None:
            if name not in expected:
                raise IntegrityError("backup_inventory_extra_entry")
            if expected[name] != entry:
                raise IntegrityError("backup_inventory_entry_mismatch")
        if entry["type"] == "file":
            files += 1
        else:
            directories += 1

    def walk(directory_fd, relative):
        before = os.fstat(directory_fd)
        record({"path": relative or ".", "type": "directory", "size": 0})
        for name in sorted(os.listdir(directory_fd)):
            if not relative and name == MANIFEST_NAME:
                continue
            child = f"{relative}/{name}" if relative else name
            metadata = os.stat(name, dir_fd=directory_fd, follow_symlinks=False)
            if not (stat.S_ISDIR(metadata.st_mode) or stat.S_ISREG(metadata.st_mode)):
                raise IntegrityError("backup_inventory_unsupported_entry")
            flags = os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK
            if stat.S_ISDIR(metadata.st_mode):
                flags |= os.O_DIRECTORY
            descriptor = os.open(name, flags, dir_fd=directory_fd)
            try:
                opened = os.fstat(descriptor)
                if identity(opened) != identity(metadata):
                    raise IntegrityError("backup_inventory_source_changed")
                if stat.S_ISDIR(opened.st_mode):
                    walk(descriptor, child)
                else:
                    if opened.st_nlink != 1:
                        raise IntegrityError("backup_inventory_unsupported_entry")
                    entry = {"path": child, "type": "file", "size": opened.st_size}
                    if expected is not None:
                        digest = hashlib.sha256()
                        remaining = opened.st_size
                        while remaining:
                            chunk = os.read(descriptor, min(1024 * 1024, remaining))
                            if not chunk:
                                raise IntegrityError("backup_inventory_source_changed")
                            digest.update(chunk)
                            remaining -= len(chunk)
                        entry["sha256"] = digest.hexdigest()
                    record(entry)
                if identity(opened) != identity(os.fstat(descriptor)):
                    raise IntegrityError("backup_inventory_source_changed")
            finally:
                os.close(descriptor)
            if identity(metadata) != identity(os.stat(name, dir_fd=directory_fd, follow_symlinks=False)):
                raise IntegrityError("backup_inventory_source_changed")
        if identity(before) != identity(os.fstat(directory_fd)):
            raise IntegrityError("backup_inventory_source_changed")

    walk(root_fd, "")
    if expected is not None:
        if seen != set(expected):
            raise IntegrityError("backup_inventory_missing_entry")
        if remove_manifest:
            mode = stat.S_IMODE(os.fstat(root_fd).st_mode)
            if not mode & stat.S_IWUSR:
                os.fchmod(root_fd, mode | stat.S_IWUSR)
            try:
                os.unlink(MANIFEST_NAME, dir_fd=root_fd)
            finally:
                if not mode & stat.S_IWUSR:
                    os.fchmod(root_fd, mode)
    receipt = {"verification": "inventory-v1" if expected is not None else "legacy-shape-only",
               "files": files, "directories": directories}
    if links:
        receipt["links"] = links
    if omitted:
        receipt["omitted"] = omitted
    if changed:
        receipt["changed"] = changed
    return receipt


def write_receipt(receipt, *, root_fd=None):
    """An optional caller-owned report stays outside the customer payload."""
    target = os.environ.get("OPEN_SCIENCE_RESTORE_VERIFICATION_FILE")
    if not target:
        return
    parts = os.path.abspath(target).split(os.sep)[1:]
    directory = os.open(os.sep, os.O_RDONLY | os.O_DIRECTORY)
    temporary = f".backup-verification-{uuid.uuid4().hex}"
    created = False
    payload_identity = identity(os.fstat(root_fd))[:2] if root_fd is not None else None
    try:
        for part in parts[:-1]:
            child = os.open(part, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW, dir_fd=directory)
            os.close(directory)
            directory = child
            if payload_identity == identity(os.fstat(directory))[:2]:
                raise IntegrityError("backup_inventory_receipt_inside_payload")
        descriptor = os.open(temporary, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW,
                             0o600, dir_fd=directory)
        created = True
        with os.fdopen(descriptor, "w", encoding="utf-8") as output:
            json.dump(receipt, output)
            output.write("\n")
            output.flush()
            os.fsync(output.fileno())
        # link installs atomically without replacing an existing file or link.
        os.link(temporary, parts[-1], src_dir_fd=directory, dst_dir_fd=directory, follow_symlinks=False)
        os.unlink(temporary, dir_fd=directory)
        created = False
        os.fsync(directory)
    finally:
        if created:
            os.unlink(temporary, dir_fd=directory)
        os.close(directory)


def main(arguments):
    if len(arguments) == 2 and arguments[0] == "prepare-cleanup":
        make_staging_writable(arguments[1])
        return
    if len(arguments) == 3 and arguments[0] == "finish-root-mode":
        finish_root_mode(arguments[1], arguments[2])
        return
    if len(arguments) == 2 and arguments[0] == "check-archive":
        check_archive(arguments[1])
        return
    if len(arguments) not in (1, 2):
        raise IntegrityError("backup_inventory_cli_invalid")
    root = os.open(arguments[0], os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
    try:
        receipt = verify_tree(root)
        # A pre-existing/invalid receipt must fail while the staged tree is
        # still writable; restrictive customer modes are applied afterwards.
        write_receipt(receipt, root_fd=root)
        permissions = None
        if len(arguments) == 2:
            permissions = restore_ordinary_modes(root, arguments[1])
        if permissions is not None:
            print(json.dumps(permissions))
    finally:
        os.close(root)
    links = f"; {receipt['links']} workspace link(s) recorded in the archive manifest, not restored" if receipt.get("links") else ""
    if receipt.get("omitted"):
        links += f"; {receipt['omitted']} other workspace entr(ies) recorded in the archive manifest, not restored"
    if receipt.get("changed"):
        links += f"; {receipt['changed']} entr(ies) changed or went away while the backup ran, recorded in the archive manifest"
    print(f"restore verification: {receipt['verification']} ({receipt['files']} files{links})", file=sys.stderr)


if __name__ == "__main__":
    try:
        main(sys.argv[1:])
    except Exception as error:
        print(str(error) if isinstance(error, IntegrityError) else "backup_inventory_verification_failed", file=sys.stderr)
        raise SystemExit(1)
