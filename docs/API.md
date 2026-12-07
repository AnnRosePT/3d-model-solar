# SolarTwin HTTP API Reference

Base URL: `http://localhost:8000`

## `GET /api/health`
Returns backend readiness, Gemini configuration status, and whether local Depth Anything V2 + SegFormer models are warmed up.

## `GET /api/version`
Returns the current SolarTwin server version and supported environment types.

## `GET /api/presets`
Returns metadata for the built-in quick-start roof templates (`terrace`, `sloped`, `shed`).

## `POST /api/reconstruct`
Multipart form endpoint accepting one or more house, rooftop, indoor, or yard photos (`photos`) plus optional form fields:
- `views`: JSON array of view hints (`"auto"`, `"rooftop"`, `"front"`, `"side"`, `"back"`, `"top"`).
- `known_width`: optional width in metres (`float`) for scale calibration.
- `roof_hint`: `"auto" | "flat" | "gable" | "hip" | "shed"`.
- `include_depth_mesh`: boolean (`false` by default).
- `engine`: `"auto" | "gemini" | "local"`.

Returns a normalized 3D scene JSON (`environmentType`, `roof`, `wings`, `openings`, `obstacles`, `hardware`, `props`, `cables`, `trees`, `neighbors`, `panels`).

## `POST /api/prompt`
Applies a natural-language edit (`instruction`) to the provided `scene` JSON via Gemini and returns updated scene collections plus a human-readable `message`.
