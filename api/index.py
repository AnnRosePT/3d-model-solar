import os
import sys

_HERE = os.path.dirname(os.path.abspath(__file__))
_ROOT = os.path.dirname(_HERE)
if _ROOT not in sys.path:
    sys.path.insert(0, _ROOT)

try:
    from api._server import app  # noqa: E402, F401
except ImportError:
    if _HERE not in sys.path:
        sys.path.insert(0, _HERE)
    from _server import app  # noqa: E402, F401
