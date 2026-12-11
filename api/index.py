import json
import os
import sys
import traceback

_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
if _ROOT not in sys.path:
    sys.path.insert(0, _ROOT)

try:
    from server import app  # noqa: E402, F401
except BaseException as _startup_exc:  # pragma: no cover
    _startup_error = f"{type(_startup_exc).__name__}: {_startup_exc}"
    _startup_trace = traceback.format_exc()
    print("SOLARTWIN API STARTUP ERROR:", _startup_trace, file=sys.stderr)

    async def app(scope, receive, send):  # type: ignore[misc]
        if scope.get("type") != "http":
            return
        payload = json.dumps(
            {
                "ok": False,
                "error": _startup_error,
                "path": scope.get("path", ""),
                "cwd": os.getcwd(),
                "files": sorted(os.listdir("."))[:50],
                "sysPath": sys.path[:8],
                "traceback": _startup_trace[-1800:],
            }
        ).encode("utf-8")
        await send(
            {
                "type": "http.response.start",
                "status": 500,
                "headers": [(b"content-type", b"application/json")],
            }
        )
        await send({"type": "http.response.body", "body": payload})
