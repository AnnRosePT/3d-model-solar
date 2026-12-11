import json
import os
import sys
import traceback
from http.server import BaseHTTPRequestHandler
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

    class handler(BaseHTTPRequestHandler):  # noqa: N801
        def _send_diag(self) -> None:
            payload = json.dumps(
                {
                    "ok": False,
                    "error": _startup_error,
                    "path": self.path,
                    "cwd": os.getcwd(),
                    "files": _cwd_files[:50],
                    "sysPath": sys.path[:8],
                    "traceback": _startup_trace[-1500:],
                }
            ).encode("utf-8")
            self.send_response(500)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(payload)))
            self.end_headers()
            self.wfile.write(payload)

        def do_GET(self) -> None:  # noqa: N802
            self._send_diag()

        def do_POST(self) -> None:  # noqa: N802
            self._send_diag()
