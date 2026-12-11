import json
import os
import sys
import traceback

try:
    import os

    os.environ.setdefault("KMP_DUPLICATE_LIB_OK", "TRUE")
    os.environ.setdefault("HF_HUB_DISABLE_XET", "1")
    os.environ.setdefault("HF_HUB_DISABLE_SYMLINKS_WARNING", "1")

    import asyncio
    from contextlib import asynccontextmanager
    import json
    import re
    import threading
    import time
    from pathlib import Path
    from typing import Any, List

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

    from gemini_reconstruct import _encode_image_part, edit_scene_with_gemini, reconstruct_with_gemini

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
except BaseException as _startup_exc:  # pragma: no cover
    _startup_error = f"{type(_startup_exc).__name__}: {_startup_exc}"
    _startup_trace = traceback.format_exc()
    print("SOLARTWIN SERVER STARTUP ERROR:", _startup_trace, file=sys.stderr)

    async def app(scope, receive, send):  # type: ignore[misc]
        if scope.get("type") != "http":
            return
        payload = json.dumps({
            "ok": False,
            "error": _startup_error,
            "path": scope.get("path", ""),
            "cwd": os.getcwd(),
            "files": sorted(os.listdir("."))[:50],
            "sysPath": sys.path[:8],
            "traceback": _startup_trace[-1800:],
        }).encode("utf-8")
        await send({"type": "http.response.start", "status": 500, "headers": [(b"content-type", b"application/json")]})
        await send({"type": "http.response.body", "body": payload})
