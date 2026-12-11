import json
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
except BaseException as exc:  # pragma: no cover - surfaced only if cloud startup fails
    _startup_error = f"{type(exc).__name__}: {exc}"
    _startup_trace = traceback.format_exc()
    _cwd_files = sorted(os.listdir(".")) if os.path.isdir(".") else []
    print("SOLARTWIN STARTUP ERROR:", _startup_trace, file=sys.stderr)

    async def app(scope, receive, send):  # type: ignore[misc]
        if scope.get("type") != "http":
            return
        body = json.dumps(
            {
                "ok": False,
                "error": _startup_error,
                "path": scope.get("path", ""),
                "cwd": os.getcwd(),
                "files": _cwd_files[:50],
                "sysPath": sys.path[:8],
                "traceback": _startup_trace[-1500:],
            }
        ).encode("utf-8")
        await send(
            {
                "type": "http.response.start",
                "status": 500,
                "headers": [(b"content-type", b"application/json")],
            }
        )
        await send({"type": "http.response.body", "body": body})
