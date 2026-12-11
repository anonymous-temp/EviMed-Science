from pathlib import Path


ROOT = Path(__file__).resolve().parents[1]


def test_pyproject_declares_supported_runtime_and_installable_cli() -> None:
    pyproject = (ROOT / "pyproject.toml").read_text(encoding="utf-8")

    assert 'requires-python = ">=3.10,<3.13"' in pyproject
    assert '[project.scripts]' in pyproject
    assert 'metaagent = "new_meta.main:main"' in pyproject
    assert '[project.optional-dependencies]' in pyproject
    assert 'test = [' in pyproject


def test_runtime_dependencies_do_not_pin_legacy_motor_stack() -> None:
    requirements = (ROOT / "requirements.txt").read_text(encoding="utf-8")

    assert "motor==2.5.1" not in requirements
    assert "pymongo==3.12.3" not in requirements
    assert "motor>=3.6,<4" in requirements
    assert "pymongo>=4.9,<5" in requirements
