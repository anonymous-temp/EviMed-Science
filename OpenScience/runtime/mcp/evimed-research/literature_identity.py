"""Which literature records are one publication, decided the same way whatever order they arrive in.

Pure: no I/O, no clock, no imports of the connectors. Two callers use it: the EviMed index's own list
(`group`, which drops repeats inside one answer) and the merged default of literature_search (`match`,
which drops an index record PubMed already returned).

Hidden knowledge (audit 2026-12-12, `outputs/research-review-20261212/audit_probes.py`): the old rule
compared two records at a time — DOI when both had one, else PMID when both had one, else the title —
and kept the first record of each match in arrival order. That relation is not transitive. A record
with only a title matched two records carrying *different* PMIDs, so whichever arrived first absorbed
the other: one ordering kept two publications, another kept one, and a distinct PMID vanished. Here:

- an identifier (DOI, PMID) present on both sides decides: equal is one publication, different is two;
- records sharing an identifier and contradicting on none are one publication (a union, so order-free);
- a title joins records only when nothing it would join contradicts anything else it would join;
- a title-only record that matches several publications that disagree is kept, labelled `unresolved`,
  and names them; publications that share a title but disagree on an identifier are kept, labelled
  `conflict`, and name each other. Nothing is dropped on a guess.
"""

import re

_PUBMED_URL_PMID_RE = re.compile(r"pubmed\.ncbi\.nlm\.nih\.gov/(\d{1,9})(?:[/?#]|$)", re.IGNORECASE)
_DOI_URL_PREFIX_RE = re.compile(r"^(?:https?://(?:dx\.)?doi\.org/|doi:\s*)", re.IGNORECASE)


def title_key(title):
    """A title as the comparison reads it: case, punctuation and spacing do not tell two records apart."""
    return re.sub(r"[\W_]+", "", str(title or "").casefold())


def identity(item):
    """`(doi, pmid, title key)` of a literature item, each empty when it has none.

    The EviMed index carries a PubMed link and rarely a DOI, so the PMID is read from the link as well.
    """
    item = item if isinstance(item, dict) else {}
    doi = _DOI_URL_PREFIX_RE.sub("", str(item.get("doi") or "").strip()).casefold()
    pmid = str(item.get("pmid") or "").strip()
    if not pmid:
        found = _PUBMED_URL_PMID_RE.search(str(item.get("url") or ""))
        pmid = found.group(1) if found else ""
    return doi, pmid, title_key(item.get("title"))


def _identified(key):
    return bool(key[0] or key[1])


def conflicts(left, right):
    """Two identities that cannot be one publication: an identifier both carry, with different values."""
    return any(left[index] and right[index] and left[index] != right[index] for index in (0, 1))


def _shares_identifier(left, right):
    return any(left[index] and left[index] == right[index] for index in (0, 1))


def same(left, right):
    """One publication by identifier: one shared, none contradicted. A title alone never answers this."""
    return _shares_identifier(left, right) and not conflicts(left, right)


def _aggregate(identities):
    """The identifiers a group of records carries, as two sets."""
    identities = list(identities)
    return {key[0] for key in identities if key[0]}, {key[1] for key in identities if key[1]}


def _groups_conflict(left, right):
    return any(left[index] and right[index] and not (left[index] & right[index]) for index in (0, 1))


class _Union:
    def __init__(self, size):
        self.parent = list(range(size))

    def find(self, index):
        while self.parent[index] != index:
            self.parent[index] = self.parent[self.parent[index]]
            index = self.parent[index]
        return index

    def join(self, left, right):
        left, right = self.find(left), self.find(right)
        if left != right:
            # The smaller index leads, so the partition and its representatives are order-free.
            self.parent[max(left, right)] = min(left, right)

    def components(self, members):
        out = {}
        for index in members:
            out.setdefault(self.find(index), []).append(index)
        return list(out.values())


def _rank(identities, index):
    """Which member of a group represents it: the one carrying most identifiers, then DOI, then PMID, then
    its identity's text, then its place in the answer (the source's own ranking)."""
    doi, pmid, title = identities[index]
    return (-(bool(doi) + bool(pmid)), not doi, not pmid, doi, pmid, title, index)


def group(identities):
    """Decide which of `identities` (the `identity()` of each record, in the source's order) are one publication.

    Returns `(groups, labels)`: `groups` is a list of index lists, the first index of each the member to keep, each
    group in the place of its earliest member; `labels` maps a kept index to `{"status": "unresolved" | "conflict",
    "with": [kept indexes]}`. The partition and the labels do not depend on the order of the input; only which of
    several equally identified members is kept does, and then by the source's own ranking.
    """
    count = len(identities)
    links = _Union(count)
    for left in range(count):
        for right in range(left + 1, count):
            if same(identities[left], identities[right]):
                links.join(left, right)
    # A chain of shared identifiers can join records that contradict each other (A and B share a DOI, B and C a
    # PMID, A and C carry different PMIDs). Such a group is not one publication: each member stands alone and
    # names the others.
    strong, contested = [], []
    for members in links.components(range(count)):
        dois, pmids = _aggregate(identities[index] for index in members)
        if len(dois) > 1 or len(pmids) > 1:
            strong.extend([index] for index in members)
            contested.append(members)
        else:
            strong.append(members)
    # Titles next, over whole groups: every group sharing a title key with another is joined to it, and a joined
    # component is one publication only when none of its identified groups contradicts another.
    titled = _Union(len(strong))
    by_title = {}
    for position, members in enumerate(strong):
        for key in {identities[index][2] for index in members if identities[index][2]}:
            by_title.setdefault(key, []).append(position)
    for positions in by_title.values():
        for position in positions[1:]:
            titled.join(positions[0], position)
    groups, apart = [], []
    for component in titled.components(range(len(strong))):
        aggregates = {
            position: _aggregate(identities[index] for index in strong[position])
            for position in component if any(_identified(identities[index]) for index in strong[position])
        }
        identified = sorted(aggregates)
        if not any(
            _groups_conflict(aggregates[left], aggregates[right])
            for offset, left in enumerate(identified) for right in identified[offset + 1:]
        ):
            groups.append([index for position in component for index in strong[position]])
            continue
        # Kept apart. Bare groups (no identifier) of one title are one record among themselves.
        bare = {}
        for position in component:
            if position in aggregates:
                groups.append(list(strong[position]))
            else:
                bare.setdefault(identities[strong[position][0]][2], []).extend(strong[position])
        groups.extend(bare.values())
        apart.append(([strong[position] for position in identified], bare))
    # Each group in the place of its earliest member (the source's own ranking of that publication).
    groups = sorted((sorted(members, key=lambda index: _rank(identities, index)) for members in groups),
                    key=min)
    keeper = {index: members[0] for members in groups for index in members}
    named = {}
    for identified, bare in apart:
        keepers = [keeper[members[0]] for members in identified]
        for kept in keepers:
            named.setdefault(kept, set()).update(other for other in keepers if other != kept)
        for key, members in bare.items():
            candidates = sorted({
                keeper[group_members[0]] for group_members in identified
                if key in {identities[index][2] for index in group_members}
            })
            labels_key = keeper[members[0]]
            if candidates:
                named[("unresolved", labels_key)] = set(candidates)
    for members in contested:
        keepers = {keeper[index] for index in members}
        for kept in keepers:
            named.setdefault(kept, set()).update(other for other in keepers if other != kept)
    labels = {}
    for key, others in named.items():
        if not others:
            continue
        if isinstance(key, tuple):
            labels[key[1]] = {"status": "unresolved", "with": sorted(others)}
        else:
            labels[key] = {"status": "conflict", "with": sorted(others)}
    return groups, labels


def match(candidate, held):
    """How one record stands against a fixed list it may repeat (`held`, identities): `("same", index)` when an
    identifier or an unambiguous title says it is one of them, `("unresolved", [indexes])` when its title fits
    several that disagree with each other, `("new", None)` otherwise. Each candidate is judged on its own, so the
    order of the candidates cannot change any answer."""
    for index, other in enumerate(held):
        if same(candidate, other):
            return "same", index
    if not candidate[2]:
        return "new", None
    fits = [index for index, other in enumerate(held) if other[2] == candidate[2] and not conflicts(candidate, other)]
    if not fits:
        return "new", None
    aggregate = _aggregate([candidate] + [held[index] for index in fits])
    if len(aggregate[0]) > 1 or len(aggregate[1]) > 1:
        return "unresolved", fits
    return "same", fits[0]
