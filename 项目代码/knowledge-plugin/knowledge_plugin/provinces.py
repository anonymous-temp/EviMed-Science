"""Province codes for mainland Chinese source organizations."""

import re

PROVINCES = {
    "BJ": "北京", "TJ": "天津", "HE": "河北", "SX": "山西", "NM": "内蒙古",
    "LN": "辽宁", "JL": "吉林", "HL": "黑龙江", "SH": "上海", "JS": "江苏",
    "ZJ": "浙江", "AH": "安徽", "FJ": "福建", "JX": "江西", "SD": "山东",
    "HA": "河南", "HB": "湖北", "HN": "湖南", "GD": "广东", "GX": "广西",
    "HI": "海南", "CQ": "重庆", "SC": "四川", "GZ": "贵州", "YN": "云南",
    "XZ": "西藏", "SN": "陕西", "GS": "甘肃", "QH": "青海", "NX": "宁夏",
    "XJ": "新疆", "BT": "新疆生产建设兵团",
}

_REGULATOR_ID = re.compile(r"cn-([a-z]{2})-(?:mpa|nhc)-")


def regulator_province(source_id: str) -> str | None:
    """Read the province from a provincial regulator's registry ID."""
    if source_id == "nmpa-gd-mirror":
        return "GD"
    match = _REGULATOR_ID.match(source_id)
    if match:
        code = match[1].upper()
        if code in PROVINCES:
            return code
    return None
