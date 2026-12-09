/* Luminous Core — Unified Physics-Informed Telemetry, Measurements & Panel Selector */
const $ = id => document.getElementById(id);
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const RAD = Math.PI / 180;

export const LC_SCENARIOS = [
  {
    id: 'healthy',
    title: 'Healthy Baseline',
    sub: 'All modules @ 1000 W/m²',
    pAct: 403.97, vMp: 93.14, iMp: 4.34, loss: 0.00,
    elm: 'Normal Operation (GMPP Tracked)',
    mitigation: 'None',
    removable: false,
    faultType: 'none',
    irr20: Array(20).fill(1000),
    irr6: Array(6).fill(1000),
    lmpps: []
  },
  {
    id: 'single_shade',
    title: 'Single-Panel Shading',
    sub: 'Module 7 @ 500 W/m², others @ 1000',
    pAct: 356.27, vMp: 93.38, iMp: 3.82, loss: 11.81,
    elm: 'Localized Soiling / Droppings',
    mitigation: 'Motorized Micro-Fiber Wiper Activated',
    removable: true,
    faultType: 'soiling',
    irr20: Array.from({ length: 20 }, (_, i) => (i === 6 ? 500 : 1000)),
    irr6: [1000, 500, 1000, 1000, 1000, 1000],
    lmpps: [{ vFrac: 0.78, pRatio: 0.86 }]
  },
  {
    id: 'severe_shade',
    title: 'Severe Local Shading',
    sub: 'Module 7 @ 200 W/m², others @ 1000',
    pAct: 343.91, vMp: 80.16, iMp: 4.29, loss: 14.87,
    elm: 'Bypass Diode Active (Peak Shift)',
    mitigation: 'P-I Curve GMPPT Shift to 80.16 V',
    removable: false,
    faultType: 'bypass',
    irr20: Array.from({ length: 20 }, (_, i) => (i === 6 ? 200 : 1000)),
    irr6: [1000, 200, 1000, 1000, 1000, 1000],
    lmpps: [{ vFrac: 0.96, pRatio: 0.74 }]
  },
  {
    id: 'shaded_string',
    title: 'One Shaded String',
    sub: 'Modules 6–10 @ 400 W/m², others @ 1000',
    pAct: 342.56, vMp: 93.26, iMp: 3.67, loss: 15.20,
    elm: 'Edge Vegetation / String Mismatch',
    mitigation: 'Guarded Edge-Cutter Mechanism Engaged',
    removable: true,
    faultType: 'vegetation',
    irr20: Array.from({ length: 20 }, (_, i) => (i >= 5 && i <= 9 ? 400 : 1000)),
    irr6: [400, 400, 400, 1000, 1000, 1000],
    lmpps: [{ vFrac: 0.76, pRatio: 0.81 }]
  },
  {
    id: 'distributed',
    title: 'Distributed Shading',
    sub: 'M2, 7, 13, 18 @ 300, 500, 250, 400',
    pAct: 319.61, vMp: 74.88, iMp: 4.27, loss: 20.88,
    elm: 'Multi-Peak LMPP Trap',
    mitigation: 'Deterministic Current-Reference GMPPT',
    removable: false,
    faultType: 'distributed',
    irr20: Array.from({ length: 20 }, (_, i) => ({ 1: 300, 6: 500, 12: 250, 17: 400 }[i] ?? 1000)),
    irr6: [300, 1000, 500, 1000, 250, 400],
    lmpps: [{ vFrac: 0.56, pRatio: 0.78 }, { vFrac: 0.94, pRatio: 0.72 }]
  },
  {
    id: 'clouds',
    title: 'Passing Clouds',
    sub: 'Scattered 500–700 W/m²',
    pAct: 224.98, vMp: 95.88, iMp: 2.35, loss: 44.31,
    elm: 'Weather Transient (DWT Low-Freq Drift)',
    mitigation: 'Hold Mitigation (False Alarm Prevented)',
    removable: false,
    faultType: 'clouds',
    irr20: [580, 620, 670, 540, 690, 520, 560, 640, 610, 510, 660, 590, 530, 680, 570, 600, 550, 650, 630, 500],
    irr6: [560, 640, 520, 680, 590, 610],
    lmpps: []
  }
];

const state = {
  scale: 20, // 'photo' | 20 | 6
  scenarioId: 'healthy',
  uploadedScenario: null,
  mitigated: false,
  mitigatingAnim: false,
  sunEl: 68,
  tempC: 25,
  selectedModIdx: -1,
  scene: null,
  selIds: [],
  healthMap: new Map(),
  meta: null,
  hilLive: null,
  lastUploadedImgEl: null
};

let hooks = {
  onVisual: () => {},
  onSunChange: () => {},
  onSelectPanels: () => {},
  onEditPanel: () => {}
};
let lastCurveData = null;

function lambertW0(x) {
  let w = x > 1 ? Math.log(x) - Math.log(Math.log(x)) : 0.5 * Math.log(1 + x);
  for (let k = 0; k < 10; k++) {
    const ew = Math.exp(w);
    const f = w * ew - x;
    const fp = ew * (w + 1);
    const dw = f / (fp - ((w + 2) * f) / (2 * w + 2));
    w -= dw;
    if (Math.abs(dw) < 1e-8) break;
  }
  return w;
}

function solveSeriesParallelArray(irrList, nSeries, nParallel, pNomRef, vNomRef, sunFac, vTempFac, iTempFac) {
  const vOcArray = vNomRef * (114.2 / 93.14) * vTempFac;
  const vOcMod = vOcArray / Math.max(1, nSeries);
  const iScRef = ((pNomRef / Math.max(1, vNomRef)) * (4.78 / 4.34) * sunFac * iTempFac) / Math.max(1, nParallel);
  const pRefStc = pNomRef * sunFac * vTempFac * iTempFac;

  const steps = 140;
  let bestP = 0, bestV = vNomRef * vTempFac, bestI = 0;
  const pts = [];

  for (let k = 0; k <= steps; k++) {
    const v = (k / steps) * vOcArray;
    let totalI = 0;
    for (let pIdx = 0; pIdx < nParallel; pIdx++) {
      const strIrr = irrList.slice(pIdx * nSeries, (pIdx + 1) * nSeries).slice().sort((a, b) => b - a);
      let bestStrI = 0;
      for (let mCount = 1; mCount <= strIrr.length; mCount++) {
        const subVoc = mCount * vOcMod;
        if (v >= subVoc) continue;
        const gMin = Math.max(40, strIrr[mCount - 1]);
        const iScSub = iScRef * (gMin / 1000);
        const iCurve = iScSub * (1 - Math.pow(clamp(v / subVoc, 0, 1), 11.7));
        if (iCurve > bestStrI) bestStrI = iCurve;
      }
      totalI += bestStrI;
    }
    const p = v * totalI;
    pts.push({ v, i: totalI, p });
    if (p > bestP) { bestP = p; bestV = v; bestI = totalI; }
  }

  const pAct = clamp(bestP, 0, pRefStc * 1.05);
  const lmpps = [];
  for (let k = 2; k < pts.length - 2; k++) {
    if (pts[k].p > pts[k - 1].p && pts[k].p > pts[k + 1].p && pts[k].p < bestP * 0.96 && pts[k].p > bestP * 0.35) {
      lmpps.push({ vFrac: clamp(pts[k].v / vOcArray, 0.1, 0.98), pRatio: pts[k].p / Math.max(1, bestP) });
    }
  }
  return { pAct, vMp: bestV, iMp: bestI, lmpps };
}

export function analyzeUploadedPhotoPV(imgEl, { forceCenterRegion = false } = {}) {
  const W = 160, H = 120;
  const c = document.createElement('canvas'); c.width = W; c.height = H;
  const ctx = c.getContext('2d');
  ctx.drawImage(imgEl, 0, 0, W, H);
  const px = ctx.getImageData(0, 0, W, H).data;

  const isPv = new Uint8Array(W * H);
  const isMonoDark = new Uint8Array(W * H);
  const lum = new Float32Array(W * H);
  let pvCount = 0;
  let monoCount = 0;

  for (let i = 0; i < W * H; i++) {
    const r = px[i * 4], g = px[i * 4 + 1], b = px[i * 4 + 2];
    lum[i] = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
    const maxC = Math.max(r, g, b), minC = Math.min(r, g, b);
    const sat = maxC - minC;
    if ((b > r + 10 && b >= g + 2 && r < 135 && b < 210) || (r < 66 && g < 80 && b < 112 && b >= r + 4)) {
      isPv[i] = 1; pvCount++;
    } else if (sat < 28 && lum[i] >= 0.04 && lum[i] <= 0.36) {
      isMonoDark[i] = 1; monoCount++;
    }
  }

  let detectionMode = 'auto-pv';
  let activeMask = isPv;
  let pvFrac = pvCount / (W * H);
  let x0 = W, x1 = 0, y0 = H, y1 = 0;

  if (forceCenterRegion) {
    detectionMode = 'manual-center';
    x0 = Math.round(W * 0.25);
    x1 = Math.round(W * 0.75);
    y0 = Math.round(H * 0.25);
    y1 = Math.round(H * 0.75);
    pvFrac = 0.25;
  } else {
    if (pvFrac < 0.025) {
      // Secondary dark monocrystalline / low-saturation uniform region check
      const monoFrac = monoCount / (W * H);
      if (monoFrac < 0.035) {
        return { detected: false, canManualFallback: true, pvFrac };
      }
      detectionMode = 'monocrystalline-dark';
      activeMask = isMonoDark;
      pvFrac = monoFrac;
    }

    const rowHits = new Int32Array(H), colHits = new Int32Array(W);
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) if (activeMask[y * W + x]) { rowHits[y]++; colHits[x]++; }
    const minRow = Math.max(2, Math.round(W * 0.035)), minCol = Math.max(2, Math.round(H * 0.035));
    for (let y = 0; y < H; y++) if (rowHits[y] >= minRow) { y0 = Math.min(y0, y); y1 = Math.max(y1, y); }
    for (let x = 0; x < W; x++) if (colHits[x] >= minCol) { x0 = Math.min(x0, x); x1 = Math.max(x1, x); }
    if (x1 <= x0 + 6 || y1 <= y0 + 6) {
      return { detected: false, canManualFallback: true, pvFrac };
    }
  }

  const sampleGrid = (cols, rows) => {
    const rawL = [];
    for (let r = 0; r < rows; r++) {
      for (let col = 0; col < cols; col++) {
        const sx0 = Math.floor(x0 + (col / cols) * (x1 - x0));
        const sx1 = Math.ceil(x0 + ((col + 1) / cols) * (x1 - x0));
        const sy0 = Math.floor(y0 + (r / rows) * (y1 - y0));
        const sy1 = Math.ceil(y0 + ((r + 1) / rows) * (y1 - y0));
        let sum = 0, cnt = 0, allSum = 0, allCnt = 0;
        for (let yy = sy0; yy < sy1; yy++) {
          for (let xx = sx0; xx < sx1; xx++) {
            const idx = yy * W + xx;
            allSum += lum[idx]; allCnt++;
            if (activeMask[idx]) { sum += lum[idx]; cnt++; }
          }
        }
        rawL.push(cnt >= 3 ? (sum / cnt) : (allSum / Math.max(1, allCnt)));
      }
    }
    const sorted = rawL.slice().sort((a, b) => a - b);
    const refBright = Math.max(0.18, sorted[Math.floor(sorted.length * 0.88)]);
    const ambientCeiling = clamp(760 + refBright * 480, 620, 1000);
    return rawL.map(v => Math.round(clamp(clamp(v / refBright, 0.2, 1.04) * ambientCeiling, 180, 1000)));
  };

  const irr20 = sampleGrid(5, 4);
  const irr6 = sampleGrid(3, 2);
  const lowCells = irr20.filter(g => g < 620).length;
  const minG = Math.min(...irr20), maxG = Math.max(...irr20);
  const meanG = irr20.reduce((a, b) => a + b, 0) / irr20.length;

  let elm = 'Normal Operation (GMPP Tracked)', mitigation = 'None', removable = false, faultType = 'none';
  if (maxG - minG <= 110 && meanG >= 820) {
    elm = 'Normal Operation (GMPP Tracked)'; mitigation = 'None';
  } else if (lowCells >= 1 && lowCells <= 3 && minG >= 360) {
    elm = 'Localized Soiling / Droppings'; mitigation = 'Motorized Micro-Fiber Wiper Activated'; removable = true; faultType = 'soiling';
  } else if (lowCells >= 1 && lowCells <= 3 && minG < 360) {
    elm = 'Bypass Diode Active (Peak Shift)'; mitigation = 'GMPPT Voltage Sweep Active'; faultType = 'bypass';
  } else if (lowCells >= 4 && lowCells <= 8 && (maxG - minG) > 220) {
    elm = 'Edge Vegetation / Mullion Shadow'; mitigation = 'Guarded Edge-Cutter Mechanism Engaged'; removable = true; faultType = 'vegetation';
  } else if (lowCells > 8 && (maxG - minG) > 160) {
    elm = 'Multi-Peak LMPP Trap'; mitigation = 'Deterministic Current-Reference GMPPT'; faultType = 'distributed';
  } else if (meanG < 720) {
    elm = 'Weather / Ambient Irradiance Drift'; mitigation = 'Hold Mitigation (False Alarm Prevented)'; faultType = 'clouds';
  }

  return { detected: true, detectionMode, pvFrac, irr20, irr6, elm, mitigation, removable, faultType, meanG: Math.round(meanG), shadedCount: lowCells };
}

function setScaleMode(mode) {
  state.scale = mode;
  $('lc-scale-photo').classList.toggle('on', mode === 'photo');
  $('lc-scale-20').classList.toggle('on', mode === 20);
  $('lc-scale-6').classList.toggle('on', mode === 6);
  refreshLuminous();
}

function applyPhotoPVAnalysis(a) {
  if (a.detected) {
    state.uploadedScenario = {
      id: 'uploaded',
      title: a.detectionMode === 'manual-center' ? 'Uploaded Photo (Center 50% PV)' : 'Uploaded Panel Photo (Live)',
      sub: `From uploaded PV [${a.detectionMode}] (${a.shadedCount}/20 shaded · avg ${a.meanG} W/m²)`,
      elm: a.elm,
      mitigation: a.mitigation,
      removable: a.removable,
      faultType: a.faultType,
      irr20: a.irr20,
      irr6: a.irr6,
      lmpps: []
    };
    state.scenarioId = 'uploaded';
    state.mitigated = false;
    state.mitigatingAnim = false;
    $('lc-manual-pv-banner').classList.add('hidden');
    $('lc-recovery-badge').classList.add('hidden');
    $('lc-drawer').classList.remove('hidden');
    $('btn-lc-toggle').classList.add('on');
    setScaleMode('photo');
    renderScenarioButtons();
  } else {
    state.uploadedScenario = null;
    $('lc-manual-pv-banner').classList.toggle('hidden', !state.lastUploadedImgEl);
    setScaleMode('photo');
    renderScenarioButtons();
  }
  refreshLuminous();
}

export function setUploadedPhotoPVFromUrl(url, meta = null) {
  if (meta) state.meta = meta;
  if (!url) return;
  const img = new Image();
  img.onload = () => {
    state.lastUploadedImgEl = img;
    applyPhotoPVAnalysis(analyzeUploadedPhotoPV(img));
  };
  img.src = url;
}

export function setLuminousScenario(scenId) {
  if (scenId === 'uploaded' && !state.uploadedScenario) return;
  state.scenarioId = scenId;
  state.mitigated = false;
  state.mitigatingAnim = false;
  $('lc-recovery-badge').classList.add('hidden');
  renderScenarioButtons();
  refreshLuminous();
}

export function triggerLuminousMitigation() {
  const btn = $('lc-btn-mitigate');
  if (!btn) return;
  if (btn.disabled) {
    // If called from Copilot on healthy/other scenario, auto-clear or notify
    state.mitigated = true;
    state.mitigatingAnim = false;
    refreshLuminous();
    return;
  }
  btn.click();
}

export function syncLuminousScene({ scene, selIds = [], meta = null, healthMap = null } = {}) {
  if (scene) state.scene = scene;
  state.selIds = selIds || [];
  if (meta) state.meta = meta;
  if (healthMap) state.healthMap = healthMap;
  renderMeasurementsAndPanels();
  refreshLuminous();
}

export function setSunElevationFrom3D(elDeg) {
  const rounded = clamp(Math.round(elDeg), 15, 90);
  if (state.sunEl === rounded) return;
  state.sunEl = rounded;
  $('lc-sun-el').value = String(rounded);
  $('lc-val-sun').textContent = `${rounded}°`;
  refreshLuminous();
}

function arrayGeometrySummary() {
  const panels = state.scene?.panels || [];
  const count = panels.length;
  const totalWp = panels.reduce((a, p) => a + (p.wattage || 450), 0);
  const avgTilt = count ? panels.reduce((a, p) => a + (p.tilt ?? 18), 0) / count : 22;
  const avgAz = count ? panels.reduce((a, p) => a + (p.azimuth ?? 180), 0) / count : 180;

  const sEl = state.sunEl * RAD;
  const sAz = 180 * RAD;
  const t = avgTilt * RAD;
  const pAz = avgAz * RAD;
  const sv = [Math.sin(sAz) * Math.cos(sEl), Math.sin(sEl), -Math.cos(sAz) * Math.cos(sEl)];
  const nv = [Math.sin(pAz) * Math.sin(t), Math.cos(t), -Math.cos(pAz) * Math.sin(t)];
  const cosInc = Math.max(0.18, sv[0] * nv[0] + sv[1] * nv[1] + sv[2] * nv[2]);
  return { count, totalWp, avgTilt, avgAz, cosInc };
}

function renderMeasurementsAndPanels() {
  const s = state.scene;
  if (!s) return;
  const r = s.roof || {};
  const envLabels = { indoor_room: 'Indoor Hall', rooftop: 'Rooftop', exterior_house: 'Exterior House', ground_field: 'Ground Site' };
  const envName = envLabels[s.environmentType] || 'Site';
  $('lc-meas-env').textContent = `${envName} · ${Number(r.width || 10).toFixed(1)}×${Number(r.depth || 8).toFixed(1)}×${Number(r.buildingHeight || 4).toFixed(1)} m`;

  const geom = arrayGeometrySummary();
  $('lc-meas-array').textContent = geom.count ? `${geom.count} panel${geom.count > 1 ? 's' : ''} · ${Math.round(geom.totalWp)} Wp` : '0 panels detected';
  $('lc-meas-orient').textContent = geom.count ? `Tilt ${Math.round(geom.avgTilt)}° · Az ${Math.round(geom.avgAz)}°` : '—';
  const details = [];
  if ((s.props || []).length) details.push(`${s.props.length} props`);
  if ((s.openings || []).length) details.push(`${s.openings.length} openings`);
  if ((s.cables || []).length) details.push(`${s.cables.length} cables`);
  if ((s.trees || []).length) details.push(`${s.trees.length} trees`);
  $('lc-meas-detail').textContent = details.length ? details.join(' · ') : 'No obstacles';
  const srcText = state.meta?.provider === 'gemini' ? 'Gemini Vision AI' : (state.meta ? 'Local 3D AI' : 'Preset Scene');
  $('lc-meas-source').textContent = srcText;

  const list = $('lc-panel-list');
  list.innerHTML = '';
  const panels = s.panels || [];
  if (!panels.length) {
    list.innerHTML = '<span style="font-size:10.5px;color:#94a3b8">No solar panels in scene — click "+ Add Panel" in Step 2.</span>';
    $('lc-panel-ctrl').classList.add('hidden');
    return;
  }

  panels.forEach(p => {
    const isSel = state.selIds.includes(p.id);
    const lit = state.healthMap.get(p.id);
    const litTxt = lit !== undefined ? ` · ${Math.round(lit * 100)}% sun` : '';
    const b = document.createElement('button');
    b.className = 'lc-pchip' + (isSel ? ' sel' : '');
    b.innerHTML = `<strong>${p.id}</strong> (${p.wattage || 450}W)<small>${Math.round(p.tilt)}° tilt · ${Math.round(p.azimuth)}°${litTxt}</small>`;
    b.onclick = () => hooks.onSelectPanels([p.id]);
    list.appendChild(b);
  });

  const firstSel = panels.find(p => state.selIds.includes(p.id));
  if (firstSel) {
    $('lc-panel-ctrl').classList.remove('hidden');
    $('lc-p-tilt').value = String(clamp(Math.round(firstSel.tilt), 0, 85));
    $('lc-p-tilt-val').textContent = `${Math.round(firstSel.tilt)}°`;
    $('lc-p-az').value = String(Math.round(firstSel.azimuth));
    $('lc-p-az-val').textContent = `${Math.round(firstSel.azimuth)}°`;
    $('lc-p-watt').value = String(firstSel.wattage || 450);
  } else {
    $('lc-panel-ctrl').classList.add('hidden');
  }
}

export function computeLuminousTelemetry() {
  const isUploaded = state.scenarioId === 'uploaded' && state.uploadedScenario;
  const baseScen = isUploaded
    ? state.uploadedScenario
    : (LC_SCENARIOS.find(s => s.id === state.scenarioId) || LC_SCENARIOS[0]);
  const scen = state.mitigated && baseScen.removable ? LC_SCENARIOS[0] : baseScen;

  const isPhotoScale = state.scale === 'photo';
  const isMvp = state.scale === 6;
  const geom = arrayGeometrySummary();

  let pNomRef = 403.97, vNomRef = 93.14, nSeries = 5, nParallel = 4;
  if (isPhotoScale && geom.count > 0) {
    pNomRef = geom.totalWp;
    nSeries = Math.min(8, Math.max(1, geom.count <= 4 ? geom.count : Math.ceil(geom.count / 2)));
    nParallel = Math.max(1, Math.round(geom.count / nSeries));
    vNomRef = 37.2 * nSeries;
  } else if (isMvp) {
    pNomRef = 403.97 * (120 / 405);
    vNomRef = 93.14 * (3 / 5);
    nSeries = 3; nParallel = 2;
  }

  const pScale = pNomRef / 403.97;
  const vScale = vNomRef / 93.14;
  const iScale = pScale / vScale;

  const sunFac = isPhotoScale && geom.count > 0
    ? clamp(geom.cosInc / Math.sin(68 * RAD), 0.25, 1.08)
    : clamp(Math.sin(state.sunEl * RAD) / Math.sin(68 * RAD), 0.28, 1.08);
  const dT = state.tempC - 25;
  const vTempFac = 1 - 0.0032 * dT;
  const iTempFac = 1 + 0.0005 * dT;

  const lwRatio = lambertW0(Math.max(0.01, 2.2e5 * sunFac)) / lambertW0(2.2e5);
  const pExp = pNomRef * sunFac * lwRatio * vTempFac * iTempFac;

  const irrRaw = isMvp ? scen.irr6 : scen.irr20;
  const irrList = irrRaw.map(g => Math.round(g * sunFac));

  let vMp, iMp, pAct, lmpps;
  if ((isUploaded || isPhotoScale) && !(state.mitigated && baseScen.removable)) {
    const solved = solveSeriesParallelArray(irrList, nSeries, nParallel, pNomRef, vNomRef, sunFac, vTempFac, iTempFac);
    pAct = solved.pAct; vMp = solved.vMp; iMp = solved.iMp; lmpps = solved.lmpps;
  } else {
    vMp = scen.vMp * vScale * vTempFac;
    iMp = scen.iMp * iScale * sunFac * iTempFac;
    pAct = scen.pAct * pScale * sunFac * vTempFac * iTempFac;
    lmpps = scen.lmpps || [];
  }

  // Override with live ESP32/Arduino USB serial telemetry when HIL hardware is connected
  if (state.hilLive?.connected) {
    vMp = state.hilLive.v;
    iMp = state.hilLive.i;
    pAct = state.hilLive.p;
  }

  const residual = pAct - pExp;
  const lossPct = scen.id === 'healthy' || (state.mitigated && baseScen.removable)
    ? 0.0
    : clamp((1 - pAct / Math.max(1e-3, pExp)) * 100, 0, 99.9);

  const recoveredW = state.mitigated && baseScen.removable
    ? Math.max(0, pExp - solveSeriesParallelArray((isMvp ? baseScen.irr6 : baseScen.irr20).map(g => Math.round(g * sunFac)), nSeries, nParallel, pNomRef, vNomRef, sunFac, vTempFac, iTempFac).pAct)
    : 0;

  return { baseScen, scen: { ...scen, lmpps }, isPhotoScale, isMvp, geom, nSeries, nParallel, pNomRef, vNomRef, pScale, vScale, iScale, sunFac, vTempFac, pAct, pExp, residual, vMp, iMp, lossPct, irrList, recoveredW };
}

function buildCurveSamples(tel) {
  const { scen, pAct, vMp, iMp, vNomRef, pNomRef, sunFac, vTempFac } = tel;
  const vOc = vNomRef * (114.2 / 93.14) * vTempFac;
  const iSc = (pNomRef / Math.max(1, vNomRef)) * (4.78 / 4.34) * sunFac;
  const lmpps = (scen.lmpps || []).map(l => ({ v: clamp(l.vFrac * vOc, 4, vOc - 3), p: l.pRatio * pAct }));
  const pts = [];
  const N = 72;
  for (let k = 0; k <= N; k++) {
    const v = (k / N) * vOc;
    let p = 0;
    if (k < N) {
      const knee = v <= vMp
        ? (v / Math.max(1, vMp)) * (1 - 0.08 * Math.pow(1 - v / Math.max(1, vMp), 2))
        : Math.max(0, 1 - Math.pow((v - vMp) / Math.max(2, vOc - vMp), 1.65));
      p = pAct * knee;
      for (const lp of lmpps) p = Math.max(p, lp.p * Math.exp(-Math.pow((v - lp.v) / (vOc * 0.075), 2)));
      if (Math.abs(v - vMp) < vOc / N) p = pAct;
    }
    pts.push({ v, i: v > 1.0 ? clamp(p / v, 0, iSc * 1.08) : iSc, p });
  }
  pts.push({ v: vMp, i: iMp, p: pAct });
  pts.sort((a, b) => a.v - b.v);
  const lmppMarkers = lmpps.map(lp => ({ v: lp.v, p: lp.p, i: clamp(lp.p / Math.max(1.5, lp.v), 0, iSc) }));
  return { pts, gmpp: { v: vMp, i: iMp, p: pAct }, lmppMarkers, vOc, iSc: Math.max(iSc, iMp * 1.15) };
}

function drawChart(canvasEl, pts, xKey, xMax, xUnit, gmpp, lmpps, pMax) {
  const rect = canvasEl.getBoundingClientRect();
  const dpr = Math.min(devicePixelRatio || 1, 2);
  const W = Math.max(220, Math.round(rect.width * dpr));
  const H = Math.max(130, Math.round(rect.height * dpr));
  if (canvasEl.width !== W || canvasEl.height !== H) { canvasEl.width = W; canvasEl.height = H; }
  const g = canvasEl.getContext('2d');
  g.clearRect(0, 0, W, H);

  const pad = { l: 36 * dpr, r: 10 * dpr, t: 12 * dpr, b: 20 * dpr };
  const cw = W - pad.l - pad.r, ch = H - pad.t - pad.b;
  const sx = x => pad.l + (clamp(x, 0, xMax) / xMax) * cw;
  const sy = y => pad.t + ch - (clamp(y, 0, pMax) / pMax) * ch;

  g.strokeStyle = 'rgba(255,255,255,0.12)';
  g.lineWidth = 1 * dpr;
  g.font = `${9 * dpr}px system-ui, sans-serif`;
  g.fillStyle = '#b4b4bd';
  for (let t = 0; t <= 4; t++) {
    const yy = pad.t + (t / 4) * ch;
    g.beginPath(); g.moveTo(pad.l, yy); g.lineTo(W - pad.r, yy); g.stroke();
    g.fillText(`${Math.round(pMax * (1 - t / 4))}W`, 2 * dpr, yy + 3 * dpr);
  }
  for (let t = 0; t <= 4; t++) {
    const xx = pad.l + (t / 4) * cw;
    g.beginPath(); g.moveTo(xx, pad.t); g.lineTo(xx, H - pad.b); g.stroke();
    g.fillText(`${(xMax * (t / 4)).toFixed(xUnit === 'A' ? 1 : 0)}${xUnit}`, xx - 8 * dpr, H - 5 * dpr);
  }

  const ordered = [...pts].sort((a, b) => a[xKey] - b[xKey]);
  g.beginPath();
  ordered.forEach((pt, idx) => { const px = sx(pt[xKey]), py = sy(pt.p); if (idx === 0) g.moveTo(px, py); else g.lineTo(px, py); });
  g.strokeStyle = '#ef4444'; g.lineWidth = 2.2 * dpr; g.stroke();
  g.lineTo(sx(ordered.at(-1)[xKey]), pad.t + ch); g.lineTo(sx(ordered[0][xKey]), pad.t + ch); g.closePath();
  const grad = g.createLinearGradient(0, pad.t, 0, pad.t + ch);
  grad.addColorStop(0, 'rgba(206,17,38,0.34)'); grad.addColorStop(1, 'rgba(206,17,38,0.0)');
  g.fillStyle = grad; g.fill();

  lmpps.forEach(lp => {
    const lx = sx(lp[xKey]), ly = sy(lp.p);
    g.fillStyle = '#ce1126';
    g.strokeStyle = '#ffffff'; g.lineWidth = 1.2 * dpr;
    g.beginPath(); g.moveTo(lx, ly - 5 * dpr); g.lineTo(lx + 5 * dpr, ly); g.lineTo(lx, ly + 5 * dpr); g.lineTo(lx - 5 * dpr, ly); g.closePath(); g.fill(); g.stroke();
  });

  const gx = sx(gmpp[xKey]), gy = sy(gmpp.p);
  g.strokeStyle = 'rgba(255,255,255,0.45)'; g.setLineDash([3 * dpr, 3 * dpr]);
  g.beginPath(); g.moveTo(gx, gy); g.lineTo(gx, pad.t + ch); g.stroke(); g.setLineDash([]);
  g.fillStyle = '#ffffff'; g.beginPath(); g.arc(gx, gy, 5 * dpr, 0, Math.PI * 2); g.fill();
  g.strokeStyle = '#ce1126'; g.lineWidth = 1.8 * dpr; g.stroke();
  g.fillStyle = '#ffffff'; g.font = `bold ${9 * dpr}px system-ui, sans-serif`;
  g.fillText(`GMPP (${gmpp[xKey].toFixed(xUnit === 'A' ? 2 : 1)}${xUnit})`, clamp(gx - 30 * dpr, pad.l, W - 82 * dpr), Math.max(pad.t + 10 * dpr, gy - 7 * dpr));
}

function renderScenarioButtons() {
  const wrap = $('lc-scenarios');
  wrap.innerHTML = '';
  if (state.uploadedScenario) {
    const u = state.uploadedScenario;
    const ub = document.createElement('button');
    ub.className = 'lc-scen-btn uploaded-full' + (state.scenarioId === 'uploaded' ? ' on' : '');
    ub.innerHTML = `<span class="lc-scen-title">📷 ${u.title}</span><span class="lc-scen-meta">${u.sub}</span>`;
    ub.onclick = () => { state.scenarioId = 'uploaded'; state.mitigated = false; state.mitigatingAnim = false; $('lc-recovery-badge').classList.add('hidden'); renderScenarioButtons(); refreshLuminous(); };
    wrap.appendChild(ub);
  }
  LC_SCENARIOS.forEach((s, idx) => {
    const b = document.createElement('button');
    b.className = 'lc-scen-btn' + (s.id === state.scenarioId ? ' on' : '');
    b.innerHTML = `<span class="lc-scen-title">${idx + 1}. ${s.title}</span><span class="lc-scen-meta">${s.sub}</span>`;
    b.onclick = () => { state.scenarioId = s.id; state.mitigated = false; state.mitigatingAnim = false; $('lc-recovery-badge').classList.add('hidden'); renderScenarioButtons(); refreshLuminous(); };
    wrap.appendChild(b);
  });
}

export function refreshLuminous() {
  const tel = computeLuminousTelemetry();
  const { baseScen, scen, isPhotoScale, isMvp, geom, nSeries, nParallel, pNomRef, pAct, pExp, residual, vMp, iMp, lossPct, irrList, recoveredW } = tel;

  $('lc-array-spec').textContent = isPhotoScale && geom.count > 0
    ? `${nSeries}S${nParallel}P · ${Math.round(pNomRef)} Wp (${geom.count} mod)`
    : (isMvp ? '3S2P · 20.0 W/mod · 120 W nom' : '5S4P · 20.25 W/mod · 405 W nom');
  $('lc-vmp-sub').textContent = `${nSeries}S string operating V`;
  $('lc-imp-sub').textContent = `${nParallel}P combined current`;
  $('lc-scen-status').textContent = `${scen.title} · ${state.tempC}°C · ${state.sunEl}° sun`;

  $('lc-pact').textContent = `${pAct.toFixed(2)} W`;
  $('lc-pexp').textContent = `${pExp.toFixed(2)} W`;
  $('lc-res').textContent = `${residual >= 0 ? '+' : ''}${residual.toFixed(2)} W`;
  $('lc-vmp').textContent = `${vMp.toFixed(2)} V`;
  $('lc-imp').textContent = `${iMp.toFixed(2)} A`;
  $('lc-loss').textContent = `${lossPct.toFixed(2)}%`;

  $('lc-res').className = 'lc-kpi-val ' + (Math.abs(residual) < 2 ? 'good' : (Math.abs(residual) < 55 * tel.pScale ? 'warn' : 'bad'));
  $('lc-loss').className = 'lc-kpi-val ' + (lossPct < 1 ? 'good' : (lossPct < 18 ? 'warn' : 'bad'));
  $('lc-pact').className = 'lc-kpi-val ' + (lossPct < 1 ? 'good' : (lossPct < 18 ? 'warn' : 'bad'));

  $('lc-elm-class').textContent = state.mitigated && baseScen.removable ? 'Normal Operation (Cleared & GMPP Verified)' : scen.elm;
  $('lc-elm-mit').textContent = state.mitigated && baseScen.removable ? `${baseScen.mitigation} → Completed` : scen.mitigation;
  $('lc-edge-detail').textContent = isMvp
    ? `Scanning 6 modules (3S2P) · ADS1115 860 SPS · ${scen.id === 'clouds' ? 'DWT transient filter holding' : 'RPi 5 ELM active'}`
    : `Scanning ${irrList.length} channels (${nSeries}S${nParallel}P) · 860 SPS PGA ±4.096 V · ${scen.id === 'clouds' ? 'DWT low-freq drift' : 'ELM nominal'}`;
  $('lc-irr-legend').textContent = `G1–G${irrList.length} live telemetry`;

  const mBtn = $('lc-btn-mitigate');
  if (state.mitigated && baseScen.removable) {
    mBtn.disabled = true; mBtn.classList.add('verified'); mBtn.textContent = '✓ Fault Cleared & Verified';
    $('lc-recovery-badge').classList.remove('hidden');
    $('lc-recovery-badge').textContent = `+${recoveredW.toFixed(2)} W recovered → ${pAct.toFixed(2)} W verified`;
  } else if (baseScen.removable) {
    mBtn.disabled = state.mitigatingAnim; mBtn.classList.remove('verified');
    mBtn.textContent = state.mitigatingAnim ? '⏳ Executing Automated Mitigation…' : '⚡ Execute Automated Mitigation';
  } else {
    mBtn.disabled = true; mBtn.classList.remove('verified');
    mBtn.textContent = baseScen.id === 'healthy' ? '✓ Array Optimal (No Fault)' : `ℹ ${baseScen.mitigation}`;
  }

  const grid = $('lc-irr-grid');
  grid.className = 'lc-irr-grid' + (isMvp ? ' mvp' : '');
  grid.innerHTML = '';
  irrList.forEach((val, idx) => {
    const cell = document.createElement('div');
    cell.className = 'lc-irr-cell ' + (val >= 850 ? 'hi' : (val >= 450 ? 'mid' : 'low'));
    cell.innerHTML = `<span class="lc-irr-id">G${idx + 1}</span><span class="lc-irr-v">${val}</span>`;
    cell.onclick = () => {
      state.selectedModIdx = state.selectedModIdx === idx ? -1 : idx;
      const panels = state.scene?.panels || [];
      if (panels.length) hooks.onSelectPanels([panels[idx % panels.length].id]);
      hooks.onVisual({ ...tel, irrList, activeFault: state.mitigated && baseScen.removable ? 'none' : scen.faultType });
    };
    grid.appendChild(cell);
  });

  const { pts, gmpp, lmppMarkers, vOc, iSc } = buildCurveSamples(tel);
  const pMax = Math.max(pNomRef * 1.15, pExp * 1.12);
  lastCurveData = { pts, vOc, iSc };
  drawChart($('lc-cv-pv'), pts, 'v', vOc * 1.04, 'V', gmpp, lmppMarkers, pMax);
  drawChart($('lc-cv-pi'), pts, 'i', iSc * 1.06, 'A', gmpp, lmppMarkers, pMax);

  hooks.onVisual({ ...tel, irrList, activeFault: state.mitigated && baseScen.removable ? 'none' : scen.faultType, mitigated: state.mitigated });
}

export function getLastLuminousTelemetry() {
  return computeLuminousTelemetry();
}

export function initLuminousPanel(userHooks = {}) {
  hooks = { ...hooks, ...userHooks };
  renderScenarioButtons();

  $('btn-lc-toggle').onclick = () => {
    const hidden = $('lc-drawer').classList.toggle('hidden');
    $('btn-lc-toggle').classList.toggle('on', !hidden);
    setTimeout(() => { window.dispatchEvent(new Event('resize')); refreshLuminous(); }, 20);
  };
  $('lc-close').onclick = () => {
    $('lc-drawer').classList.add('hidden');
    $('btn-lc-toggle').classList.remove('on');
    setTimeout(() => window.dispatchEvent(new Event('resize')), 20);
  };

  $('lc-scale-photo').onclick = () => setScaleMode('photo');
  $('lc-scale-20').onclick = () => setScaleMode(20);
  $('lc-scale-6').onclick = () => setScaleMode(6);

  $('lc-sun-el').addEventListener('input', e => {
    state.sunEl = +e.target.value;
    $('lc-val-sun').textContent = `${state.sunEl}°`;
    hooks.onSunChange(state.sunEl);
    refreshLuminous();
  });
  $('lc-temp').addEventListener('input', e => {
    state.tempC = +e.target.value;
    $('lc-val-temp').textContent = `${state.tempC}°C`;
    refreshLuminous();
  });

  $('lc-btn-sel-all').onclick = () => {
    const ids = (state.scene?.panels || []).map(p => p.id);
    if (ids.length) hooks.onSelectPanels(ids);
  };
  $('lc-p-tilt').addEventListener('input', e => {
    $('lc-p-tilt-val').textContent = `${e.target.value}°`;
    hooks.onEditPanel({ tilt: +e.target.value });
  });
  $('lc-p-az').addEventListener('input', e => {
    $('lc-p-az-val').textContent = `${e.target.value}°`;
    hooks.onEditPanel({ azimuth: +e.target.value });
  });
  $('lc-p-watt').addEventListener('change', e => {
    hooks.onEditPanel({ wattage: +e.target.value });
  });

  $('lc-btn-mitigate').onclick = () => {
    const baseScen = (state.scenarioId === 'uploaded' && state.uploadedScenario)
      ? state.uploadedScenario
      : LC_SCENARIOS.find(s => s.id === state.scenarioId);
    if (!baseScen?.removable || state.mitigated || state.mitigatingAnim) return;
    state.mitigatingAnim = true;
    refreshLuminous();
    setTimeout(() => {
      state.mitigatingAnim = false;
      state.mitigated = true;
      refreshLuminous();
    }, 900);
  };

  const attachHover = (el, key, maxScale) => {
    el.addEventListener('mousemove', e => {
      if (!lastCurveData) return;
      const r = el.getBoundingClientRect();
      const frac = clamp((e.clientX - r.left - 36) / Math.max(1, r.width - 46), 0, 1);
      const target = frac * ((key === 'v' ? lastCurveData.vOc : lastCurveData.iSc) * maxScale);
      let best = lastCurveData.pts[0], bestD = Infinity;
      for (const pt of lastCurveData.pts) { const d = Math.abs(pt[key] - target); if (d < bestD) { bestD = d; best = pt; } }
      $('lc-curve-hover').textContent = `V: ${best.v.toFixed(1)} V · I: ${best.i.toFixed(2)} A · P: ${best.p.toFixed(2)} W`;
    });
    el.addEventListener('mouseleave', () => { $('lc-curve-hover').textContent = 'Hover curve to inspect'; });
  };
  attachHover($('lc-cv-pv'), 'v', 1.04);
  attachHover($('lc-cv-pi'), 'i', 1.06);

  $('lc-btn-center-pv').onclick = () => {
    if (!state.lastUploadedImgEl) return;
    applyPhotoPVAnalysis(analyzeUploadedPhotoPV(state.lastUploadedImgEl, { forceCenterRegion: true }));
  };

  async function pollHilTelemetry() {
    try {
      const r = await fetch('/api/telemetry');
      if (!r.ok) return;
      const d = await r.json();
      const badge = $('lc-hil-badge');
      if (d.connected) {
        state.hilLive = d;
        badge.className = 'lc-hil-badge live';
        badge.textContent = `HIL: LIVE SERIAL (${d.port || 'USB'})`;
        refreshLuminous();
      } else {
        if (state.hilLive) { state.hilLive = null; refreshLuminous(); }
        badge.className = 'lc-hil-badge sim';
        badge.textContent = 'HIL: PHYSICS SIM';
      }
    } catch { /* silent fallback to physics sim */ }
  }
  pollHilTelemetry();
  setInterval(pollHilTelemetry, 3000);

  if (location.pathname.startsWith('/digital-twin')) {
    $('lc-drawer').classList.remove('hidden');
    $('btn-lc-toggle').classList.add('on');
  }
  refreshLuminous();
}
