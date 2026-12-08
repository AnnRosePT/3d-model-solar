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


def test_version_endpoint() -> None:
    client = TestClient(server.app)
    res = client.get("/api/version")
    assert res.status_code == 200
    body = res.json()
    assert body["name"] == "SolarTwin"
    assert "indoor_room" in body["environments"]


def test_reconstruct_rejects_empty_file_bytes() -> None:
    client = TestClient(server.app)
    res = client.post(
        "/api/reconstruct",
        files=[("photos", ("empty.jpg", b"", "image/jpeg"))],
        data={"views": "not-json"},
    )
    assert res.status_code == 400


def test_no_cache_headers_on_static_assets() -> None:
    client = TestClient(server.app)
    for path in ("/", "/app.js", "/style.css"):
        res = client.get(path)
        assert res.status_code == 200
        assert "no-store" in res.headers.get("cache-control", "")


def test_prompt_missing_key_returns_400(monkeypatch) -> None:
    monkeypatch.delenv("GEMINI_API_KEY", raising=False)
    client = TestClient(server.app)
    res = client.post("/api/prompt", json={"instruction": "add 2 panels", "scene": {}, "gemini_key": ""})
    assert res.status_code == 400
    assert "API key" in res.json()["detail"]


def test_digital_twin_route_serves_luminous_core() -> None:
    client = TestClient(server.app)
    res = client.get("/digital-twin")
    assert res.status_code == 200
    assert "Luminous Core" in res.text
    assert "no-store" in res.headers.get("cache-control", "")
