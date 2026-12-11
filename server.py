from pathlib import Path

exec((Path(__file__).resolve().parent / "api" / "index.py").read_text(encoding="utf-8"), globals())
