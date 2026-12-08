/* Luminous Core — Physics-Informed Solar PV Telemetry & Mitigation Module */
const $ = id => document.getElementById(id);
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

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
  scale: 20, // 20 = 5S4P 405W Simulink, 6 = 3S2P 120W Hardware MVP
  scenarioId: 'healthy',
  uploadedScenario: null,
  mitigated: false,
  mitigatingAnim: false,
  sunEl: 68,
  tempC: 25,
  selectedModIdx: -1
};

let onVisualHook = () => {};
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

function solveSeriesParallelArray(irrList, nSeries, nParallel, pScale, vScale, iScale, sunFac, vTempFac, iTempFac) {
  const vOcArray = 114.2 * vScale * vTempFac;
  const vOcMod = vOcArray / nSeries;
  const iScRef = (4.78 * iScale * sunFac * iTempFac) / nParallel;
  const pRefStc = 403.97 * pScale * sunFac * vTempFac * iTempFac;

  const steps = 140;
  let bestP = 0, bestV = vOcArray * (93.14 / 114.2), bestI = 0;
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

export function analyzeUploadedPhotoPV(imgEl) {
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
    if ((b > r + 10 && b >= g + 2 && r < 135 && b < 210) || (r < 66 && g < 80 && b < 112 && b >= r + 4)) {
      isPv[i] = 1; pvCount++;
    }
  }

  const pvFrac = pvCount / (W * H);
  if (pvFrac < 0.025) return { detected: false, pvFrac };

  const rowHits = new Int32Array(H), colHits = new Int32Array(W);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) if (isPv[y * W + x]) { rowHits[y]++; colHits[x]++; }
  const minRow = Math.max(2, Math.round(W * 0.035)), minCol = Math.max(2, Math.round(H * 0.035));
  let x0 = W, x1 = 0, y0 = H, y1 = 0;
  for (let y = 0; y < H; y++) if (rowHits[y] >= minRow) { y0 = Math.min(y0, y); y1 = Math.max(y1, y); }
  for (let x = 0; x < W; x++) if (colHits[x] >= minCol) { x0 = Math.min(x0, x); x1 = Math.max(x1, x); }
  if (x1 <= x0 + 6 || y1 <= y0 + 6) return { detected: false, pvFrac };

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

  return { detected: true, pvFrac, irr20, irr6, elm, mitigation, removable, faultType, meanG: Math.round(meanG), shadedCount: lowCells };
}

export function setUploadedPhotoPVFromUrl(url) {
  if (!url) return;
  const img = new Image();
  img.onload = () => {
    const a = analyzeUploadedPhotoPV(img);
    if (a.detected) {
      state.uploadedScenario = {
        id: 'uploaded',
        title: 'Uploaded Panel Photo (Live)',
        sub: `From uploaded PV (${a.shadedCount}/20 shaded · avg ${a.meanG} W/m²)`,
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
      $('lc-recovery-badge').classList.add('hidden');
      $('lc-drawer').classList.remove('hidden');
      $('btn-lc-toggle').classList.add('on');
      renderScenarioButtons();
      refreshLuminous();
    } else {
      state.uploadedScenario = null;
      renderScenarioButtons();
      refreshLuminous();
    }
  };
  img.src = url;
}

export function computeLuminousTelemetry() {
  const isUploaded = state.scenarioId === 'uploaded' && state.uploadedScenario;
  const baseScen = isUploaded
    ? state.uploadedScenario
    : (LC_SCENARIOS.find(s => s.id === state.scenarioId) || LC_SCENARIOS[0]);
  const scen = state.mitigated && baseScen.removable ? LC_SCENARIOS[0] : baseScen;

  const isMvp = state.scale === 6;
  const pScale = isMvp ? 120 / 405 : 1.0;
  const vScale = isMvp ? 3 / 5 : 1.0;
  const iScale = pScale / vScale;

  // At default sunEl = 68 deg -> sin(68)/sin(68) = 1.0
  const sunFac = clamp(Math.sin((state.sunEl * Math.PI) / 180) / Math.sin((68 * Math.PI) / 180), 0.28, 1.08);
  const dT = state.tempC - 25;
  const vTempFac = 1 - 0.0032 * dT;
  const iTempFac = 1 + 0.0005 * dT;

  const lwRatio = lambertW0(Math.max(0.01, 2.2e5 * sunFac)) / lambertW0(2.2e5);
  const pExp = 403.97 * pScale * sunFac * lwRatio * vTempFac * iTempFac;

  const irrRaw = isMvp ? scen.irr6 : scen.irr20;
  const irrList = irrRaw.map(g => Math.round(g * sunFac));

  let vMp, iMp, pAct, lmpps;
  if (isUploaded && !(state.mitigated && baseScen.removable)) {
    const solved = solveSeriesParallelArray(irrList, isMvp ? 3 : 5, isMvp ? 2 : 4, pScale, vScale, iScale, sunFac, vTempFac, iTempFac);
    pAct = solved.pAct; vMp = solved.vMp; iMp = solved.iMp; lmpps = solved.lmpps;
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

  return { baseScen, scen: { ...scen, lmpps }, isMvp, pScale, vScale, iScale, sunFac, vTempFac, pAct, pExp, residual, vMp, iMp, lossPct, irrList, recoveredW };
}

function buildCurveSamples(tel) {
  const { scen, pAct, vMp, iMp, vScale, iScale, sunFac, vTempFac } = tel;
  const vOc = 114.2 * vScale * vTempFac;
  const iSc = 4.78 * iScale * sunFac;
  const lmpps = (scen.lmpps || []).map(l => ({ v: clamp(l.vFrac * vOc, 6, vOc - 4), p: l.pRatio * pAct }));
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
    pts.push({ v, i: v > 1.2 ? clamp(p / v, 0, iSc * 1.06) : iSc, p });
  }
  pts.push({ v: vMp, i: iMp, p: pAct });
  pts.sort((a, b) => a.v - b.v);
  const lmppMarkers = lmpps.map(lp => ({ v: lp.v, p: lp.p, i: clamp(lp.p / Math.max(2, lp.v), 0, iSc) }));
  return { pts, gmpp: { v: vMp, i: iMp, p: pAct }, lmppMarkers, vOc, iSc };
}

function drawChart(canvasEl, pts, xKey, xMax, xUnit, gmpp, lmpps, pMax) {
  const rect = canvasEl.getBoundingClientRect();
  const dpr = Math.min(devicePixelRatio || 1, 2);
  const W = Math.max(220, Math.round(rect.width * dpr));
  const H = Math.max(130, Math.round(rect.height * dpr));
  if (canvasEl.width !== W || canvasEl.height !== H) { canvasEl.width = W; canvasEl.height = H; }
  const g = canvasEl.getContext('2d');
  g.clearRect(0, 0, W, H);

  const pad = { l: 34 * dpr, r: 10 * dpr, t: 12 * dpr, b: 20 * dpr };
  const cw = W - pad.l - pad.r, ch = H - pad.t - pad.b;
  const sx = x => pad.l + (clamp(x, 0, xMax) / xMax) * cw;
  const sy = y => pad.t + ch - (clamp(y, 0, pMax) / pMax) * ch;

  g.strokeStyle = 'rgba(148,163,184,0.14)';
  g.lineWidth = 1 * dpr;
  g.font = `${9 * dpr}px system-ui, sans-serif`;
  g.fillStyle = '#64748b';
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
  g.strokeStyle = '#10b981'; g.lineWidth = 2 * dpr; g.stroke();
  g.lineTo(sx(ordered.at(-1)[xKey]), pad.t + ch); g.lineTo(sx(ordered[0][xKey]), pad.t + ch); g.closePath();
  const grad = g.createLinearGradient(0, pad.t, 0, pad.t + ch);
  grad.addColorStop(0, 'rgba(16,185,129,0.26)'); grad.addColorStop(1, 'rgba(16,185,129,0)');
  g.fillStyle = grad; g.fill();

  lmpps.forEach(lp => {
    const lx = sx(lp[xKey]), ly = sy(lp.p);
    g.fillStyle = '#f59e0b';
    g.beginPath(); g.moveTo(lx, ly - 4.5 * dpr); g.lineTo(lx + 4.5 * dpr, ly); g.lineTo(lx, ly + 4.5 * dpr); g.lineTo(lx - 4.5 * dpr, ly); g.closePath(); g.fill();
  });

  const gx = sx(gmpp[xKey]), gy = sy(gmpp.p);
  g.strokeStyle = 'rgba(16,185,129,0.45)'; g.setLineDash([3 * dpr, 3 * dpr]);
  g.beginPath(); g.moveTo(gx, gy); g.lineTo(gx, pad.t + ch); g.stroke(); g.setLineDash([]);
  g.fillStyle = '#34d399'; g.beginPath(); g.arc(gx, gy, 4.5 * dpr, 0, Math.PI * 2); g.fill();
  g.strokeStyle = '#ecfdf5'; g.lineWidth = 1.4 * dpr; g.stroke();
  g.fillStyle = '#a7f3d0'; g.font = `bold ${9 * dpr}px system-ui, sans-serif`;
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
  const { baseScen, scen, isMvp, pAct, pExp, residual, vMp, iMp, lossPct, irrList, recoveredW } = tel;

  $('lc-array-spec').textContent = isMvp ? '3S2P · 20.0 W/mod · 120 W nom' : '5S4P · 20.25 W/mod · 405 W nom';
  $('lc-vmp-sub').textContent = isMvp ? '3S string operating V' : '5S string operating V';
  $('lc-imp-sub').textContent = isMvp ? '2P combined current' : '4P combined current';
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
    : `Scanning 20 modules (5S4P) · 860 SPS PGA ±4.096 V · ${scen.id === 'clouds' ? 'DWT low-freq drift' : 'ELM nominal'}`;
  $('lc-irr-legend').textContent = isMvp ? 'G1–G6 live telemetry' : 'G1–G20 live telemetry';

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
    cell.onclick = () => { state.selectedModIdx = state.selectedModIdx === idx ? -1 : idx; onVisualHook({ ...tel, irrList, activeFault: state.mitigated && baseScen.removable ? 'none' : scen.faultType }); };
    grid.appendChild(cell);
  });

  const { pts, gmpp, lmppMarkers, vOc, iSc } = buildCurveSamples(tel);
  const pMax = Math.max(430 * tel.pScale, pExp * 1.12);
  lastCurveData = { pts, vOc, iSc };
  drawChart($('lc-cv-pv'), pts, 'v', vOc * 1.04, 'V', gmpp, lmppMarkers, pMax);
  drawChart($('lc-cv-pi'), pts, 'i', iSc * 1.06, 'A', gmpp, lmppMarkers, pMax);

  onVisualHook({ ...tel, irrList, activeFault: state.mitigated && baseScen.removable ? 'none' : scen.faultType, mitigated: state.mitigated });
}

export function initLuminousPanel(hooks = {}) {
  onVisualHook = hooks.onVisual || (() => {});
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
  $('lc-scale-20').onclick = () => {
    state.scale = 20; $('lc-scale-20').classList.add('on'); $('lc-scale-6').classList.remove('on'); refreshLuminous();
  };
  $('lc-scale-6').onclick = () => {
    state.scale = 6; $('lc-scale-6').classList.add('on'); $('lc-scale-20').classList.remove('on'); refreshLuminous();
  };
  $('lc-sun-el').addEventListener('input', e => {
    state.sunEl = +e.target.value;
    $('lc-val-sun').textContent = `${state.sunEl}°`;
    refreshLuminous();
  });
  $('lc-temp').addEventListener('input', e => {
    state.tempC = +e.target.value;
    $('lc-val-temp').textContent = `${state.tempC}°C`;
    refreshLuminous();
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
      const frac = clamp((e.clientX - r.left - 34) / Math.max(1, r.width - 44), 0, 1);
      const target = frac * ((key === 'v' ? lastCurveData.vOc : lastCurveData.iSc) * maxScale);
      let best = lastCurveData.pts[0], bestD = Infinity;
      for (const pt of lastCurveData.pts) { const d = Math.abs(pt[key] - target); if (d < bestD) { bestD = d; best = pt; } }
      $('lc-curve-hover').textContent = `V: ${best.v.toFixed(1)} V · I: ${best.i.toFixed(2)} A · P: ${best.p.toFixed(2)} W`;
    });
    el.addEventListener('mouseleave', () => { $('lc-curve-hover').textContent = 'Hover curve to inspect'; });
  };
  attachHover($('lc-cv-pv'), 'v', 1.04);
  attachHover($('lc-cv-pi'), 'i', 1.06);

  if (location.pathname.startsWith('/digital-twin')) {
    $('lc-drawer').classList.remove('hidden');
    $('btn-lc-toggle').classList.add('on');
  }
  refreshLuminous();
}
