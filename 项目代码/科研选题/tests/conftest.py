"""Make the service root and the platform's shared service kit (项目代码/service-kit) importable."""

import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
sys.path.insert(0, str(ROOT.parent / "service-kit"))
