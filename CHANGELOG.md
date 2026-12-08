# Changelog

All notable changes to **SolarTwin** are documented in this file.

## [0.4.0] — 2026-12-08
### Added
- Indoor room/hall (`indoor_room`) and open ground (`ground_field`) 3D reconstruction across Gemini Vision and offline SegFormer + Depth Anything V2.
- Watertight `180px` 3D Photo Model diorama (`🧊 3D Photo Model`) with studio plinth and automatic routing for general uploads.
- Detailed room cutouts (`buildWallWithCutout`), 25+ furniture/hardware prop builders, `TubeGeometry` cables, and uploaded photo wall projection.
- **Sunbeam dust & solar energy particles** (`✨ Particles`), **Sunlit Indoor Hall** preset, keyboard shortcuts (`Ctrl+Z`, `Delete`, `Escape`), and one-click PNG **Snapshot** export.

## [0.3.0] — 2026-12-06
### Added
- Guided 3-step onboarding wizard (**Build Roof → Place & Optimize → Simulate & Save**).
- Floating click-to-edit inspector card for panels, trees, and rooftop obstacles.
- Magnetic grid and row/column alignment guidelines when dragging panels.
- Color-coded panel sun-health tinting and plain-English shading callouts.
- Docked natural-language Copilot bar with starter prompt chips.
- **Street Sightline Preview** with photo-to-3D opacity, scale, and rotation controls.
- Automated unit tests, SVG favicon, accessibility outlines, and GitHub Actions CI.

## [0.2.0] — 2026-12-05
### Added
- FastAPI backend (`server.py`) with `/api/health`, `/api/reconstruct`, and `/api/prompt`.
- Gemini Vision 3D scene reconstruction (`gemini_reconstruct.py`) with model fallback.
- Offline Depth Anything V2 + SegFormer-B0 fallback (`reconstructor.py`).
- Day / Sunset / Night sky shader, Moon arc, starfield, glowing windows, and streetlights.

## [0.1.0] — 2026-12-05
### Added
- Initial Three.js rooftop solar digital twin with bundled Three.js, shadows, and clear-sky optimizer.
