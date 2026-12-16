#!/usr/bin/env python3
"""Blind method-transfer inputs for the general-tasks lab: the same anonymised items for every arm, only the intervention differs.

    python3 -I transfer.py build    --manifest M.json --out DIR [--as-of YYYY-MM-DD] [--arms A,B,C,D] [--replace]
    python3 -I transfer.py validate --build DIR
    python3 -I transfer.py delivery --build DIR --runs RUNS_ROOT

Arms (NEXT-EXPERIMENT.md week 3): A native DSH, B current EviMed, C = B plus the development method excerpts a curator matched to
the item, D = B plus the validated method cards a curator matched to the item, optional S = C's excerpts shuffled onto items of
other independence groups (relevance versus extra context). Each arm is a `--suite` directory for
`evals/general-tasks/runner/run.mjs`; C, D and S deliver their material through the runner's existing `seed_methods` channel
(`POST /api/methods`), so this module runs no agent, routes nothing and calls no model or network.

`build` refuses (exit 3, `sealed/refusal.json` is not written; the refusal goes to stdout) when any mandatory check fails: source,
licence, retraction and correction status, method-card validation version, approved review of every item and answer key, real
non-empty inputs, development/blind isolation by research family and overlap identifiers, exposure in this round, and leakage of
publication identifiers, titles, author names, curator method codes, method hints or answer values into anything a solver sees.
A synthetic build is plumbing only: `promotionEligible` is false and `claims` is empty, always.

Standard library only; bounded reads (inputs are capped by policy), so memory stays far below 250 MB.
"""
from __future__ import annotations

import argparse
import hashlib
import hmac
import html
import json
import os
import re
import shutil
import sys
import unicodedata
import zipfile
from datetime import date
from pathlib import Path

HERE = Path(__file__).resolve().parent
MANIFEST_SCHEMA = 'transfer-blind-manifest/1'
BUILD_SCHEMA = 'transfer-blind-build/1'
EXPOSURE_SCHEMA = 'transfer-exposure/1'
# rsi-campaigns/statistics.py PROCEDURE['minimum_slice_groups']; test_transfer.py reads it from that file to keep them equal.
RSI_MINIMUM_GROUPS = 25
ARMS = {
    'A': {'runnerArm': 'A', 'seed': None, 'meaning': 'native DSH control'},
    'B': {'runnerArm': 'B', 'seed': None, 'meaning': 'current EviMed tree'},
    'C': {'runnerArm': 'B', 'seed': 'excerpts', 'meaning': 'B plus matched development method excerpts'},
    'D': {'runnerArm': 'B', 'seed': 'cards', 'meaning': 'B plus matched validated method cards'},
    'S': {'runnerArm': 'B', 'seed': 'shuffled-excerpts', 'meaning': 'B plus excerpts matched to an item of another group'},
}
DEFAULT_ARMS = ('A', 'B', 'C', 'D')
DEFAULT_POLICY = {
    'itemLicenses': ['CC-BY-4.0', 'CC-BY', 'CC0-1.0', 'CC0', 'public-domain'],
    'excerptLicenses': ['CC-BY-4.0', 'CC-BY', 'CC0-1.0', 'CC0', 'public-domain'],
    'maxCheckAgeDays': 30,
    'maxExcerptChars': 1200,
    'maxInputBytes': 5_000_000,
    'maxZipUncompressedBytes': 50_000_000,
    'defaultTimeoutMin': 30,
    'minAnswerSignificantDigits': 3,
    'minSurnameChars': 4,
    'minTitleWords': 3,
}
SYNTHETIC_LICENSE = 'synthetic-original'
RETRACTION_OK = {'none-found', 'not-applicable-book'}
RETRACTION_REFUSED = {'retracted', 'withdrawn', 'removed', 'expression-of-concern'}
RETRACTION_RANK = {'none-found': 0, 'not-applicable-book': 0, 'corrected': 1, 'new-version': 1, 'updated': 1, 'expression-of-concern': 2,
                   'retracted': 3, 'withdrawn': 3, 'removed': 3}
TEXT_EXT = {'.csv', '.tsv', '.txt', '.md', '.json'}
ZIP_EXT = {'.xlsx': ('xl/',), '.docx': ('word/',)}
FILE_NAME = re.compile(r'^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$')
NUMBER = re.compile(r'(?<![\w.])-?\d+(?:\.\d+)?(?![\w])')
CARD_TEXT_FIELDS = ('title', 'summary', 'scope', 'dataRequirements', 'contraindications', 'alternatives', 'computation', 'uncertainty',
                    'positiveControl', 'counterexample', 'permittedUse')


class Refusal(Exception):
    def __init__(self, issues):
        super().__init__(f'{len(issues)} issue(s)')
        self.issues = issues


def canonical(value) -> bytes:
    return json.dumps(value, sort_keys=True, separators=(',', ':'), ensure_ascii=False).encode()


def sha256(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def file_sha256(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open('rb') as handle:
        for block in iter(lambda: handle.read(1 << 16), b''):
            digest.update(block)
    return digest.hexdigest()


def norm(text: str) -> str:
    return unicodedata.normalize('NFKC', str(text)).casefold()


def norm_words(text: str) -> str:
    return ' '.join(''.join(ch if ch.isalnum() else ' ' for ch in norm(text)).split())


def parse_day(value, field, issues, where):
    try:
        return date.fromisoformat(str(value))
    except (TypeError, ValueError):
        issues.append({'code': 'date_invalid', 'where': where, 'detail': f'{field} is not an ISO date'})
        return None


def norm_identifier(kind: str, value) -> str | None:
    kind = norm(kind).strip()
    text = str(value).strip()
    if not kind or not text:
        return None
    if kind == 'doi':
        text = norm(text)
        for prefix in ('https://doi.org/', 'http://doi.org/', 'https://dx.doi.org/', 'http://dx.doi.org/', 'doi:'):
            if text.startswith(prefix):
                text = text[len(prefix):]
        return f'doi:{text}' if text.startswith('10.') else None
    if kind == 'pmid':
        return f'pmid:{text}' if text.isdigit() else None
    if kind == 'pmcid':
        text = text.upper()
        text = text if text.startswith('PMC') else f'PMC{text}'
        return f'pmcid:{norm(text)}' if text[3:].isdigit() else None
    return f'{kind}:{norm(text)}'


def identifier_value(identifier: str) -> str:
    return identifier.split(':', 1)[1]


def split_typed(identifier: str):
    if ':' not in str(identifier):
        return None
    kind, value = str(identifier).split(':', 1)
    return norm_identifier(kind, value)


def _ascii_alnum(ch: str) -> bool:
    return ch.isascii() and ch.isalnum()


def contains_token(haystack: str, needle: str) -> bool:
    """`needle` occurs in `haystack` (both already `norm`ed) and is not glued to ASCII letters or digits on either side."""
    if not needle:
        return False
    start = haystack.find(needle)
    while start != -1:
        end = start + len(needle)
        left_ok = start == 0 or not (_ascii_alnum(needle[0]) and _ascii_alnum(haystack[start - 1]))
        right_ok = end == len(haystack) or not (_ascii_alnum(needle[-1]) and _ascii_alnum(haystack[end]))
        if left_ok and right_ok:
            return True
        start = haystack.find(needle, start + 1)
    return False


def significant_digits(rendered: str) -> int:
    return len(rendered.lstrip('-').replace('.', '').lstrip('0'))


def answer_leaks(text: str, answer: dict) -> bool:
    """A number in `text` that rounds to the answer at its stated decimals and is printed at least that precisely."""
    decimals = int(answer['decimals'])
    target = f"{float(answer['value']):.{decimals}f}"
    for match in NUMBER.finditer(text):
        token = match.group(0)
        token_decimals = len(token.split('.', 1)[1]) if '.' in token else 0
        if token_decimals < decimals:
            continue
        if f'{float(token):.{decimals}f}' == target or f'{abs(float(token)):.{decimals}f}' == target.lstrip('-'):
            return True
    return False


def safe_path(base: Path, rel, issues, where) -> Path | None:
    if not isinstance(rel, str) or not rel or os.path.isabs(rel) or '\\' in rel:
        issues.append({'code': 'path_invalid', 'where': where, 'detail': 'a path must be relative to the manifest directory'})
        return None
    resolved = (base / rel).resolve()
    if not resolved.is_relative_to(base.resolve()):
        issues.append({'code': 'path_escapes_manifest', 'where': where, 'detail': rel})
        return None
    return resolved


def extract_text(path: Path, policy, issues, where) -> str | None:
    """The text a solver could read in an input file; None (with an issue) when it cannot be read and checked."""
    suffix = path.suffix.lower()
    if suffix in TEXT_EXT:
        try:
            return path.read_text(encoding='utf-8')
        except UnicodeDecodeError:
            issues.append({'code': 'input_not_utf8', 'where': where, 'detail': path.name})
            return None
    if suffix in ZIP_EXT:
        try:
            with zipfile.ZipFile(path) as archive:
                members = [m for m in archive.infolist() if m.filename.startswith(ZIP_EXT[suffix]) and m.filename.endswith('.xml')]
                if sum(m.file_size for m in members) > policy['maxZipUncompressedBytes']:
                    issues.append({'code': 'input_too_large', 'where': where, 'detail': f'{path.name} expands beyond the policy cap'})
                    return None
                parts = [archive.read(m).decode('utf-8', 'replace') for m in members]
        except (zipfile.BadZipFile, OSError):
            issues.append({'code': 'input_unreadable', 'where': where, 'detail': path.name})
            return None
        return html.unescape(re.sub(r'<[^>]+>', ' ', ' '.join(parts)))
    issues.append({'code': 'input_unscannable', 'where': where, 'detail': f'{path.name}: only {sorted(TEXT_EXT | set(ZIP_EXT))} can be checked for leakage'})
    return None


def nonempty_sample(path: Path, text: str) -> bool:
    suffix = path.suffix.lower()
    if suffix in ('.csv', '.tsv'):
        return sum(1 for line in text.splitlines() if line.strip()) >= 2
    if suffix == '.json':
        try:
            value = json.loads(text)
        except ValueError:
            return False
        return bool(value)
    return bool(text.strip())


def approved(review, as_of, issues, where, what):
    if not isinstance(review, dict) or review.get('status') != 'approved':
        issues.append({'code': f'{what}_not_reviewed', 'where': where, 'detail': f'{what} review status must be "approved"'})
        return False
    if not str(review.get('reviewer', '')).strip():
        issues.append({'code': f'{what}_reviewer_missing', 'where': where, 'detail': 'an approval names its reviewer'})
        return False
    day = parse_day(review.get('reviewedAt'), 'reviewedAt', issues, where)
    if day and as_of and day > as_of:
        issues.append({'code': 'date_in_future', 'where': where, 'detail': f'{what} reviewedAt is after as-of'})
        return False
    return day is not None


class Plan:
    """A checked manifest: everything `build` writes is derived from here, and nothing is written unless `issues` is empty."""

    def __init__(self, manifest_path: Path, as_of: str | None, arms):
        self.path = manifest_path.resolve()
        self.base = self.path.parent
        self.issues: list[dict] = []
        self.unchecked: list[dict] = []
        raw = self.path.read_bytes()
        self.manifest_digest = sha256(raw)
        try:
            self.m = json.loads(raw)
        except ValueError:
            raise Refusal([{'code': 'manifest_invalid_json', 'where': 'manifest', 'detail': ''}])
        m = self.m
        if not isinstance(m, dict) or m.get('schema') != MANIFEST_SCHEMA:
            raise Refusal([{'code': 'manifest_schema', 'where': 'manifest', 'detail': f'schema must be {MANIFEST_SCHEMA}'}])
        self.mode = m.get('mode')
        if self.mode not in ('synthetic', 'real'):
            self.issues.append({'code': 'mode_invalid', 'where': 'manifest', 'detail': 'mode is "synthetic" or "real"'})
        self.synthetic = self.mode != 'real'
        self.salt = str(m.get('salt', ''))
        if len(self.salt) < 12:
            self.issues.append({'code': 'salt_missing', 'where': 'manifest', 'detail': 'a salt of at least 12 characters keys the opaque codes'})
        self.round = str(m.get('round', '')).strip()
        if not self.round:
            self.issues.append({'code': 'round_missing', 'where': 'manifest', 'detail': 'name the round whose exposure ledger applies'})
        self.as_of = parse_day(as_of or m.get('asOf'), 'asOf', self.issues, 'manifest')
        self.policy = {**DEFAULT_POLICY, **(m.get('policy') or {})}
        self.arms = list(arms)
        unknown = [a for a in self.arms if a not in ARMS]
        if unknown or len(set(self.arms)) != len(self.arms) or not self.arms:
            self.issues.append({'code': 'arms_invalid', 'where': 'arguments', 'detail': f'arms come from {sorted(ARMS)}'})
        self.input_digests: dict[str, str] = {}
        self._references()
        self._exposure()
        self._isolation()
        self._cards_and_excerpts()
        self._items()
        if not self.issues:
            self._leakage()
            self._shuffle()

    def _load_json(self, path: Path, where: str):
        try:
            value = json.loads(path.read_text(encoding='utf-8'))
        except (OSError, ValueError):
            value = None
        if not isinstance(value, dict):
            self.issues.append({'code': 'side_file_invalid', 'where': where, 'detail': 'not a JSON object'})
            return None
        return value

    # ---- codes ----
    def code(self, kind: str, value: str, length=8) -> str:
        return hmac.new(self.salt.encode(), f'{kind}:{value}'.encode(), hashlib.sha256).hexdigest()[:length]

    # ---- references ----
    def _references(self):
        self.refs = {}
        source_checks = {}
        for rel in self.m.get('sourceChecks', []) or []:
            path = safe_path(self.base, rel, self.issues, 'sourceChecks')
            if path and path.is_file():
                record = self._load_json(path, rel)
                if record is None:
                    continue
                if record.get('schema') != 'paper-replication-source-checks/1':
                    self.issues.append({'code': 'source_checks_schema', 'where': rel, 'detail': 'expects paper-replication-source-checks/1'})
                    continue
                self.input_digests[rel] = file_sha256(path)
                for doi, check in record.get('checks', {}).items():
                    source_checks[norm_identifier('doi', doi)] = check
            elif path:
                self.issues.append({'code': 'source_checks_missing', 'where': rel, 'detail': 'file not found'})
        refs = self.m.get('references')
        if not isinstance(refs, list) or not refs:
            self.issues.append({'code': 'references_missing', 'where': 'manifest', 'detail': 'no references: nothing can be checked'})
            return
        p = self.policy
        for index, ref in enumerate(refs):
            where = f'references[{index}]'
            if not isinstance(ref, dict) or not str(ref.get('id', '')).strip():
                self.issues.append({'code': 'reference_id_missing', 'where': where, 'detail': ''})
                continue
            rid = ref['id']
            where = f'reference {rid}'
            if rid in self.refs:
                self.issues.append({'code': 'reference_duplicate', 'where': where, 'detail': ''})
                continue
            self.refs[rid] = ref
            if ref.get('role') not in ('development', 'blind'):
                self.issues.append({'code': 'reference_role_invalid', 'where': where, 'detail': 'role is "development" or "blind"'})
            if not str(ref.get('researchFamily', '')).strip():
                self.issues.append({'code': 'reference_family_missing', 'where': where, 'detail': 'every reference names its research family'})
            synthetic = ref.get('synthetic') is True
            if self.mode == 'real' and synthetic:
                self.issues.append({'code': 'synthetic_in_real_build', 'where': where, 'detail': 'a real build takes no synthetic reference'})
            if self.mode == 'synthetic' and not synthetic:
                self.issues.append({'code': 'real_in_synthetic_build', 'where': where, 'detail': 'a synthetic build is synthetic throughout'})
            ids = set()
            for kind, values in (ref.get('identifiers') or {}).items():
                for value in values if isinstance(values, list) else [values]:
                    identifier = norm_identifier(kind, value)
                    if identifier is None:
                        self.issues.append({'code': 'identifier_invalid', 'where': where, 'detail': f'{kind}'})
                    else:
                        ids.add(identifier)
            if not ids:
                self.issues.append({'code': 'identifier_missing', 'where': where, 'detail': 'at least one publication identifier'})
            overlap = set()
            for value in ref.get('overlapIds') or []:
                identifier = split_typed(value)
                if identifier is None:
                    self.issues.append({'code': 'overlap_id_invalid', 'where': where, 'detail': 'overlap ids are "kind:value"'})
                else:
                    overlap.add(identifier)
            ref['_ids'] = ids
            ref['_overlap'] = overlap
            if not str(ref.get('title', '')).strip():
                self.issues.append({'code': 'title_missing', 'where': where, 'detail': ''})
            authors = ref.get('authors')
            if not isinstance(authors, list) or (not authors and not ref.get('authorsNone')):
                self.issues.append({'code': 'authors_missing', 'where': where, 'detail': 'list the authors (or set authorsNone: true)'})
            source = ref.get('source') or {}
            for field in ('name', 'retrieved', 'version'):
                if not str(source.get(field, '')).strip():
                    self.issues.append({'code': 'source_incomplete', 'where': where, 'detail': f'source.{field}'})
            license_ = ref.get('license') or {}
            if not str(license_.get('id', '')).strip():
                self.issues.append({'code': 'license_missing', 'where': where, 'detail': 'article licence'})
            elif license_['id'] == SYNTHETIC_LICENSE and not synthetic:
                self.issues.append({'code': 'license_synthetic_on_real', 'where': where, 'detail': ''})
            if ref.get('role') == 'blind' and license_.get('id') not in p['itemLicenses'] + ([SYNTHETIC_LICENSE] if synthetic else []):
                self.issues.append({'code': 'license_not_permitted', 'where': where, 'detail': f"{license_.get('id')} is not in policy.itemLicenses"})
            self._retraction(ref, where, source_checks)

    def _retraction(self, ref, where, source_checks):
        retraction = ref.get('retraction') or {}
        status = retraction.get('status')
        if not status or status == 'unknown':
            self.issues.append({'code': 'retraction_unchecked', 'where': where, 'detail': 'record retraction.status, checkedAt and via'})
            return
        if status in RETRACTION_REFUSED:
            self.issues.append({'code': 'retracted_source', 'where': where, 'detail': status})
            return
        if status == 'corrected' and (ref.get('corrections') or {}).get('reconciled') is not True:
            self.issues.append({'code': 'correction_unreconciled', 'where': where, 'detail': 'a corrected source needs corrections.reconciled: true'})
        elif status in ('new-version', 'updated') and (ref.get('corrections') or {}).get('versionReconciled') is not True:
            self.issues.append({'code': 'version_unreconciled', 'where': where, 'detail': 'pin and reconcile the version (corrections.versionReconciled)'})
        elif status not in RETRACTION_OK | {'corrected', 'new-version', 'updated'}:
            self.issues.append({'code': 'retraction_status_unknown', 'where': where, 'detail': str(status)})
        if not str(retraction.get('via', '')).strip():
            self.issues.append({'code': 'retraction_via_missing', 'where': where, 'detail': 'which register was asked'})
        day = parse_day(retraction.get('checkedAt'), 'retraction.checkedAt', self.issues, where)
        if day and self.as_of:
            if day > self.as_of:
                self.issues.append({'code': 'date_in_future', 'where': where, 'detail': 'retraction.checkedAt is after as-of'})
            elif (self.as_of - day).days > self.policy['maxCheckAgeDays']:
                self.issues.append({'code': 'retraction_check_stale', 'where': where, 'detail': f"checked {(self.as_of - day).days} days before as-of"})
        for identifier in ref['_ids']:
            other = source_checks.get(identifier)
            if other and RETRACTION_RANK.get(other.get('status'), 3) > RETRACTION_RANK.get(status, 3):
                self.issues.append({'code': 'retraction_conflict', 'where': where, 'detail': f"source-checks record {other.get('status')}"})

    # ---- exposure ----
    def _exposure(self):
        self.exposed_ids, self.exposed_titles = set(), set()
        sources = 0
        for index, entry in enumerate(self.m.get('exposure') or []):
            sources += 1
            self._add_exposure(entry, f'exposure[{index}]')
        for rel in self.m.get('exposureFiles') or []:
            path = safe_path(self.base, rel, self.issues, 'exposureFiles')
            if not path:
                continue
            if not path.is_file():
                self.issues.append({'code': 'exposure_file_missing', 'where': rel, 'detail': ''})
                continue
            sources += 1
            self.input_digests[rel] = file_sha256(path)
            record = self._load_json(path, rel)
            if record is None:
                continue
            if record.get('schema') == 'paper-replication-registration/1':
                for key in record.get('roles', {}):
                    identifier = split_typed(key)
                    if identifier:
                        self.exposed_ids.add(identifier)
            elif record.get('schema') == EXPOSURE_SCHEMA:
                if record.get('round') != self.round:
                    self.issues.append({'code': 'exposure_round_mismatch', 'where': rel, 'detail': 'the ledger belongs to another round'})
                for i, entry in enumerate(record.get('entries') or []):
                    self._add_exposure(entry, f'{rel} entries[{i}]')
            else:
                self.issues.append({'code': 'exposure_schema', 'where': rel, 'detail': f'expects {EXPOSURE_SCHEMA} or paper-replication-registration/1'})
        if not sources:
            self.issues.append({'code': 'exposure_ledger_missing', 'where': 'manifest',
                                'detail': "no exposure ledger: 'not exposed this round' cannot be checked against nothing"})
        elif not self.exposed_ids and not self.exposed_titles:
            self.issues.append({'code': 'exposure_ledger_empty', 'where': 'manifest',
                                'detail': 'the supplied sources contain no usable exposure identities or titles'})

    def _add_exposure(self, entry, where):
        for value in entry.get('identifiers') or []:
            identifier = split_typed(value)
            if identifier is None:
                self.issues.append({'code': 'exposure_identifier_invalid', 'where': where, 'detail': 'identifiers are "kind:value"'})
            else:
                self.exposed_ids.add(identifier)
        for title in entry.get('titles') or []:
            if norm_words(title):
                self.exposed_titles.add(norm_words(title))

    # ---- isolation ----
    def _isolation(self):
        parent = {rid: rid for rid in self.refs}

        def find(x):
            while parent[x] != x:
                parent[x] = parent[parent[x]]
                x = parent[x]
            return x

        owners: dict[str, str] = {}
        for rid, ref in self.refs.items():
            keys = {f'family:{norm(ref.get("researchFamily", ""))}'} | ref.get('_ids', set()) | ref.get('_overlap', set())
            for key in keys:
                if key in owners:
                    parent[find(rid)] = find(owners[key])
                else:
                    owners[key] = rid
        self.component = {rid: find(rid) for rid in self.refs}
        members: dict[str, list] = {}
        for rid, root in self.component.items():
            members.setdefault(root, []).append(rid)
        self.members = members
        for root, rids in sorted(members.items()):
            roles = {self.refs[r].get('role') for r in rids}
            if {'development', 'blind'} <= roles:
                self.issues.append({'code': 'isolation_dev_blind_overlap', 'where': ', '.join(sorted(rids)),
                                    'detail': 'development and blind references share a research family or an overlap identifier'})
            if 'blind' in roles:
                ids = set().union(*(self.refs[r]['_ids'] | self.refs[r]['_overlap'] for r in rids))
                titles = {norm_words(self.refs[r].get('title', '')) for r in rids}
                hit = sorted(ids & self.exposed_ids) + (['(title)'] if titles & self.exposed_titles else [])
                if hit:
                    self.issues.append({'code': 'blind_reference_exposed', 'where': ', '.join(sorted(r for r in rids if self.refs[r].get('role') == 'blind')),
                                        'detail': f'exposed in round {self.round}: {", ".join(hit)}'})

    # ---- cards and excerpts ----
    def _cards_and_excerpts(self):
        self.cards, self.excerpts = {}, {}
        for index, card in enumerate(self.m.get('cards') or []):
            where = f'card {card.get("id", index)}'
            if not str(card.get('id', '')).strip() or card['id'] in self.cards:
                self.issues.append({'code': 'card_id_invalid', 'where': where, 'detail': 'missing or duplicate id'})
                continue
            self.cards[card['id']] = card
            for field in CARD_TEXT_FIELDS:
                if not isinstance(card.get(field), str) or not card[field].strip():
                    self.issues.append({'code': 'card_incomplete', 'where': where, 'detail': field})
            version = card.get('version')
            validation = card.get('validation') or {}
            if not isinstance(version, int) or version < 1:
                self.issues.append({'code': 'card_version_missing', 'where': where, 'detail': 'version is a positive integer'})
            if validation.get('status') != 'validated':
                self.issues.append({'code': 'card_not_validated', 'where': where, 'detail': 'validation.status must be "validated"'})
            if validation.get('validatedVersion') != version:
                self.issues.append({'code': 'card_validation_version_mismatch', 'where': where,
                                    'detail': f"validated version {validation.get('validatedVersion')} is not card version {version}"})
            reviewers = [str(r).strip() for r in validation.get('reviewers') or [] if str(r).strip()]
            if not reviewers:
                self.issues.append({'code': 'card_reviewer_missing', 'where': where, 'detail': ''})
            elif str(card.get('author', '')).strip() in reviewers or not str(card.get('author', '')).strip():
                self.issues.append({'code': 'card_review_not_independent', 'where': where, 'detail': 'the author cannot validate the card'})
            day = parse_day(validation.get('validatedAt'), 'validation.validatedAt', self.issues, where)
            if day and self.as_of and day > self.as_of:
                self.issues.append({'code': 'date_in_future', 'where': where, 'detail': 'validatedAt is after as-of'})
            locations = card.get('sourceLocations') or []
            if not locations:
                self.issues.append({'code': 'card_sources_missing', 'where': where, 'detail': 'a card cites development source locations'})
            for loc in locations:
                self._development_source(loc.get('ref'), where)
        for index, excerpt in enumerate(self.m.get('excerpts') or []):
            where = f'excerpt {excerpt.get("id", index)}'
            if not str(excerpt.get('id', '')).strip() or excerpt['id'] in self.excerpts:
                self.issues.append({'code': 'excerpt_id_invalid', 'where': where, 'detail': 'missing or duplicate id'})
                continue
            self.excerpts[excerpt['id']] = excerpt
            for field in ('text', 'scope', 'location', 'permittedUse'):
                if not isinstance(excerpt.get(field), str) or not excerpt[field].strip():
                    self.issues.append({'code': 'excerpt_incomplete', 'where': where, 'detail': field})
            if len(str(excerpt.get('text', ''))) > self.policy['maxExcerptChars']:
                self.issues.append({'code': 'excerpt_too_long', 'where': where, 'detail': f"over {self.policy['maxExcerptChars']} characters"})
            approved(excerpt.get('review'), self.as_of, self.issues, where, 'excerpt')
            ref = self._development_source(excerpt.get('ref'), where)
            if ref:
                license_id = (ref.get('license') or {}).get('id')
                allowed = self.policy['excerptLicenses'] + ([SYNTHETIC_LICENSE] if ref.get('synthetic') is True else [])
                if license_id not in allowed:
                    self.issues.append({'code': 'excerpt_license_not_permitted', 'where': where, 'detail': f'{license_id} is not in policy.excerptLicenses'})

    def _development_source(self, rid, where):
        ref = self.refs.get(rid)
        if ref is None:
            self.issues.append({'code': 'source_reference_unknown', 'where': where, 'detail': 'cites a reference the manifest does not list'})
            return None
        if ref.get('role') != 'development':
            self.issues.append({'code': 'source_not_development', 'where': where, 'detail': 'method material comes from development references only'})
            return None
        return ref

    # ---- items ----
    def _items(self):
        self.items = []
        items = self.m.get('items')
        if not isinstance(items, list) or not items:
            self.issues.append({'code': 'items_empty', 'where': 'manifest', 'detail': 'zero items is not a test'})
            return
        seen = set()
        for index, item in enumerate(items):
            where = f'item {item.get("id", index)}'
            if not str(item.get('id', '')).strip() or item['id'] in seen:
                self.issues.append({'code': 'item_id_invalid', 'where': where, 'detail': 'missing or duplicate id'})
                continue
            seen.add(item['id'])
            ref = self.refs.get(item.get('reference'))
            if not item.get('reference'):
                self.issues.append({'code': 'item_reference_missing', 'where': where, 'detail': 'an item without a reference cannot be scored'})
            elif ref is None:
                self.issues.append({'code': 'item_reference_unknown', 'where': where, 'detail': ''})
            elif ref.get('role') != 'blind':
                self.issues.append({'code': 'item_reference_not_blind', 'where': where, 'detail': 'items are built from blind references only'})
            if not str(item.get('family', '')).strip():
                self.issues.append({'code': 'item_family_missing', 'where': where, 'detail': 'the task family (one rsi registration each)'})
            if item.get('kind') not in ('reproduce', 'transfer'):
                self.issues.append({'code': 'item_kind_invalid', 'where': where, 'detail': 'kind is "reproduce" or "transfer"'})
            if not isinstance(item.get('prompt'), str) or not item['prompt'].strip():
                self.issues.append({'code': 'item_prompt_missing', 'where': where, 'detail': ''})
            approved(item.get('review'), self.as_of, self.issues, where, 'item')
            key = item.get('key')
            if not isinstance(key, dict):
                self.issues.append({'code': 'item_key_missing', 'where': where, 'detail': 'no answer key: the item cannot be scored'})
                key = {}
            else:
                approved(key.get('review'), self.as_of, self.issues, where, 'key')
            answers = key.get('answers')
            if not isinstance(answers, list) or not answers:
                self.issues.append({'code': 'item_answers_missing', 'where': where, 'detail': 'an endpoint answer is required'})
                answers = []
            for answer in answers:
                if not str(answer.get('name', '')).strip() or not isinstance(answer.get('value'), (int, float)) or isinstance(answer.get('value'), bool) \
                        or not isinstance(answer.get('decimals'), int) or answer['decimals'] < 0:
                    self.issues.append({'code': 'item_answer_invalid', 'where': where, 'detail': 'answers are {name, value, decimals}'})
            if not key.get('admissibleMethods'):
                self.issues.append({'code': 'item_admissible_methods_missing', 'where': where, 'detail': 'the reviewed list of admissible methods'})
            if item.get('kind') == 'transfer' and not [h for h in key.get('forbiddenHints') or [] if str(h).strip()]:
                self.issues.append({'code': 'item_hint_list_missing', 'where': where,
                                    'detail': 'a transfer item names the method hints its prompt must not carry (an empty list checks nothing)'})
            match = item.get('match') or {}
            cards = []
            for pin in match.get('cards') or []:
                card_id, _, version = str(pin).partition('@')
                card = self.cards.get(card_id)
                if card is None:
                    self.issues.append({'code': 'item_card_unknown', 'where': where, 'detail': card_id})
                elif not version.isdigit() or int(version) != card.get('version'):
                    self.issues.append({'code': 'item_card_version_mismatch', 'where': where, 'detail': f'{pin} is not the validated version {card_id}@{card.get("version")}'})
                else:
                    cards.append(card_id)
            excerpts = []
            for excerpt_id in match.get('excerpts') or []:
                if excerpt_id not in self.excerpts:
                    self.issues.append({'code': 'item_excerpt_unknown', 'where': where, 'detail': excerpt_id})
                else:
                    excerpts.append(excerpt_id)
            inputs = []
            if not isinstance(item.get('inputs'), list) or not item['inputs']:
                self.issues.append({'code': 'item_inputs_missing', 'where': where, 'detail': 'a real non-empty sample is required'})
            for spec in item.get('inputs') or []:
                path = safe_path(self.base, spec.get('path'), self.issues, where)
                if path is None:
                    continue
                if not path.is_file():
                    self.issues.append({'code': 'input_missing', 'where': where, 'detail': spec.get('path')})
                    continue
                size = path.stat().st_size
                if size == 0:
                    self.issues.append({'code': 'input_empty', 'where': where, 'detail': spec.get('path')})
                    continue
                if size > self.policy['maxInputBytes']:
                    self.issues.append({'code': 'input_too_large', 'where': where, 'detail': spec.get('path')})
                    continue
                name = spec.get('name') or path.name
                if not FILE_NAME.match(name) or path.suffix.lower() != Path(name).suffix.lower():
                    self.issues.append({'code': 'input_name_invalid', 'where': where, 'detail': 'a plain file name with the source extension'})
                    continue
                if spec.get('fromSupplement') and ref and (ref.get('license') or {}).get('supplement') not in \
                        self.policy['itemLicenses'] + ([SYNTHETIC_LICENSE] if ref.get('synthetic') is True else []):
                    self.issues.append({'code': 'supplement_license_not_permitted', 'where': where, 'detail': spec.get('path')})
                text = extract_text(path, self.policy, self.issues, where)
                if text is None:
                    continue
                if not nonempty_sample(path, text):
                    self.issues.append({'code': 'input_sample_empty', 'where': where, 'detail': f'{spec.get("path")}: no data rows'})
                    continue
                self.input_digests[spec['path']] = file_sha256(path)
                inputs.append({'path': path, 'name': name, 'text': text, 'allowAnswers': set(spec.get('answersMayAppear') or [])})
            if len({i['name'] for i in inputs}) != len(inputs):
                self.issues.append({'code': 'input_name_duplicate', 'where': where, 'detail': ''})
            self.items.append({'raw': item, 'id': item['id'], 'ref': ref, 'answers': answers, 'key': key, 'cards': cards, 'excerpts': excerpts,
                               'inputs': inputs, 'code': 'T' + self.code('item', item['id']).upper()})
        codes = [i['code'] for i in self.items]
        if len(set(codes)) != len(codes):
            self.issues.append({'code': 'item_code_collision', 'where': 'manifest', 'detail': 'change the salt'})

    # ---- leakage ----
    def _secret_tokens(self):
        """Tokens no solver-visible text may carry, with what each one is (never the value itself in a report)."""
        tokens = []
        for rid, ref in self.refs.items():
            for identifier in ref['_ids'] | ref['_overlap']:
                tokens.append((norm(identifier_value(identifier)), f'identifier of {ref.get("role")} reference'))
            if len(rid) >= 4:
                tokens.append((norm(rid), 'manifest reference id'))
        for cid in list(self.cards) + list(self.excerpts):
            if len(cid) >= 4:
                tokens.append((norm(cid), 'manifest method-material id'))
        for item in self.items:
            if len(item['id']) >= 4:
                tokens.append((norm(item['id']), 'manifest item id'))
            for code in item['key'].get('methodCodes') or []:
                tokens.append((norm(code), 'curator method code'))
            for spec in item['key'].get('evaluationSpecs') or []:
                tokens.append((norm(spec), 'evaluation specification'))
        short = sorted({what for t, what in tokens if 0 < len(t) < 4})
        for what in short:
            self.unchecked.append({'code': 'token_too_short_to_check', 'where': what})
        return [(t, what) for t, what in tokens if len(t) >= 4]

    def _blind_names(self):
        """Titles and author names of blind references: (normalised needle, kind, word-match)."""
        out = []
        for ref in self.refs.values():
            if ref.get('role') != 'blind':
                continue
            title = norm_words(ref.get('title', ''))
            if len(title.split()) >= self.policy['minTitleWords']:
                out.append((title, 'blind title', True))
            else:
                self.unchecked.append({'code': 'title_too_short_to_check', 'where': f'reference {ref["id"]}'})
            for author in ref.get('authors') or []:
                full = norm_words(author)
                if not full:
                    continue
                out.append((full, 'blind author', True))
                surname = norm_words(author.split(',')[0]).split()[0] if ',' in author else full.split()[0]
                if len(surname) >= self.policy['minSurnameChars'] or not surname.isascii():
                    out.append((surname, 'blind author', True))
                else:
                    self.unchecked.append({'code': 'surname_too_short_checked_full_name_only', 'where': f'reference {ref["id"]}'})
        return out

    def _scan(self, text, where, *, item, answers=True, hints=True, authors=True):
        text_n = norm(text)
        words_n = ' ' + norm_words(text) + ' '
        found = []
        for token, what in self.secret_tokens:
            if contains_token(text_n, token):
                found.append(what)
        for needle, what, _ in self.blind_names:
            if what == 'blind author' and not authors:
                continue
            if f' {needle} ' in words_n:
                found.append(what)
        if hints:
            for hint in item['key'].get('forbiddenHints') or []:
                hint_n = norm(hint).strip()
                if hint_n and contains_token(text_n, hint_n):
                    found.append('method hint')
        if answers:
            for answer in item['answers']:
                if answers is not True and answer['name'] in answers:
                    continue
                if answer_leaks(text, answer):
                    found.append(f'answer value {answer["name"]}')
        for what in sorted(set(found)):
            self.issues.append({'code': 'leak', 'where': where, 'detail': what})

    def _leakage(self):
        self.secret_tokens = self._secret_tokens()
        self.blind_names = self._blind_names()
        for item in self.items:
            for answer in item['answers']:
                rendered = f"{float(answer['value']):.{answer['decimals']}f}"
                if significant_digits(rendered) < self.policy['minAnswerSignificantDigits']:
                    self.unchecked.append({'code': 'answer_too_short_to_check', 'where': f'item {item["id"]} answer {answer["name"]}'})
            self._scan(item['raw']['prompt'], f'item {item["id"]} prompt', item=item)
            for spec in item['inputs']:
                allowed = spec['allowAnswers']
                self._scan(spec['name'], f'item {item["id"]} input name', item=item)
                # Author names inside the supplied data are part of the input; only names added beyond it are a leak.
                self._scan(spec['text'], f'item {item["id"]} input {spec["name"]}', item=item, authors=False,
                           answers=allowed if allowed else True)
                for name in sorted(allowed):
                    self.unchecked.append({'code': 'answer_allowed_in_input', 'where': f'item {item["id"]} input {spec["name"]} answer {name}'})
        self.skills = {}
        for card_id, card in self.cards.items():
            self.skills[('card', card_id)] = render_card(self.code('card', card_id, 10), card)
        for excerpt_id, excerpt in self.excerpts.items():
            self.skills[('excerpt', excerpt_id)] = render_excerpt(self.code('excerpt', excerpt_id, 10), excerpt)
        for (kind, mid), skill in self.skills.items():
            for issue in skill_issues(skill):
                self.issues.append({'code': 'seed_skill_invalid', 'where': f'{kind} {mid}', 'detail': issue})
        for item in self.items:
            # Method material legitimately names methods, so hints are not applied; identifiers, names, codes and answers are.
            for kind, mid in [('card', c) for c in item['cards']] + [('excerpt', e) for e in item['excerpts']]:
                self._scan(self.skills[(kind, mid)], f'{kind} {mid} as seeded for item {item["id"]}', item=item, hints=False)

    def _shuffle(self):
        """S: each item receives the excerpt set of an item in another independence group (deterministic rotation)."""
        self.shuffled = None
        if 'S' not in self.arms:
            return
        order = sorted(self.items, key=lambda i: i['code'])
        n = len(order)
        for shift in range(1, n):
            pairs = [(order[k], order[(k + shift) % n]) for k in range(n)]
            if all(self.component[a['ref']['id']] != self.component[b['ref']['id']] and set(a['excerpts']) != set(b['excerpts']) for a, b in pairs):
                self.shuffled = {a['id']: b['excerpts'] for a, b in pairs}
                for a, b in pairs:
                    for excerpt_id in b['excerpts']:
                        self._scan(self.skills[('excerpt', excerpt_id)], f'excerpt {excerpt_id} as shuffled onto item {a["id"]}', item=a, hints=False)
                return
        self.issues.append({'code': 'shuffle_infeasible', 'where': 'arm S', 'detail': 'no rotation gives every item excerpts from another group'})


def one_line(text: str) -> str:
    return ' '.join(str(text).split())


def frontmatter_value(text: str) -> str:
    return json.dumps(one_line(text), ensure_ascii=False)


# The store validates every method write with validateMethodSkill (packages/domain/src/methodSkill.mjs, called from
# apps/server/src/learningService.mjs with requireProvenance): a `metadata` map (evimed_schema, applies_when, not_when,
# derived_from) and the seven body sections below. C and D use the same template so the channel is identical; only the content
# differs: D carries the curator's structured card, C the excerpt verbatim with nothing added beyond fixed neutral text.
METHOD_SECTIONS = ('Purpose', 'When to Use', 'Inputs', 'Workflow', 'Verification', 'Constraints', 'Output')
NOT_STATED = 'Not stated in the excerpt.'


def render_skill(name: str, description: str, applies_when: str, not_when: str, derived_from: str, title: str, sections: dict) -> str:
    head = [f'name: {name}', f'description: {frontmatter_value(description)}', f'whenToUse: {frontmatter_value(applies_when)}', 'metadata:',
            '  evimed_schema: "method-skill/1"', '  role: "atomic"', f'  applies_when: {frontmatter_value(applies_when)}',
            f'  not_when: {frontmatter_value(not_when)}', f'  derived_from: {frontmatter_value(derived_from)}']
    body = '\n\n'.join(f'## {section}\n\n{sections[section].strip()}' for section in METHOD_SECTIONS)
    return '---\n' + '\n'.join(head) + f'\n---\n\n# {one_line(title)}\n\n{body}\n'


def render_card(code: str, card: dict) -> str:
    return render_skill(
        f'm-{code}', card['summary'], card['scope'], card['contraindications'], f'transfer-blind method m-{code}', card['title'], {
            'Purpose': card['summary'], 'When to Use': card['scope'], 'Inputs': card['dataRequirements'],
            'Workflow': f"{card['computation'].strip()}\n\nAlternatives: {card['alternatives'].strip()}",
            'Verification': f"Positive control: {card['positiveControl'].strip()}\n\nCounterexample: {card['counterexample'].strip()}",
            'Constraints': f"{card['contraindications'].strip()}\n\nPermitted use: {card['permittedUse'].strip()}",
            'Output': card['uncertainty']})


def render_excerpt(code: str, excerpt: dict) -> str:
    quoted = '\n'.join(f'> {line}' if line.strip() else '>' for line in excerpt['text'].strip().splitlines())
    return render_skill(
        f'x-{code}', 'Method excerpt: ' + excerpt['scope'], excerpt['scope'], NOT_STATED, f'transfer-blind method x-{code}',
        'Method excerpt', {
            'Purpose': 'A method excerpt from development material, quoted as written.', 'When to Use': excerpt['scope'],
            'Inputs': NOT_STATED, 'Workflow': f'Location in the source: {one_line(excerpt["location"])}\n\n{quoted}',
            'Verification': NOT_STATED, 'Constraints': f'Permitted use: {one_line(excerpt["permittedUse"])}', 'Output': NOT_STATED})


def skill_issues(skill: str) -> list[str]:
    """A stdlib mirror of the shape the method store accepts; test_transfer.py also runs the real parser and validator under node."""
    issues = []
    lines = skill.split('\n')
    if lines[0] != '---' or '---' not in lines[1:]:
        return ['frontmatter block']
    end = lines.index('---', 1)
    fields, metadata = {}, {}
    for line in lines[1:end]:
        if '\t' in line or ':' not in line:
            issues.append('frontmatter line')
            continue
        nested = line.startswith('  ')
        key, _, value = line.strip().partition(':')
        value = value.strip()
        parsed = json.loads(value) if value.startswith('"') else value
        (metadata if nested else fields)[key] = parsed
    name = fields.get('name', '')
    if not re.fullmatch(r'[a-z0-9]+(?:-[a-z0-9]+)*', name) or len(name) > 64:
        issues.append('name shape')
    if not fields.get('description') or len(fields['description']) > 1024:
        issues.append('description')
    if not fields.get('whenToUse'):
        issues.append('whenToUse')
    for key in ('applies_when', 'not_when', 'derived_from'):
        if not str(metadata.get(key, '')).strip():
            issues.append(f'metadata.{key}')
    if metadata.get('evimed_schema') != 'method-skill/1':
        issues.append('metadata.evimed_schema')
    if any(ord(ch) < 32 for value in list(fields.values()) + list(metadata.values()) for ch in str(value)):
        issues.append('control character')
    body = '\n'.join(lines[end + 1:])
    present = {line[3:].strip() for line in body.split('\n') if line.startswith('## ')}
    issues += [f'section {s}' for s in METHOD_SECTIONS if s not in present]
    return issues


# ---------------------------------------------------------------------------------------------------------------- build


def tool_digest() -> str:
    return file_sha256(Path(__file__).resolve())


def build_digest(plan: Plan) -> str:
    return sha256(canonical({'manifest': plan.manifest_digest, 'inputs': plan.input_digests, 'asOf': plan.as_of.isoformat(),
                             'arms': plan.arms, 'tool': tool_digest()}))


def write_json(path: Path, value):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(value, indent=1, sort_keys=True, ensure_ascii=False) + '\n', encoding='utf-8')


def materialise(plan: Plan, out: Path, digest: str, final: Path):
    """Write the build into `out` (a staging directory); seed paths name `final`, where it will be renamed to."""
    arm_codes = {arm: f'arm-{plan.code("arm", arm, 6)}' for arm in plan.arms}
    items = sorted(plan.items, key=lambda i: i['code'])
    first_fixture: dict[str, Path] = {}
    for arm in plan.arms:
        suite = out / 'suites' / arm_codes[arm]
        cases = []
        for item in items:
            raw = item['raw']
            case = {'id': item['code'], 'kind': 'general', 'family': 'transfer', 'rubric': 'transfer', 'title': f'Transfer item {item["code"]}',
                    'verifies': [], 'pass_text': 'Scored offline by blinded adjudication.', 'checks': [], 'variants': [{'id': 'normal'}],
                    'turns': [{'text': raw['prompt'].strip()}], 'timeout_min': int(raw.get('timeoutMin') or plan.policy['defaultTimeoutMin']),
                    'inputs': [{'fixture': f'{item["code"]}/{spec["name"]}', 'to': spec['name']} for spec in item['inputs']]}
            for spec in item['inputs']:
                target = suite / 'fixtures' / item['code'] / spec['name']
                target.parent.mkdir(parents=True, exist_ok=True)
                key = f'{item["code"]}/{spec["name"]}'
                if key in first_fixture:
                    try:
                        os.link(first_fixture[key], target)  # identical bytes in every arm, one copy on disk
                    except OSError:
                        shutil.copyfile(first_fixture[key], target)
                else:
                    shutil.copyfile(spec['path'], target)
                    first_fixture[key] = target
            seed = seed_for(plan, item, ARMS[arm]['seed'])
            if seed:
                seed_path = suite / 'seeds' / f'{item["code"]}.json'
                write_json(seed_path, {'methods': [{'skill': s} for s in seed]})
                case['seed_methods'] = str(final / seed_path.relative_to(out))
            cases.append(case)
        write_json(suite / 'cases.json', {'schemaVersion': 1, 'description': 'Blind method-transfer items, anonymised (evals/paper-gold/transfer).',
                                          'cases': cases})
    groups = {}
    for item in items:
        group_id = f'g-{plan.code("group", plan.component[item["ref"]["id"]])}'
        groups.setdefault(item['raw']['family'], {}).setdefault(group_id, []).append(item['code'])
    families = {}
    for family, by_group in sorted(groups.items()):
        n_items = sum(len(v) for v in by_group.values())
        families[family] = {'groups': [{'id': g, 'family': family, 'failure_slice': False} for g in sorted(by_group)],
                            'G': len(by_group), 'items': n_items, 'largestGroupShare': round(max(len(v) for v in by_group.values()) / n_items, 4),
                            'directional': len(by_group) < RSI_MINIMUM_GROUPS,
                            'note': f'fewer than {RSI_MINIMUM_GROUPS} independent groups: directional only, no comparative claim'
                            if len(by_group) < RSI_MINIMUM_GROUPS else 'meets the paired-procedure group floor; other conditions still apply'}
    key = {'schema': 'transfer-blind-key/1', 'buildDigest': digest, 'items': {}}
    for item in items:
        key['items'][item['code']] = {
            'itemId': item['id'], 'reference': item['ref']['id'], 'researchFamily': item['ref'].get('researchFamily'),
            'family': item['raw']['family'], 'kind': item['raw']['kind'], 'group': f'g-{plan.code("group", plan.component[item["ref"]["id"]])}',
            'prompt': item['raw']['prompt'].strip(), 'answers': item['answers'], 'methodCodes': item['key'].get('methodCodes') or [],
            'admissibleMethods': item['key'].get('admissibleMethods'), 'forbiddenHints': item['key'].get('forbiddenHints') or [],
            'cards': item['cards'], 'excerpts': item['excerpts'], 'shuffledExcerpts': (plan.shuffled or {}).get(item['id']),
            'seedNames': {arm: [skill_name(s) for s in seed_for(plan, item, ARMS[arm]['seed'])] for arm in plan.arms}}
    key['secrets'] = {'tokens': [[t, w] for t, w in plan.secret_tokens], 'names': [[n, w] for n, w, _ in plan.blind_names]}
    write_json(out / 'sealed' / 'key.json', key)
    write_json(out / 'sealed' / 'arms.json', {
        'schema': 'transfer-blind-arms/1', 'buildDigest': digest,
        'arms': {code: {'label': arm, 'runnerArm': ARMS[arm]['runnerArm'], 'seed': ARMS[arm]['seed'], 'meaning': ARMS[arm]['meaning'],
                        'suite': f'suites/{code}', 'pgPort': 55760 + i, 'dataDir': f'/tmp/eval/live/data-transfer-{code}'}
                 for i, (arm, code) in enumerate(arm_codes.items())},
        'runOneArmAtATime': True})
    write_json(out / 'sealed' / 'groups.json', {'schema': 'transfer-blind-groups/1', 'buildDigest': digest, 'procedureMinimumGroups': RSI_MINIMUM_GROUPS,
                                                 'families': families})
    coverage = {arm: sum(1 for i in items if seed_for(plan, i, ARMS[arm]['seed'])) for arm in plan.arms}
    seed_chars = {arm: sum(len(s) for i in items for s in seed_for(plan, i, ARMS[arm]['seed'])) for arm in plan.arms}
    write_json(out / 'sealed' / 'report.json', {
        'schema': 'transfer-blind-report/1', 'buildDigest': digest, 'mode': plan.mode, 'round': plan.round, 'asOf': plan.as_of.isoformat(),
        'items': len(items), 'references': len(plan.refs), 'exposedIdentifiers': len(plan.exposed_ids), 'exposedTitles': len(plan.exposed_titles),
        'itemsWithSeed': coverage, 'seedCharacters': seed_chars, 'unchecked': plan.unchecked, 'policy': plan.policy,
        'checks': ['source', 'licence (article and supplement)', 'retraction and correction', 'card validation version and independent reviewer',
                   'item and key review', 'non-empty real inputs', 'development/blind isolation by research family and overlap identifiers',
                   'exposure this round', 'leakage: identifiers, titles, authors, method codes, evaluation specs, hints, answer values']})
    files = {p.relative_to(out).as_posix(): file_sha256(p) for p in sorted(out.rglob('*')) if p.is_file()}
    write_json(out / 'BUILD.json', {
        'schema': BUILD_SCHEMA, 'buildDigest': digest, 'manifestDigest': plan.manifest_digest, 'toolDigest': tool_digest(),
        'inputDigests': plan.input_digests, 'mode': plan.mode, 'synthetic': plan.synthetic, 'asOf': plan.as_of.isoformat(),
        'arms': sorted(arm_codes.values()), 'items': len(items),
        'promotionEligible': False, 'claims': [],
        'evidenceScope': 'synthetic plumbing check: proves nothing about any method' if plan.synthetic
        else 'inputs only: a build is not a result; comparative claims come from the registered rsi procedure',
        'files': files})


def skill_name(skill: str) -> str:
    return skill.split('\n')[1].split(': ', 1)[1]  # render_skill writes `name:` first


def seed_for(plan: Plan, item, seed_kind):
    if seed_kind == 'cards':
        return [plan.skills[('card', c)] for c in item['cards']]
    if seed_kind == 'excerpts':
        return [plan.skills[('excerpt', e)] for e in item['excerpts']]
    if seed_kind == 'shuffled-excerpts':
        return [plan.skills[('excerpt', e)] for e in plan.shuffled[item['id']]]
    return []


def build(manifest: Path, out: Path, as_of=None, arms=DEFAULT_ARMS, replace=False) -> dict:
    plan = Plan(manifest, as_of, arms)
    if plan.issues:
        raise Refusal(plan.issues)
    digest = build_digest(plan)
    out = out.resolve()
    if (out / 'BUILD.json').is_file():
        existing = json.loads((out / 'BUILD.json').read_text())
        if existing.get('schema') == BUILD_SCHEMA and existing.get('buildDigest') == digest and not validate(out)['issues']:
            return {'status': 'unchanged', 'out': str(out), 'buildDigest': digest}
        if existing.get('schema') != BUILD_SCHEMA or not replace:
            raise Refusal([{'code': 'output_exists', 'where': str(out), 'detail': 'a different build is there; pass --replace to rebuild it'}])
    elif out.exists() and any(out.iterdir()):
        raise Refusal([{'code': 'output_not_a_build', 'where': str(out), 'detail': 'refusing to write into a non-empty directory that is not a build'}])
    staging = out.with_name(f'.{out.name}.staging-{os.getpid()}')
    shutil.rmtree(staging, ignore_errors=True)
    staging.mkdir(parents=True)
    try:
        materialise(plan, staging, digest, out)
        if out.exists():
            shutil.rmtree(out)
        staging.rename(out)
    finally:
        shutil.rmtree(staging, ignore_errors=True)
    record = json.loads((out / 'BUILD.json').read_text())
    result = validate(out)
    if result['issues']:
        raise Refusal(result['issues'])
    return {'status': 'built', 'out': str(out), 'buildDigest': digest, 'items': record['items'], 'arms': record['arms'], 'synthetic': plan.synthetic}


# ------------------------------------------------------------------------------------------------------------- validate


def validate(out: Path) -> dict:
    out = out.resolve()
    issues = []
    try:
        record = json.loads((out / 'BUILD.json').read_text())
        key = json.loads((out / 'sealed' / 'key.json').read_text())
        arms = json.loads((out / 'sealed' / 'arms.json').read_text())
        groups = json.loads((out / 'sealed' / 'groups.json').read_text())
    except (OSError, ValueError) as error:
        return {'issues': [{'code': 'build_unreadable', 'where': str(out), 'detail': type(error).__name__}]}
    if record.get('schema') != BUILD_SCHEMA:
        issues.append({'code': 'build_schema', 'where': 'BUILD.json', 'detail': ''})
    if record.get('promotionEligible') is not False or record.get('claims') != []:
        issues.append({'code': 'build_claims', 'where': 'BUILD.json', 'detail': 'a build never claims promotion'})
    if record.get('synthetic') is not (record.get('mode') != 'real'):
        issues.append({'code': 'build_mode', 'where': 'BUILD.json', 'detail': 'synthetic flag disagrees with mode'})
    if not record.get('items'):
        issues.append({'code': 'items_empty', 'where': 'BUILD.json', 'detail': 'zero items is not a test'})
    present = {p.relative_to(out).as_posix() for p in out.rglob('*') if p.is_file() and p.name != 'BUILD.json'}
    listed = set(record.get('files', {}))
    for rel in sorted(present ^ listed):
        issues.append({'code': 'file_unlisted' if rel in present else 'file_missing', 'where': rel, 'detail': ''})
    for rel in sorted(present & listed):
        if file_sha256(out / rel) != record['files'][rel]:
            issues.append({'code': 'file_changed', 'where': rel, 'detail': 'digest differs from BUILD.json'})
    for name, doc in (('key', key), ('arms', arms), ('groups', groups)):
        if doc.get('buildDigest') != record.get('buildDigest'):
            issues.append({'code': 'sealed_digest_mismatch', 'where': f'sealed/{name}.json', 'detail': ''})
    tokens = [(t, w) for t, w in key.get('secrets', {}).get('tokens', [])]
    names = [(n, w) for n, w in key.get('secrets', {}).get('names', [])]
    reference = None
    for code, arm in sorted(arms.get('arms', {}).items()):
        suite = out / arm['suite']
        try:
            cases = json.loads((suite / 'cases.json').read_text())['cases']
        except (OSError, ValueError, KeyError):
            issues.append({'code': 'suite_unreadable', 'where': arm['suite'], 'detail': ''})
            continue
        if set(c['id'] for c in cases) != set(key['items']):
            issues.append({'code': 'suite_items_differ', 'where': arm['suite'], 'detail': 'every arm runs exactly the keyed items'})
        stripped = [{k: v for k, v in c.items() if k != 'seed_methods'} for c in cases]
        if reference is None:
            reference = (arm['suite'], stripped)
        elif stripped != reference[1]:
            issues.append({'code': 'arms_differ_beyond_intervention', 'where': f"{reference[0]} vs {arm['suite']}", 'detail': 'items must be identical'})
        for case in cases:
            entry = key['items'].get(case['id'], {})
            expected = entry.get('seedNames', {}).get(arm['label'], [])
            if case['kind'] != 'general':
                issues.append({'code': 'case_kind', 'where': case['id'], 'detail': 'the runner runs only kind "general" under arm A'})
            seed_path = case.get('seed_methods')
            if bool(seed_path) != bool(expected):
                issues.append({'code': 'seed_presence', 'where': f"{arm['suite']} {case['id']}", 'detail': f"arm {arm['label']}"})
            if seed_path:
                path = Path(seed_path)
                if not path.is_file() or not path.resolve().is_relative_to(suite.resolve()):
                    issues.append({'code': 'seed_path', 'where': f"{arm['suite']} {case['id']}", 'detail': 'seed outside its suite or missing'})
                    continue
                skills = [m['skill'] for m in json.loads(path.read_text())['methods']]
                if [skill_name(s) for s in skills] != expected:
                    issues.append({'code': 'seed_content', 'where': f"{arm['suite']} {case['id']}", 'detail': 'seed differs from the key'})
                for skill in skills:
                    for problem in skill_issues(skill):
                        issues.append({'code': 'seed_skill_invalid', 'where': f"{arm['suite']} {case['id']}", 'detail': problem})
                    issues += scan_public(skill, f"{arm['suite']} {case['id']} seed", tokens, names, entry, hints=False)
            issues += scan_public(case['turns'][0]['text'], f"{arm['suite']} {case['id']} prompt", tokens, names, entry)
            for spec in case['inputs']:
                path = suite / 'fixtures' / spec['fixture']
                if path.suffix.lower() in TEXT_EXT and path.is_file():
                    issues += scan_public(path.read_text(encoding='utf-8'), f"{arm['suite']} {spec['fixture']}", tokens, names, entry,
                                          authors=False, answers=False)
    for family, info in groups.get('families', {}).items():
        if info.get('directional') is not (info.get('G', 0) < groups.get('procedureMinimumGroups', RSI_MINIMUM_GROUPS)):
            issues.append({'code': 'groups_directional_flag', 'where': family, 'detail': ''})
    return {'issues': issues, 'arms': len(arms.get('arms', {})), 'items': len(key.get('items', {})), 'synthetic': record.get('synthetic')}


def scan_public(text, where, tokens, names, entry, *, hints=True, authors=True, answers=True):
    """The validate-time re-scan (answers inside inputs were decided at build time, with any curator allowance)."""
    found = set()
    text_n, words_n = norm(text), ' ' + norm_words(text) + ' '
    for token, what in tokens:
        if contains_token(text_n, token):
            found.add(what)
    for needle, what in names:
        if (authors or what != 'blind author') and f' {needle} ' in words_n:
            found.add(what)
    if hints:
        for hint in entry.get('forbiddenHints', []):
            if norm(hint).strip() and contains_token(text_n, norm(hint).strip()):
                found.add('method hint')
    if answers:
        for answer in entry.get('answers', []):
            if answer_leaks(text, answer):
                found.add(f'answer value {answer["name"]}')
    return [{'code': 'leak', 'where': where, 'detail': w} for w in sorted(found)]


# ------------------------------------------------------------------------------------------------------------- delivery


def delivery_state(record, item_code, prompt, inputs, expected, interventions):
    """Compare runner uploads and observed loads. No matching on answer text."""
    turns = record.get('turns') or []
    if record.get('infra') or not turns or turns[0].get('error'):
        return 'infra'
    if record.get('cell') != item_code or len(turns) != 1:
        return 'cell_mismatch'
    actual = [(i.get('to'), i.get('sha256'), i.get('status')) for i in record.get('inputs') or []]
    if not inputs or actual != [(name, digest, 200) for name, digest in inputs]:
        return 'input_mismatch'
    # cell.mjs appends this upload line. Remove the adaptation if the runner records the base prompt separately.
    attachment = '\n\n（附件已上传：' + '、'.join(name for name, _ in inputs) + '）'
    if turns[0].get('text') != prompt + attachment:
        return 'prompt_changed'
    seeded = record.get('seededMethods') or []
    loaded = {m.get('name') for m in ((turns[0].get('run') or {}).get('methodsLoaded') or
                                      (turns[0].get('methodObservation') or {}).get('methodsLoaded') or [])}
    if (not expected and seeded) or (loaded & interventions) - set(expected):
        return 'unexpected_seed'
    if not expected:
        return 'noInterventionAsExpected'
    if len(seeded) != len(expected):
        return 'seed_count_mismatch'
    return 'delivered' if set(expected) <= loaded else 'seed_not_loaded'


def delivery(out: Path, runs: Path) -> dict:
    """Count incomplete interventions separately from scientific errors. Inspect no solver answers."""
    issues = validate(out)['issues']
    if issues:
        raise Refusal(issues)
    key = json.loads((out / 'sealed' / 'key.json').read_text())
    arms = json.loads((out / 'sealed' / 'arms.json').read_text())
    report = {'schema': 'transfer-blind-delivery/1', 'buildDigest': key['buildDigest'], 'arms': {}, 'complete': True}
    interventions = {name for item in key['items'].values() for names in item['seedNames'].values() for name in names}
    if not key['items'] or not arms['arms']:
        raise Refusal([{'code': 'delivery_empty', 'where': 'sealed', 'detail': 'no cells to measure'}])
    for code, arm in sorted(arms['arms'].items()):
        suite = out / arm['suite']
        cases = json.loads((suite / 'cases.json').read_text())['cases']
        counts = dict.fromkeys(('delivered', 'noInterventionAsExpected', 'seed_not_loaded', 'seed_count_mismatch',
                                'unexpected_seed', 'prompt_changed', 'input_mismatch', 'cell_mismatch', 'infra', 'missing_record'), 0)
        cells = {}
        for case in cases:
            item_code = case['id']
            entry = key['items'][item_code]
            path = runs / code / 'records' / f'{item_code}-r1.json'
            inputs = [(i['to'], file_sha256(suite / 'fixtures' / i['fixture'])) for i in case['inputs']]
            try:
                record = json.loads(path.read_text())
                outcome = delivery_state(record, item_code, entry['prompt'], inputs, entry['seedNames'][arm['label']], interventions)
            except FileNotFoundError:
                outcome = 'missing_record'
            except (OSError, ValueError, TypeError, AttributeError, KeyError, IndexError):
                outcome = 'infra'
            if outcome not in ('noInterventionAsExpected', 'delivered'):
                report['complete'] = False
            counts[outcome] += 1
            cells[item_code] = outcome
        report['arms'][code] = {'label': arm['label'], 'counts': counts, 'cells': cells}
    return report


# ------------------------------------------------------------------------------------------------------------------ CLI


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.split('\n')[0])
    sub = parser.add_subparsers(dest='command', required=True)
    b = sub.add_parser('build')
    b.add_argument('--manifest', required=True, type=Path)
    b.add_argument('--out', required=True, type=Path)
    b.add_argument('--as-of')
    b.add_argument('--arms', default=','.join(DEFAULT_ARMS))
    b.add_argument('--replace', action='store_true')
    v = sub.add_parser('validate')
    v.add_argument('--build', required=True, type=Path)
    d = sub.add_parser('delivery')
    d.add_argument('--build', required=True, type=Path)
    d.add_argument('--runs', required=True, type=Path)
    args = parser.parse_args(argv)
    try:
        if args.command == 'build':
            result = build(args.manifest, args.out, args.as_of, [a.strip().upper() for a in args.arms.split(',') if a.strip()], args.replace)
        elif args.command == 'validate':
            result = validate(args.build)
            print(json.dumps(result, indent=1, ensure_ascii=False))
            return 3 if result['issues'] else 0
        else:
            result = delivery(args.build, args.runs)
    except Refusal as refusal:
        print(json.dumps({'status': 'refused', 'issues': refusal.issues}, indent=1, ensure_ascii=False))
        return 3
    print(json.dumps(result, indent=1, ensure_ascii=False))
    return 3 if result.get('complete') is False else 0


if __name__ == '__main__':
    sys.exit(main())
