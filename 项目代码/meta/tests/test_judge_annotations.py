from new_meta.agents import screening_agent


def test_evidence_role_uses_only_closed_roles(monkeypatch):
    monkeypatch.setattr(screening_agent,'judge_ask',lambda *args:{'role':'secondary_analysis'})
    classify=screening_agent.ScreeningAgent._classify_full_text_evidence_role
    assert classify({'title':'Primary trial report'}) == 'secondary_analysis'
    monkeypatch.setattr(screening_agent,'judge_ask',lambda *args:{'role':'excluded'})
    assert classify({'title':'Primary trial report'}) == 'primary_publication'
