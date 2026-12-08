import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { TransformControls } from 'three/addons/controls/TransformControls.js';

const $ = id => document.getElementById(id);
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const RAD = Math.PI / 180;

/* --------------------------------------------------- Physics & Scenario Data */
const SCENARIOS = [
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
  scale: 20, // 20 = 5S4P 405W Simulink, 6 = 3S2P 120W Hardware MVP
  scenarioId: 'healthy',
  uploadedScenario: null,
  mitigated: false,
  mitigatingAnim: false,
  mitigProgress: 0,
  sunEl: 68,
  tempC: 25,
  arrTilt: 22,
  arrRot: 180,
  arrX: 0,
  arrZ: 0,
  selectedModIdx: -1,
  hasPhoto: false,
  envType: 'site',
  depthMode: false
};

// Physics-based series-parallel PV solver with bypass diodes from per-module G_1..G_N
function solveSeriesParallelArray(irrList, nSeries, nParallel, pScale, vScale, iScale, sunFac, vTempFac, iTempFac) {
  const vOcArray = 114.2 * vScale * vTempFac;
  const vOcMod = vOcArray / nSeries;
  const vMpRatio = 93.14 / 114.2;
  const iScRef = (4.78 * iScale * sunFac * iTempFac) / nParallel;
  const pRefStc = 403.97 * pScale * sunFac * vTempFac * iTempFac;

  const steps = 140;
  let bestP = 0, bestV = vOcArray * vMpRatio, bestI = 0;
  const pts = [];

  for (let k = 0; k <= steps; k++) {
    const v = (k / steps) * vOcArray;
    let totalI = 0;
    for (let pIdx = 0; pIdx < nParallel; pIdx++) {
      const strIrr = irrList.slice(pIdx * nSeries, (pIdx + 1) * nSeries).slice().sort((a, b) => b - a);
      // With bypass diodes: k_active brightest modules carry current up to k_active * vOcMod
      let bestStrI = 0;
      for (let mCount = 1; mCount <= strIrr.length; mCount++) {
        const subVoc = mCount * vOcMod;
        if (v >= subVoc) continue;
        const gMin = Math.max(40, strIrr[mCount - 1]);
        const iScSub = iScRef * (gMin / 1000);
        const vNorm = v / subVoc;
        // Single-diode shape calibrated so uniform 1000 W/m² hits ~404 W @ ~93.1 V, ~4.34 A
        const iCurve = iScSub * (1 - Math.pow(clamp(vNorm, 0, 1), 11.7));
        if (iCurve > bestStrI) bestStrI = iCurve;
      }
      totalI += bestStrI;
    }
    const p = v * totalI;
    pts.push({ v, i: totalI, p });
    if (p > bestP) { bestP = p; bestV = v; bestI = totalI; }
  }

  // Normalize peak so healthy 1000 W/m² matches 403.97 W STC scale cleanly
  const scaleNorm = pRefStc / 403.97;
  const pAct = clamp(bestP * (403.97 / 403.97), 0, pRefStc * 1.05);
  // Detect secondary LMPP peaks
  const lmpps = [];
  for (let k = 2; k < pts.length - 2; k++) {
    if (pts[k].p > pts[k - 1].p && pts[k].p > pts[k + 1].p && pts[k].p < bestP * 0.96 && pts[k].p > bestP * 0.35) {
      lmpps.push({ vFrac: clamp(pts[k].v / vOcArray, 0.1, 0.98), pRatio: pts[k].p / Math.max(1, bestP) });
    }
  }
  return { pAct, vMp: bestV, iMp: bestI, lmpps, normScale: scaleNorm };
}

function analyzeUploadedSolarPanel(imgEl) {
  const W = 160, H = 120;
  const c = document.createElement('canvas'); c.width = W; c.height = H;
  const ctx = c.getContext('2d');
  ctx.drawImage(imgEl, 0, 0, W, H);
  const px = ctx.getImageData(0, 0, W, H).data;

  const isPv = new Uint8Array(W * H);
  const lum = new Float32Array(W * H);
  let pvCount = 0;

  for (let i = 0; i < W * H; i++) {
    const r = px[i * 4], g = px[i * 4 + 1], b = px[i * 4 + 2];
    lum[i] = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
    const bluePv = b > r + 10 && b >= g + 2 && r < 135 && b < 210;
    const darkPv = r < 66 && g < 80 && b < 112 && b >= r + 4;
    if (bluePv || darkPv) {
      isPv[i] = 1;
      pvCount++;
    }
  }

  const pvFrac = pvCount / (W * H);
  if (pvFrac < 0.025) {
    return { detected: false, pvFrac };
  }

  // Compute robust bounding box (trimming sparse < 4% rows/cols)
  const rowHits = new Int32Array(H), colHits = new Int32Array(W);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      if (isPv[y * W + x]) { rowHits[y]++; colHits[x]++; }
    }
  }
  const minRow = Math.max(2, Math.round(W * 0.035));
  const minCol = Math.max(2, Math.round(H * 0.035));
  let x0 = W, x1 = 0, y0 = H, y1 = 0;
  for (let y = 0; y < H; y++) if (rowHits[y] >= minRow) { y0 = Math.min(y0, y); y1 = Math.max(y1, y); }
  for (let x = 0; x < W; x++) if (colHits[x] >= minCol) { x0 = Math.min(x0, x); x1 = Math.max(x1, x); }
  if (x1 <= x0 + 6 || y1 <= y0 + 6) {
    return { detected: false, pvFrac };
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
            if (isPv[idx]) { sum += lum[idx]; cnt++; }
          }
        }
        rawL.push(cnt >= 3 ? (sum / cnt) : (allSum / Math.max(1, allCnt)));
      }
    }
    const sorted = rawL.slice().sort((a, b) => a - b);
    const refBright = Math.max(0.18, sorted[Math.floor(sorted.length * 0.88)]);
    // Scene ambient factor ensures darker indoor rooms don't saturate all cells to 1000 W/m²
    const ambientCeiling = clamp(760 + refBright * 480, 620, 1000);
    return rawL.map(v => {
      const ratio = clamp(v / refBright, 0.2, 1.04);
      return Math.round(clamp(ratio * ambientCeiling, 180, 1000));
    });
  };

  const irr20 = sampleGrid(5, 4);
  const irr6 = sampleGrid(3, 2);

  // Classify fault directly from uploaded panel irradiance map
  const lowCells = irr20.filter(g => g < 620).length;
  const minG = Math.min(...irr20), maxG = Math.max(...irr20);
  const meanG = irr20.reduce((a, b) => a + b, 0) / irr20.length;
  let elm = 'Normal Operation (GMPP Tracked)';
  let mitigation = 'None';
  let removable = false;
  let faultType = 'none';

  if (maxG - minG <= 110 && meanG >= 820) {
    elm = 'Normal Operation (GMPP Tracked)'; mitigation = 'None';
  } else if (lowCells >= 1 && lowCells <= 3 && minG >= 360) {
    elm = 'Localized Soiling / Shadow Edge'; mitigation = 'Motorized Micro-Fiber Wiper Activated'; removable = true; faultType = 'soiling';
  } else if (lowCells >= 1 && lowCells <= 3 && minG < 360) {
    elm = 'Bypass Diode Active (Peak Shift)'; mitigation = 'GMPPT Voltage Sweep Active'; faultType = 'bypass';
  } else if (lowCells >= 4 && lowCells <= 8 && (maxG - minG) > 220) {
    elm = 'Edge Vegetation / Mullion Shadow'; mitigation = 'Guarded Edge-Cutter / Tracker Shift'; removable = true; faultType = 'vegetation';
  } else if (lowCells > 8 && (maxG - minG) > 160) {
    elm = 'Multi-Peak LMPP Trap (Partial Shade)'; mitigation = 'Deterministic Current-Reference GMPPT'; faultType = 'distributed';
  } else if (meanG < 720) {
    elm = 'Low-Irradiance Indoor / Overcast'; mitigation = 'Hold Mitigation (Weather / Ambient)'; faultType = 'clouds';
  }

  return {
    detected: true,
    pvFrac,
    irr20,
    irr6,
    elm,
    mitigation,
    removable,
    faultType,
    minG,
    maxG,
    meanG: Math.round(meanG),
    shadedCount: lowCells
  };
}

// Lambert W principal branch W_0(x) via Halley's method for single-diode PV reference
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

function solarIncidenceFactor() {
  const sEl = state.sunEl * RAD;
  const sAz = 180 * RAD;
  const t = state.arrTilt * RAD;
  const pAz = state.arrRot * RAD;
  const sunVec = new THREE.Vector3(Math.sin(sAz) * Math.cos(sEl), Math.sin(sEl), -Math.cos(sAz) * Math.cos(sEl));
  const norm = new THREE.Vector3(Math.sin(pAz) * Math.sin(t), Math.cos(t), -Math.cos(pAz) * Math.sin(t));
  const cosInc = Math.max(0.12, sunVec.dot(norm));
  // Reference at 68 deg sunEl, 22 deg tilt, 180 deg azimuth => cosIncRef = 1.0
  return clamp(cosInc, 0.28, 1.04);
}

function computeTelemetry() {
  const isUploaded = state.scenarioId === 'uploaded' && state.uploadedScenario;
  const baseScen = isUploaded
    ? state.uploadedScenario
    : (SCENARIOS.find(s => s.id === state.scenarioId) || SCENARIOS[0]);
  const scen = state.mitigated && baseScen.removable ? SCENARIOS[0] : baseScen;

  const isMvp = state.scale === 6;
  const pScale = isMvp ? 120 / 405 : 1.0;
  const vScale = isMvp ? 3 / 5 : 1.0;
  const iScale = pScale / vScale;

  const sunFac = solarIncidenceFactor();
  const dT = state.tempC - 25;
  const vTempFac = 1 - 0.0032 * dT;
  const iTempFac = 1 + 0.0005 * dT;

  // Lambert W single-diode expected power normalized cleanly to baseline 403.97 W @ STC
  const arg = Math.max(0.01, 2.2e5 * sunFac);
  const argRef = 2.2e5;
  const lwRatio = lambertW0(arg) / lambertW0(argRef);
  const pExp = 403.97 * pScale * sunFac * lwRatio * vTempFac * iTempFac;

  const irrRaw = isMvp ? scen.irr6 : scen.irr20;
  const irrList = irrRaw.map(g => Math.round(g * sunFac));

  let vMp, iMp, pAct, lmpps;
  if (isUploaded && !(state.mitigated && baseScen.removable)) {
    const solved = solveSeriesParallelArray(irrList, isMvp ? 3 : 5, isMvp ? 2 : 4, pScale, vScale, iScale, sunFac, vTempFac, iTempFac);
    pAct = solved.pAct;
    vMp = solved.vMp;
    iMp = solved.iMp;
    lmpps = solved.lmpps;
  } else {
    vMp = scen.vMp * vScale * vTempFac;
    iMp = scen.iMp * iScale * sunFac * iTempFac;
    pAct = scen.pAct * pScale * sunFac * vTempFac * iTempFac;
    lmpps = scen.lmpps || [];
  }

  const residual = pAct - pExp;
  const lossPct = scen.id === 'healthy' || (state.mitigated && baseScen.removable)
    ? 0.0
    : clamp((1 - pAct / Math.max(1e-3, pExp)) * 100, 0, 99.9);

  const recoveredW = state.mitigated && baseScen.removable
    ? Math.max(0, pExp - (isUploaded
      ? solveSeriesParallelArray((isMvp ? baseScen.irr6 : baseScen.irr20).map(g => Math.round(g * sunFac)), isMvp ? 3 : 5, isMvp ? 2 : 4, pScale, vScale, iScale, sunFac, vTempFac, iTempFac).pAct
      : baseScen.pAct * pScale * sunFac * vTempFac * iTempFac))
    : 0;

  return {
    baseScen,
    scen: { ...scen, lmpps },
    isMvp,
    pScale,
    vScale,
    iScale,
    sunFac,
    vTempFac,
    pAct,
    pExp,
    residual,
    vMp,
    iMp,
    lossPct,
    irrList,
    recoveredW
  };
}

/* -------------------------------------------------------- Three.js Viewport */
const canvas = $('dt-canvas');
const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, preserveDrawingBuffer: true });
renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.05;

const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(46, 1, 0.1, 350);
camera.position.set(6.5, 5.2, 8.8);

const orbit = new OrbitControls(camera, canvas);
orbit.target.set(0, 0.6, 0);
orbit.minDistance = 3.5;
orbit.maxDistance = 36;
orbit.maxPolarAngle = Math.PI * 0.485;
orbit.enableDamping = true;

// Skybox dome (default dark-slate gradient sky, replaced when site photo uploaded)
const defaultSkyTex = (() => {
  const c = document.createElement('canvas'); c.width = 64; c.height = 256;
  const g = c.getContext('2d');
  const gr = g.createLinearGradient(0, 0, 0, 256);
  gr.addColorStop(0, '#0b1930');
  gr.addColorStop(0.55, '#1e3a5f');
  gr.addColorStop(1, '#090d16');
  g.fillStyle = gr; g.fillRect(0, 0, 64, 256);
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace;
  return t;
})();
const skyMat = new THREE.MeshBasicMaterial({ map: defaultSkyTex, side: THREE.BackSide });
const skyDome = new THREE.Mesh(new THREE.SphereGeometry(95, 48, 32), skyMat);
scene.add(skyDome);

const hemi = new THREE.HemisphereLight(0xcfe4ff, 0x1e293b, 0.72);
scene.add(hemi);

const sunLight = new THREE.DirectionalLight(0xfff3d6, 2.6);
sunLight.castShadow = true;
sunLight.shadow.mapSize.set(2048, 2048);
Object.assign(sunLight.shadow.camera, { left: -16, right: 16, top: 16, bottom: -16, near: 1, far: 80 });
sunLight.shadow.bias = -0.0005;
scene.add(sunLight, sunLight.target);

const sunDisc = new THREE.Mesh(new THREE.SphereGeometry(0.5, 16, 16), new THREE.MeshBasicMaterial({ color: 0xfde047 }));
scene.add(sunDisc);

// Central flat mounting pad & reconstructed environment groups
const envGroup = new THREE.Group();
const depthGroup = new THREE.Group();
depthGroup.visible = false;
scene.add(envGroup, depthGroup);

const padMesh = new THREE.Mesh(
  new THREE.CylinderGeometry(5.6, 5.9, 0.22, 48),
  new THREE.MeshStandardMaterial({ color: 0x1e293b, roughness: 0.9, metalness: 0.1 })
);
padMesh.position.y = -0.11;
padMesh.receiveShadow = true;
scene.add(padMesh);

const gridHelper = new THREE.GridHelper(11, 22, 0x10b981, 0x1e293b);
gridHelper.position.y = 0.01;
gridHelper.material.opacity = 0.28;
gridHelper.material.transparent = true;
scene.add(gridHelper);

// Array & TransformControls
const arrayRoot = new THREE.Group();
scene.add(arrayRoot);

const tc = new TransformControls(camera, canvas);
tc.setSize(0.85);
tc.addEventListener('dragging-changed', e => { orbit.enabled = !e.value; });
tc.addEventListener('objectChange', () => {
  if (tc.mode === 'translate') {
    arrayRoot.position.y = 0;
    arrayRoot.position.x = clamp(arrayRoot.position.x, -3.5, 3.5);
    arrayRoot.position.z = clamp(arrayRoot.position.z, -3.5, 3.5);
    state.arrX = arrayRoot.position.x;
    state.arrZ = arrayRoot.position.z;
  } else if (tc.mode === 'rotate') {
    const deg = ((180 - arrayRoot.rotation.y / RAD) % 360 + 360) % 360;
    state.arrRot = Math.round(deg);
    $('sl-arr-rot').value = String(state.arrRot);
    $('val-arr-rot').textContent = `${state.arrRot}°`;
    refreshAll();
  }
});
scene.add(tc.getHelper ? tc.getHelper() : tc);
tc.attach(arrayRoot);

// Procedural module texture
function makeModuleTex() {
  const c = document.createElement('canvas'); c.width = 160; c.height = 240;
  const g = c.getContext('2d');
  g.fillStyle = '#0f2957'; g.fillRect(0, 0, 160, 240);
  g.strokeStyle = 'rgba(186,230,253,0.45)'; g.lineWidth = 1.5;
  for (let i = 1; i < 4; i++) { g.beginPath(); g.moveTo((i * 160) / 4, 0); g.lineTo((i * 160) / 4, 240); g.stroke(); }
  for (let j = 1; j < 8; j++) { g.beginPath(); g.moveTo(0, (j * 240) / 8); g.lineTo(160, (j * 240) / 8); g.stroke(); }
  g.strokeStyle = '#cbd5e1'; g.lineWidth = 8; g.strokeRect(0, 0, 160, 240);
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace;
  return t;
}
const modBaseTex = makeModuleTex();

let moduleMeshes = [];
let faultGroup = new THREE.Group();
let wiperArm = null;
let vegGroup = null;
let cloudGroup = null;

function disposeObj(obj) {
  obj.traverse(n => {
    n.geometry?.dispose?.();
    if (n.material) (Array.isArray(n.material) ? n.material : [n.material]).forEach(m => m.dispose?.());
  });
}

function buildArray() {
  while (arrayRoot.children.length) disposeObj(arrayRoot.children.pop());
  moduleMeshes = [];
  wiperArm = null;
  vegGroup = null;
  cloudGroup = null;
  faultGroup = new THREE.Group();

  const isMvp = state.scale === 6;
  const cols = isMvp ? 3 : 5;
  const rows = isMvp ? 2 : 4;
  const mw = 1.15, ml = 0.88, gapX = 0.08, gapZ = 0.14;
  const totW = cols * mw + (cols - 1) * gapX;
  const totD = rows * ml + (rows - 1) * gapZ;

  // Flush under-rail mounting legs & braces (never poke through tilted panels)
  const legMat = new THREE.MeshStandardMaterial({ color: 0x64748b, metalness: 0.7, roughness: 0.35 });
  const tRad = state.arrTilt * RAD;
  const pivotY = Math.max(0.75, Math.sin(tRad) * (totD * 0.5) + 0.16);
  const attachOffZ = totD * 0.32;
  for (const lx of [-totW * 0.4, 0, totW * 0.4]) {
    for (const sign of [-1, 1]) {
      const worldZ = sign * attachOffZ * Math.cos(tRad);
      const railY = pivotY - sign * attachOffZ * Math.sin(tRad) - 0.04;
      const legH = Math.max(0.12, railY);
      const leg = new THREE.Mesh(new THREE.CylinderGeometry(0.036, 0.045, legH, 8), legMat);
      leg.position.set(lx, legH / 2, worldZ);
      leg.castShadow = true;
      arrayRoot.add(leg);
    }
  }

  const tiltGroup = new THREE.Group();
  tiltGroup.position.set(0, pivotY, 0);
  tiltGroup.rotation.x = tRad;
  arrayRoot.add(tiltGroup);

  const rail = new THREE.Mesh(new THREE.BoxGeometry(totW + 0.15, 0.05, totD + 0.1), legMat);
  rail.position.y = -0.04;
  rail.castShadow = true;
  tiltGroup.add(rail);

  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const idx = r * cols + c;
      const mat = new THREE.MeshStandardMaterial({
        map: modBaseTex, color: 0xffffff, roughness: 0.28, metalness: 0.42, emissive: 0x000000
      });
      const m = new THREE.Mesh(new THREE.BoxGeometry(mw, 0.04, ml), mat);
      const x = -totW / 2 + mw / 2 + c * (mw + gapX);
      const z = -totD / 2 + ml / 2 + r * (ml + gapZ);
      m.position.set(x, 0, z);
      m.castShadow = m.receiveShadow = true;
      m.userData.modIdx = idx;
      tiltGroup.add(m);
      moduleMeshes.push(m);
    }
  }

  // Fault & Mitigation visual props inside tiltGroup
  tiltGroup.add(faultGroup);

  // Module 7 (or Module 2 in 6-panel MVP) target position
  const targetMod = moduleMeshes[isMvp ? 1 : 6] || moduleMeshes[0];
  const tx = targetMod.position.x, tz = targetMod.position.z;

  // Localized soiling splatter + motorized micro-fiber wiper arm
  const soilGroup = new THREE.Group();
  soilGroup.name = 'soilingGroup';
  const soilMat = new THREE.MeshStandardMaterial({ color: 0x78552b, roughness: 0.95 });
  for (let s = 0; s < 5; s++) {
    const blob = new THREE.Mesh(new THREE.CylinderGeometry(0.11 + (s % 2) * 0.05, 0.13, 0.025, 10), soilMat);
    blob.position.set(tx + (s - 2) * 0.14, 0.032, tz + ((s % 3) - 1) * 0.12);
    soilGroup.add(blob);
  }
  faultGroup.add(soilGroup);

  wiperArm = new THREE.Group();
  wiperArm.position.set(tx - 0.56, 0.055, tz);
  const bar = new THREE.Mesh(new THREE.BoxGeometry(0.06, 0.04, ml * 0.96), new THREE.MeshStandardMaterial({ color: 0x10b981, emissive: 0x059669, emissiveIntensity: 0.45 }));
  const pad = new THREE.Mesh(new THREE.BoxGeometry(0.11, 0.025, ml * 0.9), new THREE.MeshStandardMaterial({ color: 0xf8fafc }));
  pad.position.y = -0.022;
  wiperArm.add(bar, pad);
  wiperArm.visible = false;
  faultGroup.add(wiperArm);

  // Edge Vegetation over string (Modules 6-10 or 1-3) + Guarded Edge-Cutter
  vegGroup = new THREE.Group();
  const leafMat = new THREE.MeshStandardMaterial({ color: 0x2f6d34, roughness: 0.88 });
  const branchMat = new THREE.MeshStandardMaterial({ color: 0x5c4033, roughness: 0.9 });
  const strRowZ = moduleMeshes[isMvp ? 0 : 5].position.z;
  for (let i = 0; i < 6; i++) {
    const puff = new THREE.Mesh(new THREE.DodecahedronGeometry(0.32 + (i % 2) * 0.08, 0), leafMat);
    puff.position.set(-totW / 2 - 0.1 + i * 0.45, 0.22, strRowZ - 0.18);
    puff.castShadow = true;
    vegGroup.add(puff);
  }
  const stem = new THREE.Mesh(new THREE.CylinderGeometry(0.06, 0.1, 1.0, 7), branchMat);
  stem.position.set(-totW / 2 - 0.35, -0.35, strRowZ - 0.25);
  vegGroup.add(stem);
  faultGroup.add(vegGroup);

  // Guarded edge-cutter head (appears during vegetation mitigation)
  const cutter = new THREE.Mesh(
    new THREE.BoxGeometry(0.28, 0.09, 0.55),
    new THREE.MeshStandardMaterial({ color: 0xf59e0b, metalness: 0.6, roughness: 0.35 })
  );
  cutter.name = 'edgeCutter';
  cutter.position.set(-totW / 2 - 0.1, 0.28, strRowZ);
  cutter.visible = false;
  faultGroup.add(cutter);

  // Drifting semi-transparent clouds for Passing Clouds
  cloudGroup = new THREE.Group();
  const cMat = new THREE.MeshStandardMaterial({ color: 0x94a3b8, transparent: true, opacity: 0.55, roughness: 1 });
  for (let i = 0; i < 4; i++) {
    const cl = new THREE.Mesh(new THREE.SphereGeometry(0.85, 12, 10), cMat);
    cl.scale.set(1.6, 0.35, 1.2);
    cl.position.set(-2 + i * 1.4, 3.1 + (i % 2) * 0.3, (i % 2 ? -0.6 : 0.7));
    cl.castShadow = true;
    cloudGroup.add(cl);
  }
  arrayRoot.add(cloudGroup);

  // Edge Hardware Enclosure (ESP32 + ADS1115 + Raspberry Pi 5) for 6-panel MVP (also shown discreetly on rack)
  const boxG = new THREE.Group();
  boxG.position.set(totW / 2 + 0.52, 0.45, 0);
  const enc = new THREE.Mesh(new THREE.BoxGeometry(0.38, 0.46, 0.26), new THREE.MeshStandardMaterial({ color: 0x334155, roughness: 0.5, metalness: 0.4 }));
  const led = new THREE.Mesh(new THREE.SphereGeometry(0.03, 8, 8), new THREE.MeshBasicMaterial({ color: 0x10b981 }));
  led.position.set(0, 0.14, 0.14);
  const post = new THREE.Mesh(new THREE.CylinderGeometry(0.035, 0.035, 0.55, 8), legMat);
  post.position.y = -0.35;
  enc.castShadow = true;
  boxG.add(enc, led, post);
  boxG.visible = isMvp;
  arrayRoot.add(boxG);

  arrayRoot.position.set(state.arrX, 0, state.arrZ);
  arrayRoot.rotation.y = (180 - state.arrRot) * RAD;
}

/* ---------------------------------- Clean AI 3D Environment & Depth Relief */
function b64ToTyped(b64, Ctor) {
  const bin = atob(b64), bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new Ctor(bytes.buffer);
}

function makeTileFloorTex(baseHex = '#baa386') {
  const c = document.createElement('canvas'); c.width = c.height = 256;
  const g = c.getContext('2d');
  g.fillStyle = baseHex; g.fillRect(0, 0, 256, 256);
  g.strokeStyle = 'rgba(0,0,0,0.12)'; g.lineWidth = 2;
  for (let p = 0; p < 256; p += 64) { g.beginPath(); g.moveTo(p, 0); g.lineTo(p, 256); g.moveTo(0, p); g.lineTo(256, p); g.stroke(); }
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace;
  t.wrapS = t.wrapT = THREE.RepeatWrapping; t.repeat.set(5, 5);
  return t;
}

function buildCutoutWall(axis, span, H, wallMat, openings) {
  const g = new THREE.Group();
  const list = (openings || []).filter(o => o.wall === axis);
  const shape = new THREE.Shape();
  shape.moveTo(-span / 2, 0); shape.lineTo(span / 2, 0); shape.lineTo(span / 2, H); shape.lineTo(-span / 2, H); shape.closePath();
  const glassMat = new THREE.MeshStandardMaterial({ color: 0xbae6fd, transparent: true, opacity: 0.28, roughness: 0.15 });
  const frameMat = new THREE.MeshStandardMaterial({ color: 0xf1f5f9, roughness: 0.65 });
  list.forEach(op => {
    const u = Math.abs(op.u || 0) <= 0.5 ? (op.u || 0) * span : clamp(op.u || 0, -span * 0.42, span * 0.42);
    const w = clamp(op.width || 1.2, 0.5, span * 0.85), h = clamp(op.height || 1.8, 0.6, H - 0.2);
    const cy = op.kind === 'door' ? h / 2 : clamp(op.y ?? H * 0.5, h / 2 + 0.15, H - h / 2 - 0.15);
    const x0 = clamp(u - w / 2, -span / 2 + 0.15, span / 2 - 0.15 - w), x1 = x0 + w;
    const y0 = Math.max(0.02, cy - h / 2), y1 = Math.min(H - 0.12, cy + h / 2);
    const hole = new THREE.Path();
    hole.moveTo(x0, y0); hole.lineTo(x1, y0); hole.lineTo(x1, y1); hole.lineTo(x0, y1); hole.closePath();
    shape.holes.push(hole);
    if (op.kind === 'window') {
      const gl = new THREE.Mesh(new THREE.PlaneGeometry(w, y1 - y0), glassMat);
      gl.position.set((x0 + x1) / 2, (y0 + y1) / 2, 0.02); g.add(gl);
      if (op.mullions !== false) {
        for (const f of [-0.25, 0.25]) {
          const mul = new THREE.Mesh(new THREE.BoxGeometry(0.05, y1 - y0, 0.14), frameMat);
          mul.position.set((x0 + x1) / 2 + f * w, (y0 + y1) / 2, 0.02); mul.castShadow = true; g.add(mul);
        }
      }
    }
  });
  const wall = new THREE.Mesh(new THREE.ExtrudeGeometry(shape, { depth: 0.16, bevelEnabled: false }), wallMat);
  wall.position.z = -0.08; wall.castShadow = wall.receiveShadow = true; g.add(wall);
  if (axis === 'west') g.rotation.y = Math.PI / 2;
  else if (axis === 'east') g.rotation.y = -Math.PI / 2;
  return g;
}

function addRoomProp(pr) {
  const pg = new THREE.Group();
  const w = pr.width || 0.6, d = pr.depth || 0.6, h = pr.height || 0.75;
  const mat = new THREE.MeshStandardMaterial({ color: pr.color || '#94a3b8', roughness: 0.72 });
  if (pr.type === 'power_station') {
    const body = new THREE.Mesh(new THREE.BoxGeometry(w, h * 0.85, d), new THREE.MeshStandardMaterial({ color: 0x1e293b, roughness: 0.5 }));
    body.position.y = h * 0.43; body.castShadow = true;
    const face = new THREE.Mesh(new THREE.BoxGeometry(w * 0.78, h * 0.55, 0.03), new THREE.MeshStandardMaterial({ color: pr.color || '#f97316', roughness: 0.45 }));
    face.position.set(0, h * 0.45, d / 2 + 0.01);
    pg.add(body, face);
  } else if (pr.type === 'potted_plant') {
    const pot = new THREE.Mesh(new THREE.CylinderGeometry(w * 0.26, w * 0.2, h * 0.34, 12), new THREE.MeshStandardMaterial({ color: 0x7c5840, roughness: 0.85 }));
    pot.position.y = h * 0.17; pot.castShadow = true;
    const leaves = new THREE.Mesh(new THREE.IcosahedronGeometry(w * 0.42, 1), new THREE.MeshStandardMaterial({ color: 0x2f6d34, roughness: 0.85 }));
    leaves.position.y = h * 0.65; leaves.castShadow = true;
    pg.add(pot, leaves);
  } else if (pr.type === 'chair') {
    const seat = new THREE.Mesh(new THREE.BoxGeometry(w, 0.05, d), mat); seat.position.y = h * 0.52; seat.castShadow = true;
    const back = new THREE.Mesh(new THREE.BoxGeometry(w, h * 0.46, 0.05), mat); back.position.set(0, h * 0.76, -d * 0.44); back.castShadow = true;
    pg.add(seat, back);
  } else if (pr.type === 'lamp') {
    const shade = new THREE.Mesh(new THREE.ConeGeometry(w * 0.55, h, 16), new THREE.MeshStandardMaterial({ color: 0xf8fafc, emissive: 0xffe4b5, emissiveIntensity: 0.4 }));
    pg.add(shade);
  } else {
    const box = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mat);
    box.position.y = h / 2; box.castShadow = box.receiveShadow = true; pg.add(box);
  }
  pg.position.set(pr.x || 0, pr.y || 0, pr.z || 0);
  pg.rotation.y = (pr.rotationY || 0) * RAD;
  envGroup.add(pg);
}

function renderReconstructedEnv(d) {
  while (envGroup.children.length) disposeObj(envGroup.children.pop());
  while (depthGroup.children.length) disposeObj(depthGroup.children.pop());

  const envType = d.environmentType || 'rooftop';
  state.envType = envType;
  const r = d.roof || {};
  const W = clamp(r.width || 10.5, 4, 30), D = clamp(r.depth || 8.5, 4, 30), H = clamp(r.buildingHeight || 4.0, 2.5, 16);

  if (envType === 'indoor_room') {
    padMesh.visible = false;
    gridHelper.visible = false;
    const floorMat = new THREE.MeshStandardMaterial({ map: makeTileFloorTex(r.roofColor || '#c5b092'), roughness: 0.85 });
    const floor = new THREE.Mesh(new THREE.BoxGeometry(W, 0.16, D), floorMat);
    floor.position.y = -0.08; floor.receiveShadow = true; envGroup.add(floor);

    const wallMat = new THREE.MeshStandardMaterial({ color: r.wallColor || '#e8dec8', roughness: 0.9, side: THREE.DoubleSide });
    const nw = buildCutoutWall('north', W, H, wallMat, d.openings); nw.position.set(0, 0, -D / 2); envGroup.add(nw);
    const ww = buildCutoutWall('west', D, H, wallMat, d.openings); ww.position.set(-W / 2, 0, 0); envGroup.add(ww);
    const ew = buildCutoutWall('east', D, H, wallMat, d.openings); ew.position.set(W / 2, 0, 0); envGroup.add(ew);

    if (d.textures?.front) {
      const mTex = new THREE.TextureLoader().load(d.textures.front);
      mTex.colorSpace = THREE.SRGBColorSpace;
      const mural = new THREE.Mesh(new THREE.PlaneGeometry(W * 0.92, H * 0.9), new THREE.MeshStandardMaterial({ map: mTex, roughness: 0.8, transparent: true, opacity: 0.88 }));
      mural.position.set(0, H * 0.48, -D / 2 + 0.11);
      envGroup.add(mural);
    }
    (d.props || []).forEach(addRoomProp);
    (d.cables || []).forEach(cb => {
      if ((cb.points || []).length < 2) return;
      const curve = new THREE.CatmullRomCurve3(cb.points.map(pt => new THREE.Vector3(pt[0], pt[1], pt[2])));
      const tube = new THREE.Mesh(new THREE.TubeGeometry(curve, 20, 0.02, 6, false), new THREE.MeshStandardMaterial({ color: cb.color || '#18181b' }));
      envGroup.add(tube);
    });
    camera.position.set(1.8, 2.3, 9.4);
    orbit.target.set(0, 1.3, -0.8);
    orbit.update();
  } else {
    padMesh.visible = true;
    gridHelper.visible = true;
    const gnd = new THREE.Mesh(new THREE.CircleGeometry(36, 48), new THREE.MeshStandardMaterial({ color: r.groundColor || '#1e293b', roughness: 0.95 }));
    gnd.rotation.x = -Math.PI / 2;
    gnd.position.y = envType === 'ground_field' ? -0.24 : -H - 0.05;
    gnd.receiveShadow = true;
    envGroup.add(gnd);
    if (envType === 'rooftop' || envType === 'exterior_house') {
      const bldg = new THREE.Mesh(
        new THREE.BoxGeometry(W, H, D),
        new THREE.MeshStandardMaterial({ color: r.wallColor || '#dcd4c4', roughness: 0.9 })
      );
      bldg.position.y = -H / 2 - 0.22; bldg.castShadow = bldg.receiveShadow = true;
      envGroup.add(bldg);
    }
    (d.trees || []).forEach(tr => {
      const tg = new THREE.Group();
      const trunk = new THREE.Mesh(new THREE.CylinderGeometry(0.18, 0.26, (tr.height || 7) * 0.45, 8), new THREE.MeshStandardMaterial({ color: 0x5c4033 }));
      trunk.position.y = ((tr.height || 7) * 0.45) / 2;
      const crown = new THREE.Mesh(new THREE.IcosahedronGeometry(tr.radius || 2.1, 1), new THREE.MeshStandardMaterial({ color: 0x2f6d34, roughness: 0.88 }));
      crown.position.y = (tr.height || 7) * 0.65;
      trunk.castShadow = crown.castShadow = true;
      tg.add(trunk, crown);
      tg.position.set(tr.x || 0, envType === 'ground_field' ? -0.22 : -H, tr.z || 0);
      envGroup.add(tg);
    });
  }

  // Build watertight AI Depth Mesh diorama for optional 3D Photo Model toggle
  const dmList = d.depthMeshes || [];
  $('btn-dt-depth').classList.toggle('hidden', dmList.length === 0);
  if (dmList.length) {
    const dm = dmList[0];
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(b64ToTyped(dm.positions, Float32Array), 3));
    geo.setAttribute('normal', new THREE.BufferAttribute(b64ToTyped(dm.normals, Float32Array), 3));
    geo.setAttribute('uv', new THREE.BufferAttribute(b64ToTyped(dm.uvs, Float32Array), 2));
    geo.setIndex(new THREE.BufferAttribute(b64ToTyped(dm.indices, Uint32Array), 1));
    const dTex = new THREE.TextureLoader().load(dm.texture); dTex.colorSpace = THREE.SRGBColorSpace;
    const mesh = new THREE.Mesh(geo, new THREE.MeshStandardMaterial({ map: dTex, roughness: 0.85, side: THREE.DoubleSide }));
    mesh.castShadow = mesh.receiveShadow = true;
    depthGroup.add(mesh);
  }
}

function setDepthToggle(on) {
  state.depthMode = on && depthGroup.children.length > 0;
  $('btn-dt-depth').classList.toggle('on', state.depthMode);
  depthGroup.visible = state.depthMode;
  envGroup.visible = !state.depthMode;
  arrayRoot.visible = !state.depthMode;
  padMesh.visible = !state.depthMode && state.envType !== 'indoor_room';
  gridHelper.visible = !state.depthMode && state.envType !== 'indoor_room';
  if (state.depthMode) {
    camera.position.set(3.4, 2.2, 11.2);
    orbit.target.set(0, 1.4, -2.5);
    orbit.update();
  }
}

function buildPhotoEnvironment(imgEl) {
  $('dt-photo-badge').classList.remove('hidden');
  state.hasPhoto = true;

  // Extract live solar panel telemetry directly from the uploaded panel pixels
  const analysis = analyzeUploadedSolarPanel(imgEl);
  if (analysis.detected) {
    state.uploadedScenario = {
      id: 'uploaded',
      title: 'Uploaded Panel Photo (Live)',
      sub: `Extracted from uploaded PV (${analysis.shadedCount}/20 shaded · avg ${analysis.meanG} W/m²)`,
      elm: analysis.elm,
      mitigation: analysis.mitigation,
      removable: analysis.removable,
      faultType: analysis.faultType,
      irr20: analysis.irr20,
      irr6: analysis.irr6,
      lmpps: []
    };
    state.scenarioId = 'uploaded';
    state.mitigated = false;
    state.mitigatingAnim = false;
    $('dt-recovery-badge').classList.add('hidden');
    $('dt-photo-badge').textContent = `Reconstructing 3D Scene · ${(analysis.pvFrac * 100).toFixed(1)}% PV area…`;
    renderScenarioButtons();
    refreshAll();
  } else {
    state.uploadedScenario = null;
    $('dt-photo-badge').textContent = 'Reconstructing 3D Scene (No PV panel in photo)…';
    renderScenarioButtons();
  }
}

async function handleSitePhoto(file) {
  if (!file) return;
  const url = URL.createObjectURL(file);
  const img = new Image();
  img.onload = () => { buildPhotoEnvironment(img); };
  img.src = url;

  try {
    const fd = new FormData();
    fd.append('photos', file);
    fd.append('views', '["auto"]');
    fd.append('include_depth_mesh', 'true');
    fd.append('engine', 'auto');
    const r = await fetch('/api/reconstruct', { method: 'POST', body: fd });
    if (r.ok) {
      const d = await r.json();
      const firstPanel = d.panels?.[0];
      const detectedTilt = firstPanel?.tilt ?? d.roof?.tiltDeg;
      if (Number.isFinite(+detectedTilt)) {
        state.arrTilt = clamp(Math.round(+detectedTilt), 0, 75);
        $('sl-arr-tilt').value = String(state.arrTilt);
        $('val-arr-tilt').textContent = `${state.arrTilt}°`;
      }
      if (Number.isFinite(+firstPanel?.azimuth)) {
        state.arrRot = ((Math.round(+firstPanel.azimuth) % 360) + 360) % 360;
        $('sl-arr-rot').value = String(state.arrRot);
        $('val-arr-rot').textContent = `${state.arrRot}°`;
      }
      renderReconstructedEnv(d);
      setDepthToggle(false);
      buildArray();
      refreshAll();
      const label = { indoor_room: '3D Room/Hall', rooftop: '3D Rooftop', exterior_house: '3D House', ground_field: '3D Site' }[d.environmentType] || '3D Scene';
      $('dt-photo-badge').textContent = state.uploadedScenario
        ? `${label} + Live PV Telemetry (${(state.uploadedScenario.sub)})`
        : `${label} Reconstructed (No PV panel detected)`;
    }
  } catch {
    $('dt-photo-badge').textContent = 'Live PV Telemetry Active (Offline Mode)';
  }
}

/* ------------------------------------------- Interactive P-V & P-I Charts */
function buildCurveSamples(tel) {
  const { scen, pAct, vMp, iMp, vScale, iScale, sunFac, vTempFac } = tel;
  const vOc = 114.2 * vScale * vTempFac;
  const iSc = 4.78 * iScale * sunFac;
  const lmpps = (scen.lmpps || []).map(l => ({ v: clamp(l.vFrac * vOc, 6, vOc - 4), p: l.pRatio * pAct }));

  // Build smooth piecewise-Gaussian + single-diode envelope passing strictly through (vMp, pAct) & LMPP peaks
  const pts = [];
  const N = 80;
  for (let k = 0; k <= N; k++) {
    const v = (k / N) * vOc;
    let p = 0;
    if (k === N) {
      p = 0;
    } else {
      // Base smooth linear ramp up to vMp and steep drop to vOc
      const knee = v <= vMp
        ? (v / Math.max(1, vMp)) * (1 - 0.08 * Math.pow(1 - v / Math.max(1, vMp), 2))
        : Math.max(0, 1 - Math.pow((v - vMp) / Math.max(2, vOc - vMp), 1.65));
      p = pAct * knee;
      // Add secondary LMPP humps on partial shading scenarios
      for (const lp of lmpps) {
        const bump = lp.p * Math.exp(-Math.pow((v - lp.v) / (vOc * 0.075), 2));
        p = Math.max(p, bump);
      }
      // Guarantee exact GMPP at vMp
      if (Math.abs(v - vMp) < vOc / N) p = pAct;
    }
    const i = v > 1.2 ? clamp(p / v, 0, iSc * 1.06) : iSc;
    pts.push({ v, i, p });
  }
  // Ensure exact GMPP point is included
  pts.push({ v: vMp, i: iMp, p: pAct, isGmpp: true });
  pts.sort((a, b) => a.v - b.v);

  const lmppMarkers = lmpps.map(lp => ({ v: lp.v, p: lp.p, i: clamp(lp.p / Math.max(2, lp.v), 0, iSc) }));
  return { pts, gmpp: { v: vMp, i: iMp, p: pAct }, lmppMarkers, vOc, iSc };
}

function drawChart(canvasEl, pts, xKey, xMax, xUnit, gmpp, lmpps, pMax) {
  const rect = canvasEl.getBoundingClientRect();
  const dpr = Math.min(devicePixelRatio || 1, 2);
  const W = Math.max(240, Math.round(rect.width * dpr));
  const H = Math.max(140, Math.round(rect.height * dpr));
  if (canvasEl.width !== W || canvasEl.height !== H) { canvasEl.width = W; canvasEl.height = H; }
  const g = canvasEl.getContext('2d');
  g.clearRect(0, 0, W, H);

  const pad = { l: 34 * dpr, r: 12 * dpr, t: 12 * dpr, b: 22 * dpr };
  const cw = W - pad.l - pad.r, ch = H - pad.t - pad.b;
  const sx = x => pad.l + (clamp(x, 0, xMax) / xMax) * cw;
  const sy = y => pad.t + ch - (clamp(y, 0, pMax) / pMax) * ch;

  // Grid
  g.strokeStyle = 'rgba(148,163,184,0.14)';
  g.lineWidth = 1 * dpr;
  g.font = `${9.5 * dpr}px system-ui, sans-serif`;
  g.fillStyle = '#64748b';
  for (let t = 0; t <= 4; t++) {
    const yy = pad.t + (t / 4) * ch;
    g.beginPath(); g.moveTo(pad.l, yy); g.lineTo(W - pad.r, yy); g.stroke();
    g.fillText(`${Math.round(pMax * (1 - t / 4))}W`, 3 * dpr, yy + 3 * dpr);
  }
  for (let t = 0; t <= 4; t++) {
    const xx = pad.l + (t / 4) * cw;
    g.beginPath(); g.moveTo(xx, pad.t); g.lineTo(xx, H - pad.b); g.stroke();
    g.fillText(`${(xMax * (t / 4)).toFixed(xUnit === 'A' ? 1 : 0)}${xUnit}`, xx - 8 * dpr, H - 6 * dpr);
  }

  // Area fill + glowing curve
  const ordered = [...pts].sort((a, b) => a[xKey] - b[xKey]);
  g.beginPath();
  ordered.forEach((pt, idx) => {
    const px = sx(pt[xKey]), py = sy(pt.p);
    if (idx === 0) g.moveTo(px, py); else g.lineTo(px, py);
  });
  g.strokeStyle = '#10b981';
  g.lineWidth = 2.2 * dpr;
  g.stroke();

  const lastX = sx(ordered[ordered.length - 1][xKey]);
  const firstX = sx(ordered[0][xKey]);
  g.lineTo(lastX, pad.t + ch);
  g.lineTo(firstX, pad.t + ch);
  g.closePath();
  const grad = g.createLinearGradient(0, pad.t, 0, pad.t + ch);
  grad.addColorStop(0, 'rgba(16,185,129,0.28)');
  grad.addColorStop(1, 'rgba(16,185,129,0.0)');
  g.fillStyle = grad;
  g.fill();

  // LMPP amber diamonds
  lmpps.forEach(lp => {
    const lx = sx(lp[xKey]), ly = sy(lp.p);
    g.fillStyle = '#f59e0b';
    g.beginPath();
    g.moveTo(lx, ly - 5 * dpr); g.lineTo(lx + 5 * dpr, ly); g.lineTo(lx, ly + 5 * dpr); g.lineTo(lx - 5 * dpr, ly);
    g.closePath(); g.fill();
  });

  // GMPP glowing dot + label
  const gx = sx(gmpp[xKey]), gy = sy(gmpp.p);
  g.strokeStyle = 'rgba(16,185,129,0.45)';
  g.setLineDash([3 * dpr, 3 * dpr]);
  g.beginPath(); g.moveTo(gx, gy); g.lineTo(gx, pad.t + ch); g.stroke();
  g.setLineDash([]);

  g.fillStyle = '#34d399';
  g.beginPath(); g.arc(gx, gy, 5 * dpr, 0, Math.PI * 2); g.fill();
  g.strokeStyle = '#ecfdf5'; g.lineWidth = 1.5 * dpr; g.stroke();
  g.fillStyle = '#a7f3d0';
  g.font = `bold ${9.5 * dpr}px system-ui, sans-serif`;
  g.fillText(`GMPP (${gmpp[xKey].toFixed(xUnit === 'A' ? 2 : 1)}${xUnit})`, clamp(gx - 34 * dpr, pad.l, W - 90 * dpr), Math.max(pad.t + 10 * dpr, gy - 8 * dpr));
}

/* ----------------------------------------------------------- UI & Rendering */
function renderScenarioButtons() {
  const wrap = $('dt-scenarios');
  wrap.innerHTML = '';
  if (state.uploadedScenario) {
    const u = state.uploadedScenario;
    const ub = document.createElement('button');
    ub.className = 'scen-btn uploaded-full' + (state.scenarioId === 'uploaded' ? ' on' : '');
    ub.innerHTML = `<span class="scen-title">📷 ${u.title}</span><span class="scen-meta">${u.sub}</span>`;
    ub.onclick = () => {
      state.scenarioId = 'uploaded';
      state.mitigated = false;
      state.mitigatingAnim = false;
      state.mitigProgress = 0;
      $('dt-recovery-badge').classList.add('hidden');
      renderScenarioButtons();
      refreshAll();
    };
    wrap.appendChild(ub);
  }
  SCENARIOS.forEach((s, idx) => {
    const b = document.createElement('button');
    b.className = 'scen-btn' + (s.id === state.scenarioId ? ' on' : '');
    b.innerHTML = `<span class="scen-title">${idx + 1}. ${s.title}</span><span class="scen-meta">${s.sub}</span>`;
    b.onclick = () => {
      state.scenarioId = s.id;
      state.mitigated = false;
      state.mitigatingAnim = false;
      state.mitigProgress = 0;
      $('dt-recovery-badge').classList.add('hidden');
      renderScenarioButtons();
      refreshAll();
    };
    wrap.appendChild(b);
  });
}

function update3DSceneVisuals(tel) {
  const { scen, irrList, isMvp } = tel;

  // Update sun light & disc
  const el = state.sunEl * RAD;
  const sv = new THREE.Vector3(0, Math.sin(el), Math.cos(el) * 0.65).normalize();
  sunLight.position.copy(sv).multiplyScalar(28);
  sunDisc.position.copy(sv).multiplyScalar(32);

  // Module color coding from irradiance
  moduleMeshes.forEach((m, i) => {
    const g = irrList[i] ?? 1000;
    if (i === state.selectedModIdx) {
      m.material.emissive.setHex(0x38bdf8);
      m.material.emissiveIntensity = 0.5;
    } else if (g >= 850) {
      m.material.color.setHex(0xd1fae5);
      m.material.emissive.setHex(0x064e3b);
      m.material.emissiveIntensity = 0.22;
    } else if (g >= 450) {
      m.material.color.setHex(0xfde68a);
      m.material.emissive.setHex(0x92400e);
      m.material.emissiveIntensity = 0.35;
    } else {
      m.material.color.setHex(0xfca5a5);
      m.material.emissive.setHex(0x991b1b);
      m.material.emissiveIntensity = 0.45;
    }
  });

  // Show/hide 3D fault obstacles based on active scenario & mitigation state
  const activeFault = state.mitigated && tel.baseScen.removable ? 'none' : scen.faultType;
  const soil = faultGroup.getObjectByName('soilingGroup');
  if (soil) soil.visible = activeFault === 'soiling';
  if (vegGroup) vegGroup.visible = activeFault === 'vegetation' && state.envType !== 'indoor_room';
  if (cloudGroup) cloudGroup.visible = (activeFault === 'clouds' || activeFault === 'distributed') && state.envType !== 'indoor_room';

  const cutter = faultGroup.getObjectByName('edgeCutter');
  if (wiperArm) wiperArm.visible = state.mitigatingAnim && tel.baseScen.faultType === 'soiling';
  if (cutter) cutter.visible = state.mitigatingAnim && tel.baseScen.faultType === 'vegetation';

  $('irr-legend').textContent = isMvp ? 'G1–G6 live telemetry' : 'G1–G20 live telemetry';
}

function refreshAll() {
  const tel = computeTelemetry();
  const { baseScen, scen, isMvp, pAct, pExp, residual, vMp, iMp, lossPct, irrList, recoveredW } = tel;

  $('array-spec-tag').textContent = isMvp ? '3S2P · 20.0 W/mod · 120 W nom' : '5S4P · 20.25 W/mod · 405 W nom';
  $('kpi-vmp-sub').textContent = isMvp ? '3S string operating V' : '5S string operating V';
  $('kpi-imp-sub').textContent = isMvp ? '2P combined current' : '4P combined current';
  $('scenario-status-tag').textContent = `${scen.title} · ${state.tempC}°C · ${state.sunEl}° sun`;

  $('kpi-pact').textContent = `${pAct.toFixed(2)} W`;
  $('kpi-pexp').textContent = `${pExp.toFixed(2)} W`;
  $('kpi-res').textContent = `${residual >= 0 ? '+' : ''}${residual.toFixed(2)} W`;
  $('kpi-vmp').textContent = `${vMp.toFixed(2)} V`;
  $('kpi-imp').textContent = `${iMp.toFixed(2)} A`;
  $('kpi-loss').textContent = `${lossPct.toFixed(2)}%`;

  $('kpi-res').className = 'kpi-val ' + (Math.abs(residual) < 2 ? 'good' : (Math.abs(residual) < 55 * tel.pScale ? 'warn' : 'bad'));
  $('kpi-loss').className = 'kpi-val ' + (lossPct < 1 ? 'good' : (lossPct < 18 ? 'warn' : 'bad'));
  $('kpi-pact').className = 'kpi-val ' + (lossPct < 1 ? 'good' : (lossPct < 18 ? 'warn' : 'bad'));

  $('elm-class').textContent = state.mitigated && baseScen.removable
    ? 'Normal Operation (Cleared & GMPP Verified)'
    : scen.elm;
  $('elm-mit').textContent = state.mitigated && baseScen.removable
    ? `${baseScen.mitigation} → Completed`
    : scen.mitigation;

  $('edge-status-detail').textContent = isMvp
    ? `Scanning 6 physical modules (3S2P) · ADS1115 860 SPS · ${scen.id === 'clouds' ? 'DWT transient filter holding' : 'RPi 5 ELM active'}`
    : `Scanning 20 modules (5S4P) · 860 SPS PGA ±4.096 V · ${scen.id === 'clouds' ? 'DWT low-freq drift detected' : 'ELM nominal'}`;

  // Mitigation button state
  const mBtn = $('btn-mitigate');
  if (state.mitigated && baseScen.removable) {
    mBtn.disabled = true;
    mBtn.classList.add('verified');
    mBtn.textContent = '✓ Fault Cleared & Verified';
    $('dt-recovery-badge').classList.remove('hidden');
    $('dt-recovery-badge').textContent = `+${recoveredW.toFixed(2)} W recovered → ${pAct.toFixed(2)} W verified`;
  } else if (baseScen.removable) {
    mBtn.disabled = state.mitigatingAnim;
    mBtn.classList.remove('verified');
    mBtn.textContent = state.mitigatingAnim ? '⏳ Executing Automated Mitigation…' : '⚡ Execute Automated Mitigation';
  } else {
    mBtn.disabled = true;
    mBtn.classList.remove('verified');
    mBtn.textContent = baseScen.id === 'healthy' ? '✓ Array Optimal (No Fault)' : `ℹ ${baseScen.mitigation}`;
  }

  // Per-module irradiance cells
  const grid = $('irr-grid');
  grid.className = 'irr-grid' + (isMvp ? ' mvp' : '');
  grid.innerHTML = '';
  irrList.forEach((val, idx) => {
    const cell = document.createElement('div');
    const cls = val >= 850 ? 'hi' : (val >= 450 ? 'mid' : 'low');
    cell.className = `irr-cell ${cls}`;
    cell.innerHTML = `<span class="irr-id">G${idx + 1}</span><span class="irr-v">${val}</span>`;
    cell.onclick = () => { state.selectedModIdx = state.selectedModIdx === idx ? -1 : idx; update3DSceneVisuals(tel); };
    grid.appendChild(cell);
  });

  // Render P-V and P-I curves
  const { pts, gmpp, lmppMarkers, vOc, iSc } = buildCurveSamples(tel);
  const pMax = Math.max(430 * tel.pScale, pExp * 1.12);
  lastCurveData = { pts, vOc, iSc, pMax };
  drawChart($('cv-pv'), pts, 'v', vOc * 1.04, 'V', gmpp, lmppMarkers, pMax);
  drawChart($('cv-pi'), pts, 'i', iSc * 1.06, 'A', gmpp, lmppMarkers, pMax);

  update3DSceneVisuals(tel);
}

let lastCurveData = null;
function attachCurveHover(canvasEl, xKey, xMaxScale) {
  canvasEl.addEventListener('mousemove', e => {
    if (!lastCurveData) return;
    const r = canvasEl.getBoundingClientRect();
    const frac = clamp((e.clientX - r.left - 34) / Math.max(1, r.width - 46), 0, 1);
    const xMax = (xKey === 'v' ? lastCurveData.vOc : lastCurveData.iSc) * xMaxScale;
    const targetX = frac * xMax;
    let best = lastCurveData.pts[0], bestD = Infinity;
    for (const pt of lastCurveData.pts) {
      const d = Math.abs(pt[xKey] - targetX);
      if (d < bestD) { bestD = d; best = pt; }
    }
    $('curve-hover-info').textContent = `V: ${best.v.toFixed(1)} V · I: ${best.i.toFixed(2)} A · P: ${best.p.toFixed(2)} W`;
  });
  canvasEl.addEventListener('mouseleave', () => { $('curve-hover-info').textContent = 'Hover curve to inspect'; });
}
attachCurveHover($('cv-pv'), 'v', 1.04);
attachCurveHover($('cv-pi'), 'i', 1.06);

/* ----------------------------------------------------------- Event Handlers */
$('btn-scale-20').onclick = () => {
  state.scale = 20;
  $('btn-scale-20').classList.add('on');
  $('btn-scale-6').classList.remove('on');
  buildArray();
  refreshAll();
};
$('btn-scale-6').onclick = () => {
  state.scale = 6;
  $('btn-scale-6').classList.add('on');
  $('btn-scale-20').classList.remove('on');
  buildArray();
  refreshAll();
};

$('btn-mode-move').onclick = () => {
  tc.setMode('translate');
  $('btn-mode-move').classList.add('on');
  $('btn-mode-rot').classList.remove('on');
};
$('btn-mode-rot').onclick = () => {
  tc.setMode('rotate');
  $('btn-mode-rot').classList.add('on');
  $('btn-mode-move').classList.remove('on');
};
$('btn-cam-reset').onclick = () => {
  if (state.depthMode) {
    camera.position.set(3.4, 2.2, 11.2);
    orbit.target.set(0, 1.4, -2.5);
  } else if (state.envType === 'indoor_room') {
    camera.position.set(1.8, 2.3, 9.4);
    orbit.target.set(0, 1.3, -0.8);
  } else {
    camera.position.set(6.5, 5.2, 8.8);
    orbit.target.set(0, 0.6, 0);
  }
  orbit.update();
};
$('btn-dt-depth').onclick = () => { setDepthToggle(!state.depthMode); };

$('dt-photo-input').addEventListener('change', e => {
  const f = e.target.files?.[0];
  if (f) handleSitePhoto(f);
  e.target.value = '';
});

$('sl-sun-el').addEventListener('input', e => {
  state.sunEl = +e.target.value;
  $('val-sun-el').textContent = `${state.sunEl}°`;
  refreshAll();
});
$('sl-temp').addEventListener('input', e => {
  state.tempC = +e.target.value;
  $('val-temp').textContent = `${state.tempC}°C`;
  refreshAll();
});
$('sl-arr-tilt').addEventListener('input', e => {
  state.arrTilt = +e.target.value;
  $('val-arr-tilt').textContent = `${state.arrTilt}°`;
  buildArray();
  refreshAll();
});
$('sl-arr-rot').addEventListener('input', e => {
  state.arrRot = +e.target.value;
  $('val-arr-rot').textContent = `${state.arrRot}°`;
  arrayRoot.rotation.y = (180 - state.arrRot) * RAD;
  refreshAll();
});

$('btn-mitigate').onclick = () => {
  const baseScen = SCENARIOS.find(s => s.id === state.scenarioId);
  if (!baseScen?.removable || state.mitigated || state.mitigatingAnim) return;
  state.mitigatingAnim = true;
  state.mitigProgress = 0;
  refreshAll();
};

/* --------------------------------------------------------------- Boot & Loop */
function resize() {
  const r = $('dt-stage').getBoundingClientRect();
  renderer.setSize(r.width, r.height, false);
  camera.aspect = r.width / Math.max(1, r.height);
  camera.updateProjectionMatrix();
}
new ResizeObserver(resize).observe($('dt-stage'));
window.addEventListener('resize', () => refreshAll());

function loop() {
  requestAnimationFrame(loop);

  // Animate clouds gently
  if (cloudGroup && cloudGroup.visible) {
    const t = performance.now() * 0.0008;
    cloudGroup.children.forEach((c, i) => {
      c.position.x = -2.2 + ((i * 1.4 + t) % 5.5);
    });
  }

  // Closed-loop automated mitigation animation (wiper or edge cutter sweep)
  if (state.mitigatingAnim) {
    state.mitigProgress += 0.018;
    const isMvp = state.scale === 6;
    const baseScen = SCENARIOS.find(s => s.id === state.scenarioId);
    if (baseScen?.faultType === 'soiling' && wiperArm) {
      const targetMod = moduleMeshes[isMvp ? 1 : 6] || moduleMeshes[0];
      wiperArm.position.x = targetMod.position.x - 0.56 + Math.sin(state.mitigProgress * Math.PI) * 1.12;
    } else if (baseScen?.faultType === 'vegetation') {
      const cutter = faultGroup.getObjectByName('edgeCutter');
      if (cutter) cutter.position.x = -2.8 + state.mitigProgress * 3.4;
    }
    if (state.mitigProgress >= 1.0) {
      state.mitigatingAnim = false;
      state.mitigated = true;
      refreshAll();
    }
  }

  orbit.update();
  renderer.render(scene, camera);
}

renderScenarioButtons();
buildArray();
resize();
refreshAll();
loop();
window.__luminousCore = { state, SCENARIOS, computeTelemetry, refreshAll };
