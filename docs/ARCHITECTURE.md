# SolarTwin Architecture

## Coordinate System
All 3D scene measurements use **metres** with a right-handed Three.js Y-up frame:
- **Origin `(0, 0, 0)`**: horizontal centre of the roof eave plane (`y = 0` at roof base / terrace floor).
- **`+x`**: East (`-x` = West).
- **`+z`**: South (`-z` = North).
- **`+y`**: Up (`y = -buildingHeight` is ground level).
- **Azimuth**: degrees clockwise from North (`0°` = North, `90°` = East, `180°` = South, `270°` = West).
- **Tilt**: degrees from horizontal (`0°` = flat).

## System Overview
1. **Frontend (`index.html`, `style.css`, `app.js`)**:
   - Bundled Three.js (`vendor/three`) renders the house, sloped/flat roofs, galvanized racking, trees, surroundings, sky dome, Sun, and Moon.
   - Raycasting samples a grid across every panel toward `sunVector(alt, az)` against parapets, obstacles, roof geometry, trees, and neighbor buildings to estimate lit fraction and clear-sky kWh.
2. **Backend (`server.py`)**:
   - Serves static assets and exposes `/api/health`, `/api/reconstruct`, `/api/prompt`, and `/api/presets`.
3. **AI Reconstruction (`gemini_reconstruct.py`, `reconstructor.py`)**:
   - Uses Gemini Vision when `GEMINI_API_KEY` is configured, with local Depth Anything V2 + SegFormer-B0 as an offline fallback.
