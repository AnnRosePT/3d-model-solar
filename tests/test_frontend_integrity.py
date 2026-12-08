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
