"""Offline photo-to-3D rooftop reconstruction using Depth Anything V2 and SegFormer-B0."""

import os

os.environ.setdefault("KMP_DUPLICATE_LIB_OK", "TRUE")
os.environ.setdefault("HF_HUB_DISABLE_XET", "1")
os.environ.setdefault("HF_HUB_DISABLE_SYMLINKS_WARNING", "1")

import base64
import io
import threading
import time
from typing import Any

import numpy as np
import torch
import torch.nn.functional as F
from PIL import Image, ImageOps
from scipy import ndimage
from transformers import (
    AutoImageProcessor,
    AutoModelForDepthEstimation,
    AutoModelForSemanticSegmentation,
)

DEPTH_MODEL_ID = "depth-anything/Depth-Anything-V2-Small-hf"
SEG_MODEL_ID = "nvidia/segformer-b0-finetuned-ade-512-512"

SKY_IDS = {2}
BUILDING_IDS = {0, 1, 8, 14, 25, 48, 58, 86}
TREE_IDS = {4, 17, 72}
GROUND_IDS = {3, 6, 9, 11, 13, 29, 46, 52}

INDOOR_FLOOR_ID = 3
INDOOR_CEIL_ID = 5
INDOOR_WALL_ID = 0
INDOOR_WIN_ID = 8
INDOOR_DOOR_IDS = {14, 58}
OUTDOOR_NATURAL_GROUND_IDS = {9, 11, 13, 29, 46}
INDOOR_PROP_MAP = {
    7: "bed",
    10: "cabinet",
    15: "table",
    17: "potted_plant",
    19: "chair",
    23: "sofa",
    30: "chair",
    33: "desk",
    36: "lamp",
    41: "power_station",
    43: "board",
    56: "table",
    64: "table",
    75: "chair",
    144: "board",
}

_lock = threading.Lock()
_models: dict[str, Any] = {}


def load_models() -> dict[str, Any]:
    """Thread-safe lazy loader for Depth Anything V2 Small and SegFormer-B0."""
    if _models.get("ready"):
        return _models
    with _lock:
        if _models.get("ready"):
            return _models
        t0 = time.time()
        depth_proc = AutoImageProcessor.from_pretrained(DEPTH_MODEL_ID)
        depth_model = AutoModelForDepthEstimation.from_pretrained(DEPTH_MODEL_ID).eval()
        seg_proc = AutoImageProcessor.from_pretrained(SEG_MODEL_ID)
        seg_model = AutoModelForSemanticSegmentation.from_pretrained(SEG_MODEL_ID).eval()
        _models.update(
            {
                "depth_proc": depth_proc,
                "depth_model": depth_model,
                "seg_proc": seg_proc,
                "seg_model": seg_model,
                "ready": True,
                "load_sec": round(time.time() - t0, 2),
            }
        )
    return _models


def models_ready() -> bool:
    return bool(_models.get("ready"))


def _img_to_b64(img: Image.Image, quality: int = 86) -> str:
    buf = io.BytesIO()
    img.convert("RGB").save(buf, format="JPEG", quality=quality)
    return "data:image/jpeg;base64," + base64.b64encode(buf.getvalue()).decode("ascii")


def _arr_to_b64(arr: np.ndarray) -> str:
    return base64.b64encode(np.ascontiguousarray(arr).tobytes()).decode("ascii")


def _resize_max(img: Image.Image, max_side: int = 768) -> Image.Image:
    img = ImageOps.exif_transpose(img).convert("RGB")
    w, h = img.size
    scale = min(1.0, max_side / max(w, h))
    if scale < 1.0:
        img = img.resize((max(16, int(round(w * scale))), max(16, int(round(h * scale)))), Image.Resampling.LANCZOS)
    return img


def _rgb_hex(arr_rgb: np.ndarray, default: str) -> str:
    if len(arr_rgb) < 10:
        return default
    med = np.median(arr_rgb, axis=0).astype(int)
    return "#{:02x}{:02x}{:02x}".format(int(np.clip(med[0], 0, 255)), int(np.clip(med[1], 0, 255)), int(np.clip(med[2], 0, 255)))


def infer_depth_and_seg(img: Image.Image) -> tuple[np.ndarray, np.ndarray]:
    """Run Depth Anything V2 and SegFormer-B0 on a single PIL image."""
    m = load_models()
    w, h = img.size

    with torch.no_grad():
        d_in = m["depth_proc"](images=img, return_tensors="pt")
        d_raw = m["depth_model"](**d_in).predicted_depth
        d_up = F.interpolate(d_raw.unsqueeze(1), size=(h, w), mode="bicubic", align_corners=False).squeeze()
        disp = d_up.cpu().numpy().astype(np.float32)

        s_in = m["seg_proc"](images=img, return_tensors="pt")
        s_logits = m["seg_model"](**s_in).logits
        s_up = F.interpolate(s_logits, size=(h, w), mode="bilinear", align_corners=False).squeeze(0)
        seg = s_up.argmax(dim=0).cpu().numpy().astype(np.int32)

    p2, p98 = np.percentile(disp, [2, 98])
    disp_norm = np.clip((disp - p2) / max(float(p98 - p2), 1e-5), 0.0, 1.0)
    return disp_norm, seg


def _largest_component(mask: np.ndarray, min_frac: float = 0.015) -> np.ndarray:
    lbl, n = ndimage.label(mask)
    if n == 0:
        return np.zeros_like(mask, dtype=bool)
    counts = np.bincount(lbl.ravel())
    counts[0] = 0
    best = int(counts.argmax())
    if counts[best] < mask.size * min_frac:
        return np.zeros_like(mask, dtype=bool)
    return lbl == best


def _detect_panel_mask(arr: np.ndarray) -> np.ndarray:
    """Detect dark-blue / dark-slate photovoltaic solar panel surfaces."""
    r, g, b = arr[:, :, 0].astype(np.float32), arr[:, :, 1].astype(np.float32), arr[:, :, 2].astype(np.float32)
    blue_pv = (b > r + 12) & (b >= g + 3) & (r < 125) & (b < 200)
    dark_pv = (r < 62) & (g < 74) & (b < 105) & (b >= r + 5)
    mask = ndimage.binary_opening(blue_pv | dark_pv, iterations=2)
    mask = ndimage.binary_closing(mask, iterations=2)
    return mask


def _is_rooftop_terrace_photo(arr: np.ndarray, disp: np.ndarray, seg: np.ndarray) -> bool:
    """Distinguish a photo taken ON a rooftop/terrace from a street-level exterior house photo."""
    h, _ = disp.shape
    panel_mask = _detect_panel_mask(arr)
    panel_frac = float(panel_mask.mean())

    bottom_disp = float(np.median(disp[int(h * 0.72) :, :]))
    mid_disp = float(np.median(disp[int(h * 0.25) : int(h * 0.55), :]))
    sky_top = float(np.isin(seg[: int(h * 0.4), :], list(SKY_IDS)).mean())
    ground_bottom = float(np.isin(seg[int(h * 0.65) :, :], [6, 9, 13, 29]).mean())

    if panel_frac > 0.05 and bottom_disp > mid_disp + 0.12:
        return True
    if sky_top > 0.22 and ground_bottom < 0.08 and bottom_disp > 0.58 and mid_disp < 0.38:
        bot = arr[int(h * 0.78) :, :, :]
        sat = bot.max(axis=2).astype(np.float32) - bot.min(axis=2).astype(np.float32)
        if float(np.median(sat)) < 34 and float(np.median(bot)) > 105:
            return True
    return False


def _is_indoor_room_photo(seg: np.ndarray) -> bool:
    """Detect interior rooms/halls from ADE20K ceiling, floor, wall, and furniture classes."""
    sky_frac = float(np.isin(seg, list(SKY_IDS)).mean())
    nat_ground = float(np.isin(seg, list(OUTDOOR_NATURAL_GROUND_IDS)).mean())
    if sky_frac > 0.04 or nat_ground > 0.04:
        return False
    floor_frac = float((seg == INDOOR_FLOOR_ID).mean())
    ceil_frac = float((seg == INDOOR_CEIL_ID).mean())
    wall_frac = float((seg == INDOOR_WALL_ID).mean())
    prop_frac = float(np.isin(seg, list(INDOOR_PROP_MAP.keys())).mean())
    return (
        ceil_frac > 0.015
        or (prop_frac > 0.025 and (floor_frac > 0.03 or wall_frac > 0.06))
        or (floor_frac > 0.08 and wall_frac > 0.12)
    )


def _is_ground_field_photo(seg: np.ndarray) -> bool:
    """Detect outdoor open ground, garden, yard, or field scenes without a dominant close house."""
    sky_frac = float(np.isin(seg, list(SKY_IDS)).mean())
    nat_ground = float(np.isin(seg, list(OUTDOOR_NATURAL_GROUND_IDS)).mean())
    bldg_frac = float(np.isin(seg, list(BUILDING_IDS)).mean())
    return nat_ground > 0.26 and bldg_frac < 0.14 and sky_frac >= 0.03


def _classify_view(view_hint: str, arr: np.ndarray, disp: np.ndarray, seg: np.ndarray) -> str:
    """Resolve photo camera angle ('indoor_room', 'ground_field', 'top', 'rooftop', or 'front')."""
    if view_hint and view_hint != "auto":
        return view_hint
    if _is_indoor_room_photo(seg):
        return "indoor_room"
    if _is_ground_field_photo(seg):
        return "ground_field"
    sky_frac = float(np.isin(seg, list(SKY_IDS)).mean())
    ground_frac = float(np.isin(seg, list(GROUND_IDS)).mean())
    bldg_frac = float(np.isin(seg, list(BUILDING_IDS)).mean())
    if sky_frac < 0.03 and ground_frac < 0.15 and bldg_frac > 0.25:
        return "top"
    if _is_rooftop_terrace_photo(arr, disp, seg):
        return "rooftop"
    return "front"


def _extract_indoor_scene(
    img: Image.Image,
    disp: np.ndarray,
    seg: np.ndarray,
    known_width: float = 0.0,
) -> dict[str, Any]:
    """Build an indoor room/hall 3D environment with cutout openings and segmented props."""
    arr = np.asarray(img.convert("RGB"))
    h, w = seg.shape

    floor_mask = seg == INDOOR_FLOOR_ID
    wall_mask = seg == INDOOR_WALL_ID
    floor_frac = float(floor_mask.mean())
    room_w = round(float(known_width), 2) if known_width > 2.0 else (10.5 if floor_frac > 0.25 else 7.6)
    room_d = 9.0 if floor_frac > 0.25 else 6.6
    room_h = 4.0 if (seg == INDOOR_CEIL_ID).mean() > 0.06 or room_w >= 9.5 else 3.3

    wall_color = "#e6dcc8"
    if wall_mask.any():
        wc = arr[wall_mask]
        hi_wc = wc[wc.mean(axis=1) > 95]
        src_wc = hi_wc if len(hi_wc) > 25 else wc
        r_v, g_v, b_v = np.percentile(src_wc, 62, axis=0)
        wall_color = f"#{int(r_v):02x}{int(g_v):02x}{int(b_v):02x}"

    floor_color = "#bfa788"
    if floor_mask.any():
        fc = arr[floor_mask]
        hi_fc = fc[fc.mean(axis=1) > 70]
        src_fc = hi_fc if len(hi_fc) > 25 else fc
        r_v, g_v, b_v = np.percentile(src_fc, 60, axis=0)
        floor_color = f"#{int(r_v):02x}{int(g_v):02x}{int(b_v):02x}"

    openings: list[dict[str, Any]] = []
    min_open_px = max(24, int(0.004 * h * w))
    for open_mask, open_type in ((seg == INDOOR_WIN_ID, "window"), (np.isin(seg, list(INDOOR_DOOR_IDS)), "door")):
        labeled, n_comp = ndimage.label(open_mask)
        for comp_id in range(1, n_comp + 1):
            comp = labeled == comp_id
            area = int(comp.sum())
            if area < min_open_px or len(openings) >= 10:
                continue
            ys, xs = np.where(comp)
            cx_norm = float(xs.mean()) / w
            cy_norm = float(ys.mean()) / h
            span_w_px = int(xs.max() - xs.min() + 1)
            span_h_px = int(ys.max() - ys.min() + 1)
            mean_disp = float(disp[comp].mean())

            if cx_norm < 0.24:
                wall_name = "west"
                wall_len = room_d
                u_norm = round(float(np.clip((mean_disp - 0.5) * 0.72, -0.4, 0.4)), 3)
            elif cx_norm > 0.76:
                wall_name = "east"
                wall_len = room_d
                u_norm = round(float(np.clip((mean_disp - 0.5) * 0.72, -0.4, 0.4)), 3)
            else:
                wall_name = "north"
                wall_len = room_w
                u_norm = round(float(np.clip((cx_norm - 0.5) * 0.85, -0.42, 0.42)), 3)

            if open_type == "door":
                ow = round(float(np.clip(span_w_px / w * room_w * 0.85, 0.9, 2.6)), 2)
                oh = round(float(np.clip(span_h_px / h * room_h * 1.15, 2.0, min(2.8, room_h - 0.35))), 2)
                cy_m = round(oh / 2.0, 2)
            else:
                ow = round(float(np.clip(span_w_px / w * room_w * 0.9, 1.0, min(4.8, wall_len * 0.55))), 2)
                oh = round(float(np.clip(span_h_px / h * room_h * 1.1, 1.0, room_h * 0.65)), 2)
                sill = float(np.clip((1.0 - ys.max() / h) * room_h * 0.8, 0.45, max(0.5, room_h - oh - 0.35)))
                cy_m = round(sill + oh / 2.0, 2)

            openings.append({
                "wall": wall_name,
                "kind": open_type,
                "u": u_norm,
                "y": cy_m,
                "width": ow,
                "height": oh,
                "mullions": open_type == "window",
            })

    props: list[dict[str, Any]] = []
    min_prop_px = max(20, int(0.0025 * h * w))
    prop_defaults = {
        "chair": (0.55, 0.55, 0.85, "#6b5544"),
        "table": (1.5, 0.85, 0.75, "#d8d5ce"),
        "desk": (1.5, 0.75, 0.76, "#8c6b4f"),
        "sofa": (2.0, 0.9, 0.85, "#5a6772"),
        "bed": (2.0, 1.6, 0.65, "#d4cfc4"),
        "cabinet": (1.2, 0.55, 1.4, "#8a6d4b"),
        "potted_plant": (0.75, 0.75, 1.5, "#3d6b42"),
        "lamp": (0.45, 0.45, 0.35, "#f3ebd3"),
        "power_station": (0.55, 0.4, 0.45, "#2b2f36"),
        "board": (1.4, 0.08, 1.0, "#b88b58"),
    }
    for cls_id, kind in INDOOR_PROP_MAP.items():
        mask = seg == cls_id
        if not mask.any():
            continue
        labeled, n_comp = ndimage.label(mask)
        for comp_id in range(1, n_comp + 1):
            comp = labeled == comp_id
            if int(comp.sum()) < min_prop_px or len(props) >= 18:
                continue
            ys, xs = np.where(comp)
            cx_norm = float(xs.mean()) / w
            cy_norm = float(ys.mean()) / h
            mean_disp = float(disp[comp].mean())
            dw, dd, dh, def_col = prop_defaults.get(kind, (0.8, 0.8, 0.8, "#888c92"))
            px = round(float(np.clip((cx_norm - 0.5) * room_w * 0.86, -room_w * 0.44, room_w * 0.44)), 2)
            pz = round(float(np.clip((mean_disp - 0.42) * room_d * 0.88, -room_d * 0.44, room_d * 0.42)), 2)
            if kind == "board":
                pz = round(-room_d / 2 + 0.08, 2)
            color = _rgb_hex(arr[comp], def_col)
            py = 0.0
            if kind in ("board", "lamp") and cy_norm < 0.45:
                py = round(room_h - 0.35, 2) if kind == "lamp" else round(room_h * 0.48, 2)
            span_x_m = ((xs.max() - xs.min() + 1) / w) * room_w
            if kind == "chair" and span_x_m > 1.25:
                n_chairs = max(2, min(5, int(round(span_x_m / 0.72))))
                for ci in range(n_chairs):
                    if len(props) >= 22:
                        break
                    frac = (ci / max(1, n_chairs - 1)) - 0.5
                    cx_sub = round(float(np.clip(px + frac * span_x_m * 0.72, -room_w * 0.42, room_w * 0.42)), 2)
                    props.append({
                        "id": f"pr{len(props) + 1}",
                        "type": "chair",
                        "x": cx_sub,
                        "y": 0.0,
                        "z": pz,
                        "width": dw,
                        "depth": dd,
                        "height": dh,
                        "rotationY": 0,
                        "color": color,
                    })
                continue
            props.append({
                "id": f"pr{len(props) + 1}",
                "type": kind,
                "x": px,
                "y": py,
                "z": pz,
                "width": dw,
                "depth": dd,
                "height": dh,
                "rotationY": 0,
                "color": color,
            })

    if (seg == INDOOR_CEIL_ID).mean() > 0.02 and not any(p["type"] == "lamp" for p in props):
        for lx in (-room_w * 0.22, room_w * 0.22):
            props.append({
                "id": f"pr{len(props) + 1}",
                "type": "lamp",
                "x": round(lx, 2),
                "y": round(room_h - 0.28, 2),
                "z": round(-room_d * 0.12, 2),
                "width": 0.5,
                "depth": 0.5,
                "height": 0.26,
                "rotationY": 0,
                "color": "#fff5dc",
            })

    panels: list[dict[str, Any]] = []
    panel_mask = _detect_panel_mask(arr)
    p_labeled, p_count = ndimage.label(panel_mask)
    best_area = 0
    best_comp = None
    for comp_id in range(1, p_count + 1):
        comp = p_labeled == comp_id
        area = int(comp.sum())
        if area > best_area:
            best_area = area
            best_comp = comp
    if best_comp is not None and best_area >= max(100, int(0.03 * h * w)):
        ys, xs = np.where(best_comp)
        cx_norm = float(xs.mean()) / w
        mean_disp = float(disp[best_comp].mean())
        px = round(float(np.clip((cx_norm - 0.5) * room_w * 0.8, -room_w * 0.4, room_w * 0.4)), 2)
        pz = round(float(np.clip((mean_disp - 0.42) * room_d * 0.85, -room_d * 0.4, room_d * 0.4)), 2)
        pw = round(float(np.clip((xs.max() - xs.min() + 1) / w * room_w * 0.6, 1.0, 2.2)), 2)
        ph = round(float(np.clip((ys.max() - ys.min() + 1) / h * room_h * 0.55, 0.9, 1.6)), 2)
        panels.append({
            "id": "p1",
            "x": px,
            "z": pz,
            "tilt": 72,
            "azimuth": 90 if cx_norm < 0.45 else 180,
            "wattage": 400,
            "width": pw,
            "length": ph,
            "floorMount": True,
        })

    cables: list[dict[str, Any]] = []
    # Detect foreground dark electronics clusters (portable power station / batteries)
    dark_fg = (arr.mean(axis=2) < 55) & (~panel_mask) & (~floor_mask)
    dark_fg[: int(h * 0.60), :] = False
    dlbl, d_n = ndimage.label(ndimage.binary_closing(dark_fg, iterations=2))
    ps_pos = None
    for did in range(1, d_n + 1):
        dc = dlbl == did
        if int(dc.sum()) < max(40, int(0.005 * h * w)):
            continue
        dys, dxs = np.where(dc)
        dx = round(float(np.clip((dxs.mean() / w - 0.5) * room_w * 0.86, -room_w * 0.42, room_w * 0.42)), 2)
        dz = round(float(np.clip((disp[dc].mean() - 0.42) * room_d * 0.88, -room_d * 0.35, room_d * 0.42)), 2)
        if ps_pos is None and not any(p["type"] == "power_station" for p in props):
            props.append({
                "id": f"pr{len(props) + 1}",
                "type": "power_station",
                "x": dx,
                "y": 0.0,
                "z": dz,
                "width": 0.55,
                "depth": 0.38,
                "height": 0.42,
                "rotationY": -20,
                "color": "#f97316",
            })
            ps_pos = (dx, dz)
        elif ps_pos is not None:
            props.append({
                "id": f"pr{len(props) + 1}",
                "type": "battery",
                "x": round(dx + 0.42, 2),
                "y": 0.0,
                "z": round(dz - 0.18, 2),
                "width": 0.34,
                "depth": 0.24,
                "height": 0.30,
                "rotationY": 0,
                "color": "#1e293b",
            })
            break

    if panels and ps_pos:
        p0 = panels[0]
        mx = round((p0["x"] + ps_pos[0]) * 0.5, 2)
        mz = round(max(p0["z"], ps_pos[1]) + 0.35, 2)
        cables.append({"points": [[p0["x"] + 0.35, 0.08, p0["z"]], [mx, 0.025, mz], [ps_pos[0], 0.16, ps_pos[1]]], "color": "#b91c1c"})
        cables.append({"points": [[p0["x"] + 0.28, 0.06, p0["z"] + 0.05], [mx - 0.1, 0.02, mz + 0.08], [ps_pos[0] + 0.08, 0.14, ps_pos[1]]], "color": "#18181b"})

    return {
        "environmentType": "indoor_room",
        "roof": {
            "type": "flat",
            "width": room_w,
            "depth": room_d,
            "buildingHeight": room_h,
            "roofHeight": 0.25,
            "tiltDeg": 0,
            "wallColor": wall_color,
            "roofColor": floor_color,
            "floorPattern": "tile",
            "parapetHeight": 0.0,
        },
        "openings": openings,
        "props": props,
        "cables": cables,
        "panels": panels,
        "wings": [],
        "obstacles": [],
        "hardware": [],
        "trees": [],
        "neighbors": [],
    }


def _analyze_roof_silhouette(bldg_mask: np.ndarray, roof_hint: str) -> dict[str, Any]:
    """Classify exterior roof shape ('flat', 'gable', 'hip', or 'shed') and pitch from building mask."""
    h, w = bldg_mask.shape
    ys, xs = np.where(bldg_mask)
    if len(xs) < 100:
        return {"type": "gable" if roof_hint == "auto" else roof_hint, "pitch": 20.0, "eave_y": int(h * 0.45), "bbox": [int(w * 0.15), int(h * 0.2), int(w * 0.85), int(h * 0.85)]}

    x0, x1 = int(xs.min()), int(xs.max())
    y0, y1 = int(ys.min()), int(ys.max())
    bw = max(16, x1 - x0)
    bh = max(16, y1 - y0)

    cols = np.arange(x0 + int(bw * 0.05), max(x0 + int(bw * 0.06) + 1, x1 - int(bw * 0.05)))
    y_top = np.array([np.where(bldg_mask[:, c])[0].min() if bldg_mask[:, c].any() else y0 for c in cols], dtype=np.float32)
    y_top = ndimage.median_filter(y_top, size=max(5, len(y_top) // 18))

    y_min = float(y_top.min())
    y_ends = float(0.5 * (np.percentile(y_top[: max(3, len(y_top) // 8)], 50) + np.percentile(y_top[-max(3, len(y_top) // 8) :], 50)))
    rise_px = max(0.0, y_ends - y_min)
    slope_left = float(np.percentile(y_top[: max(3, len(y_top) // 6)], 50))
    slope_right = float(np.percentile(y_top[-max(3, len(y_top) // 6) :], 50))
    end_diff = abs(slope_left - slope_right)

    eave_y = int(np.clip(y_ends, y0 + 2, y0 + bh * 0.55))
    pitch_est = float(np.degrees(np.arctan2(rise_px, max(bw * 0.5, 1.0))))
    inferred_type = "flat"
    if rise_px / bh > 0.09 and pitch_est >= 9.0:
        near_peak = (y_top - y_min) <= max(4.0, rise_px * 0.2)
        peak_width_frac = float(near_peak.mean())
        if end_diff > rise_px * 0.75 and peak_width_frac < 0.35:
            inferred_type = "shed"
            pitch_est = float(np.degrees(np.arctan2(end_diff, max(bw, 1.0))))
        elif peak_width_frac > 0.3:
            inferred_type = "hip"
        else:
            inferred_type = "gable"
    elif end_diff / bh > 0.09:
        inferred_type = "shed"
        pitch_est = float(np.degrees(np.arctan2(end_diff, max(bw, 1.0))))
        eave_y = int(max(slope_left, slope_right))

    final_type = inferred_type if roof_hint == "auto" else roof_hint
    if final_type == "flat":
        pitch = 0.0
        eave_y = y0
    else:
        pitch = float(np.clip(pitch_est if pitch_est >= 10.0 else 20.0, 10.0, 40.0))

    return {"type": final_type, "pitch": round(pitch, 1), "eave_y": int(eave_y), "bbox": [x0, y0, x1, y1]}


def _split_row_into_panels(row_x0: int, row_x1: int, row_z: float, rx0: int, rx1: int, roof_w: float, start_idx: int) -> list[dict[str, Any]]:
    """Convert a detected continuous solar array row into aligned individual PV modules."""
    row_w_m = ((row_x1 - row_x0) / max(1, rx1 - rx0)) * roof_w
    pw = 1.13
    gap = 0.06
    cols = max(1, min(10, int(round(row_w_m / (pw + gap)))))
    total_w = cols * pw + (cols - 1) * gap
    row_cx = (((0.5 * (row_x0 + row_x1) - rx0) / max(1, rx1 - rx0)) - 0.5) * roof_w
    row_cx = float(np.clip(row_cx, -roof_w * 0.45 + total_w * 0.45, roof_w * 0.45 - total_w * 0.45))

    out = []
    x_left = row_cx - total_w / 2 + pw / 2
    for c in range(cols):
        out.append(
            {
                "id": f"p{start_idx + c}",
                "x": round(x_left + c * (pw + gap), 2),
                "z": round(row_z, 2),
                "width": pw,
                "length": 1.95,
                "tilt": 18,
                "azimuth": 180,
            }
        )
    return out


def _analyze_top_rooftop(top_img: Image.Image, disp: np.ndarray, seg: np.ndarray, known_width: float) -> dict[str, Any]:
    """Extract roof bounds, individual panel rows, perimeter trees, and obstacles from a top-down view."""
    arr = np.asarray(top_img)
    h, w, _ = arr.shape

    # Locate rooftop footprint: non-tree, non-sky main elevated building/terrace mass
    non_tree = ~np.isin(seg, list(TREE_IDS | SKY_IDS))
    roof_cand = non_tree & (disp > np.percentile(disp, 32))
    roof_cand = ndimage.binary_closing(roof_cand, iterations=3)
    roof_blob = _largest_component(roof_cand, min_frac=0.08)

    if roof_blob.any():
        ys, xs = np.where(roof_blob)
        rx0, ry0, rx1, ry1 = int(xs.min()), int(ys.min()), int(xs.max()), int(ys.max())
    else:
        rx0, ry0, rx1, ry1 = int(w * 0.1), int(h * 0.1), int(w * 0.9), int(h * 0.9)

    rbw = max(40, rx1 - rx0)
    rbh = max(40, ry1 - ry0)
    roof_w = float(np.clip(known_width if known_width > 1.5 else 10.5, 5.0, 36.0))
    roof_d = float(np.clip(roof_w * (rbh / rbw), 4.5, 32.0))

    pmask = _detect_panel_mask(arr)
    inner = np.zeros((h, w), dtype=bool)
    inner[ry0 + int(rbh * 0.06) : ry1 - int(rbh * 0.06), rx0 + int(rbw * 0.06) : rx1 - int(rbw * 0.06)] = True

    sat = arr.max(axis=2).astype(np.float32) - arr.min(axis=2).astype(np.float32)
    bright = arr.mean(axis=2)
    concrete_mask = inner & (~pmask) & (sat < 30) & (bright > 110) & (bright < 238)
    roof_color = _rgb_hex(arr[concrete_mask], "#d5cdc0")

    # Group panel pixels by horizontal bands (rows)
    prows = pmask & inner
    row_proj = prows[ry0:ry1, rx0:rx1].mean(axis=1)
    active = row_proj > 0.08
    rlbl, rn = ndimage.label(active)
    panels: list[dict[str, Any]] = []
    for k in range(1, rn + 1):
        rys = np.where(rlbl == k)[0]
        if len(rys) < max(8, rbh * 0.06):
            continue
        y_a, y_b = ry0 + int(rys.min()), ry0 + int(rys.max()) + 1
        band = prows[y_a:y_b, rx0:rx1]
        # Split tall merged bands into 2 rows if taller than ~2.6m in world units
        band_m = ((y_b - y_a) / rbh) * roof_d
        sub_n = 2 if band_m > 2.8 else 1
        for si in range(sub_n):
            sa = y_a + int((si / sub_n) * (y_b - y_a))
            sb = y_a + int(((si + 1) / sub_n) * (y_b - y_a))
            sub_band = prows[sa:sb, rx0:rx1]
            col_proj = sub_band.mean(axis=0) > 0.15
            if not col_proj.any():
                continue
            xs_c = np.where(col_proj)[0]
            cz = (((0.5 * (sa + sb) - ry0) / rbh) - 0.5) * roof_d
            panels.extend(_split_row_into_panels(rx0 + int(xs_c.min()), rx0 + int(xs_c.max()), cz, rx0, rx1, roof_w, len(panels) + 1))

    # Perimeter trees outside the rooftop footprint (exact compass positions)
    trees: list[dict[str, Any]] = []
    tmask = ndimage.binary_opening(np.isin(seg, list(TREE_IDS)), iterations=2) & (~inner)
    tlbl, tn = ndimage.label(tmask)
    for k in range(1, tn + 1):
        comp = tlbl == k
        if comp.sum() < h * w * 0.01:
            continue
        tys, txs = np.where(comp)
        wx = (((float(txs.mean()) - rx0) / rbw) - 0.5) * roof_w
        wz = (((float(tys.mean()) - ry0) / rbh) - 0.5) * roof_d
        # Push slightly outside parapet so canopies don't clip into terrace
        if abs(wx) < roof_w * 0.52 and abs(wz) < roof_d * 0.52:
            if abs(wx) / roof_w > abs(wz) / roof_d:
                wx = (roof_w * 0.5 + 1.8) * (1 if wx >= 0 else -1)
            else:
                wz = (roof_d * 0.5 + 1.8) * (1 if wz >= 0 else -1)
        rad = float(np.clip(((txs.max() - txs.min()) / rbw) * roof_w * 0.35, 1.3, 3.4))
        trees.append({"id": f"tree{len(trees) + 1}", "x": round(wx, 2), "z": round(wz, 2), "height": 8.2, "radius": round(rad, 2)})
        if len(trees) >= 8:
            break

    # Detect rooftop obstacles (water tank / stairwell) away from panels
    obstacles: list[dict[str, Any]] = []
    hi = (disp > np.percentile(disp[inner], 88)) & inner & (~pmask)
    hi = ndimage.binary_opening(hi, iterations=2)
    olbl, on = ndimage.label(hi)
    for k in range(1, on + 1):
        comp = olbl == k
        frac = comp.sum() / (h * w)
        if not (0.006 <= frac <= 0.12):
            continue
        oys, oxs = np.where(comp)
        ox = (((float(oxs.mean()) - rx0) / rbw) - 0.5) * roof_w
        oz = (((float(oys.mean()) - ry0) / rbh) - 0.5) * roof_d
        ow = ((oxs.max() - oxs.min()) / rbw) * roof_w
        od = ((oys.max() - oys.min()) / rbh) * roof_d
        if min(ow, od) / max(ow, od, 1e-4) > 0.72 and max(ow, od) < 2.2:
            obstacles.append({"id": f"tank{len(obstacles) + 1}", "type": "water_tank", "x": round(ox, 2), "z": round(oz, 2), "radius": round(max(0.35, 0.25 * (ow + od)), 2), "height": 1.4})
        else:
            obstacles.append({"id": f"ob{len(obstacles) + 1}", "type": "stairwell", "x": round(ox, 2), "z": round(oz, 2), "width": round(max(0.6, ow), 2), "depth": round(max(0.6, od), 2), "height": 2.0})
        if len(obstacles) >= 4:
            break

    return {
        "roof_w": round(roof_w, 2),
        "roof_d": round(roof_d, 2),
        "roof_color": roof_color,
        "panels": panels,
        "trees": trees,
        "obstacles": obstacles,
    }


def _extract_rooftop_scene_details(img: Image.Image, disp: np.ndarray, seg: np.ndarray, known_width: float) -> dict[str, Any]:
    """Reconstruct a clean flat-roof house + solar array + surrounding neighborhood from a front/back rooftop photo."""
    arr = np.asarray(img)
    h, w, _ = arr.shape
    panel_mask = _detect_panel_mask(arr)

    fg = disp > 0.52
    sat = arr.max(axis=2).astype(np.float32) - arr.min(axis=2).astype(np.float32)
    bright = arr.mean(axis=2)
    concrete_mask = fg & (~panel_mask) & (sat < 30) & (bright > 120) & (bright < 238)
    roof_color = _rgb_hex(arr[concrete_mask], "#d5cdc0")

    lbl, n_comp = ndimage.label(panel_mask)
    panel_boxes = []
    for k in range(1, n_comp + 1):
        comp = lbl == k
        if comp.sum() < h * w * 0.008:
            continue
        ys, xs = np.where(comp)
        panel_boxes.append((int(xs.min()), int(ys.min()), int(xs.max()), int(ys.max()), float(np.median(disp[comp]))))

    roof_w = float(np.clip(known_width if known_width > 1.5 else 10.5, 5.0, 36.0))
    roof_d = float(np.clip(roof_w * 0.82, 5.0, 30.0))
    bldg_h = 6.5

    panels: list[dict[str, Any]] = []
    if panel_boxes:
        main_box = max(panel_boxes, key=lambda b: (b[2] - b[0]) * (b[3] - b[1]))
        span_frac = (main_box[2] - main_box[0]) / w
        cols = int(np.clip(round(span_frac * 6.5), 3, 7))
        rows = 2 if len(panel_boxes) >= 2 or (main_box[3] - main_box[1]) / h > 0.2 else 1
        pw, gap = 1.13, 0.06
        total_w = cols * pw + (cols - 1) * gap
        x_left = -total_w / 2 + pw / 2
        z_rows = [-1.15, 1.35] if rows == 2 else [0.3]
        for rz in z_rows:
            for ci in range(cols):
                panels.append({"id": f"p{len(panels) + 1}", "x": round(x_left + ci * (pw + gap), 2), "z": round(rz, 2), "width": pw, "length": 1.95, "tilt": 18, "azimuth": 180})
    else:
        for rz in (-1.15, 1.35):
            for ci in range(5):
                panels.append({"id": f"p{len(panels) + 1}", "x": round(-2.38 + ci * 1.19, 2), "z": rz, "width": 1.13, "length": 1.95, "tilt": 18, "azimuth": 180})

    trees = _extract_horizon_trees(seg, roof_w, roof_d, bldg_h)
    neighbors = _extract_neighbor_buildings(seg, disp, roof_w, roof_d, bldg_h)

    return {
        "roof": {
            "type": "flat",
            "width": round(roof_w, 2),
            "depth": round(roof_d, 2),
            "buildingHeight": bldg_h,
            "pitch": 0.0,
            "ridgeAxis": "x",
            "parapetHeight": 0.9,
            "parapetThickness": 0.24,
            "wallColor": "#e6dfd1",
            "roofColor": roof_color,
            "groundColor": "#6a8458",
        },
        "obstacles": [],
        "trees": trees,
        "neighbors": neighbors,
        "hardware": [{"id": "inv1", "type": "inverter", "wall": "east", "offset": 0.25}],
        "panels": panels,
        "textures": {},
    }


def _extract_horizon_trees(seg: np.ndarray, roof_w: float, roof_d: float, bldg_h: float) -> list[dict[str, Any]]:
    h, w = seg.shape
    tmask = ndimage.binary_opening(np.isin(seg, list(TREE_IDS)), iterations=2)
    lbl, n = ndimage.label(tmask)
    trees = []
    for k in range(1, n + 1):
        comp = lbl == k
        if comp.sum() < h * w * 0.008:
            continue
        ys, xs = np.where(comp)
        cx_norm = (float(xs.mean()) / w) - 0.5
        wx = float(np.clip(cx_norm * roof_w * 2.1, -roof_w * 1.35, roof_w * 1.35))
        wz = -roof_d * 0.5 - 3.6 - abs(cx_norm) * 2.5
        th = float(np.clip(bldg_h + 2.0 + ((ys.max() - ys.min()) / h) * 8.0, 5.5, 13.0))
        rad = float(np.clip(((xs.max() - xs.min()) / w) * roof_w * 0.65, 1.4, 3.6))
        trees.append({"id": f"tree{len(trees) + 1}", "x": round(wx, 2), "z": round(wz, 2), "height": round(th, 2), "radius": round(rad, 2)})
        if len(trees) >= 6:
            break
    return trees


def _extract_neighbor_buildings(seg: np.ndarray, disp: np.ndarray, roof_w: float, roof_d: float, bldg_h: float) -> list[dict[str, Any]]:
    h, w = seg.shape
    far_bldg = np.isin(seg, list(BUILDING_IDS)) & (disp < 0.36)
    far_bldg = ndimage.binary_opening(far_bldg, iterations=2)
    lbl, n = ndimage.label(far_bldg)
    neighbors = []
    for k in range(1, n + 1):
        comp = lbl == k
        if comp.sum() < h * w * 0.012:
            continue
        ys, xs = np.where(comp)
        cx_norm = (float(xs.mean()) / w) - 0.5
        nx = float(np.clip(cx_norm * roof_w * 2.6, -roof_w * 1.6, roof_w * 1.6))
        nz = -roof_d * 0.5 - 7.5 - (0.36 - float(np.median(disp[comp]))) * 18.0
        nw = float(np.clip(((xs.max() - xs.min()) / w) * roof_w * 1.4, 4.0, 12.0))
        nd = float(np.clip(nw * 0.75, 4.0, 9.0))
        nh = float(np.clip(bldg_h * 0.85 + ((ys.max() - ys.min()) / h) * 4.0, 4.0, 9.5))
        neighbors.append({"id": f"nb{len(neighbors) + 1}", "x": round(nx, 2), "z": round(nz, 2), "width": round(nw, 2), "depth": round(nd, 2), "height": round(nh, 2)})
        if len(neighbors) >= 5:
            break
    return neighbors


def _extract_trees(seg: np.ndarray, disp: np.ndarray, bldg_bbox: list[int], roof_w: float, roof_d: float, bldg_h: float) -> list[dict[str, Any]]:
    h, w = seg.shape
    tmask = ndimage.binary_opening(np.isin(seg, list(TREE_IDS)), iterations=2)
    if tmask.mean() < 0.008:
        return []

    x0, _, x1, y1 = bldg_bbox
    bx_mid = 0.5 * (x0 + x1)
    bw = max(20, x1 - x0)
    bh = max(20, y1 - bldg_bbox[1])

    bmask = np.isin(seg, list(BUILDING_IDS))
    bldg_disp = float(np.median(disp[bmask])) if bmask.any() else 0.5

    lbl, n = ndimage.label(tmask)
    trees = []
    for k in range(1, n + 1):
        comp = lbl == k
        if comp.sum() < h * w * 0.008:
            continue
        ys, xs = np.where(comp)
        tx_mid = float(xs.mean())
        t_disp = float(np.median(disp[comp]))
        wx = ((tx_mid - bx_mid) / bw) * roof_w * 1.25
        wz = (roof_d * 0.65) - (t_disp - bldg_disp) * 14.0
        if abs(wx) < roof_w * 0.65 and abs(wz) < roof_d * 0.65:
            wx = (roof_w * 0.72 + 2.0) * (1.0 if wx >= 0 else -1.0)
        wx = float(np.clip(wx, -roof_w * 1.8, roof_w * 1.8))
        wz = float(np.clip(wz, -roof_d * 1.6, roof_d * 1.6))
        tree_h = float(np.clip(((ys.max() - ys.min()) / bh) * bldg_h * 1.05, 3.0, 15.0))
        radius = float(np.clip(((xs.max() - xs.min()) / bw) * roof_w * 0.45, 1.1, 3.8))
        trees.append({"id": f"tree{len(trees) + 1}", "x": round(wx, 2), "z": round(wz, 2), "height": round(tree_h, 2), "radius": round(radius, 2)})
        if len(trees) >= 7:
            break
    return trees


def build_depth_mesh(
    img: Image.Image,
    disp: np.ndarray,
    seg: np.ndarray,
    view: str,
    roof_w: float,
    roof_d: float,
    bldg_h: float,
    grid_w: int = 180,
) -> dict[str, Any]:
    iw, ih = img.size
    grid_h = max(48, int(round(grid_w * ih / iw)))

    d_grid = np.asarray(Image.fromarray(disp).resize((grid_w, grid_h), Image.Resampling.BILINEAR), dtype=np.float32)
    sky_grid = np.asarray(Image.fromarray(np.isin(seg, list(SKY_IDS)).astype(np.uint8) * 255).resize((grid_w, grid_h), Image.Resampling.NEAREST)) > 127
    if view == "indoor_room":
        sky_grid[:] = False
    d_smooth = ndimage.gaussian_filter(d_grid, sigma=0.85)

    z_cam = 5.0 + (1.0 - d_smooth) * 16.0
    focal = 1.08
    u = np.linspace(0.0, 1.0, grid_w, dtype=np.float32)
    v = np.linspace(0.0, 1.0, grid_h, dtype=np.float32)
    uu, vv = np.meshgrid(u, v)

    X = (uu - 0.5) * (z_cam / focal)
    Y = (0.5 - vv) * (ih / iw) * (z_cam / focal)
    Z = -z_cam + 11.5

    valid = ~sky_grid
    if valid.any():
        y_offset = 0.0 if view in ("indoor_room", "ground_field") else bldg_h
        Y = Y - float(np.percentile(Y[valid], 2)) - y_offset

    positions = np.stack([X, Y, Z], axis=-1).reshape(-1, 3).astype(np.float32)
    uvs = np.stack([uu, 1.0 - vv], axis=-1).reshape(-1, 2).astype(np.float32)

    idx_list: list[int] = []
    for r in range(grid_h - 1):
        for c in range(grid_w - 1):
            a = r * grid_w + c
            b = a + 1
            d = (r + 1) * grid_w + c
            e = d + 1
            if not (sky_grid[r, c] and sky_grid[r, c + 1] and sky_grid[r + 1, c]):
                idx_list.extend([a, d, b])
            if not (sky_grid[r, c + 1] and sky_grid[r + 1, c] and sky_grid[r + 1, c + 1]):
                idx_list.extend([b, d, e])
    indices = np.array(idx_list, dtype=np.uint32)

    normals = np.zeros_like(positions, dtype=np.float32)
    if len(indices) >= 3:
        tris = indices.reshape(-1, 3)
        v0, v1, v2 = positions[tris[:, 0]], positions[tris[:, 1]], positions[tris[:, 2]]
        fn = np.cross(v1 - v0, v2 - v0)
        np.add.at(normals, tris[:, 0], fn)
        np.add.at(normals, tris[:, 1], fn)
        np.add.at(normals, tris[:, 2], fn)
        lens = np.linalg.norm(normals, axis=1, keepdims=True)
        normals = np.divide(normals, np.maximum(lens, 1e-6), out=np.zeros_like(normals))

    tex_img = img.resize((768, max(64, int(round(768 * ih / iw)))), Image.Resampling.LANCZOS)
    return {
        "view": view,
        "vertexCount": int(positions.shape[0]),
        "triangleCount": int(len(indices) // 3),
        "positions": _arr_to_b64(positions),
        "normals": _arr_to_b64(normals),
        "uvs": _arr_to_b64(uvs),
        "indices": _arr_to_b64(indices),
        "texture": _img_to_b64(tex_img, quality=84),
    }


def reconstruct_house_scene(
    uploads: list[tuple[str, bytes, str]],
    known_width: float = 0.0,
    roof_hint: str = "auto",
    include_depth_mesh: bool = False,
) -> dict[str, Any]:
    """AI Depth + Segmentation -> Multi-View Fused 3D House & Solar Digital Twin."""
    t_start = time.time()
    analyzed = []
    assigned_views: set[str] = set()
    fallback_order = ["front", "side", "top", "back", "angle"]

    for filename, raw_bytes, view_hint in uploads:
        pil_img = _resize_max(Image.open(io.BytesIO(raw_bytes)), max_side=768)
        arr = np.asarray(pil_img)
        disp, seg = infer_depth_and_seg(pil_img)
        view = _classify_view(view_hint, arr, disp, seg)
        if view_hint == "auto" and view in assigned_views and view != "rooftop":
            view = next((cand for cand in fallback_order if cand not in assigned_views), "angle")
        assigned_views.add(view)
        analyzed.append({"filename": filename, "view": view, "img": pil_img, "arr": arr, "disp": disp, "seg": seg})

    by_view = {a["view"]: a for a in analyzed}
    indoor_view = by_view.get("indoor_room")
    if indoor_view and roof_hint == "auto":
        scene_data = _extract_indoor_scene(indoor_view["img"], indoor_view["disp"], indoor_view["seg"], known_width)
        depth_meshes = [build_depth_mesh(analyzed[0]["img"], analyzed[0]["disp"], analyzed[0]["seg"], analyzed[0]["view"], scene_data["roof"]["width"], scene_data["roof"]["depth"], scene_data["roof"]["buildingHeight"])] if include_depth_mesh else []
        elapsed = round(time.time() - t_start, 2)
        scene_data["name"] = "Reconstructed Indoor Twin"
        scene_data["textures"] = {"front": _img_to_b64(indoor_view["img"], quality=86)}
        scene_data["depthMeshes"] = depth_meshes
        scene_data["meta"] = {
            "elapsedSec": elapsed,
            "views": [a["view"] for a in analyzed],
            "models": [DEPTH_MODEL_ID, SEG_MODEL_ID],
            "notes": f"Reconstructed 3D indoor environment ({elapsed}s): {scene_data['roof']['width']}×{scene_data['roof']['depth']} m, {len(scene_data['openings'])} openings, {len(scene_data['props'])} props, {len(scene_data['panels'])} panels.",
        }
        return scene_data

    ground_view = by_view.get("ground_field")
    if ground_view and roof_hint == "auto":
        gw = round(float(known_width), 2) if known_width > 2.0 else 14.0
        gd = 12.0
        gmask = np.isin(ground_view["seg"], list(GROUND_IDS))
        gcol = _rgb_hex(ground_view["arr"][gmask], "#6a8458")
        trees = _extract_horizon_trees(ground_view["seg"], gw, gd, 0.0)
        pmask = _detect_panel_mask(ground_view["arr"])
        panels: list[dict[str, Any]] = []
        if pmask.mean() > 0.02:
            panels.append({"id": "p1", "x": 0.0, "z": 0.0, "width": 1.6, "length": 1.1, "tilt": 25, "azimuth": 180, "wattage": 450})
        depth_meshes = [build_depth_mesh(ground_view["img"], ground_view["disp"], ground_view["seg"], "ground_field", gw, gd, 0.0)] if include_depth_mesh else []
        elapsed = round(time.time() - t_start, 2)
        return {
            "name": "Reconstructed Outdoor Site",
            "environmentType": "ground_field",
            "roof": {"type": "flat", "width": gw, "depth": gd, "buildingHeight": 0.1, "groundColor": gcol, "wallColor": "#d8d1c4", "roofColor": gcol, "parapetHeight": 0.0},
            "trees": trees,
            "neighbors": [],
            "obstacles": [],
            "hardware": [],
            "props": [],
            "cables": [],
            "openings": [],
            "panels": panels,
            "textures": {"front": _img_to_b64(ground_view["img"], quality=86)},
            "depthMeshes": depth_meshes,
            "meta": {"elapsedSec": elapsed, "views": [a["view"] for a in analyzed], "models": [DEPTH_MODEL_ID, SEG_MODEL_ID], "notes": f"Reconstructed 3D outdoor site ({elapsed}s) with {len(trees)} trees."},
        }

    rooftop_view = by_view.get("rooftop") or by_view.get("back")
    top_view = by_view.get("top")

    # Fuse rooftop + top views when available (most faithful rooftop solar twin)
    if rooftop_view or (top_view and roof_hint in ("auto", "flat")):
        base_img = rooftop_view or top_view
        scene_data = _extract_rooftop_scene_details(base_img["img"], base_img["disp"], base_img["seg"], known_width)
        if top_view:
            top_info = _analyze_top_rooftop(top_view["img"], top_view["disp"], top_view["seg"], known_width)
            scene_data["roof"]["width"] = top_info["roof_w"]
            scene_data["roof"]["depth"] = top_info["roof_d"]
            scene_data["roof"]["roofColor"] = top_info["roof_color"]
            if top_info["panels"]:
                scene_data["panels"] = top_info["panels"]
            if top_info["trees"]:
                scene_data["trees"] = top_info["trees"]
            if top_info["obstacles"]:
                scene_data["obstacles"] = top_info["obstacles"]

        depth_meshes = [build_depth_mesh(analyzed[0]["img"], analyzed[0]["disp"], analyzed[0]["seg"], analyzed[0]["view"], scene_data["roof"]["width"], scene_data["roof"]["depth"], scene_data["roof"]["buildingHeight"])] if include_depth_mesh else []
        elapsed = round(time.time() - t_start, 2)
        scene_data["name"] = "Reconstructed Rooftop Twin"
        scene_data["environmentType"] = "rooftop"
        scene_data["depthMeshes"] = depth_meshes
        scene_data["meta"] = {
            "elapsedSec": elapsed,
            "views": [a["view"] for a in analyzed],
            "models": [DEPTH_MODEL_ID, SEG_MODEL_ID],
            "notes": f"Reconstructed 3D rooftop twin ({elapsed}s): {scene_data['roof']['width']}×{scene_data['roof']['depth']} m, {len(scene_data['panels'])} panels, {len(scene_data['trees'])} trees, {len(scene_data['neighbors'])} neighbors.",
        }
        return scene_data

    # Exterior house reconstruction (front/side/back/angle)
    primary = by_view.get("front") or by_view.get("angle") or by_view.get("side") or analyzed[0]
    bldg_mask = _largest_component(np.isin(primary["seg"], list(BUILDING_IDS)), min_frac=0.03)
    sil = _analyze_roof_silhouette(bldg_mask, roof_hint)
    x0, y0, x1, y1 = sil["bbox"]
    bw_px = max(20, x1 - x0)
    wall_h_px = max(20, y1 - sil["eave_y"])

    roof_w = float(np.clip(known_width if known_width > 1.5 else 10.5, 4.5, 36.0))
    bldg_h = float(np.clip(roof_w * (wall_h_px / bw_px), 3.2, 16.0))

    if "side" in by_view:
        sb = _largest_component(np.isin(by_view["side"]["seg"], list(BUILDING_IDS)), min_frac=0.03)
        ssil = _analyze_roof_silhouette(sb, roof_hint)
        sx0, _, sx1, sy1 = ssil["bbox"]
        roof_d = float(np.clip(bldg_h * (max(20, sx1 - sx0) / max(20, sy1 - ssil["eave_y"])), 4.5, 32.0))
    else:
        roof_d = float(np.clip(roof_w * 0.78, 4.5, 28.0))

    wall_zone = bldg_mask.copy()
    wall_zone[: sil["eave_y"], :] = False
    wall_color = _rgb_hex(primary["arr"][wall_zone], "#e4dccb")

    roof_zone = bldg_mask.copy()
    roof_zone[sil["eave_y"] :, :] = False
    roof_color = _rgb_hex(primary["arr"][roof_zone], "#8c5442" if sil["type"] != "flat" else "#d5cdc0")

    gmask = np.isin(primary["seg"], list(GROUND_IDS))
    ground_color = _rgb_hex(primary["arr"][gmask], "#6a8458")

    trees: list[dict[str, Any]] = []
    for a in analyzed:
        for tr in _extract_trees(a["seg"], a["disp"], sil["bbox"], roof_w, roof_d, bldg_h):
            if not any(abs(tr["x"] - ex["x"]) < 1.8 and abs(tr["z"] - ex["z"]) < 1.8 for ex in trees):
                tr["id"] = f"tree{len(trees) + 1}"
                trees.append(tr)
            if len(trees) >= 7:
                break

    panels: list[dict[str, Any]] = []
    pitch = sil["pitch"] if sil["type"] != "flat" else 18.0
    cols = max(2, min(5, int((roof_w - 1.4) / 1.25)))
    x0_arr = -0.5 * (cols - 1) * 1.2
    for z_pos in ([0.26 * roof_d] if sil["type"] in ("gable", "hip") else [-0.15 * roof_d, 0.22 * roof_d]):
        for c_idx in range(cols):
            panels.append({"id": f"p{len(panels) + 1}", "x": round(x0_arr + c_idx * 1.2, 2), "z": round(z_pos, 2), "width": 1.13, "length": 1.95, "tilt": round(pitch, 1), "azimuth": 180})

    neighbors = _extract_neighbor_buildings(primary["seg"], primary["disp"], roof_w, roof_d, bldg_h)
    depth_meshes = [build_depth_mesh(primary["img"], primary["disp"], primary["seg"], primary["view"], roof_w, roof_d, bldg_h)] if include_depth_mesh else []
    elapsed = round(time.time() - t_start, 2)

    return {
        "name": "Reconstructed House Twin",
        "environmentType": "exterior_house",
        "roof": {
            "type": sil["type"],
            "width": round(roof_w, 2),
            "depth": round(roof_d, 2),
            "buildingHeight": round(bldg_h, 2),
            "pitch": sil["pitch"],
            "ridgeAxis": "x",
            "parapetHeight": 0.9 if sil["type"] == "flat" else 0.0,
            "parapetThickness": 0.24,
            "wallColor": wall_color,
            "roofColor": roof_color,
            "groundColor": ground_color,
        },
        "obstacles": [],
        "trees": trees,
        "neighbors": neighbors,
        "hardware": [],
        "panels": panels,
        "textures": {"front": _img_to_b64(primary["img"], quality=86)},
        "depthMeshes": depth_meshes,
        "meta": {
            "elapsedSec": elapsed,
            "views": [a["view"] for a in analyzed],
            "models": [DEPTH_MODEL_ID, SEG_MODEL_ID],
            "notes": f"Reconstructed 3D house ({elapsed}s): {sil['type']} roof ({sil['pitch']}°), {len(trees)} trees, {len(neighbors)} nearby buildings, {len(panels)} panels.",
        },
    }
