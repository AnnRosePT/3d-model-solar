import base64
import io
import json
import os
import time
from typing import Any

import httpx
from PIL import Image, ImageOps

CONVENTIONS = (
    "Coordinates are in metres. Origin (0, 0, 0) is the centre of the main building's roof eave plane (y = 0 at roof base / terrace floor). "
    "+x = East (right in front/top view), -x = West (left), +z = South (towards front/viewer), -z = North (towards back/top of plan), +y = up. "
    "Ground level is at y = -buildingHeight. Panel azimuth is degrees clockwise from North (180 = facing South, 90 = East, 270 = West, 0 = North). "
    "Tilt is degrees from horizontal (0 = flat). "
    "A standard residential PV module is ~1.13 m wide x 1.95 m long (or ~1.05 x 1.75 m)."
)

RECON_PROMPT = f"""You are an expert 3D architectural & solar-engineering vision reconstructor.
Analyze the uploaded house / rooftop photo(s) carefully and produce an ACCURATE, COMPLETE, proportional 3D scene graph so a Three.js CAD engine can render an authentic digital twin matching the photos.

{CONVENTIONS}

CRITICAL RULES FOR HIGH FIDELITY:
1. Read ALL uploaded photos together (front, back, side, top/aerial, rooftop). If a single collage image contains labeled panels (e.g. FRONT VIEW, BACK VIEW, TOP VIEW), inspect ALL sub-views in it!
2. ROOF & HOUSE GEOMETRY:
   - Determine roof.type: "flat" (terrace with parapet), "gable", "hip", or "shed".
   - Estimate realistic width (E-W m), depth (N-S m), buildingHeight (m), pitch (deg, 0 for flat), parapetHeight (m, ~0.8-1.1 for flat terrace, 0 for sloped), parapetThickness (~0.2-0.25).
   - Sample realistic hex colors from the photos: wallColor, roofColor (concrete/tile color, NOT panel blue), groundColor.
   - Include "wings" ONLY if there are distinct secondary architectural volumes (e.g., side garage, porch, upper stairwell room, adjacent lower roof terrace).
   - Include "openings" (windows/doors) visible on exterior house walls (skip if only rooftop views are given and exterior walls aren't visible, or infer sensible residential windows).
3. SOLAR PANELS (CRITICAL):
   - Count the EXACT number of rows and panels per row visible in the photos! (For example, if you see 2 rows of 5 portrait panels = 10 panels total, output all 10 panels with tight ~1.18m center-to-center spacing along the row!).
   - Do NOT overlap panels. Set realistic tilt (e.g. 15-22 deg on flat roofs, or matching roof pitch on sloped roofs) and azimuth (180 if facing South/front).
4. HARDWARE & OBSTACLES:
   - Include rooftop obstacles visible (water_tank with radius & height, stairwell with width/depth/height, ac_unit, chimney).
   - If a wall-mounted solar inverter is visible on a parapet wall, add it to "hardware": {{"id":"inv1","type":"inverter","wall":"east"|"west"|"north"|"south","offset":-0.4..0.4}}.
5. SURROUNDING ENVIRONMENT:
   - Add EVERY prominent tree visible around the house/horizon in "trees" at realistic positions outside the house footprint (|x| > width/2 + 1 or |z| > depth/2 + 1). Set "kind": "palm" for palm/coconut trees and "broadleaf" for leafy trees!
   - Add nearby neighboring buildings visible in the background/sides in "neighbors" (outside the main house footprint, |x| or |z| well beyond the main building).

Reply with ONLY valid JSON matching this exact schema:
{{
  "name": "short descriptive name",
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
  "wings": [
    {{"id":"w1","x":number,"z":number,"width":number,"depth":number,"height":number,"yBase":number,"roofType":"flat|gable","pitch":number,"wallColor":"#hex","roofColor":"#hex"}}
  ],
  "openings": [
    {{"wall":"front|back|east|west","kind":"window|door","u":number,"floor":0,"width":number,"height":number}}
  ],
  "obstacles": [
    {{"id":"ob1","type":"water_tank|stairwell|chimney|ac_unit|other","x":number,"z":number,"radius":number,"width":number,"depth":number,"height":number,"color":"#hex"}}
  ],
  "hardware": [
    {{"id":"inv1","type":"inverter","wall":"east|west|north|south","offset":number}}
  ],
  "trees": [
    {{"id":"tree1","kind":"palm|broadleaf","x":number,"z":number,"height":number,"radius":number}}
  ],
  "neighbors": [
    {{"id":"nb1","x":number,"z":number,"width":number,"depth":number,"height":number,"roofType":"flat|gable","wallColor":"#hex","roofColor":"#hex"}}
  ],
  "panels": [
    {{"id":"p1","x":number,"z":number,"width":number,"length":number,"tilt":number,"azimuth":number}}
  ],
  "notes": "brief summary of what was observed in each photo"
}}"""


def _encode_image_part(raw_bytes: bytes, max_side: int = 1280) -> dict[str, Any]:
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


def _post_gemini(model: str, api_key: str, payload: dict[str, Any], timeout: float = 90.0) -> tuple[dict[str, Any], str]:
    """Post a generateContent request, falling back to gemini-3.5-flash-lite if primary returns 404/503."""
    candidates = [model] + ([m for m in ("gemini-3.5-flash-lite",) if m != model])
    last_err = ""
    for candidate in candidates:
        url = f"https://generativelanguage.googleapis.com/v1beta/models/{candidate}:generateContent?key={api_key}"
        try:
            resp = httpx.post(url, json=payload, timeout=timeout)
            if resp.status_code == 200:
                return resp.json(), candidate
            last_err = f"Gemini API {resp.status_code}: {resp.text[:350]}"
            if resp.status_code not in (404, 503):
                break
        except httpx.TimeoutException as exc:
            last_err = f"Gemini timeout on {candidate}: {exc}"
    raise RuntimeError(last_err or "Gemini request failed")


def _sanitize_scene(scene: dict[str, Any], known_width: float = 0.0, roof_hint: str = "auto") -> dict[str, Any]:
    """Ensure required scene collections and bounded roof fields exist on Gemini output."""
    roof = scene.setdefault("roof", {})
    if not isinstance(roof, dict):
        roof = {}
        scene["roof"] = roof
    if known_width and known_width > 1.0:
        roof["width"] = round(float(known_width), 2)
    if roof_hint and roof_hint != "auto":
        roof["type"] = roof_hint
    for key in ("wings", "openings", "obstacles", "hardware", "trees", "neighbors", "panels"):
        if not isinstance(scene.get(key), list):
            scene[key] = []
    return scene


def reconstruct_with_gemini(
    uploads: list[tuple[str, bytes, str]],
    api_key: str,
    model: str = "gemini-3-flash-preview",
    known_width: float = 0.0,
    roof_hint: str = "auto",
) -> dict[str, Any]:
    """Call Gemini Vision REST API to reconstruct an authentic 3D house & solar scene graph."""
    t0 = time.time()
    parts: list[dict[str, Any]] = []
    for idx, (fname, raw_bytes, view_hint) in enumerate(uploads):
        parts.append({"text": f"Photo {idx + 1} (filename: {fname}, view tag: {view_hint}):"})
        parts.append(_encode_image_part(raw_bytes))

    constraints = []
    if known_width and known_width > 1.0:
        constraints.append(f"The main house/roof east-west width is {known_width:.2f} metres; calibrate all coordinates and dimensions to this width.")
    if roof_hint and roof_hint != "auto":
        constraints.append(f"User specified roof type: {roof_hint}.")
    parts.append({"text": RECON_PROMPT + ("\n\nUSER CONSTRAINTS:\n" + "\n".join(constraints) if constraints else "")})

    payload = {
        "contents": [{"role": "user", "parts": parts}],
        "generationConfig": {
            "temperature": 0.15,
            "responseMimeType": "application/json",
            "maxOutputTokens": 8192,
        },
    }
    data, used_model = _post_gemini(model, api_key, payload, timeout=90.0)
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
    """Use Gemini to apply a natural-language edit to panels, trees, obstacles, or roof."""
    prompt = (
        f"You edit a 3D rooftop solar digital twin. {CONVENTIONS}\n"
        "If selectedPanelIds is non-empty and the instruction refers to selected panels, edit those panels; otherwise apply appropriately to the array or scene (trees, obstacles, roof).\n"
        f"Instruction: {instruction}\n\n"
        f"Current scene JSON:\n{json.dumps(scene_ctx)}\n\n"
        'Reply with ONLY valid JSON: {"message": "<short summary>", "roof": {...optional...}, "obstacles": [...optional...], "trees": [...optional...], "panels": [...full updated panel list...]}'
    )
    payload = {
        "contents": [{"role": "user", "parts": [{"text": prompt}]}],
        "generationConfig": {"temperature": 0.1, "responseMimeType": "application/json", "maxOutputTokens": 4096},
    }
    data, _ = _post_gemini(model, api_key, payload, timeout=45.0)
    text = "".join(p.get("text", "") for p in data["candidates"][0]["content"]["parts"] if not p.get("thought"))
    return _extract_json(text)
