# SolarTwin — Interactive Photo-to-3D Rooftop Solar Digital Twin

Browser + FastAPI AI digital twin: upload 1–2 photos of your house, rooftop, indoor setup, or yard (or start from a quick preset) → **Gemini Vision AI** or local offline AI (**Depth Anything V2 Small** + **SegFormer-B0**) → interactive Three.js 3D environment with snap-to-grid panel placement, real-time Sun/Moon/Night shadows, plain-English shading insights, Street Sightline Preview, and a natural-language Copilot.

## Setup & Run

1. Install Python dependencies:
   ```bash
   # Full local setup (includes offline Depth Anything V2 + SegFormer AI):
   pip install -r requirements-local.txt
   # Or lightweight cloud/Gemini-only setup:
   pip install -r requirements.txt
   ```
2. Optional — copy `.env.example` to `.env` and add your Gemini API key (if omitted locally, the offline Depth Anything V2 + SegFormer pipeline runs locally):
   ```bash
   cp .env.example .env
   ```
3. Start the server and open **http://localhost:8000** (or **http://localhost:8000/digital-twin** for the Luminous Core HIL telemetry view):
   ```bash
   python server.py
   # or run.bat (Windows) / ./run.sh (macOS, Linux)
   ```

## Deploy to Vercel
1. Connect this GitHub repository in Vercel (**Framework Preset**: `Other`, **Root Directory**: repository root).
2. Add `GEMINI_API_KEY` (and optionally `GEMINI_MODEL=gemini-3-flash-preview`) in **Vercel Project Settings → Environment Variables** (or enter a key in **Advanced / Developer** in the UI).
3. Deploy — `vercel.json` + `api/index.py` run the FastAPI backend with lightweight `requirements.txt` while serving the Three.js frontend and `/digital-twin` statically from CDN.

## Guided 3-Step Workflow & Demo Presets
1. **Build Roof / Environment** – click a 1-click **Demo Preset** (*Rooftop (Shade)*, *Outdoor House*, *Indoor Lab*), pick a roof template, or upload 1–2 photos of any room, hall, house, rooftop, or open site. If an uploaded photo has dark monocrystalline or low-contrast modules, use **Use Center Region as PV Array** in the Luminous Core drawer.
2. **Place & Optimize** – *Auto-Fill Suggested Panels*, *Auto-Optimize Tilt & Layout*, click any panel/tree/obstacle/prop for the floating inspector card, drag panels with magnetic row/column guides, or use Copilot (`shade`, `mitigate`, `reset`, `indoor`, `outdoor` work even offline via rule-based fallback).
3. **Simulate, Telemetry & Save** – scrub time of day, monitor live Lambert W `P_act / P_exp` residuals and P-V / P-I GMPPT curves synced with `GET /api/telemetry` (**HIL: LIVE SERIAL** for ESP32/Arduino USB streams or **HIL: PHYSICS SIM**), and export JSON or a **Snapshot** PNG.

## Documentation
- [Environment Types & 3D Viewing Modes](docs/INDOOR_AND_3D_MODES.md)
- [Architecture & Coordinate System](docs/ARCHITECTURE.md)
- [HTTP API Reference](docs/API.md)
- [Troubleshooting & FAQ](docs/TROUBLESHOOTING.md)
- [Contributing Guide](CONTRIBUTING.md)
- [Changelog](CHANGELOG.md)
