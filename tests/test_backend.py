import sys
from pathlib import Path

from fastapi.testclient import TestClient

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

import server  # noqa: E402


def test_health_endpoint() -> None:
    client = TestClient(server.app)
    res = client.get("/api/health")
    assert res.status_code == 200
    data = res.json()
    assert data["ok"] is True
    assert "geminiConfigured" in data
    assert "modelsLoaded" in data


def test_reconstruct_requires_files() -> None:
    client = TestClient(server.app)
    res = client.post("/api/reconstruct")
    assert res.status_code == 422


def test_prompt_requires_instruction() -> None:
    client = TestClient(server.app)
    res = client.post("/api/prompt", json={"instruction": "", "scene": {}})
    assert res.status_code == 400


def test_presets_endpoint() -> None:
    client = TestClient(server.app)
    res = client.get("/api/presets")
    assert res.status_code == 200
    ids = [p["id"] for p in res.json()["presets"]]
    assert ids == ["terrace", "sloped", "shed"]
