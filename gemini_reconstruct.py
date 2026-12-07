import base64
import io
import json
import os
import time
from typing import Any

import httpx
from PIL import Image, ImageOps

CONVENTIONS = (
    "Coordinates are in metres. Origin (0, 0, 0) is the centre of the primary floor/roof plane (y = 0 at terrace floor, indoor floor, or ground level). "
    "+x = East (right in photo), -x = West (left in photo), +z = South (towards camera/viewer), -z = North (into scene / back wall), +y = up. "
    "Panel azimuth is degrees clockwise from North (180 = facing South/+z, 90 = East/+x, 270 = West/-x, 0 = North/-z). "
    "Tilt is degrees from horizontal (0 = flat on floor, 70 = leaning steeply like against a wall/window)."
)

RECON_PROMPT = f"""You are an expert 3D architectural & spatial reconstruction AI.
Analyze the uploaded image(s) carefully — they could be an **indoor room/lab**, **rooftop terrace**, **exterior house**, **backyard/balcony**, or **ground-mount solar field**.
First determine the exact `environmentType` and reconstruct an AUTHENTIC, proportional 3D environment matching EVERYTHING visible in the image(s).

{CONVENTIONS}

CRITICAL RULES:
1. CLASSIFY `environmentType` ACCURATELY:
   - `"indoor_room"`: inside a room, hall, lab, garage, or office (walls, ceiling, indoor floor, windows looking outside, furniture, portable power station, indoor leaning solar panel, plants).
   - `"rooftop"`: on top of a building roof/terrace (parapet walls, concrete terrace, rooftop solar array, water tank, stairwell).
   - `"exterior_house"`: outside view of a house/building (pitched/flat roof, exterior walls, yard, driveway, trees).
   - `"ground_field"`: yard, lawn, farm, or open ground with solar panels/equipment.
2. FOR `"indoor_room"`:
   - Set `roof.type = "flat"`, `roof.width` (room width E-W, e.g. 8-14m), `roof.depth` (room depth N-S, e.g. 8-14m), `roof.buildingHeight` (ceiling height, e.g. 3.5-5.5m), `roof.wallColor`, `roof.roofColor` (floor tile/stone color), `roof.groundColor`.
   - Put windows & doors in `"openings"` with `"wall": "west"|"east"|"north"|"south"`, `"kind": "window"|"door"`, `"u": -0.45..0.45` (fraction along wall), `"y": number` (center height above floor), `"width"`, `"height"`, `"mullions": true|false`. Windows on sunlit walls will be cut open with transparent glass and solid mullions so real sunlight & mullion shadows stream onto the solar panel!
   - Put the solar panel(s) in `"panels"` at their true 3D floor position `(x, z)`, `y` (0 if resting on floor), `tilt` (e.g. 60-78 deg if leaning nearly upright, 15-25 deg if on a stand), and `azimuth` (e.g. 90 if facing East into the room from the West window, 180 if facing camera).
   - Put ALL visible indoor objects in `"props"`:
     - `type`: `"power_station" | "battery" | "table" | "chair" | "potted_plant" | "water_cooler" | "board" | "lamp" | "cabinet" | "panel_stand"`
     - `x, y, z, width, depth, height, rotationY, color` (e.g. orange `#e86a24` / dark `#22262c` for portable power station, cork `#b8895a` for wall board, `#3a6b35` for indoor plant).
   - Put visible floor cables in `"cables"`: `[{{"points": [[x,y,z], ...], "color": "#b91c1c" | "#18181b"}}]`.
   - Keep `"trees"` and `"neighbors"` empty (unless clearly seen outside windows).
3. FOR `"rooftop"` / `"exterior_house"` / `"ground_field"`:
   - Reconstruct roof dimensions, type (`flat|gable|hip|shed`), pitch, parapet, wings/stairwells, obstacles (`water_tank`, `stairwell`, `ac_unit`, `chimney`), hardware (`inverter`), exact panel rows/columns, trees (`palm|broadleaf`), and neighboring buildings.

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
    "groundColor": "#hex"
  }},
  "wings": [{{"id":"w1","x":number,"z":number,"width":number,"depth":number,"height":number,"yBase":number,"roofType":"flat|gable","pitch":number,"wallColor":"#hex","roofColor":"#hex"}}],
  "openings": [{{"wall":"front|back|east|west|north|south","kind":"window|door","u":number,"floor":0,"y":number,"width":number,"height":number,"mullions":true}}],
  "obstacles": [{{"id":"ob1","type":"water_tank|stairwell|chimney|ac_unit|other","x":number,"z":number,"radius":number,"width":number,"depth":number,"height":number,"color":"#hex"}}],
  "hardware": [{{"id":"inv1","type":"inverter","wall":"east|west|north|south","offset":number}}],
  "props": [{{"id":"pr1","type":"power_station|battery|table|chair|potted_plant|water_cooler|board|lamp|cabinet|other","x":number,"y":number,"z":number,"width":number,"depth":number,"height":number,"rotationY":number,"color":"#hex"}}],
  "cables": [{{"points":[[number,number,number]],"color":"#hex"}}],
  "trees": [{{"id":"tree1","kind":"palm|broadleaf","x":number,"z":number,"height":number,"radius":number}}],
  "neighbors": [{{"id":"nb1","x":number,"z":number,"width":number,"depth":number,"height":number,"roofType":"flat|gable","wallColor":"#hex","roofColor":"#hex"}}],
  "panels": [{{"id":"p1","x":number,"y":number,"z":number,"width":number,"length":number,"tilt":number,"azimuth":number}}],
  "notes": "brief summary of everything reconstructed"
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
    return json.loads(text[s : e + 1])


def _post_gemini(model: str, api_key: str, payload: dict[str, Any], timeout: float = 35.0) -> tuple[dict[str, Any], str]:
    """Post a generateContent request, falling back across available Gemini models on 404/503/429/timeout."""
    fallbacks = ("gemini-3.5-flash-lite", "gemini-3-flash-preview", "gemini-3.1-flash-lite")
    candidates = [model] + [m for m in fallbacks if m != model]
    last_err = ""
    for candidate in candidates:
        url = f"https://generativelanguage.googleapis.com/v1beta/models/{candidate}:generateContent?key={api_key}"
        try:
            resp = httpx.post(url, json=payload, timeout=timeout)
            if resp.status_code == 200:
                return resp.json(), candidate
            last_err = f"Gemini API {resp.status_code}: {resp.text[:350]}"
            if resp.status_code not in (404, 429, 503):
                break
        except httpx.TimeoutException as exc:
            last_err = f"Gemini timeout on {candidate}: {exc}"
    raise RuntimeError(last_err or "Gemini request failed")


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
        valid_pts = [[float(p[0]), float(p[1]), float(p[2])] for p in pts if isinstance(p, (list, tuple)) and len(p) >= 3]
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
    model: str = "gemini-3.5-flash-lite",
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
    data, used_model = _post_gemini(model, api_key, payload, timeout=60.0)
    cands = data.get("candidates") or []
    if not cands:
        raise RuntimeError(f"Gemini returned no candidates: {json.dumps(data)[:300]}")
    text = "".join(p.get("text", "") for p in cands[0].get("content", {}).get("parts", []) if not p.get("thought"))
    scene = _sanitize_scene(_extract_json(text), known_width=known_width, roof_hint=roof_hint)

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
        f"You edit a 3D solar digital twin. {CONVENTIONS}\n"
        "If selectedPanelIds is non-empty and the instruction refers to selected panels, edit those panels; otherwise apply appropriately to the array or scene (panels, props, trees, obstacles, roof).\n"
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
