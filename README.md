# SolarTwin — Interactive Photo-to-3D Rooftop Solar Digital Twin

Browser + FastAPI AI digital twin: upload 1–2 photos of your house, rooftop, indoor setup, or yard (or start from a quick preset) → **Gemini Vision AI** or local offline AI (**Depth Anything V2 Small** + **SegFormer-B0**) → interactive Three.js 3D environment with snap-to-grid panel placement, real-time Sun/Moon/Night shadows, plain-English shading insights, Street Sightline Preview, and a natural-language Copilot.

## Setup & Run

1. Install Python dependencies:
   ```bash
   pip install -r requirements.txt
   ```
2. Optional — copy `.env.example` to `.env` and add your Gemini API key (if omitted, the offline Depth Anything V2 + SegFormer pipeline runs locally):
   ```bash
   cp .env.example .env
   ```
3. Start the server and open **http://localhost:8000**:
   ```bash
   python server.py
   # or run.bat (Windows) / ./run.sh (macOS, Linux)
   ```

## Guided 3-Step Workflow
1. **Build Roof** – upload 1–2 photos with angle guidance, or pick a preset (*Flat Terrace*, *Sloped Tile Roof*, *Commercial Shed*).
2. **Place & Optimize** – *Auto-Fill Suggested Panels*, *Auto-Optimize Tilt & Layout*, click any panel/tree/obstacle for the floating inspector card, or drag panels with magnetic row/column alignment guides.
3. **Simulate & Save** – scrub time of day (with **Day / Sunset / Night**, Moon, stars & streetlights), toggle *Summer / Monsoon / Winter*, view green/amber/red sun-health colors and plain-English shading callouts, or align over your photo in **Street Sightline Preview**.

## Documentation
- [Architecture & Coordinate System](docs/ARCHITECTURE.md)
- [HTTP API Reference](docs/API.md)
- [Troubleshooting & FAQ](docs/TROUBLESHOOTING.md)
- [Contributing Guide](CONTRIBUTING.md)
- [Changelog](CHANGELOG.md)
