import asyncio
import base64
from contextlib import asynccontextmanager
import io
import json
import os
from pathlib import Path
import re
import threading
import time
from typing import Any, List

import httpx
from PIL import Image, ImageOps

os.environ.setdefault("KMP_DUPLICATE_LIB_OK", "TRUE")
os.environ.setdefault("HF_HUB_DISABLE_XET", "1")
os.environ.setdefault("HF_HUB_DISABLE_SYMLINKS_WARNING", "1")

try:
    import serial  # type: ignore
    import serial.tools.list_ports as serial_list_ports  # type: ignore
except ImportError:
    serial = None
    serial_list_ports = None

from fastapi import Body, FastAPI, File, Form, HTTPException, Request, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles

# ---------------------------------------------------------------------------
# Gemini Vision Reconstruction & Scene Editing
# ---------------------------------------------------------------------------

CONVENTIONS = (
    "Coordinates are in metres. Origin (0, 0, 0) is the centre of the primary floor/roof plane (y = 0 at indoor floor, terrace floor, or ground level). "
    "+x = East (right in photo), -x = West (left in photo), +z = South (towards camera/viewer), -z = North (deep into scene / back wall), +y = up. "
    "Panel azimuth is degrees clockwise from North (180 = facing South/+z, 90 = East/+x, 270 = West/-x, 0 = North/-z). "
    "Tilt is degrees from horizontal (0 = flat, 70 = leaning nearly upright)."
)

RECON_PROMPT = f"""You are an ultra-detailed 3D architectural, interior, and solar-scene reconstruction AI.
Your job is to inspect EVERY pixel of the uploaded photo(s) — whether it is a **hall**, **living room**, **bedroom**, **kitchen**, **office**, **rooftop**, **house exterior**, **courtyard**, or **open field** — and produce a rich, accurate, minute-by-minute 3D scene graph.

{CONVENTIONS}

SYSTEMATIC VISUAL SCAN (DO NOT MISS ANYTHING):
Scan 9 zones of the image(s):
1. ENVIRONMENT TYPE:
   - `"indoor_room"`: hall, living room, bedroom, kitchen, lab, office, corridor, garage.
   - `"rooftop"`: building roof/terrace.
   - `"exterior_house"`: outside view of house/building, porch, yard, street.
   - `"ground_field"`: garden, lawn, farm, ground solar array.
2. ENCLOSURE / STRUCTURE (`roof`):
   - Set realistic `width` (E-W m), `depth` (N-S m), `buildingHeight` (ceiling or eave height m), `wallColor`, `roofColor` (indoor floor tile/wood/stone color OR outdoor roof color), `groundColor`.
   - For `"indoor_room"`: also set `floorPattern`: `"tile" | "wood" | "stone" | "carpet"`, and `ceilingColor`.
   - For `"rooftop"` / `"exterior_house"`: set `type`: `"flat" | "gable" | "hip" | "shed"`, `pitch`, `parapetHeight`, `parapetThickness`.
3. WALL OPENINGS (`openings`) — LIST EVERY WINDOW, DOOR, AND HALLWAY ARCHWAY:
   - `"wall"`: `"west" | "east" | "north" | "south"` (remember: `-x`=west/left, `+x`=east/right, `-z`=north/back, `+z`=south/front).
   - `"kind"`: `"window" | "door" | "archway"`.
   - `"u"`: `-0.45..0.45` (fractional position along that wall; 0 = center).
   - `"y"`: center height above floor in metres (`0` = floor; e.g. a 2.1m door has `y: 1.05`).
   - `"width"`, `"height"`, `"mullions": true|false` (true for gridded windows).
4. MINUTE PROPS & FURNITURE (`props`) — EXTRACT EVERY VISIBLE OBJECT:
   Supported `type` values (use the closest match, plus exact `color` hex and `rotationY` degrees):
   - Furniture: `"chair"`, `"sofa"`, `"table"`, `"desk"`, `"folded_table"`, `"bed"`, `"bookshelf"`, `"cabinet"`, `"kitchen_counter"`, `"stairs"`, `"rug"`
   - Electronics & Appliances: `"tv"`, `"refrigerator"`, `"ac_unit"`, `"water_cooler"`, `"ceiling_fan"`, `"lamp"`, `"floor_lamp"`
   - Wall & Decor: `"board"` (cork/notice/whiteboard), `"picture_frame"`, `"wall_clock"`, `"mirror"`, `"wall_vent"`, `"switch_panel"`
   - Solar & Electrical: `"power_station"`, `"battery"`, `"inverter"`, `"panel_stand"`
   - Greenery & Utility: `"potted_plant"`, `"trash_bin"`, `"fence"`, `"car"`, `"bicycle"`
   Include EVERY item you see (multiple chairs, multiple plants, hanging ceiling lamps, wall vents, folded tables, trash bins, frames, water dispenser, power station, batteries, etc.) with accurate `(x, y, z, width, depth, height, rotationY, color)`.
5. CABLES (`cables`):
   - Any visible floor/wall wires connecting solar panels, batteries, or inverters: `[{{"points": [[x,y,z], ...], "color": "#hex"}}]`.
6. SOLAR PANELS (`panels`):
   - Include ONLY if solar panels are actually visible in the photo(s)! If NO solar panels are visible in the photo, return `"panels": []`.
   - If visible, list every panel with accurate `(x, y, z, width, length, tilt, azimuth)`.
7. EXTERIOR / SURROUNDINGS (`wings`, `obstacles`, `hardware`, `trees`, `neighbors`):
   - For outdoor scenes, list stairwell/porch `wings`, rooftop `obstacles` (`water_tank`, `chimney`, `ac_unit`), `hardware` (`inverter`), `trees` (`palm` | `broadleaf`), and `neighbors`.

Reply with ONLY valid JSON matching this schema:
{{
  "name": "short descriptive title",
  "environmentType": "indoor_room|rooftop|exterior_house|ground_field",
  "roof": {{
    "type": "flat|gable|hip|shed",
    "width": number,
    "depth": number,
    "buildingHeight": number,
    "pitch": number,
    "ridgeAxis": "x|z",
    "parapetHeight": number,
    "parapetThickness": number,
    "wallColor": "#hex",
    "roofColor": "#hex",
    "groundColor": "#hex",
    "floorPattern": "tile|wood|stone|carpet",
    "ceilingColor": "#hex"
  }},
  "wings": [{{"id":"w1","x":number,"z":number,"width":number,"depth":number,"height":number,"yBase":number,"roofType":"flat|gable","pitch":number,"wallColor":"#hex","roofColor":"#hex"}}],
  "openings": [{{"wall":"west|east|north|south","kind":"window|door|archway","u":number,"floor":0,"y":number,"width":number,"height":number,"mullions":true}}],
  "obstacles": [{{"id":"ob1","type":"water_tank|stairwell|chimney|ac_unit|other","x":number,"z":number,"radius":number,"width":number,"depth":number,"height":number,"color":"#hex"}}],
  "hardware": [{{"id":"inv1","type":"inverter","wall":"east|west|north|south","offset":number}}],
  "props": [{{"id":"pr1","type":"string","x":number,"y":number,"z":number,"width":number,"depth":number,"height":number,"rotationY":number,"color":"#hex"}}],
  "cables": [{{"points":[[number,number,number]],"color":"#hex"}}],
  "trees": [{{"id":"tree1","kind":"palm|broadleaf","x":number,"z":number,"height":number,"radius":number}}],
  "neighbors": [{{"id":"nb1","x":number,"z":number,"width":number,"depth":number,"height":number,"roofType":"flat|gable","wallColor":"#hex","roofColor":"#hex"}}],
  "panels": [{{"id":"p1","x":number,"y":number,"z":number,"width":number,"length":number,"tilt":number,"azimuth":number}}],
  "notes": "detailed summary of all objects detected"
}}"""


def _encode_image_part(raw_bytes: bytes, max_side: int = 960) -> dict[str, Any]:
    img = ImageOps.exif_transpose(Image.open(io.BytesIO(raw_bytes))).convert("RGB")
    w, h = img.size
    scale = min(1.0, max_side / max(w, h))
    if scale < 1.0:
        img = img.resize((max(16, int(round(w * scale))), max(16, int(round(h * scale)))), Image.Resampling.LANCZOS)
    buf = io.BytesIO()
    img.save(buf, format="JPEG", quality=88)
    return {"inlineData": {"mimeType": "image/jpeg", "data": base64.b64encode(buf.getvalue()).decode("ascii")}}


def _extract_json(text: str) -> dict[str, Any]:
    s = text.find("{")
    e = text.rfind("}")
    if s < 0 or e < 0:
        raise ValueError("Model reply did not contain JSON")
    snippet = text[s : e + 1]
    try:
        return json.loads(snippet)
    except json.JSONDecodeError:
        repaired = re.sub(r",\s*([}\]])", r"\1", snippet)
        return json.loads(repaired)


def _post_gemini(model: str, api_key: str, payload: dict[str, Any], timeout: float = 35.0) -> tuple[dict[str, Any], str]:
    """Post a generateContent request, falling back across available Gemini models on 404/503/429/timeout."""
    fallbacks = (
        "gemini-3-flash-preview",
        "gemini-3.1-flash-lite",
        "gemini-flash-lite-latest",
        "gemini-flash-latest",
    )
    retired = {"gemini-3.5-flash-lite", "gemini-2.5-flash", "gemini-2.5-flash-lite"}
    candidates = ([model] if model and model not in retired else []) + [m for m in fallbacks if m != model]
    last_err = ""
    for candidate in candidates:
        url = f"https://generativelanguage.googleapis.com/v1beta/models/{candidate}:generateContent"
        try:
            resp = httpx.post(url, json=payload, timeout=timeout, headers={"x-goog-api-key": api_key})
            if resp.status_code == 200:
                return resp.json(), candidate
            last_err = f"Gemini API {resp.status_code}: {resp.text[:350]}".replace(api_key, "***")
            if resp.status_code not in (404, 429, 503):
                break
            time.sleep(1.0)
        except httpx.TimeoutException as exc:
            last_err = f"Gemini timeout on {candidate}: {exc}".replace(api_key, "***")
        except httpx.HTTPError as exc:
            last_err = f"Gemini network error on {candidate}: {exc}".replace(api_key, "***")
    raise RuntimeError(last_err or "Gemini request failed")


def _num(v: Any, default: float = 0.0) -> float:
    try:
        f = float(v)
        return f if f == f and abs(f) != float("inf") else default
    except (TypeError, ValueError):
        return default


def _clean_cables(raw_cables: Any) -> list[dict[str, Any]]:
    """Filter and normalize 3D cable waypoint lists."""
    if not isinstance(raw_cables, list):
        return []
    cleaned = []
    for cb in raw_cables:
        if not isinstance(cb, dict):
            continue
        pts = cb.get("points")
        if not isinstance(pts, list) or len(pts) < 2:
            continue
        valid_pts = [[_num(p[0]), _num(p[1]), _num(p[2])] for p in pts if isinstance(p, (list, tuple)) and len(p) >= 3]
        if len(valid_pts) >= 2:
            cleaned.append({"points": valid_pts, "color": str(cb.get("color") or "#18181b")})
    return cleaned


def _sanitize_scene(scene: dict[str, Any], known_width: float = 0.0, roof_hint: str = "auto") -> dict[str, Any]:
    """Ensure required scene collections and bounded fields exist on Gemini output."""
    env = scene.get("environmentType")
    if env not in ("indoor_room", "rooftop", "exterior_house", "ground_field"):
        scene["environmentType"] = "rooftop"
    roof = scene.setdefault("roof", {})
    if not isinstance(roof, dict):
        roof = {}
        scene["roof"] = roof
    if known_width and known_width > 1.0:
        roof["width"] = round(float(known_width), 2)
    if roof_hint and roof_hint != "auto" and scene["environmentType"] != "indoor_room":
        roof["type"] = roof_hint
    for key in ("wings", "openings", "obstacles", "hardware", "props", "cables", "trees", "neighbors", "panels"):
        if not isinstance(scene.get(key), list):
            scene[key] = []
    scene["cables"] = _clean_cables(scene.get("cables"))
    return scene


def reconstruct_with_gemini(
    uploads: list[tuple[str, bytes, str]],
    api_key: str,
    model: str = "gemini-3-flash-preview",
    known_width: float = 0.0,
    roof_hint: str = "auto",
) -> dict[str, Any]:
    """Call Gemini Vision REST API to reconstruct a matching 3D environment for any uploaded photo."""
    t0 = time.time()
    parts: list[dict[str, Any]] = []
    for idx, (fname, raw_bytes, view_hint) in enumerate(uploads):
        parts.append({"text": f"Photo {idx + 1} (filename: {fname}, view tag: {view_hint}):"})
        parts.append(_encode_image_part(raw_bytes))

    constraints = []
    if known_width and known_width > 1.0:
        constraints.append(f"The primary room/roof east-west width is {known_width:.2f} metres; calibrate all coordinates and dimensions to this width.")
    if roof_hint and roof_hint != "auto":
        constraints.append(f"If exterior/rooftop, roof style hint is: {roof_hint}.")
    parts.append({"text": RECON_PROMPT + ("\n\nUSER CONSTRAINTS:\n" + "\n".join(constraints) if constraints else "")})

    payload = {
        "contents": [{"role": "user", "parts": parts}],
        "generationConfig": {
            "temperature": 0.15,
            "responseMimeType": "application/json",
            "maxOutputTokens": 8192,
        },
    }
    last_parse_err: Exception | None = None
    for try_model in (model, "gemini-3.1-flash-lite", "gemini-flash-lite-latest"):
        data, used_model = _post_gemini(try_model, api_key, payload, timeout=60.0)
        cands = data.get("candidates") or []
        if not cands:
            raise RuntimeError(f"Gemini returned no candidates: {json.dumps(data)[:300]}")
        text = "".join(p.get("text", "") for p in cands[0].get("content", {}).get("parts", []) if not p.get("thought"))
        try:
            scene = _sanitize_scene(_extract_json(text), known_width=known_width, roof_hint=roof_hint)
            break
        except (ValueError, json.JSONDecodeError) as exc:
            last_parse_err = exc
            if try_model == "gemini-flash-lite-latest":
                raise
    else:
        raise RuntimeError(f"Gemini JSON parse failed: {last_parse_err}")

    elapsed = round(time.time() - t0, 2)
    scene["textures"] = {}
    scene["depthMeshes"] = []
    scene["meta"] = {
        "elapsedSec": elapsed,
        "provider": "gemini",
        "models": [used_model],
        "notes": f"Gemini Vision ({used_model}, {elapsed}s): {scene.get('notes', '')}",
    }
    return scene


def edit_scene_with_gemini(
    instruction: str,
    scene_ctx: dict[str, Any],
    api_key: str,
    model: str = "gemini-3-flash-preview",
) -> dict[str, Any]:
    """Use Gemini to apply a natural-language edit to panels, props, trees, obstacles, or enclosure."""
    prompt = (
        f"You edit a 3D digital twin. {CONVENTIONS}\n"
        "If selectedPanelIds is non-empty and the instruction refers to selected panels, edit those panels; otherwise apply appropriately to the scene (panels, props, trees, obstacles, roof).\n"
        f"Instruction: {instruction}\n\n"
        f"Current scene JSON:\n{json.dumps(scene_ctx)}\n\n"
        'Reply with ONLY valid JSON: {"message": "<short summary>", "roof": {...optional...}, "obstacles": [...optional...], "props": [...optional...], "trees": [...optional...], "panels": [...full updated panel list...]}'
    )
    payload = {
        "contents": [{"role": "user", "parts": [{"text": prompt}]}],
        "generationConfig": {"temperature": 0.1, "responseMimeType": "application/json", "maxOutputTokens": 4096},
    }
    data, _ = _post_gemini(model, api_key, payload, timeout=45.0)
    text = "".join(p.get("text", "") for p in data["candidates"][0]["content"]["parts"] if not p.get("thought"))
    return _extract_json(text)


# ---------------------------------------------------------------------------
# FastAPI Server & Local/Cloud Runtime
# ---------------------------------------------------------------------------

IS_VERCEL = bool(os.environ.get("VERCEL") or os.environ.get("VERCEL_ENV"))
try:
    if IS_VERCEL:
        raise ImportError("Local ML models disabled in Vercel serverless runtime")
    from reconstructor import load_models, models_ready, reconstruct_house_scene

    LOCAL_AI_AVAILABLE = True
except ImportError:
    LOCAL_AI_AVAILABLE = False

    def load_models() -> dict[str, Any]:
        return {}

    def models_ready() -> bool:
        return False

    def reconstruct_house_scene(*_args, **_kwargs) -> dict[str, Any]:
        raise RuntimeError("Local offline AI models are not installed in this environment.")

_HERE = Path(__file__).resolve()
BASE_DIR = _HERE.parent.parent if _HERE.parent.name == "api" else _HERE.parent
if (BASE_DIR / ".env").is_file():
    try:
        from dotenv import load_dotenv

        load_dotenv(BASE_DIR / ".env")
    except ImportError:
        pass

_hil_lock = threading.Lock()
_hil_state: dict[str, Any] = {
    "port": None,
    "sample": None,
    "updatedAt": 0.0,
}


def _parse_serial_line(line: str) -> dict[str, float] | None:
    """Parse a JSON telemetry line from ESP32/Arduino USB serial."""
    try:
        raw = json.loads(line.strip())
        if not isinstance(raw, dict):
            return None
        v = float(raw.get("v", 0.0))
        i = float(raw.get("i", 0.0))
        irr = float(raw.get("irradiance", 1000.0))
        temp = float(raw.get("temp", 25.0))
        return {"v": round(v, 2), "i": round(i, 2), "p": round(v * i, 2), "irradiance": round(irr, 1), "temp": round(temp, 1)}
    except Exception:
        return None


def _hil_serial_loop() -> None:
    """Non-blocking background reader that streams live USB serial telemetry when attached."""
    if serial is None or serial_list_ports is None:
        return
    while True:
        try:
            ports = [
                p.device
                for p in serial_list_ports.comports()
                if any(tag in (p.description or "").upper() for tag in ("USB", "UART", "CP210", "CH340", "ESP32", "ARDUINO", "ACM"))
            ]
            if not ports:
                with _hil_lock:
                    _hil_state["port"] = None
                time.sleep(3.0)
                continue
            with serial.Serial(ports[0], 115200, timeout=0.6) as ser:
                with _hil_lock:
                    _hil_state["port"] = ports[0]
                while True:
                    raw_line = ser.readline().decode("utf-8", errors="ignore")
                    if not raw_line:
                        break
                    parsed = _parse_serial_line(raw_line)
                    if parsed:
                        with _hil_lock:
                            _hil_state["sample"] = parsed
                            _hil_state["updatedAt"] = time.time()
        except Exception:
            with _hil_lock:
                _hil_state["port"] = None
            time.sleep(3.0)


@asynccontextmanager
async def _lifespan(_app: FastAPI):
    if LOCAL_AI_AVAILABLE:
        threading.Thread(target=load_models, daemon=True).start()
        threading.Thread(target=_hil_serial_loop, daemon=True).start()
    yield


app = FastAPI(
    title="SolarTwin 3D Reconstruction Server",
    lifespan=_lifespan if LOCAL_AI_AVAILABLE else None,
)


@app.middleware("http")
async def add_no_cache_headers(request: Request, call_next):
    response = await call_next(request)
    path = request.url.path
    if path in ("/", "/digital-twin", "/digital-twin/") or path.endswith((".html", ".js", ".css")):
        response.headers["Cache-Control"] = "no-store, no-cache, must-revalidate, max-age=0"
        response.headers["Pragma"] = "no-cache"
    return response


app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_methods=["*"],
    allow_headers=["*"],
)


def _scrub(text: str) -> str:
    key = os.environ.get("GEMINI_API_KEY", "").strip()
    return text.replace(key, "***") if key else text


def _gemini_creds(override_key: str = "", override_model: str = "") -> tuple[str, str]:
    key = (override_key or os.environ.get("GEMINI_API_KEY", "")).strip()
    model = (override_model or os.environ.get("GEMINI_MODEL", "gemini-3-flash-preview")).strip()
    return key, model


@app.get("/api/health")
def health() -> dict:
    key, model = _gemini_creds()
    return {
        "ok": True,
        "modelsLoaded": models_ready(),
        "localAiAvailable": LOCAL_AI_AVAILABLE,
        "geminiConfigured": bool(key),
        "geminiModel": model if key else None,
        "device": "cpu",
    }


@app.get("/api/presets")
def list_presets() -> dict:
    """Return metadata for quick-start roof templates."""
    return {
        "presets": [
            {"id": "terrace", "label": "Flat Terrace", "roofType": "flat", "defaultPanels": 8},
            {"id": "sloped", "label": "Sloped Tile Roof", "roofType": "gable", "defaultPanels": 4},
            {"id": "shed", "label": "Commercial Shed", "roofType": "shed", "defaultPanels": 18},
        ]
    }


@app.get("/api/version")
def version_info() -> dict:
    """Return application version and supported environment types."""
    return {
        "name": "SolarTwin",
        "version": "0.3.0",
        "environments": ["indoor_room", "rooftop", "exterior_house", "ground_field"],
    }


@app.post("/api/reconstruct")
async def reconstruct_endpoint(
    photos: List[UploadFile] = File(...),
    views: str = Form("[]"),
    known_width: float = Form(0.0),
    roof_hint: str = Form("auto"),
    include_depth_mesh: bool = Form(False),
    gemini_key: str = Form(""),
    gemini_model: str = Form(""),
    engine: str = Form("auto"),
) -> JSONResponse:
    if not photos:
        raise HTTPException(status_code=400, detail="Upload at least one house photo.")
    try:
        view_list = json.loads(views) if views else []
    except json.JSONDecodeError:
        view_list = []

    uploads: list[tuple[str, bytes, str]] = []
    for idx, f in enumerate(photos):
        raw = await f.read()
        if not raw:
            continue
        vh = str(view_list[idx]) if idx < len(view_list) else "auto"
        uploads.append((f.filename or f"photo_{idx + 1}.jpg", raw, vh))

    if not uploads:
        raise HTTPException(status_code=400, detail="Uploaded files were empty.")

    key, model = _gemini_creds(gemini_key, gemini_model)
    use_gemini = engine != "local" and bool(key)

    if use_gemini:
        try:
            result = reconstruct_with_gemini(
                uploads=uploads,
                api_key=key,
                model=model,
                known_width=known_width,
                roof_hint=roof_hint,
            )
            front_part = _encode_image_part(uploads[0][1], max_side=768)
            result.setdefault("textures", {})["front"] = f"data:{front_part['inlineData']['mimeType']};base64,{front_part['inlineData']['data']}"
            if include_depth_mesh and LOCAL_AI_AVAILABLE:
                local_res = reconstruct_house_scene(uploads=uploads[:1], known_width=known_width, roof_hint=roof_hint, include_depth_mesh=True)
                result["depthMeshes"] = local_res.get("depthMeshes", [])
            return JSONResponse(result)
        except Exception as exc:
            if engine == "gemini" or not LOCAL_AI_AVAILABLE:
                raise HTTPException(status_code=500, detail=f"Gemini reconstruction failed: {_scrub(str(exc))}") from exc

    if not LOCAL_AI_AVAILABLE:
        raise HTTPException(
            status_code=400,
            detail="Gemini API key is required in cloud deployment. Set GEMINI_API_KEY in Vercel Environment Variables or enter a key under Advanced / Developer.",
        )

    try:
        result = reconstruct_house_scene(
            uploads=uploads,
            known_width=known_width,
            roof_hint=roof_hint,
            include_depth_mesh=include_depth_mesh,
        )
        return JSONResponse(result)
    except Exception as exc:
        raise HTTPException(status_code=500, detail=f"Reconstruction failed: {exc}") from exc


def _offline_prompt_intent(instruction: str, scene_ctx: dict[str, Any]) -> dict[str, Any]:
    """Deterministic rule-based Copilot intent parser for offline / rate-limited conference demos."""
    low = instruction.lower().strip()
    panels = list(scene_ctx.get("panels") or [])
    trees = list(scene_ctx.get("trees") or [])

    if "reset view" in low or "home view" in low:
        return {"source": "offline-fallback", "action": "view", "viewCommand": "reset", "message": "Offline Copilot: Reset 3D camera view."}
    if "indoor" in low or "room" in low or "hall" in low:
        return {"source": "offline-fallback", "action": "view", "viewCommand": "indoor", "message": "Offline Copilot: Switched to Indoor Lab Testbed."}
    if "street" in low or "sightline" in low:
        return {"source": "offline-fallback", "action": "view", "viewCommand": "street", "message": "Offline Copilot: Opened Street Sightline Preview."}
    if "outdoor" in low or "rooftop" in low or "house" in low:
        return {"source": "offline-fallback", "action": "view", "viewCommand": "outdoor", "message": "Offline Copilot: Switched to Outdoor Rooftop Array."}

    if any(k in low for k in ("mitigat", "optimi", "bypass", "fix", "clean", "wipe")):
        return {"source": "offline-fallback", "action": "mitigate", "message": "Offline Copilot: Executing automated mitigation & GMPPT recovery."}
    if any(k in low for k in ("shade", "cloud", "block", "soil", "shadow")):
        scen = "clouds" if "cloud" in low else ("shaded_string" if "string" in low or "vegetation" in low else "single_shade")
        return {"source": "offline-fallback", "action": "scenario", "scenarioId": scen, "message": f"Offline Copilot: Applied shading scenario ({scen})."}
    if any(k in low for k in ("reset", "clear", "normal", "healthy", "restore")):
        return {"source": "offline-fallback", "action": "reset", "scenarioId": "healthy", "message": "Offline Copilot: Restored nominal 1000 W/m² baseline."}

    changed: list[str] = []
    if m := re.search(r"tilt[^0-9]{0,12}(\d+(?:\.\d+)?)", low):
        val = max(0.0, min(85.0, float(m.group(1))))
        for p in panels:
            p["tilt"] = val
        changed.append(f"tilt {val:g}°")
    if m := re.search(r"azimuth[^0-9]{0,12}(\d+(?:\.\d+)?)", low):
        val = float(m.group(1)) % 360.0
        for p in panels:
            p["azimuth"] = val
        changed.append(f"azimuth {val:g}°")
    if m := re.search(r"add\s+(\d+)\s+panel", low):
        n_add = max(1, min(12, int(m.group(1))))
        rw = float((scene_ctx.get("roof") or {}).get("width", 10.0))
        for _k in range(n_add):
            panels.append({
                "id": f"p{len(panels) + 1}",
                "x": round(-rw * 0.32 + (len(panels) % 5) * 1.3, 2),
                "z": round(-2.0 if "north" in low else 1.5, 2),
                "width": 1.13,
                "length": 1.95,
                "tilt": 18,
                "azimuth": 180,
                "wattage": 450,
            })
        changed.append(f"added {n_add} panel(s)")
    if trees and any(k in low for k in ("tree", "palm", "taller")):
        delta = 2.0
        if m := re.search(r"(\d+(?:\.\d+)?)\s*m", low):
            delta = float(m.group(1))
        for t in trees:
            t["height"] = round(float(t.get("height", 8.0)) + delta, 2)
        changed.append(f"trees +{delta:g}m")

    if changed:
        return {"source": "offline-fallback", "action": "edit", "panels": panels, "trees": trees, "message": "Offline Copilot: " + ", ".join(changed) + "."}
    return {"source": "offline-fallback", "message": "Offline Copilot active: try 'shade', 'mitigate', 'reset', 'indoor', 'outdoor', 'tilt 20', or 'add 4 panels'."}


@app.get("/api/telemetry")
def telemetry_endpoint() -> dict[str, Any]:
    """Return live ESP32/Arduino USB serial telemetry when connected, or clean physics-sim status."""
    with _hil_lock:
        sample = _hil_state.get("sample")
        updated_at = float(_hil_state.get("updatedAt") or 0.0)
        port = _hil_state.get("port")
    is_live = bool(sample and (time.time() - updated_at) < 10.0)
    if is_live and isinstance(sample, dict):
        return {"hilMode": "live-serial", "connected": True, "port": port, **sample}
    return {
        "hilMode": "physics-sim",
        "connected": False,
        "port": None,
        "v": 93.14,
        "i": 4.34,
        "p": 403.97,
        "irradiance": 1000,
        "temp": 25.0,
        "status": "Physics simulation active (no USB serial device attached)",
    }


@app.post("/api/prompt")
async def prompt_endpoint(body: dict = Body(...)) -> JSONResponse:
    instruction = str(body.get("instruction", "")).strip()
    if not instruction:
        raise HTTPException(status_code=400, detail="Missing instruction")
    scene_ctx = body.get("scene", {}) if isinstance(body.get("scene"), dict) else {}
    key, model = _gemini_creds(str(body.get("gemini_key", "")), str(body.get("gemini_model", "")))
    if not key:
        return JSONResponse(_offline_prompt_intent(instruction, scene_ctx))
    try:
        out = await asyncio.wait_for(
            asyncio.to_thread(edit_scene_with_gemini, instruction=instruction, scene_ctx=scene_ctx, api_key=key, model=model),
            timeout=6.0,
        )
        if isinstance(out, dict):
            out.setdefault("source", "gemini")
        return JSONResponse(out)
    except Exception:
        return JSONResponse(_offline_prompt_intent(instruction, scene_ctx))


@app.get("/digital-twin")
@app.get("/digital-twin/")
def digital_twin_page() -> FileResponse:
    """Serve the unified SolarTwin + Luminous Core Digital Twin studio."""
    return FileResponse(BASE_DIR / "index.html")


if (BASE_DIR / "index.html").is_file():
    app.mount("/", StaticFiles(directory=str(BASE_DIR), html=True), name="static")

if __name__ == "__main__":
    import uvicorn

    port = int(os.environ.get("PORT", "8000"))
    uvicorn.run(app, host="127.0.0.1", port=port, log_level="info")
