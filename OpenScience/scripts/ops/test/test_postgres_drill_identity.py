"""B1-2b: a restore-drill database recorded under another cluster identity is foreign, never a wedge."""
import importlib.util
import io
import json
from contextlib import redirect_stderr
from pathlib import Path
from unittest.mock import patch

from hypothesis import example, given, settings, strategies as st

SPEC = importlib.util.spec_from_file_location("postgres_backup", Path(__file__).parents[1] / "postgres-backup.py")
MODULE = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(MODULE)

digits = st.text(alphabet="0123456789", min_size=1, max_size=20)
identities = st.fixed_dictionaries({"database": st.just("evimed"), "databaseOid": digits, "systemIdentifier": digits})
recorded = st.one_of(st.none(), identities)
drills = st.from_regex(r"evimed_restore_[0-9]{8}T[0-9]{6}Z_[0-9a-f]{12}", fullmatch=True)


def settle(previous, identity):
    dropped = []
    stderr = io.StringIO()
    with patch.object(MODULE, "clear_drill", side_effect=lambda *args: dropped.append(args[3])), redirect_stderr(stderr):
        result = MODULE.settle_previous_drill(["docker"], "role", "evimed", previous, identity)
    return result, dropped, stderr.getvalue()


@settings(max_examples=200, deadline=None)
@given(drill=drills, before=recorded, now=identities)
# The 2026-12-10 case: the drill was recorded on the old cluster, the data now lives on a new one.
@example(drill="evimed_restore_20261210T023000Z_0123456789ab",
         before={"database": "evimed", "databaseOid": "16384", "systemIdentifier": "7000000000000000001"},
         now={"database": "evimed", "databaseOid": "16384", "systemIdentifier": "7000000000000000002"})
def test_B1_2b_a_drill_under_another_identity_is_foreign_and_never_raises(drill, before, now):
    previous = {"status": "failed", "drillDatabase": drill, "sourceIdentity": before, "cleanupFailed": True,
                "lastSuccessAt": "2026-12-09T02:30:00Z"}
    result, dropped, stderr = settle(previous, now)
    # The drill is forgotten either way and the rest of the state is kept.
    assert result["drillDatabase"] is None and result["cleanupFailed"] is False
    assert result["sourceIdentity"] == now and result["lastSuccessAt"] == previous["lastSuccessAt"]
    if before == now:
        assert dropped == [drill] and stderr == ""
    else:
        assert dropped == []
        notice = json.loads(stderr)
        assert notice["notice"] == "postgres_restore_drill_foreign" and notice["drillDatabase"] == drill


@settings(max_examples=50, deadline=None)
@given(before=recorded, now=identities)
def test_B1_2b_no_recorded_drill_changes_nothing(before, now):
    previous = {"status": "ok", "drillDatabase": None, "sourceIdentity": before}
    result, dropped, stderr = settle(previous, now)
    assert result is previous and dropped == [] and stderr == ""
