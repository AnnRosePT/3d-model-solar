import base64
import io
import json
import re
import time
from typing import Any

import httpx
from PIL import Image, ImageOps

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
