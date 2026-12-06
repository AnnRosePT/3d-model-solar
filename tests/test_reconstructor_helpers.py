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
