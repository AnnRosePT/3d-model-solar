import sys
from pathlib import Path

import numpy as np

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

import reconstructor as R  # noqa: E402


def test_rgb_hex_median() -> None:
    arr = np.array([[16, 32, 48], [16, 32, 48], [200, 200, 200]], dtype=np.uint8)
    big = np.repeat(arr, 5, axis=0)
    assert R._rgb_hex(big, "#000000") == "#102030"
    assert R._rgb_hex(np.zeros((2, 3), dtype=np.uint8), "#abcdef") == "#abcdef"


def test_detect_panel_mask_blue_region() -> None:
    img = np.full((64, 64, 3), 210, dtype=np.uint8)
    img[16:48, 16:48] = [20, 45, 115]
    mask = R._detect_panel_mask(img)
    assert mask[32, 32]
    assert not mask[4, 4]


def test_analyze_roof_silhouette_flat_and_gable() -> None:
    flat = np.zeros((100, 120), dtype=bool)
    flat[30:90, 20:100] = True
    res_flat = R._analyze_roof_silhouette(flat, "auto")
    assert res_flat["type"] == "flat"
    assert res_flat["pitch"] == 0.0

    gable = np.zeros((120, 120), dtype=bool)
    gable[50:105, 20:100] = True
    for col in range(20, 100):
        top = 20 + int(abs(col - 60) * 0.75)
        gable[top:50, col] = True
    res_gable = R._analyze_roof_silhouette(gable, "auto")
    assert res_gable["type"] in ("gable", "hip")
    assert res_gable["pitch"] >= 10.0


def test_split_row_into_panels_bounds() -> None:
    panels = R._split_row_into_panels(100, 500, 1.5, 0, 600, 12.0, 1)
    assert len(panels) >= 4
    assert all(p["id"].startswith("p") for p in panels)
    assert all(-6.0 <= p["x"] <= 6.0 for p in panels)


def test_extract_horizon_trees_and_neighbors() -> None:
    seg = np.full((100, 120), 2, dtype=np.int32)
    seg[35:65, 10:35] = 4   # tree
    seg[40:70, 75:110] = 1  # distant building
    disp = np.full((100, 120), 0.25, dtype=np.float32)

    trees = R._extract_horizon_trees(seg, 10.0, 8.0, 6.0)
    neighbors = R._extract_neighbor_buildings(seg, disp, 10.0, 8.0, 6.0)
    assert len(trees) == 1
    assert trees[0]["z"] < -4.0
    assert len(neighbors) == 1
    assert neighbors[0]["z"] < -4.0


def test_is_rooftop_terrace_photo_heuristic() -> None:
    arr = np.full((100, 120, 3), 205, dtype=np.uint8)
    arr[60:92, 15:105] = [20, 45, 115]  # solar panels in lower half
    disp = np.linspace(0.2, 0.85, 100, dtype=np.float32)[:, None] * np.ones((1, 120), dtype=np.float32)
    seg = np.full((100, 120), 1, dtype=np.int32)
    seg[:30, :] = 2  # sky
    assert R._is_rooftop_terrace_photo(arr, disp, seg) is True


def test_indoor_room_classification_and_extraction() -> None:
    from PIL import Image

    arr = np.full((100, 120, 3), 215, dtype=np.uint8)
    arr[65:, :] = [180, 155, 120]  # floor tone
    disp = np.linspace(0.25, 0.85, 100, dtype=np.float32)[:, None] * np.ones((1, 120), dtype=np.float32)
    seg = np.full((100, 120), 0, dtype=np.int32)  # walls
    seg[:18, :] = 5   # ceiling
    seg[65:, :] = 3   # floor
    seg[22:60, 4:24] = 8    # window on left wall
    seg[30:72, 78:94] = 14  # door
    seg[55:80, 42:62] = 19  # chair
    seg[45:72, 26:40] = 17  # potted plant

    assert R._classify_view("auto", arr, disp, seg) == "indoor_room"
    scene = R._extract_indoor_scene(Image.fromarray(arr), disp, seg)
    assert scene["environmentType"] == "indoor_room"
    assert any(o["kind"] == "window" and o["wall"] == "west" for o in scene["openings"])
    assert any(o["kind"] == "door" for o in scene["openings"])
    types = {p["type"] for p in scene["props"]}
    assert {"chair", "potted_plant"}.issubset(types)


def test_ground_field_and_depth_mesh_floor_alignment() -> None:
    from PIL import Image

    arr = np.full((80, 120, 3), 120, dtype=np.uint8)
    disp = np.linspace(0.2, 0.85, 80, dtype=np.float32)[:, None] * np.ones((1, 120), dtype=np.float32)
    seg = np.full((80, 120), 9, dtype=np.int32)  # grass
    seg[:25, :] = 2  # sky

    assert R._is_ground_field_photo(seg) is True
    assert R._classify_view("auto", arr, disp, seg) == "ground_field"
    assert R._classify_view("front", arr, disp, seg) == "front"

    dm = R.build_depth_mesh(Image.fromarray(arr), disp, seg, "indoor_room", 10.0, 8.0, 4.0, grid_w=48)
    assert dm["view"] == "indoor_room"
    assert dm["vertexCount"] > 1000
    assert dm["triangleCount"] > 1000
    assert dm["texture"].startswith("data:image/jpeg;base64,")
