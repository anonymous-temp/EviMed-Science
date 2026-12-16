"""Deterministic requested-vs-applied scope audit per pharmacovigilance data source.

Every job request may name drug aliases, FAERS role codes (PS/SS/C/I),
administration routes, study/background date windows and an optional indication.
Different data sources enforce different subsets of those filters:

- Frozen report-level FAERS snapshots (JSON or SQLite v2/v3) carry ``role_code``
  and ``route`` on the same drug row that carries the drug name, so role and
  route bind to the exact matched drug object and PS is isolated from SS.
- Live openFDA ``drug/event.json`` aggregates cannot separate PS from SS
  (``drugcharacterization:1`` merges both), flatten ``patient.drug[]`` arrays so
  name/role/route cannot bind to the same drug object, and reject non-ASCII
  aliases with HTTP 400.
- A source without role or route support must report those filters under
  ``unsupported`` and never under ``applied``.

This module produces one canonical, machine-readable record consumed by
``AnalysisResult``, ``signal-provenance.json``, ``result.json``, and
``ServiceContext.compute_signals``.
"""

from __future__ import annotations

from collections.abc import Sequence
from dataclasses import dataclass
from typing import Any

from safety_agent.normalize.routes import resolve_routes
from safety_agent.openfda.queries import (
    characterization_roles,
    openfda_search_name,
    role_filter_codes,
)

ALL_FAERS_ROLES: frozenset[str] = frozenset({"PS", "SS", "C", "I"})
_VALID_ROLES = ALL_FAERS_ROLES


@dataclass(frozen=True)
class SourceCapabilities:
    """Declarative filter capabilities of one adverse-event data source."""

    source: str
    supports_role_filter: bool
    separates_ps_ss: bool
    binds_role_to_same_drug_object: bool
    supports_route_filter: bool
    binds_route_to_same_drug_object: bool
    supports_non_latin_aliases: bool
    supports_indication_stratum: bool


def frozen_faers_capabilities(*, supports_route_filter: bool = True) -> SourceCapabilities:
    return SourceCapabilities(
        source="frozen_faers",
        supports_role_filter=True,
        separates_ps_ss=True,
        binds_role_to_same_drug_object=True,
        supports_route_filter=supports_route_filter,
        binds_route_to_same_drug_object=supports_route_filter,
        supports_non_latin_aliases=True,
        supports_indication_stratum=False,
    )


def openfda_live_capabilities(*, supports_role_filter: bool = True) -> SourceCapabilities:
    return SourceCapabilities(
        source="openfda_live",
        supports_role_filter=supports_role_filter,
        separates_ps_ss=False,
        binds_role_to_same_drug_object=False,
        supports_route_filter=True,
        binds_route_to_same_drug_object=False,
        supports_non_latin_aliases=False,
        supports_indication_stratum=True,
    )


def _clean_list(values: Sequence[str] | None) -> list[str]:
    if not values:
        return []
    return list(dict.fromkeys(str(item).strip() for item in values if str(item).strip()))


def _clean_roles(roles: frozenset[str] | set[str] | Sequence[str] | None) -> list[str]:
    if not roles:
        return []
    cleaned = sorted({str(role).strip().upper() for role in roles if str(role).strip()})
    unknown = set(cleaned) - _VALID_ROLES
    if unknown:
        raise ValueError(f"invalid FAERS role codes: {sorted(unknown)}")
    return cleaned


def build_scope_audit(
    capabilities: SourceCapabilities,
    *,
    drug_query: str,
    drug_normalized: str,
    requested_aliases: Sequence[str] = (),
    requested_roles: frozenset[str] | set[str] | Sequence[str] | None = None,
    requested_routes: Sequence[str] = (),
    study_date_from: str | None = None,
    study_date_to: str | None = None,
    background_date_from: str | None = None,
    background_date_to: str | None = None,
    indication: str | None = None,
    drug_field_used: str | None = None,
) -> dict[str, Any]:
    """Build a deterministic requested/applied/unsupported scope record for one source."""
    aliases = _clean_list(requested_aliases)
    roles = _clean_roles(requested_roles)
    routes = [item.casefold() for item in _clean_list(requested_routes)]
    route_codes = list(resolve_routes(routes)) if routes else []

    effective_bg_from = background_date_from or study_date_from
    effective_bg_to = background_date_to or study_date_to

    role_filter_requested = bool(roles) and set(roles) < ALL_FAERS_ROLES
    route_filter_requested = bool(routes)

    requested: dict[str, Any] = {
        "drug": drug_query,
        "drugNormalized": drug_normalized,
        "drugAliases": aliases,
        "suspectRoles": roles,
        "sameDrugObjectRole": role_filter_requested,
        "administrationRoutes": routes,
        "administrationRouteCodes": route_codes,
        "sameDrugObjectRoute": route_filter_requested,
        "studyDateFrom": study_date_from,
        "studyDateTo": study_date_to,
        "backgroundDateFrom": effective_bg_from,
        "backgroundDateTo": effective_bg_to,
    }
    if indication is not None:
        requested["indication"] = indication

    unsupported: list[dict[str, Any]] = []

    # 1) Drug roles
    applied_roles: list[str] | None
    applied_role_codes: list[str] | None = None
    if not role_filter_requested:
        applied_roles = sorted(ALL_FAERS_ROLES)
        suspect_binding = "target_name_only"
        same_drug_object_role = False
    elif not capabilities.supports_role_filter:
        applied_roles = None
        suspect_binding = "target_name_only"
        same_drug_object_role = False
        unsupported.append(
            {
                "filter": "suspectRoles",
                "code": "role_filter_unsupported",
                "source": capabilities.source,
                "requested": roles,
                "applied": None,
                "reason": (
                    f"{capabilities.source} does not support drug role filtering; "
                    "suspectRoles was not applied"
                ),
            }
        )
    else:
        if capabilities.separates_ps_ss:
            applied_roles = list(roles)
        else:
            char_codes = role_filter_codes(set(roles))
            applied_role_codes = list(char_codes)
            applied_roles = (
                characterization_roles(char_codes)
                if char_codes
                else sorted(ALL_FAERS_ROLES)
            )
            if set(applied_roles) != set(roles):
                unsupported.append(
                    {
                        "filter": "suspectRoles",
                        "code": "role_ps_ss_not_separable",
                        "source": capabilities.source,
                        "requested": roles,
                        "applied": applied_roles,
                        "reason": (
                            f"{capabilities.source} merges primary suspect (PS) and "
                            "secondary suspect (SS) under drugcharacterization=1 and "
                            "cannot isolate PS-only or SS-only cohorts"
                        ),
                    }
                )
        if capabilities.binds_role_to_same_drug_object:
            suspect_binding = "same_drug_object"
            same_drug_object_role = True
        else:
            suspect_binding = "report_contains_suspect_approximation"
            same_drug_object_role = False
            unsupported.append(
                {
                    "filter": "suspectRoleBinding",
                    "code": "same_drug_object_role_unsupported",
                    "source": capabilities.source,
                    "requested": "same_drug_object",
                    "applied": suspect_binding,
                    "reason": (
                        f"{capabilities.source} flattens patient.drug[] arrays and cannot "
                        "bind drug name and role to the same drug object"
                    ),
                }
            )

    # 2) Administration routes
    applied_routes: list[str] | None
    applied_route_codes: list[str] | None
    if not route_filter_requested:
        applied_routes = []
        applied_route_codes = []
        route_binding = "none"
        same_drug_object_route = False
    elif not capabilities.supports_route_filter:
        applied_routes = None
        applied_route_codes = None
        route_binding = "none"
        same_drug_object_route = False
        unsupported.append(
            {
                "filter": "administrationRoutes",
                "code": "route_filter_unsupported",
                "source": capabilities.source,
                "requested": routes,
                "applied": None,
                "reason": (
                    f"{capabilities.source} does not support administration route filtering; "
                    "administrationRoutes was not applied"
                ),
            }
        )
    else:
        applied_routes = list(routes)
        applied_route_codes = list(route_codes)
        if capabilities.binds_route_to_same_drug_object:
            route_binding = "same_drug_object"
            same_drug_object_route = True
        else:
            route_binding = "report_contains_route_approximation"
            same_drug_object_route = False
            unsupported.append(
                {
                    "filter": "administrationRouteBinding",
                    "code": "same_drug_object_route_unsupported",
                    "source": capabilities.source,
                    "requested": "same_drug_object",
                    "applied": route_binding,
                    "routes": routes,
                    "routeCodes": route_codes,
                    "reason": (
                        f"{capabilities.source} flattens patient.drug[] arrays and cannot "
                        "bind drug name and administration route to the same drug object"
                    ),
                }
            )

    # 3) Drug aliases
    if capabilities.supports_non_latin_aliases:
        applied_aliases = list(aliases)
    else:
        applied_aliases = [
            alias for alias in aliases if openfda_search_name(alias) is not None
        ]
        unsearchable = [
            alias for alias in aliases if openfda_search_name(alias) is None
        ]
        if unsearchable:
            unsupported.append(
                {
                    "filter": "drugAliases",
                    "code": "non_latin_aliases_unsupported",
                    "source": capabilities.source,
                    "requested": unsearchable,
                    "applied": [],
                    "reason": (
                        f"{capabilities.source} rejects non-ASCII search terms; "
                        "non-Latin drug aliases could not be queried"
                    ),
                }
            )

    # 4) Optional same-indication stratum
    applied_indication: str | None = None
    if indication is not None:
        if not capabilities.supports_indication_stratum:
            unsupported.append(
                {
                    "filter": "indication",
                    "code": "indication_stratum_unsupported",
                    "source": capabilities.source,
                    "requested": indication,
                    "applied": None,
                    "reason": f"{capabilities.source} does not compute a same-indication stratum",
                }
            )
        elif openfda_search_name(indication) is None:
            unsupported.append(
                {
                    "filter": "indication",
                    "code": "non_latin_indication_unsupported",
                    "source": capabilities.source,
                    "requested": indication,
                    "applied": None,
                    "reason": f"{capabilities.source} cannot query a non-Latin indication term",
                }
            )
        else:
            applied_indication = indication

    applied: dict[str, Any] = {
        "drugNormalized": drug_normalized,
        "drugFieldUsed": drug_field_used,
        "drugAliases": applied_aliases,
        "suspectRoles": applied_roles,
        **({"suspectRoleCodes": applied_role_codes} if applied_role_codes is not None else {}),
        "suspectBinding": suspect_binding,
        "sameDrugObjectRole": same_drug_object_role,
        "administrationRoutes": applied_routes,
        "administrationRouteCodes": applied_route_codes,
        "routeBinding": route_binding,
        "sameDrugObjectRoute": same_drug_object_route,
        "studyDateFrom": study_date_from,
        "studyDateTo": study_date_to,
        "backgroundDateFrom": effective_bg_from,
        "backgroundDateTo": effective_bg_to,
    }
    if indication is not None:
        applied["indication"] = applied_indication

    per_source: dict[str, Any] = {
        "source": capabilities.source,
        "requested": requested,
        "applied": applied,
        "unsupported": unsupported,
        "exact": len(unsupported) == 0,
    }
    return {
        **per_source,
        "sources": {capabilities.source: per_source},
    }
