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
    assert "localAiAvailable" in data


def test_vercel_entrypoint_and_cloud_fallback(monkeypatch) -> None:
    from api import _server as vercel_server
    from api.index import app as vercel_app

    assert vercel_app is vercel_server.app
    monkeypatch.setattr(vercel_server, "LOCAL_AI_AVAILABLE", False)
    monkeypatch.setenv("GEMINI_API_KEY", "")
    client = TestClient(vercel_app)
    assert client.get("/api/health").json()["localAiAvailable"] is False
    res = client.post(
        "/api/reconstruct",
        files=[("photos", ("room.jpg", b"fakejpeg", "image/jpeg"))],
    )
    assert res.status_code == 400
    assert "GEMINI_API_KEY" in res.json()["detail"]


def test_vercel_env_import_without_local_models(monkeypatch) -> None:
    import importlib

    monkeypatch.setenv("VERCEL", "1")
    reloaded = importlib.reload(server)
    try:
        assert reloaded.IS_VERCEL is True
        assert reloaded.LOCAL_AI_AVAILABLE is False
        client = TestClient(reloaded.app)
        assert client.get("/api/health").status_code == 200
        assert client.get("/api/telemetry").status_code == 200
    finally:
        monkeypatch.delenv("VERCEL", raising=False)
        importlib.reload(server)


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


def test_prompt_missing_key_falls_back_offline(monkeypatch) -> None:
    monkeypatch.delenv("GEMINI_API_KEY", raising=False)
    client = TestClient(server.app)
    res = client.post("/api/prompt", json={"instruction": "add 2 panels", "scene": {"panels": []}, "gemini_key": ""})
    assert res.status_code == 200
    body = res.json()
    assert body["source"] == "offline-fallback"
    assert body["action"] == "edit"
    assert len(body["panels"]) == 2


def test_prompt_simulated_gemini_error_fallback(monkeypatch) -> None:
    def _boom(*_args, **_kwargs):
        raise RuntimeError("429 RESOURCE_EXHAUSTED")

    monkeypatch.setattr(server, "edit_scene_with_gemini", _boom)
    client = TestClient(server.app)

    r1 = client.post("/api/prompt", json={"instruction": "simulate cloud shade on panel", "scene": {}, "gemini_key": "fake-key"})
    assert r1.status_code == 200
    assert r1.json()["source"] == "offline-fallback"
    assert r1.json()["action"] == "scenario"

    r2 = client.post("/api/prompt", json={"instruction": "mitigate and optimize array", "scene": {}, "gemini_key": "fake-key"})
    assert r2.status_code == 200
    assert r2.json()["source"] == "offline-fallback"
    assert r2.json()["action"] == "mitigate"

    r3 = client.post("/api/prompt", json={"instruction": "reset to normal", "scene": {}, "gemini_key": "fake-key"})
    assert r3.status_code == 200
    assert r3.json()["action"] == "reset"

    r4 = client.post("/api/prompt", json={"instruction": "switch to indoor hall", "scene": {}, "gemini_key": "fake-key"})
    assert r4.status_code == 200
    assert r4.json()["action"] == "view"
    assert r4.json()["viewCommand"] == "indoor"


def test_telemetry_fallback_when_no_serial() -> None:
    client = TestClient(server.app)
    res = client.get("/api/telemetry")
    assert res.status_code == 200
    body = res.json()
    assert body["hilMode"] == "physics-sim"
    assert body["connected"] is False
    assert isinstance(body["v"], (int, float)) and body["v"] > 0
    assert isinstance(body["i"], (int, float)) and body["i"] > 0
    assert isinstance(body["p"], (int, float)) and body["p"] > 0
    assert server._parse_serial_line('{"v": 18.4, "i": 4.2, "irradiance": 860, "temp": 34.5}')["p"] == 77.28


def test_digital_twin_route_serves_luminous_core() -> None:
    client = TestClient(server.app)
    res = client.get("/digital-twin")
    assert res.status_code == 200
    assert "Luminous Core" in res.text
    assert "no-store" in res.headers.get("cache-control", "")
