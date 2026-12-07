# Troubleshooting & FAQ

## Gemini returns 503 ("high demand")
- `gemini_reconstruct.py` automatically falls back across `gemini-3.5-flash-lite`, `gemini-3-flash-preview`, and `gemini-3.1-flash-lite`.
- You can also switch **AI engine** in **Advanced / Developer** to **Local Depth + SegFormer (offline)** at any time.

## Browser loads an older UI after updates
- Hard-refresh with `Ctrl + Shift + R` (Windows/Linux) or `Cmd + Shift + R` (macOS) so cached ES modules (`app.js`) are reloaded.

## `Live AR` / Camera Preview says unavailable
- Ensure you open the app via `http://localhost:8000` (not `file://`) and grant camera permission in your browser.
- On desktops without a webcam, use **Street Sightline Preview** with your uploaded photo and the **Photo ↔ 3D** opacity slider.

## Energy numbers vs. actual utility bills
- Simulation outputs use an astronomical clear-sky irradiance model with configurable efficiency, performance ratio, and seasonal clearness. Use them for layout and shading comparisons rather than bankable yield guarantees.
