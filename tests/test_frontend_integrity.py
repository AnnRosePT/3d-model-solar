import re
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]


def test_all_js_dom_ids_exist_in_html() -> None:
    html = (ROOT / "index.html").read_text(encoding="utf-8")
    js = (ROOT / "app.js").read_text(encoding="utf-8") + "\n" + (ROOT / "luminous_panel.js").read_text(encoding="utf-8")

    html_ids = set(re.findall(r'\bid=["\']([^"\']+)["\']', html))
    js_ids = set(re.findall(r'\$\(["\']([^"\']+)["\']\)', js))
    missing = sorted(i for i in js_ids if i not in html_ids)
    assert not missing, f"Missing HTML IDs referenced in JS: {missing}"


def test_required_assets_present() -> None:
    for rel in ("index.html", "style.css", "app.js", "luminous_panel.js", "server.py", "reconstructor.py", "gemini_reconstruct.py"):
        assert (ROOT / rel).is_file(), f"Missing file: {rel}"


def test_luminous_core_scenarios_present() -> None:
    lp = (ROOT / "luminous_panel.js").read_text(encoding="utf-8")
    for val in ("403.97", "356.27", "343.91", "342.56", "319.61", "224.98"):
        assert val in lp, f"Expected telemetry value {val} missing from luminous_panel.js"


def test_upgrade_ui_hooks_and_demo_presets_present() -> None:
    html = (ROOT / "index.html").read_text(encoding="utf-8")
    for dom_id in ("demo-presets-bar", "copilot-source-badge", "lc-hil-badge", "lc-manual-pv-banner", "lc-btn-center-pv"):
        assert f'id="{dom_id}"' in html, f"Expected DOM element #{dom_id} missing from index.html"
    for preset in ("rooftop_shade", "outdoor_house", "indoor_lab"):
        assert f'data-demo-preset="{preset}"' in html, f"Missing demo preset {preset}"


def test_analyze_uploaded_photo_pv_fallback_node() -> None:
    import json
    import subprocess

    script = """
import { analyzeUploadedPhotoPV } from './luminous_panel.js';

const W = 160, H = 120;
function makeImg(fillFn) {
  const data = new Uint8ClampedArray(W * H * 4);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const i = (y * W + x) * 4;
      const [r, g, b] = fillFn(x, y);
      data[i] = r; data[i + 1] = g; data[i + 2] = b; data[i + 3] = 255;
    }
  }
  return {
    naturalWidth: W, naturalHeight: H, width: W, height: H, _data: data
  };
}

globalThis.document = {
  createElement(tag) {
    if (tag !== 'canvas') return { style: {}, classList: { add() {}, remove() {}, toggle() {} }, addEventListener() {} };
    return {
      width: W, height: H,
      getContext() {
        return {
          _data: null,
          drawImage(img) { this._data = img._data; },
          getImageData() { return { data: this._data }; }
        };
      }
    };
  },
  getElementById() { return null; }
};

const plainImg = makeImg(() => [210, 200, 180]);
const r1 = analyzeUploadedPhotoPV(plainImg);
const r2 = analyzeUploadedPhotoPV(plainImg, { forceCenterRegion: true });
const darkMonoImg = makeImg((x, y) => (x > 32 && x < 128 && y > 24 && y < 96) ? [38, 38, 38] : [200, 210, 205]);
const r3 = analyzeUploadedPhotoPV(darkMonoImg);

console.log(JSON.stringify({ r1, r2, r3 }));
"""
    proc = subprocess.run(
        ["node", "--input-type=module", "-e", script],
        cwd=str(ROOT),
        capture_output=True,
        text=True,
        check=True,
    )
    out = json.loads(proc.stdout.strip())
    assert out["r1"]["detected"] is False
    assert out["r1"]["canManualFallback"] is True
    assert out["r2"]["detected"] is True
    assert out["r2"]["detectionMode"] == "manual-center"
    assert len(out["r2"]["irr20"]) == 20
    assert out["r3"]["detected"] is True
    assert out["r3"]["detectionMode"] == "monocrystalline-dark"
    assert len(out["r3"]["irr20"]) == 20
