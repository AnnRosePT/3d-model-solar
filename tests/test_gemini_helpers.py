import io
import sys
from pathlib import Path

import pytest
from PIL import Image

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

import gemini_reconstruct as G  # noqa: E402


def test_extract_json_strips_markdown_fence() -> None:
    raw = '```json\n{"name":"Demo","roof":{"type":"flat"}}\n```'
    parsed = G._extract_json(raw)
    assert parsed["name"] == "Demo"
    assert parsed["roof"]["type"] == "flat"


def test_extract_json_raises_without_braces() -> None:
    with pytest.raises(ValueError):
        G._extract_json("not valid json response")


def test_encode_image_part_resizes_and_encodes() -> None:
    buf = io.BytesIO()
    Image.new("RGB", (2400, 1200), (100, 150, 200)).save(buf, format="PNG")
    part = G._encode_image_part(buf.getvalue(), max_side=640)
    assert part["inlineData"]["mimeType"] == "image/jpeg"
    assert len(part["inlineData"]["data"]) > 100


def test_sanitize_scene_fills_defaults_and_applies_constraints() -> None:
    s = G._sanitize_scene({"roof": {"type": "flat"}, "panels": None}, known_width=14.25, roof_hint="gable")
    assert s["roof"]["width"] == 14.25
    assert s["roof"]["type"] == "gable"
    assert s["panels"] == []
    assert s["trees"] == []
