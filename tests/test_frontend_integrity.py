import re
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]


def test_all_js_dom_ids_exist_in_html() -> None:
    html = (ROOT / "index.html").read_text(encoding="utf-8")
    js = (ROOT / "app.js").read_text(encoding="utf-8")

    html_ids = set(re.findall(r'\bid=["\']([^"\']+)["\']', html))
    js_ids = set(re.findall(r'\$\(["\']([^"\']+)["\']\)', js))
    missing = sorted(i for i in js_ids if i not in html_ids)
    assert not missing, f"Missing HTML IDs referenced in app.js: {missing}"


def test_required_assets_present() -> None:
    for rel in ("index.html", "style.css", "app.js", "server.py", "reconstructor.py", "gemini_reconstruct.py"):
        assert (ROOT / rel).is_file(), f"Missing file: {rel}"
