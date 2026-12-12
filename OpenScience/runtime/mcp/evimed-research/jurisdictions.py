"""One alias table for the regulatory jurisdictions the research tools know.

A jurisdiction is a closed vocabulary (a registry), not open language: the
person's wording is folded to its letters/ideographs and looked up here. The
label search, the label connectors and the label-comparison compiler all
read this one table, so "China (NMPA)", "NMPA" and "中国" are the same place
everywhere.
"""

import re

REGISTRY_LABELS = {
    "nmpa": "China (NMPA)",
    "fda": "United States (FDA)",
    "ema": "European Union (EMA)",
    "pmda": "Japan (PMDA)",
}
ALIASES = {
    "nmpa": {"cn", "china", "chinanmpa", "nmpa", "中国", "中國", "中华人民共和国", "中华人民共和国国家药品监督管理局"},
    "fda": {"us", "usa", "unitedstates", "unitedstatesfda", "fda", "美国", "美國", "美国fda"},
    "ema": {"eu", "europeanunion", "europeanunionema", "ema", "欧盟", "歐盟"},
    "pmda": {"jp", "japan", "japanpmda", "pmda", "日本"},
}


def fold(text):
    """Letters, digits and Chinese ideographs only, case-folded."""
    return re.sub(r"[^a-z0-9一-鿿]+", "", str(text or "").casefold())


def registry_key(text):
    """The registry key ("nmpa", "fda", "ema", "pmda") a wording names, else None."""
    folded = fold(text)
    if not folded:
        return None
    for key, values in ALIASES.items():
        if folded in values:
            return key
    return None


def same_jurisdiction(left, right):
    """True when two wordings name the same place: one registry key, or the same folded text."""
    left_key, right_key = registry_key(left), registry_key(right)
    if left_key or right_key:
        return left_key == right_key
    return fold(left) == fold(right)
