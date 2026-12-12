"""openFDA ``search`` clause builders for drug/event.json and drug/label.json.

openFDA drug/event requires fully qualified field paths — e.g.
``patient.drug.medicinalproduct``; a bare ``medicinalproduct:...`` query
returns 404 NOT_FOUND even when matching reports exist. All builders here
emit the qualified form.

Clause values are double-quoted and escaped exactly like the OpenScience
evimed-research connector (``_openfda_search`` in public_sources.py), and
clauses are joined with ``" AND "`` so urlencode can keep the boolean
operator semantics (spaces encode as ``+`` once; embedding literal ``+``
here would turn into ``%2B`` and search for a literal ``+AND+`` token).
"""

from __future__ import annotations

import math
import unicodedata
from dataclasses import dataclass, replace
from datetime import date

from safety_agent.core.exceptions import SafetyAgentError
from safety_agent.normalize.routes import resolve_routes

#: Fully qualified drug/event.json field paths (openFDA FAERS schema).
FIELD_DRUG = "patient.drug.medicinalproduct"
FIELD_REACTION = "patient.reaction.reactionmeddrapt"
FIELD_RECEIVE_DATE = "receivedate"
FIELD_SERIOUSNESS_DEATH = "seriousnessdeath"
FIELD_SERIOUSNESS_LIFE_THREATENING = "seriousnesslifethreatening"
FIELD_SERIOUSNESS_HOSPITALIZATION = "seriousnesshospitalization"
FIELD_SERIOUSNESS_DISABLING = "seriousnessdisabling"
FIELD_SERIOUSNESS_CONGENITAL_ANOMALY = "seriousnesscongenitalanomali"
FIELD_SERIOUSNESS_OTHER = "seriousnessother"
FIELD_PATIENT_AGE = "patient.patientonsetage"
FIELD_PATIENT_AGE_UNIT = "patient.patientonsetageunit"

#: Standardized drug-name field (openFDA enrichment). NOTE: values are
#: stored as uppercase salt forms ("ATORVASTATIN CALCIUM") and the field is
#: only populated for a subset of reports (47.7% of atorvastatin's, measured
#: 2026-12-10), so ``.exact`` is unusable and coverage is partial: the live
#: exposure set is the union of this field, the reporter-supplied active
#: substance and the product name (see LiveDrugScope).
FIELD_DRUG_GENERIC = "patient.drug.openfda.generic_name"
#: The reporter-supplied active-substance field; a second route to the ingredient.
FIELD_DRUG_ACTIVESUBSTANCE = "patient.drug.activesubstance.activesubstancename"

#: Drug-role field. The raw-FAERS name is ``role_cod``, but openFDA does
#: NOT expose it (verified 404); the documented equivalent is
#: ``drugcharacterization`` (1=Suspect, 2=Concomitant, 3=Interacting).
#: Important: value 1 lumps primary AND secondary suspect, so a
#: "PS-only" filter through openFDA is an approximation of raw-FAERS
#: role_cod=PS (documented in the report limitations).
FIELD_DRUG_CHARACTERIZATION = "patient.drug.drugcharacterization"
FIELD_DRUG_ROUTE = "patient.drug.drugadministrationroute"
#: The indication a reporter gave for a drug entry (MedDRA PT text, English).
#: Searched tokenized as a phrase: case-insensitive, and the phrase may sit
#: inside a longer indication ("prostate cancer" also matches "metastatic
#: prostate cancer"). openFDA flattens ``patient.drug[]``, so the match is
#: report-level: some drug entry in the report lists the indication.
FIELD_DRUG_INDICATION = "patient.drug.drugindication"

#: Exact-match variants used by ``count`` queries.
FIELD_DRUG_EXACT = FIELD_DRUG + ".exact"
FIELD_REACTION_EXACT = FIELD_REACTION + ".exact"

#: Drug-name query modes.
DRUG_FIELD_MEDICINALPRODUCT = "medicinalproduct"
DRUG_FIELD_OPENFDA_GENERIC = "openfda_generic"
DRUG_FIELD_ACTIVESUBSTANCE = "activesubstance"
#: The default live exposure set: generic_name OR activesubstancename OR
#: medicinalproduct (aliases and brand names ride on medicinalproduct).
DRUG_FIELD_UNION = "union"
LIVE_DRUG_FIELDS = (
    DRUG_FIELD_OPENFDA_GENERIC,
    DRUG_FIELD_ACTIVESUBSTANCE,
    DRUG_FIELD_MEDICINALPRODUCT,
)

_OUTCOME_FIELDS = {
    "death": FIELD_SERIOUSNESS_DEATH,
    "life_threatening": FIELD_SERIOUSNESS_LIFE_THREATENING,
    "hospitalization": FIELD_SERIOUSNESS_HOSPITALIZATION,
    "disabling": FIELD_SERIOUSNESS_DISABLING,
    "congenital_anomaly": FIELD_SERIOUSNESS_CONGENITAL_ANOMALY,
    "other": FIELD_SERIOUSNESS_OTHER,
}


def quoted_term(field_path: str, term: str) -> str:
    """``field:"term"`` with openFDA escaping of quotes and backslashes."""
    cleaned = " ".join(term.split())
    if not cleaned:
        raise SafetyAgentError("openFDA search term must not be empty")
    escaped = cleaned.replace("\\", "\\\\").replace('"', '\\"')
    return f'{field_path}:"{escaped}"'


def drug_clause(drug: str, *, field: str = DRUG_FIELD_MEDICINALPRODUCT) -> str:
    """Drug-name search clause.

    ``medicinalproduct``: raw reporter-supplied name (brand/salt variants
    scattered across spellings). ``openfda_generic``: tokenized match on
    the standardized generic-name field — closer to the WHO-DD substance
    level used by published FAERS studies. ``activesubstance``: the
    reporter-supplied active substance. The tokenized form is used
    deliberately: ``.exact`` matches the whole stored string, so
    ``generic_name.exact:"metformin"`` misses "METFORMIN HYDROCHLORIDE"
    (verified empirically). (``.exact`` is not case-sensitive: measured on the
    reaction field 2026-12-10, "fatigue", "FATIGUE" and "Fatigue" all count
    779,364.)
    """
    if field == DRUG_FIELD_OPENFDA_GENERIC:
        return quoted_term(FIELD_DRUG_GENERIC, drug)
    if field == DRUG_FIELD_ACTIVESUBSTANCE:
        return quoted_term(FIELD_DRUG_ACTIVESUBSTANCE, drug)
    if field != DRUG_FIELD_MEDICINALPRODUCT:
        raise SafetyAgentError(
            f"unsupported drug field {field!r}; expected one of {list(LIVE_DRUG_FIELDS)}"
        )
    return quoted_term(FIELD_DRUG, drug)


#: FAERS ROLE_COD -> openFDA drugcharacterization. PS and SS share code 1.
_ROLE_CHARACTERIZATION = {"PS": "1", "SS": "1", "C": "2", "I": "3"}
_CHARACTERIZATION_ROLES = {"1": ("PS", "SS"), "2": ("C",), "3": ("I",)}


def characterization_codes(role_codes: frozenset[str] | set[str]) -> tuple[str, ...]:
    """drugcharacterization codes covering the requested FAERS roles."""
    unknown = {role.upper() for role in role_codes} - set(_ROLE_CHARACTERIZATION)
    if not role_codes or unknown:
        raise SafetyAgentError(
            f"invalid FAERS role codes {sorted(role_codes)}; expected PS, SS, C or I"
        )
    return tuple(sorted({_ROLE_CHARACTERIZATION[role.upper()] for role in role_codes}))


def role_filter_codes(role_codes: frozenset[str] | set[str]) -> tuple[str, ...]:
    """Codes to filter on for the requested roles; () when they are all four,
    since every drug entry then qualifies and there is nothing to filter."""
    codes = characterization_codes(role_codes)
    return () if len(codes) == len(_CHARACTERIZATION_ROLES) else codes


def characterization_roles(codes: tuple[str, ...]) -> list[str]:
    """The FAERS roles a drugcharacterization filter actually selects."""
    return [role for code in codes for role in _CHARACTERIZATION_ROLES[code]]


def characterization_clause(codes: tuple[str, ...]) -> str:
    clauses = [f"{FIELD_DRUG_CHARACTERIZATION}:{code}" for code in codes]
    return clauses[0] if len(clauses) == 1 else "(" + " OR ".join(clauses) + ")"


def route_clause(route_code: str) -> str:
    """ICH E2B route code on a drug entry (for example 048=oral)."""
    return quoted_term(FIELD_DRUG_ROUTE, route_code)


def openfda_search_name(name: str) -> str | None:
    """The form of a drug name openFDA can search, or None.

    openFDA answers HTTP 400 "Search not supported" to any non-ASCII term
    (verified 2026-09-27 on "泰瑞沙" and on "tagrissö"), and FAERS stores
    product names in Latin script. A Latin name with diacritics is folded to
    ASCII; a name in another script (CJK, Cyrillic, Greek) has no searchable
    form and returns None — it stays in the request for the reader, never in
    a query.
    """
    decomposed = unicodedata.normalize("NFKD", " ".join(name.split()))
    folded = "".join(char for char in decomposed if not unicodedata.combining(char))
    if not folded.strip() or not folded.isascii():
        return None
    return folded


@dataclass(frozen=True)
class LiveDrugScope:
    """The target-drug predicate as live openFDA can express it.

    One construction for every live query (pipeline and signal endpoint), so
    the drug marginal, the joint counts and the overview aggregations share
    one report set. Report-level only: openFDA flattens ``patient.drug[]``,
    so name, role and route may match three different drug entries.

    ``role_codes`` None means no role filter. ``routes`` are the requested
    route names or codes; they are resolved to ICH E2B codes here, because
    openFDA stores codes and a route name matches nothing.
    """

    drug_name: str
    aliases: tuple[str, ...] = ()
    role_codes: frozenset[str] | None = None
    routes: tuple[str, ...] = ()
    date_from: date | str | None = None
    date_to: date | str | None = None

    @property
    def characterization(self) -> tuple[str, ...]:
        """drugcharacterization codes to filter on; () = no role filter."""
        return () if self.role_codes is None else role_filter_codes(self.role_codes)

    @property
    def route_codes(self) -> tuple[str, ...]:
        try:
            return resolve_routes(self.routes)
        except ValueError as exc:
            raise SafetyAgentError(str(exc)) from exc

    def names(self, field: str) -> tuple[str, ...]:
        """Searchable names for ``field``; aliases ride medicinalproduct only.

        With the generic-name field the aliases still reach the query: see
        ``name_clause``, which ORs the generic clause with a medicinalproduct
        clause over the name and its aliases."""
        requested = (
            (self.drug_name, *self.aliases)
            if field in (DRUG_FIELD_MEDICINALPRODUCT, DRUG_FIELD_UNION)
            else (self.drug_name,)
        )
        forms = (openfda_search_name(name) for name in requested)
        return tuple(dict.fromkeys(form for form in forms if form))

    @property
    def unsearchable_aliases(self) -> tuple[str, ...]:
        return tuple(name for name in self.aliases if openfda_search_name(name) is None)

    def field_clause(self, field: str) -> str:
        """The names searched on one field alone (no alias spill-over), for coverage."""
        names = self.names(field)
        if not names:
            raise SafetyAgentError(
                f"drug name {self.drug_name!r} has no Latin-script form openFDA can search"
            )
        clauses = list(dict.fromkeys(drug_clause(name, field=field) for name in names))
        return clauses[0] if len(clauses) == 1 else "(" + " OR ".join(clauses) + ")"

    def name_clause(self, field: str = DRUG_FIELD_UNION) -> str:
        if field == DRUG_FIELD_UNION:
            # The exposure set: a report counts when any of the three name
            # fields names the drug. No field has to come back empty before
            # another is tried (H3, 2026-12-10 review).
            if not self.names(field):
                raise SafetyAgentError(
                    f"drug name {self.drug_name!r} has no Latin-script form openFDA can search"
                )
            clauses = [
                drug_clause(name, field=each)
                for each in LIVE_DRUG_FIELDS
                for name in self.names(each)
            ]
            clauses = list(dict.fromkeys(clauses))
            return clauses[0] if len(clauses) == 1 else "(" + " OR ".join(clauses) + ")"
        names = self.names(field)
        if not names:
            raise SafetyAgentError(
                f"drug name {self.drug_name!r} has no Latin-script form openFDA can search"
            )
        clauses = [drug_clause(name, field=field) for name in names]
        if field == DRUG_FIELD_OPENFDA_GENERIC and self.aliases:
            # The generic-name field holds the standardized name only. A brand
            # or code name the caller gave is a raw reporter-supplied name, so it
            # is searched on medicinalproduct: an alias is never dropped silently.
            clauses += [
                drug_clause(name, field=DRUG_FIELD_MEDICINALPRODUCT)
                for name in self.names(DRUG_FIELD_MEDICINALPRODUCT)
            ]
        clauses = list(dict.fromkeys(clauses))
        return clauses[0] if len(clauses) == 1 else "(" + " OR ".join(clauses) + ")"

    def filters(self) -> list[tuple[str, str]]:
        """(filter id, clause) in application order: role, route, date."""
        steps: list[tuple[str, str]] = []
        if self.characterization:
            steps.append(("role", characterization_clause(self.characterization)))
        if self.routes:
            steps.append(
                ("route", " OR ".join(route_clause(code) for code in self.route_codes))
            )
        if self.date_from is not None or self.date_to is not None:
            steps.append(("date", date_range_clause(self.date_from, self.date_to)))
        return steps

    def search(self, field: str = DRUG_FIELD_UNION, *, skip: tuple[str, ...] = ()) -> str:
        """The drug predicate; ``skip`` leaves out filters by id (role, route, date)."""
        return self._filtered(self.name_clause(field), skip)

    def _filtered(self, base: str, skip: tuple[str, ...] = ()) -> str:
        for filter_id, clause in self.filters():
            if filter_id in skip:
                continue
            base = f"({base}) AND ({clause})"
        return base

    def coverage_searches(self) -> dict[str, str]:
        """The scoped search of each name field alone, and of their union.

        The union is the exposure set; each field alone shows how much of it a
        single field would have caught (generic_name alone caught 47.7% of
        atorvastatin's reports, measured 2026-12-10).
        """
        searches = {
            field: self._filtered(self.field_clause(field))
            for field in LIVE_DRUG_FIELDS
            if self.names(field)
        }
        searches[DRUG_FIELD_UNION] = self.search(DRUG_FIELD_UNION)
        return searches

    def with_window(self, date_from: date | str | None, date_to: date | str | None) -> "LiveDrugScope":
        """The same predicate over another receive-date window."""
        return replace(self, date_from=date_from, date_to=date_to)


def reaction_clause(reaction_pt: str, *, exact: bool = False) -> str:
    """Reaction PT clause; ``exact`` matches the whole PT string through the
    ``.exact`` field (measured case-insensitive, 2026-12-10). The tokenized
    form matches any PT containing the words ("pain" also counts "back pain")."""
    return quoted_term(FIELD_REACTION_EXACT if exact else FIELD_REACTION, reaction_pt)


def indication_clause(indication: str) -> str:
    """Report-level restriction to reports in which some drug entry lists ``indication``."""
    return quoted_term(FIELD_DRUG_INDICATION, indication)


def reaction_any_clause(reaction_pts: list[str], *, exact: bool = False) -> str:
    """Parenthesized OR of several reaction PTs (e.g. multi-PT endpoints)."""
    pts = [pt for pt in (p.strip() for p in reaction_pts) if pt]
    if not pts:
        raise SafetyAgentError("reaction_any_clause needs at least one PT")
    if len(pts) == 1:
        return reaction_clause(pts[0], exact=exact)
    return "(" + " OR ".join(reaction_clause(pt, exact=exact) for pt in pts) + ")"


def date_range_clause(date_from: date | str | None, date_to: date | str | None) -> str:
    """receivedate:[YYYYMMDD TO YYYYMMDD]; open bounds default to FAERS span."""
    start = _yyyymmdd(date_from) if date_from else "20040101"
    end = _yyyymmdd(date_to) if date_to else date.today().strftime("%Y%m%d")
    if start > end:
        raise SafetyAgentError(f"invalid date range: {date_from} > {date_to}")
    return f"{FIELD_RECEIVE_DATE}:[{start} TO {end}]"


def age_years_range_clause(age_min: int | None, age_max: int | None) -> str:
    """Age range normalized across the ICH onset-age unit codes.

    ``patientonsetage`` is not intrinsically measured in years.  The paired
    ``patientonsetageunit`` field uses 800=decade, 801=year, 802=month,
    803=week, 804=day and 805=hour.  Each unit-specific branch below maps a
    non-overlapping whole-year interval back to the raw unit before the
    branches are ORed.  Decade-coded ages are necessarily approximate and
    are assigned by their decade's lower bound (for example, 7 -> 70 years).
    """
    if age_min is None and age_max is None:
        raise SafetyAgentError("age range needs at least one bound")
    lo = 0 if age_min is None else age_min
    hi = 150 if age_max is None else age_max
    if lo < 0 or hi < 0 or lo > hi:
        raise SafetyAgentError(f"invalid age range [{age_min}, {age_max}]")

    # Raw units per year.  The decade branch is handled as the reciprocal.
    unit_factors = (("801", 1), ("802", 12), ("803", 52), ("804", 365), ("805", 8760))
    branches: list[str] = []
    decade_lo = math.ceil(lo / 10)
    decade_hi = math.ceil((hi + 1) / 10) - 1
    if decade_lo <= decade_hi:
        branches.append(
            f"({FIELD_PATIENT_AGE_UNIT}:800 AND "
            f"{FIELD_PATIENT_AGE}:[{decade_lo} TO {decade_hi}])"
        )
    for unit, factor in unit_factors:
        raw_lo = lo * factor
        raw_hi = (hi + 1) * factor - 1
        branches.append(
            f"({FIELD_PATIENT_AGE_UNIT}:{unit} AND "
            f"{FIELD_PATIENT_AGE}:[{raw_lo} TO {raw_hi}])"
        )
    return "(" + " OR ".join(branches) + ")"


def outcome_clause(outcome: str) -> str:
    field_path = _OUTCOME_FIELDS.get(outcome.strip().lower())
    if field_path is None:
        raise SafetyAgentError(
            f"unsupported outcome {outcome!r}; expected one of {sorted(_OUTCOME_FIELDS)}"
        )
    return f"{field_path}:1"


def _yyyymmdd(value: date | str) -> str:
    if isinstance(value, date):
        return value.strftime("%Y%m%d")
    digits = value.replace("-", "")
    if len(digits) != 8 or not digits.isdigit():
        raise SafetyAgentError(f"invalid date {value!r}; expected YYYY-MM-DD or YYYYMMDD")
    return digits
