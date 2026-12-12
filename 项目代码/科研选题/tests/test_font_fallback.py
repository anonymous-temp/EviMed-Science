"""CI-FONT (2026-12-11): a font file FreeType cannot open must not fail the import of the engine.

On a CI runner the first path whose name contained "noto" was a face matplotlib could not load, and
`fontManager.addfont` raised at import time, so every test module that imports the analysis modules failed at
collection (and a container with such a file would not start). Every candidate is now tried in order.
"""
from pathlib import Path

import pytest
from hypothesis import given, settings, strategies as st

matplotlib = pytest.importorskip("matplotlib")
from matplotlib import font_manager as fm  # noqa: E402

from modules import new_analysis_modules as modules  # noqa: E402

GOOD_FONT = fm.findfont("DejaVu Sans")


@settings(max_examples=60, deadline=None)
@given(garbage=st.lists(st.binary(min_size=0, max_size=64), min_size=0, max_size=4), good_last=st.booleans())
def test_CI_FONT_the_first_loadable_candidate_is_used_and_an_unloadable_one_never_raises(tmp_path_factory, garbage, good_last):
    directory = tmp_path_factory.mktemp("fonts")
    paths = []
    for index, content in enumerate(garbage):
        path = Path(directory) / f"NotoBroken{index}.ttf"
        path.write_bytes(content)
        paths.append(str(path))
    paths.append(str(Path(directory) / "missing-noto.ttf"))
    if good_last:
        paths.append(GOOD_FONT)
    name = modules._register_first_loadable_font(paths)
    assert name == ("DejaVu Sans" if good_last else None)


def test_CI_FONT_no_candidate_at_all_is_none():
    assert modules._register_first_loadable_font([]) is None
