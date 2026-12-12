from types import SimpleNamespace
from design_helpers import internal_record, settled_design
from services import task_service


def test_judge_relevance_only_removes_clearly_unrelated(monkeypatch):
    record=SimpleNamespace(title='Dialysis adherence study',abstract='Adult missed dialysis sessions',keywords=[],mesh_terms=[])
    cls=task_service.TaskService
    monkeypatch.setattr(cls,'_required_concept_groups',classmethod(lambda cls,q: []))
    monkeypatch.setattr(task_service,'judge_ask',lambda *args:None)
    assert cls._filter_relevant_records([record],{},'dialysis adherence') == [record]
    monkeypatch.setattr(task_service,'judge_ask',lambda *args:{'relation':'related'})
    assert cls._filter_relevant_records([record],{},'dialysis adherence') == [record]
    monkeypatch.setattr(task_service,'judge_ask',lambda *args:{'relation':'unrelated'})
    assert cls._filter_relevant_records([record],{},'dialysis adherence') == []


def test_study_design_keeps_authoritative_metadata():
    # A design the closed vocabulary names is never put to the judge, and the judge cannot change it.
    assert internal_record('Meta-analysis').study_design == 'Meta-analysis'
    assert internal_record('RCT').study_design == 'RCT'
    assert internal_record('RCT')._design_request is None
    assert settled_design(internal_record('', title='Randomized trial'), {'studyType': 'RCT'}) == 'RCT'
    assert settled_design(internal_record('RCT'), {'studyType': 'not-a-label'}) == 'RCT'
