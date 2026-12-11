import os
import sys
import traceback
from pathlib import Path

for candidate in (Path(__file__).resolve().parent.parent, Path.cwd()):
    path_str = str(candidate)
    if path_str not in sys.path:
        sys.path.insert(0, path_str)

try:
    from server import app  # noqa: E402, F401
except Exception as exc:  # pragma: no cover - surfaced only if cloud startup fails
    from fastapi import FastAPI
    from fastapi.responses import JSONResponse

    _startup_error = f"{type(exc).__name__}: {exc}"
    _startup_trace = traceback.format_exc()
    _cwd_files = sorted(os.listdir(".")) if os.path.isdir(".") else []
    print("SOLARTWIN STARTUP ERROR:", _startup_trace, file=sys.stderr)

    app = FastAPI(title="SolarTwin Startup Diagnostic")

    @app.api_route("/{full_path:path}", methods=["GET", "POST", "PUT", "DELETE", "OPTIONS"])
    def _startup_failed(full_path: str = "") -> JSONResponse:
        return JSONResponse(
            status_code=500,
            content={
                "ok": False,
                "error": _startup_error,
                "path": full_path,
                "cwd": os.getcwd(),
                "files": _cwd_files,
                "traceback": _startup_trace[-1200:],
            },
        )
