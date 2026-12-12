"""CL-51: the template narrative never types an institution by a substring of its name (audit R-CLASS).

The institution paragraph of the offline template reports what was counted: the leader, the next three and the
share of the top five. It does not call an institution pharma, academic or clinical from a fragment of its name
("inc" is in "Princeton University", "health" in "Harvard T.H. Chan School of Public Health") and draws no
conclusion about the field's character from that typing.
"""

import pandas as pd
from hypothesis import example, given, settings, strategies as st

from bibliometric.insight import templates

NAMES = st.sampled_from([
    "Princeton University", "Lincoln Medical Center", "Harvard T.H. Chan School of Public Health", "Pfizer Inc",
    "Novo Nordisk A/S", "Mayo Clinic", "Peking Union Medical College Hospital", "北京大学", "Roche Ltd",
    "University of Oxford", "Health Canada", "Institute of Cancer Research",
])
TYPING_PHRASES = (
    "pharmaceutical", "industry", "academic", "clinical center", "translational", "landscape",
    "制药", "产业", "学术机构", "临床中心", "产学研",
)


def _stats(names):
    frame = pd.DataFrame({"institutions": names, "count": list(range(len(names) + 10, 10, -1))})
    return {"top_institutions": frame}


@settings(max_examples=200, deadline=None)
@given(names=st.lists(NAMES, min_size=2, max_size=8, unique=True))
@example(names=["Princeton University", "Lincoln Medical Center", "Harvard T.H. Chan School of Public Health"])
def test_CL_51_institutions_are_reported_by_count_never_typed_by_name(names):
    for build in (templates.template_results_institutions, templates.template_results_institutions_zh):
        text = build(_stats(names))
        assert names[0] in text
        assert not any(phrase in text for phrase in TYPING_PHRASES)
        # The paragraph is the counted facts only: leader, the next three, the top-five total.
        assert str(int(sum(range(len(names) + 10, 10, -1)[:5]))) in text.replace(" ", "")
