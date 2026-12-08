import os

os.environ.setdefault("KMP_DUPLICATE_LIB_OK", "TRUE")
os.environ.setdefault("HF_HUB_DISABLE_XET", "1")
os.environ.setdefault("HF_HUB_DISABLE_SYMLINKS_WARNING", "1")

from contextlib import asynccontextmanager
import json
import threading
from pathlib import Path
from typing import List

import uvicorn
from dotenv import load_dotenv
from fastapi import Body, FastAPI, File, Form, HTTPException, Request, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles

from gemini_reconstruct import _encode_image_part, edit_scene_with_gemini, reconstruct_with_gemini
from reconstructor import load_models, models_ready, reconstruct_house_scene

BASE_DIR = Path(__file__).resolve().parent
load_dotenv(BASE_DIR / ".env")

@asynccontextmanager
async def _lifespan(_app: FastAPI):
    threading.Thread(target=load_models, daemon=True).start()
    yield


app = FastAPI(title="SolarTwin 3D Reconstruction Server", lifespan=_lifespan)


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
            if include_depth_mesh:
                local_res = reconstruct_house_scene(uploads=uploads[:1], known_width=known_width, roof_hint=roof_hint, include_depth_mesh=True)
                result["depthMeshes"] = local_res.get("depthMeshes", [])
            return JSONResponse(result)
        except Exception as exc:
            if engine == "gemini":
                raise HTTPException(status_code=500, detail=f"Gemini reconstruction failed: {exc}") from exc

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


@app.post("/api/prompt")
async def prompt_endpoint(body: dict = Body(...)) -> JSONResponse:
    instruction = str(body.get("instruction", "")).strip()
    if not instruction:
        raise HTTPException(status_code=400, detail="Missing instruction")
    key, model = _gemini_creds(str(body.get("gemini_key", "")), str(body.get("gemini_model", "")))
    if not key:
        raise HTTPException(status_code=400, detail="Gemini API key not configured")
    try:
        out = edit_scene_with_gemini(instruction=instruction, scene_ctx=body.get("scene", {}), api_key=key, model=model)
        return JSONResponse(out)
    except Exception as exc:
        raise HTTPException(status_code=500, detail=f"Gemini prompt edit failed: {exc}") from exc


@app.get("/digital-twin")
@app.get("/digital-twin/")
def digital_twin_page() -> FileResponse:
    """Serve the Luminous Core Physics-Informed Digital Twin dashboard."""
    return FileResponse(BASE_DIR / "digital-twin.html")


app.mount("/", StaticFiles(directory=str(BASE_DIR), html=True), name="static")

if __name__ == "__main__":
    port = int(os.environ.get("PORT", "8000"))
    uvicorn.run(app, host="127.0.0.1", port=port, log_level="info")
