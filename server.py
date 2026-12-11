from pathlib import Path

exec((Path(__file__).resolve().parent / "api" / "_server.py").read_text(encoding="utf-8"), globals())
