# Environment Types & 3D Viewing Modes

SolarTwin adapts both its AI reconstruction pipeline and Three.js renderer based on the uploaded photo or chosen starter preset.

## Supported Environments (`environmentType`)

| Environment | Description | Key 3D Elements |
| :--- | :--- | :--- |
| `indoor_room` | Interior rooms, halls, living areas, offices, or indoor solar demonstrations | Open-front cutaway room, cutout windows with mullions, doors, furniture props, cables, leaning panels, photo back-wall projection |
| `rooftop` | Terrace or sloped roof arrays | Flat/gable/hip/shed roof geometry, parapet walls, water tanks, stairwells, inverter hardware, ballast struts |
| `exterior_house` | Street-level / yard photos of full buildings | Multi-story facade, roof silhouette, nearby neighbor buildings, trees, street & compound wall surroundings |
| `ground_field` | Open land, gardens, courtyards, or ground-mounted sites | Terrain plane, perimeter horizon trees, ground-mounted panels |

## Viewing & Export Modes

- **🏛️ 3D Scene Twin**: Interactive architectural & furniture/panel model with click-to-edit inspector, magnetic grid snapping, real-time Sun/Moon shadow simulation, and Copilot natural-language editing.
- **🧊 3D Photo Model**: High-resolution watertight 3D sculpted relief mesh extruded from Depth Anything V2 with textured pixels and a studio plinth frame (`depthMeshes`). General non-rooftop photos with minimal CAD props open this mode automatically.
- **📸 Street Sightline Preview**: Aligns the 3D scene directly over an uploaded photo or live camera feed with opacity, scale, and rotation sliders.
- **✨ Particles**: Toggles floating sunbeam dust motes and solar photon / cable energy-flow sparks.
- **📷 Snapshot**: Downloads the active 3D viewport as a PNG file.

## Keyboard Shortcuts

- `Ctrl+Z` / `Cmd+Z`: Undo last panel or scene change.
- `Delete` / `Backspace`: Remove currently selected panel(s), tree, obstacle, or prop.
- `Escape`: Deselect all items and close the floating inspector.
