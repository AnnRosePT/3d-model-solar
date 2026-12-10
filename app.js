import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { TransformControls } from 'three/addons/controls/TransformControls.js';
import { getLastLuminousTelemetry, initLuminousPanel, setLuminousScenario, setSunElevationFrom3D, setUploadedPhotoPVFromUrl, syncLuminousScene, triggerLuminousMitigation } from './luminous_panel.js?v=3';
let lastReconMeta = null;
let lcDrivingSun = false;

/* =====================================================================
   SolarTwin — Interactive Rooftop Solar Digital Twin
   Conventions: metres. Origin = roof eave centre, eave plane at y = 0.
   +x = East, -z = North (so +z = South), +y = up.
   Azimuth: degrees clockwise from North (180 = due South). Tilt: 0 = flat.
   ===================================================================== */

const $ = id => document.getElementById(id);
const RAD = Math.PI / 180;
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const nz = (v, d) => (Number.isFinite(+v) && v !== null && v !== '' ? +v : d);
const wrap360 = a => ((a % 360) + 360) % 360;

/* ---------------------------------------------------------------- sun & moon */
function sunPosition(ms, latDeg, lonDeg) {
  const dayMs = 86400000, J1970 = 2440588, J2000 = 2451545, e = RAD * 23.4397;
  const d = ms / dayMs - 0.5 + J1970 - J2000;
  const M = RAD * (357.5291 + 0.98560028 * d);
  const C = RAD * (1.9148 * Math.sin(M) + 0.02 * Math.sin(2 * M) + 0.0003 * Math.sin(3 * M));
  const L = M + C + RAD * 102.9372 + Math.PI;
  const dec = Math.asin(Math.sin(e) * Math.sin(L));
  const ra = Math.atan2(Math.sin(L) * Math.cos(e), Math.cos(L));
  const H = RAD * (280.16 + 360.9856235 * d) - RAD * -lonDeg - ra;
  const phi = RAD * latDeg;
  const azSouth = Math.atan2(Math.sin(H), Math.cos(H) * Math.sin(phi) - Math.tan(dec) * Math.cos(phi));
  const alt = Math.asin(Math.sin(phi) * Math.sin(dec) + Math.cos(phi) * Math.cos(dec) * Math.cos(H));
  return { alt, az: (azSouth + Math.PI + 2 * Math.PI) % (2 * Math.PI) };
}
function moonPosition(ms, latDeg, lonDeg) {
  const dayMs = 86400000, J1970 = 2440588, J2000 = 2451545;
  const d = ms / dayMs - 0.5 + J1970 - J2000;
  const phase = ((d / 29.530588) % 1 + 1) % 1;
  const L = RAD * (218.316 + 13.176396 * d);
  const dec = RAD * (23.0 * Math.sin(L) + 5.14 * Math.sin(L + 1.2));
  const H = RAD * (280.16 + 360.9856235 * d) + lonDeg * RAD - (L - Math.PI * 0.15 * Math.cos(phase * Math.PI * 2));
  const phi = RAD * latDeg;
  const azSouth = Math.atan2(Math.sin(H), Math.cos(H) * Math.sin(phi) - Math.tan(dec) * Math.cos(phi));
  const alt = Math.asin(Math.sin(phi) * Math.sin(dec) + Math.cos(phi) * Math.cos(dec) * Math.cos(H));
  return { alt, az: (azSouth + Math.PI + 2 * Math.PI) % (2 * Math.PI), phase };
}
function sunVector(alt, az) {
  return new THREE.Vector3(Math.sin(az) * Math.cos(alt), Math.sin(alt), -Math.cos(az) * Math.cos(alt));
}
function clearSky(alt, clearness) {
  if (alt <= 0.01) return { dni: 0, dhi: 0 };
  const am = 1 / (Math.sin(alt) + 0.50572 * Math.pow(alt / RAD + 6.07995, -1.6364));
  const dni = 1353 * Math.pow(0.7, Math.pow(am, 0.678)) * clearness;
  return { dni, dhi: 0.1 * dni };
}

/* -------------------------------------------------------------- state & presets */
function makePreset(kind = 'terrace') {
  if (kind === 'indoor') {
    return {
      name: 'Sunlit Indoor Hall',
      environmentType: 'indoor_room',
      location: { lat: 8.5241, lon: 76.9366, tz: 5.5 },
      roof: { type: 'flat', width: 10.5, depth: 8.5, buildingHeight: 4.0, pitch: 0, ridgeAxis: 'x', parapetHeight: 0, wallColor: '#e6dcc5', roofColor: '#c3ab8a', floorPattern: 'tile', groundColor: '#b8a080' },
      openings: [
        { wall: 'west', kind: 'window', u: -0.05, y: 2.0, width: 3.4, height: 2.3, mullions: true },
        { wall: 'north', kind: 'door', u: 0.0, y: 1.15, width: 1.4, height: 2.3, mullions: false }
      ],
      props: [
        { id: 'pr1', type: 'power_station', x: 2.6, y: 0, z: 2.2, width: 0.55, depth: 0.4, height: 0.45, rotationY: -20, color: '#f97316' },
        { id: 'pr2', type: 'battery', x: 3.25, y: 0, z: 2.05, width: 0.35, depth: 0.25, height: 0.32, rotationY: 0, color: '#1e293b' },
        { id: 'pr3', type: 'table', x: 1.8, y: 0, z: -2.8, width: 1.8, depth: 0.75, height: 0.76, rotationY: 0, color: '#d8d5ce' },
        { id: 'pr4', type: 'water_cooler', x: 2.95, y: 0, z: -2.9, width: 0.4, depth: 0.4, height: 1.35, rotationY: 0, color: '#e2e8f0' },
        { id: 'pr5', type: 'board', x: 2.2, y: 1.8, z: -4.15, width: 1.4, depth: 0.06, height: 0.95, rotationY: 0, color: '#b48a5a' },
        { id: 'pr6', type: 'potted_plant', x: -2.6, y: 0, z: -2.4, width: 0.85, depth: 0.85, height: 1.75, rotationY: 0, color: '#3b6e41' },
        { id: 'pr7', type: 'chair', x: -0.5, y: 0, z: -0.6, width: 0.52, depth: 0.52, height: 0.85, rotationY: 15, color: '#785a46' }
      ],
      cables: [
        { points: [[-2.0, 0.1, 1.4], [0.4, 0.03, 1.9], [2.5, 0.16, 2.2]], color: '#b91c1c' },
        { points: [[-2.05, 0.08, 1.48], [0.35, 0.02, 2.0], [2.55, 0.14, 2.22]], color: '#18181b' }
      ],
      obstacles: [], wings: [], trees: [], neighbors: [], hardware: [],
      panels: [{ id: 'p1', x: -2.4, z: 1.4, width: 1.8, length: 1.2, tilt: 70, azimuth: 90, wattage: 400 }]
    };
  }
  if (kind === 'sloped') {
    const panels = [];
    for (let i = 0; i < 4; i++) {
      panels.push({ id: 'p' + (i + 1), x: -1.8 + i * 1.2, z: 1.9, width: 1.13, length: 1.95, tilt: 22, azimuth: 180, wattage: 450 });
    }
    return {
      name: 'Sloped Tile Home',
      environmentType: 'exterior_house',
      location: { lat: 8.5241, lon: 76.9366, tz: 5.5 },
      roof: { type: 'gable', width: 10.5, depth: 8, buildingHeight: 5.5, pitch: 22, ridgeAxis: 'x', parapetHeight: 0, parapetThickness: 0.2, wallColor: '#ece4d6', roofColor: '#9c523b', groundColor: '#698456' },
      obstacles: [],
      wings: [],
      openings: [],
      trees: [{ id: 'tree1', kind: 'palm', x: -7.5, z: 3.5, height: 10, radius: 2.2 }, { id: 'tree2', kind: 'broadleaf', x: 7.5, z: -5.5, height: 7.5, radius: 2.4 }],
      neighbors: [{ id: 'nb1', x: -13, z: -8, width: 8, depth: 7, height: 5.2, roofType: 'gable', wallColor: '#e2dcd0', roofColor: '#8d5746' }],
      hardware: [],
      panels
    };
  }
  if (kind === 'shed') {
    const panels = [];
    let n = 1;
    for (const z of [-2.4, 0.1, 2.6]) for (let i = 0; i < 6; i++)
      panels.push({ id: 'p' + n++, x: -3.5 + i * 1.4, z, width: 1.13, length: 2.1, tilt: 10, azimuth: 180, wattage: 540 });
    return {
      name: 'Commercial Shed',
      environmentType: 'exterior_house',
      location: { lat: 8.5241, lon: 76.9366, tz: 5.5 },
      roof: { type: 'shed', width: 16, depth: 11, buildingHeight: 7, pitch: 10, ridgeAxis: 'x', parapetHeight: 0, parapetThickness: 0.2, wallColor: '#cfd6df', roofColor: '#6b7785', groundColor: '#6c7c66' },
      obstacles: [],
      wings: [],
      openings: [],
      trees: [{ id: 'tree1', kind: 'broadleaf', x: -11, z: -4, height: 8, radius: 2.6 }],
      neighbors: [],
      hardware: [],
      panels
    };
  }
  // Default: Flat Terrace residence
  const panels = [];
  let n = 1;
  for (const z of [-0.6, 1.9]) for (let i = 0; i < 4; i++)
    panels.push({ id: 'p' + n++, x: -1.8 + i * 1.2, z, width: 1.13, length: 1.95, tilt: 16, azimuth: 180, wattage: 450 });
  return {
    name: 'Flat Terrace Home',
    environmentType: 'rooftop',
    location: { lat: 8.5241, lon: 76.9366, tz: 5.5 },
    roof: {
      type: 'flat', width: 10.5, depth: 8.5, buildingHeight: 6.2, pitch: 0, ridgeAxis: 'x',
      parapetHeight: 0.9, parapetThickness: 0.22,
      wallColor: '#e8e1d3', roofColor: '#cfc8ba', groundColor: '#6b8558'
    },
    obstacles: [
      { id: 'tank1', type: 'water_tank', x: -3.8, z: -2.4, radius: 0.65, height: 1.6, color: '#e1e7ee' }
    ],
    wings: [
      { id: 'stair1', x: 3.7, z: -2.2, width: 2.6, depth: 3.2, height: 2.5, yBase: 0, roofType: 'flat', pitch: 0, wallColor: '#e8e1d3', roofColor: '#c4bdb0' }
    ],
    openings: [],
    trees: [
      { id: 'tree1', kind: 'palm', x: -7.2, z: 3.8, height: 10.5, radius: 2.2 },
      { id: 'tree2', kind: 'broadleaf', x: 7.5, z: -6.5, height: 8.5, radius: 2.6 }
    ],
    neighbors: [
      { id: 'nb1', x: -13.5, z: -8.5, width: 8.5, depth: 7.5, height: 5.8, roofType: 'flat', wallColor: '#ded8cc', roofColor: '#a69f93' }
    ],
    hardware: [{ id: 'inv1', type: 'inverter', wall: 'east', offset: 0.15 }],
    panels
  };
}

let S = makePreset('terrace');
let envAssets = { textures: {}, depthMeshes: [] };
const sel = new Set(); // selected panel IDs
let selObject = null;  // { kind: 'tree'|'obstacle', id }
let panelHealthMap = new Map(); // id -> 0..1 lit fraction
const undoStack = [];
function snapshot() { undoStack.push(JSON.stringify(S)); if (undoStack.length > 40) undoStack.shift(); }

function normalizeScene(raw, prev) {
  const r = raw.roof || {};
  const rtype = ['flat', 'gable', 'hip', 'shed'].includes(r.type) ? r.type : (prev?.roof?.type || 'flat');
  const envType = ['indoor_room', 'rooftop', 'exterior_house', 'ground_field'].includes(raw.environmentType)
    ? raw.environmentType
    : (prev?.environmentType || 'rooftop');
  const out = {
    name: String(raw.name || prev?.name || 'My house'),
    environmentType: envType,
    location: prev?.location ? { ...prev.location } : { lat: 8.5241, lon: 76.9366, tz: 5.5 },
    roof: {
      type: rtype,
      width: clamp(nz(r.width, 10), 2, 80),
      depth: clamp(nz(r.depth, 8), 2, 80),
      buildingHeight: clamp(nz(r.buildingHeight, 6), 2, 60),
      pitch: rtype === 'flat' ? 0 : clamp(nz(r.pitch, 20), 2, 55),
      ridgeAxis: r.ridgeAxis === 'z' ? 'z' : 'x',
      parapetHeight: rtype === 'flat' ? clamp(nz(r.parapetHeight, 0.9), 0, 3) : 0,
      parapetThickness: clamp(nz(r.parapetThickness, 0.2), 0.05, 0.8),
      wallColor: String(r.wallColor || prev?.roof?.wallColor || '#e8e1d3'),
      roofColor: String(r.roofColor || prev?.roof?.roofColor || '#cfc8ba'),
      groundColor: String(r.groundColor || prev?.roof?.groundColor || '#6b8558')
    },
    obstacles: [], wings: [], openings: [], props: [], cables: [], trees: [], neighbors: [], hardware: [], panels: []
  };
  if (raw.location && Number.isFinite(+raw.location.lat) && Number.isFinite(+raw.location.lon))
    out.location = { lat: +raw.location.lat, lon: +raw.location.lon, tz: nz(raw.location.tz, out.location.tz) };
  const hw = out.roof.width / 2, hd = out.roof.depth / 2;
  (raw.obstacles || []).forEach((o, i) => {
    const ob = { id: String(o.id || 'ob' + (i + 1)), type: String(o.type || 'other'), x: clamp(nz(o.x, 0), -hw, hw), z: clamp(nz(o.z, 0), -hd, hd), height: clamp(nz(o.height, 1.5), 0.1, 15), color: o.color ? String(o.color) : '' };
    if (Number.isFinite(+o.radius) && +o.radius > 0) ob.radius = clamp(+o.radius, 0.1, 5);
    else { ob.width = clamp(nz(o.width, 1), 0.1, 20); ob.depth = clamp(nz(o.depth, 1), 0.1, 20); }
    out.obstacles.push(ob);
  });
  (raw.wings || []).forEach((w, i) => {
    out.wings.push({
      id: String(w.id || 'wing' + (i + 1)),
      x: clamp(nz(w.x, 0), -40, 40), z: clamp(nz(w.z, 0), -40, 40),
      width: clamp(nz(w.width, 3), 0.8, 30), depth: clamp(nz(w.depth, 3), 0.8, 30),
      height: clamp(nz(w.height, 2.6), 0.8, 20), yBase: clamp(nz(w.yBase, 0), -30, 20),
      roofType: w.roofType === 'gable' ? 'gable' : 'flat', pitch: clamp(nz(w.pitch, 18), 0, 50),
      wallColor: String(w.wallColor || out.roof.wallColor), roofColor: String(w.roofColor || out.roof.roofColor)
    });
  });
  (raw.openings || []).forEach(op => {
    const wall = { front: 'south', back: 'north' }[op.wall] || op.wall;
    out.openings.push({
      wall: ['south', 'north', 'east', 'west'].includes(wall) ? wall : 'south',
      kind: op.kind === 'door' ? 'door' : 'window',
      u: nz(op.u, 0), floor: Math.max(0, Math.round(nz(op.floor, 0))),
      y: op.y !== undefined ? clamp(nz(op.y, 1.5), 0.2, 10) : undefined,
      mullions: op.mullions !== false,
      width: clamp(nz(op.width, 1.1), 0.4, 12), height: clamp(nz(op.height, op.kind === 'door' ? 2.1 : 1.3), 0.5, 6)
    });
  });
  (raw.props || []).forEach((pr, i) => {
    out.props.push({
      id: String(pr.id || 'pr' + (i + 1)),
      type: String(pr.type || 'other'),
      x: clamp(nz(pr.x, 0), -40, 40),
      y: clamp(nz(pr.y, 0), -10, 20),
      z: clamp(nz(pr.z, 0), -40, 40),
      width: clamp(nz(pr.width, 0.6), 0.08, 10),
      depth: clamp(nz(pr.depth, 0.6), 0.08, 10),
      height: clamp(nz(pr.height, 0.6), 0.08, 10),
      rotationY: nz(pr.rotationY, 0),
      color: String(pr.color || '#94a3b8')
    });
  });
  (raw.cables || []).forEach(cb => {
    if (Array.isArray(cb.points) && cb.points.length >= 2) {
      out.cables.push({
        points: cb.points.map(pt => [nz(pt[0], 0), clamp(nz(pt[1], 0.03), 0, 10), nz(pt[2], 0)]),
        color: String(cb.color || '#18181b')
      });
    }
  });
  (raw.trees || []).forEach((t, i) => {
    out.trees.push({
      id: String(t.id || 'tree' + (i + 1)), kind: t.kind === 'palm' ? 'palm' : 'broadleaf',
      x: clamp(nz(t.x, hw + 2), -60, 60), z: clamp(nz(t.z, 0), -60, 60),
      height: clamp(nz(t.height, 5), 1.5, 25), radius: clamp(nz(t.radius, 1.8), 0.6, 8)
    });
  });
  (raw.neighbors || []).forEach((b, i) => {
    out.neighbors.push({
      id: String(b.id || 'nb' + (i + 1)), x: clamp(nz(b.x, 0), -80, 80), z: clamp(nz(b.z, -hd - 8), -80, 80),
      width: clamp(nz(b.width, 7), 2, 25), depth: clamp(nz(b.depth, 6), 2, 25), height: clamp(nz(b.height, 6), 2, 20),
      roofType: b.roofType === 'gable' ? 'gable' : 'flat',
      wallColor: String(b.wallColor || '#dcd6ca'), roofColor: String(b.roofColor || '#a69d90')
    });
  });
  (raw.hardware || []).forEach((h, i) => {
    out.hardware.push({
      id: String(h.id || 'hw' + (i + 1)), type: String(h.type || 'inverter'),
      wall: ['east', 'west', 'north', 'south'].includes(h.wall) ? h.wall : 'east',
      offset: clamp(nz(h.offset, 0), -30, 30)
    });
  });
  const seen = new Set();
  (raw.panels || []).forEach((p, i) => {
    let id = String(p.id || 'p' + (i + 1)); while (seen.has(id)) id += '_';
    seen.add(id);
    out.panels.push({
      id, x: clamp(nz(p.x, 0), -hw, hw), y: nz(p.y, 0), z: clamp(nz(p.z, 0), -hd, hd),
      width: clamp(nz(p.width, 1.13), 0.4, 3), length: clamp(nz(p.length, 1.95), 0.4, 3.5),
      tilt: clamp(nz(p.tilt, 16), 0, 85), azimuth: wrap360(nz(p.azimuth, 180)),
      wattage: clamp(nz(p.wattage, 450), 100, 800)
    });
  });
  return out;
}

/* ----------------------------------------------------- roof surface math */
function roofSurfaceAt(x, z, roof = S.roof) {
  if (S.environmentType === 'indoor_room' || S.environmentType === 'ground_field') return { y: 0, tilt: 0, azimuth: 180 };
  const hw = roof.width / 2, hd = roof.depth / 2;
  const t = roof.type || 'flat', pitch = roof.pitch || 0, tanP = Math.tan(pitch * RAD);
  if (t === 'flat' || pitch <= 0.1) return { y: 0, tilt: 0, azimuth: 180 };
  if (t === 'shed') {
    const y = clamp(hd - z, 0, roof.depth) * tanP;
    return { y, tilt: pitch, azimuth: 180 };
  }
  if (t === 'gable') {
    if (roof.ridgeAxis === 'z') {
      const y = Math.max(0, hw - Math.abs(x)) * tanP;
      return { y, tilt: pitch, azimuth: x >= 0 ? 90 : 270 };
    }
    const y = Math.max(0, hd - Math.abs(z)) * tanP;
    return { y, tilt: pitch, azimuth: z >= 0 ? 180 : 0 };
  }
  const dS = hd - z, dN = hd + z, dE = hw - x, dW = hw + x;
  const minD = Math.max(0, Math.min(dS, dN, dE, dW));
  const ridgeH = Math.min(hw, hd) * tanP;
  const y = Math.min(ridgeH, minD * tanP);
  let az = 180;
  if (minD === dN) az = 0; else if (minD === dE) az = 90; else if (minD === dW) az = 270;
  return { y, tilt: pitch, azimuth: az };
}

/* ------------------------------------------------------------- three */
const canvas = $('c');
const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, preserveDrawingBuffer: true, alpha: true });
renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.05;
const scene3 = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(45, 1, 0.1, 450);
camera.position.set(12, 9, 15);
const orbit = new OrbitControls(camera, canvas);
orbit.target.set(0, 0.5, 0);
orbit.minDistance = 3.2;
orbit.maxDistance = 58;
orbit.maxPolarAngle = Math.PI * 0.495; // Prevent underground clipping while allowing eye-level indoor view
orbit.enableDamping = true;

// Atmospheric day / sunset / night sky dome
const skyUniforms = {
  uTop: { value: new THREE.Color(0x2d68b8) },
  uHorizon: { value: new THREE.Color(0xaed3f2) },
  uSunDir: { value: new THREE.Vector3(0, 1, 0) },
  uSunGlow: { value: new THREE.Color(0xfff0c2) },
  uSunVis: { value: 1.0 }
};
const skyDome = new THREE.Mesh(
  new THREE.SphereGeometry(200, 32, 20),
  new THREE.ShaderMaterial({
    side: THREE.BackSide, depthWrite: false, uniforms: skyUniforms,
    vertexShader: `varying vec3 vDir; void main(){ vDir = normalize(position); gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }`,
    fragmentShader: `uniform vec3 uTop, uHorizon, uSunDir, uSunGlow; uniform float uSunVis; varying vec3 vDir;
      void main(){
        float h = clamp(vDir.y, 0.0, 1.0);
        vec3 col = mix(uHorizon, uTop, pow(h, 0.55));
        float sd = max(dot(normalize(vDir), normalize(uSunDir)), 0.0);
        col += uSunGlow * (pow(sd, 12.0) * 0.35 + pow(sd, 160.0) * 0.9) * uSunVis;
        gl_FragColor = vec4(col, 1.0);
      }`
  })
);
scene3.add(skyDome);

const starGeo = new THREE.BufferGeometry();
const starPos = [];
for (let i = 0; i < 900; i++) {
  const th = Math.random() * Math.PI * 2, ph = Math.acos(0.1 + 0.9 * Math.random()), rr = 185;
  starPos.push(rr * Math.sin(ph) * Math.cos(th), rr * Math.cos(ph), rr * Math.sin(ph) * Math.sin(th));
}
starGeo.setAttribute('position', new THREE.Float32BufferAttribute(starPos, 3));
const starMat = new THREE.PointsMaterial({ color: 0xeaf2ff, size: 0.75, transparent: true, opacity: 0, depthWrite: false });
const starField = new THREE.Points(starGeo, starMat);
scene3.add(starField);

const hemi = new THREE.HemisphereLight(0xbfd8ff, 0x59614f, 0.75);
scene3.add(hemi);
const sunLight = new THREE.DirectionalLight(0xfff1d0, 2.6);
sunLight.castShadow = true;
sunLight.shadow.mapSize.set(2048, 2048);
Object.assign(sunLight.shadow.camera, { left: -28, right: 28, top: 28, bottom: -28, near: 1, far: 150 });
sunLight.shadow.bias = -0.0004;
sunLight.shadow.normalBias = 0.03;
scene3.add(sunLight, sunLight.target);

const moonLight = new THREE.DirectionalLight(0x9ec0ff, 0.55);
moonLight.castShadow = true;
moonLight.shadow.mapSize.set(1024, 1024);
Object.assign(moonLight.shadow.camera, { left: -24, right: 24, top: 24, bottom: -24, near: 1, far: 140 });
moonLight.shadow.bias = -0.0005;
scene3.add(moonLight, moonLight.target);

const sunMarker = new THREE.Mesh(new THREE.SphereGeometry(0.65, 20, 12), new THREE.MeshBasicMaterial({ color: 0xffd34d }));
scene3.add(sunMarker);
const sunPathLine = new THREE.Line(new THREE.BufferGeometry(), new THREE.LineBasicMaterial({ color: 0xf5a623 }));
scene3.add(sunPathLine);

const moonMarker = new THREE.Mesh(new THREE.SphereGeometry(0.52, 20, 14), new THREE.MeshStandardMaterial({ color: 0xeaf0ff, emissive: 0xb7cffc, emissiveIntensity: 0.75, roughness: 0.85 }));
scene3.add(moonMarker);
const moonPathLine = new THREE.Line(new THREE.BufferGeometry(), new THREE.LineDashedMaterial({ color: 0x7ba4e8, dashSize: 0.7, gapSize: 0.5, transparent: true, opacity: 0.65 }));
scene3.add(moonPathLine);

const sightlineRoot = new THREE.Group();
const archGroup = new THREE.Group();
const surrGroup = new THREE.Group();
const depthGroup = new THREE.Group();
const panelGroup = new THREE.Group();
const guideGroup = new THREE.Group();
const particleGroup = new THREE.Group();
sightlineRoot.add(archGroup, surrGroup, panelGroup, guideGroup, particleGroup);
scene3.add(sightlineRoot, depthGroup);

const groundMat = new THREE.MeshStandardMaterial({ color: 0x6f8a5c, roughness: 1 });
const ground = new THREE.Mesh(new THREE.CircleGeometry(75, 64), groundMat);
ground.rotation.x = -Math.PI / 2; ground.receiveShadow = true;
scene3.add(ground);

const arShadowPlane = new THREE.Mesh(new THREE.PlaneGeometry(90, 90), new THREE.ShadowMaterial({ opacity: 0.42 }));
arShadowPlane.rotation.x = -Math.PI / 2; arShadowPlane.receiveShadow = true; arShadowPlane.visible = false;
scene3.add(arShadowPlane);

function textSprite(txt) {
  const c = document.createElement('canvas'); c.width = c.height = 64;
  const g = c.getContext('2d'); g.fillStyle = '#fff'; g.font = 'bold 44px sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText(txt, 32, 34);
  const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: new THREE.CanvasTexture(c), transparent: true, depthTest: false }));
  s.scale.set(1.2, 1.2, 1); s.renderOrder = 10; return s;
}
const compass = new THREE.Group();
[['N', 0, -1], ['S', 0, 1], ['E', 1, 0], ['W', -1, 0]].forEach(([t, x, z]) => { const s = textSprite(t); s.userData = { x, z }; compass.add(s); });
scene3.add(compass);

function makePanelTexture() {
  const c = document.createElement('canvas'); c.width = 256; c.height = 512;
  const g = c.getContext('2d');
  g.fillStyle = '#12316b'; g.fillRect(0, 0, 256, 512);
  const gr = g.createLinearGradient(0, 0, 256, 512);
  gr.addColorStop(0, 'rgba(55,110,195,0.22)'); gr.addColorStop(1, 'rgba(10,28,68,0.25)');
  g.fillStyle = gr; g.fillRect(0, 0, 256, 512);
  g.strokeStyle = 'rgba(205,222,248,0.58)'; g.lineWidth = 1.5;
  for (let i = 1; i < 6; i++) { g.beginPath(); g.moveTo(i * 256 / 6, 0); g.lineTo(i * 256 / 6, 512); g.stroke(); }
  for (let j = 1; j < 12; j++) { g.beginPath(); g.moveTo(0, j * 512 / 12); g.lineTo(256, j * 512 / 12); g.stroke(); }
  g.strokeStyle = '#dce3ec'; g.lineWidth = 12; g.strokeRect(0, 0, 256, 512);
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 4; return t;
}
const panelTex = makePanelTexture();
const texCache = new Map();
function dataUrlTexture(url) {
  if (!url) return null;
  if (texCache.has(url)) return texCache.get(url);
  const t = new THREE.TextureLoader().load(url);
  t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 4;
  texCache.set(url, t);
  return t;
}

let panelMap = new Map();
let obstacleMeshes = [], parapetMeshes = [], roofMeshes = [], treeMeshes = [], neighborMeshes = [], propMeshes = [], ceilingFans = [];
let treeGroupMap = new Map(), obstacleGroupMap = new Map(), propGroupMap = new Map();
let nightLampMats = [], nightPointLights = [];
const sharedWinMat = new THREE.MeshStandardMaterial({ color: 0x3b5875, emissive: 0xffb85c, emissiveIntensity: 0, roughness: 0.25, metalness: 0.4 });
let layerMode = 'arch';
let arStream = null;
let particlesEnabled = true;
let labelsEnabled = true;
let pinAnchors = [];
const _projVec = new THREE.Vector3();
let dustSys = null, energySys = null, bgCrimsonSys = null, bgWhiteSys = null, shimmerSys = null;

function makeParticleTexture(star = false) {
  const c = document.createElement('canvas'); c.width = c.height = 64;
  const g = c.getContext('2d');
  if (star) {
    g.translate(32, 32);
    g.fillStyle = '#ffffff';
    g.beginPath();
    for (let i = 0; i < 8; i++) {
      const r = i % 2 === 0 ? 28 : 7;
      const a = (i / 8) * Math.PI * 2;
      if (i === 0) g.moveTo(Math.cos(a) * r, Math.sin(a) * r);
      else g.lineTo(Math.cos(a) * r, Math.sin(a) * r);
    }
    g.closePath(); g.fill();
  }
  const gr = g.createRadialGradient(star ? 0 : 32, star ? 0 : 32, 2, star ? 0 : 32, star ? 0 : 32, 30);
  gr.addColorStop(0, 'rgba(255,255,255,1)');
  gr.addColorStop(0.35, 'rgba(255,245,220,0.65)');
  gr.addColorStop(1, 'rgba(255,245,220,0)');
  g.fillStyle = gr;
  g.fillRect(star ? -32 : 0, star ? -32 : 0, 64, 64);
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; return t;
}
const particleTex = makeParticleTexture(false);
const sparkTex = makeParticleTexture(true);

function rebuildParticles() {
  while (particleGroup.children.length) disposeObj(particleGroup.children.pop());
  dustSys = null; energySys = null; bgCrimsonSys = null; bgWhiteSys = null; shimmerSys = null;
  const W = S.roof.width || 10, D = S.roof.depth || 8, H = S.roof.buildingHeight || 4;
  const isIndoor = S.environmentType === 'indoor_room';

  const makeField = (count, xSpan, yMin, yMax, zSpan, colorHex, size, opacity, tex, speedScale = 1) => {
    const pos = new Float32Array(count * 3), vel = [];
    for (let i = 0; i < count; i++) {
      pos[i * 3] = (Math.random() - 0.5) * xSpan;
      pos[i * 3 + 1] = yMin + Math.random() * (yMax - yMin);
      pos[i * 3 + 2] = (Math.random() - 0.5) * zSpan;
      vel.push([(Math.random() - 0.5) * 0.012 * speedScale, (Math.random() - 0.35) * 0.009 * speedScale, (Math.random() - 0.5) * 0.012 * speedScale]);
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    const mat = new THREE.PointsMaterial({
      map: tex, color: colorHex, size, transparent: true, opacity,
      blending: THREE.AdditiveBlending, depthWrite: false
    });
    const pts = new THREE.Points(geo, mat);
    pts.userData = { vel, hw: xSpan * 0.5, hd: zSpan * 0.5, yMin, yMax };
    particleGroup.add(pts);
    return pts;
  };

  // 1. Background wide Crimson Red bokeh particles & Crisp White sparkle motes
  bgCrimsonSys = makeField(140, 68, -2, 22, 68, 0xef4444, 0.58, 0.55, particleTex, 0.85);
  bgWhiteSys = makeField(150, 72, -1, 24, 72, 0xffffff, 0.36, 0.65, sparkTex, 1.0);

  // 2. Floating golden sunbeam dust motes inside room / above roof
  dustSys = makeField(260, isIndoor ? W * 0.92 : W * 1.8, 0.15, isIndoor ? H - 0.3 : 7.5, isIndoor ? D * 0.92 : D * 1.8, 0xffe4a0, isIndoor ? 0.14 : 0.24, 0.72, particleTex, 0.75);

  // 3. Upward drifting fine crystal shimmer particles
  shimmerSys = makeField(140, isIndoor ? W * 1.4 : 34, 0.2, isIndoor ? H + 2.5 : 14, isIndoor ? D * 1.4 : 34, 0xfca5a5, 0.22, 0.55, sparkTex, 1.15);

  // 4. Solar photon & cable energy-flow sparks
  const enN = 180;
  const ePos = new Float32Array(enN * 3), eMeta = [];
  for (let i = 0; i < enN; i++) {
    const mode = ((S.cables || []).length && i % 3 === 0) ? 'cable' : 'photon';
    eMeta.push({ mode, t: Math.random(), idx: i });
    ePos[i * 3] = 0; ePos[i * 3 + 1] = 1; ePos[i * 3 + 2] = 0;
  }
  const enGeo = new THREE.BufferGeometry();
  enGeo.setAttribute('position', new THREE.BufferAttribute(ePos, 3));
  const enMat = new THREE.PointsMaterial({
    map: sparkTex, color: 0x38bdf8, size: isIndoor ? 0.18 : 0.28,
    transparent: true, opacity: 0.88, blending: THREE.AdditiveBlending, depthWrite: false
  });
  energySys = new THREE.Points(enGeo, enMat);
  energySys.userData = { meta: eMeta };
  particleGroup.add(energySys);
  particleGroup.visible = particlesEnabled;
}

function updateParticles() {
  if (!particlesEnabled || !particleGroup.visible) return;
  const now = performance.now() * 0.001;
  const up = curSun.alt > 0.03;
  const sunStrength = up ? clamp(Math.sin(curSun.alt) * 2.5, 0.2, 1.0) : 0.08;
  const sv = sunVector(Math.max(0.15, curSun.alt), curSun.az);

  const stepField = (sys, driftX = 0, driftY = 0, pulseBase = 0.55) => {
    if (!sys) return;
    const { vel, hw, hd, yMin, yMax } = sys.userData;
    const pos = sys.geometry.attributes.position;
    sys.material.opacity = pulseBase + Math.sin(now * 1.4) * 0.12;
    for (let i = 0; i < pos.count; i++) {
      let x = pos.getX(i) + vel[i][0] + driftX;
      let y = pos.getY(i) + vel[i][1] + driftY + Math.sin(now + i * 0.7) * 0.0018;
      let z = pos.getZ(i) + vel[i][2];
      if (x > hw) x = -hw; else if (x < -hw) x = hw;
      if (z > hd) z = -hd; else if (z < -hd) z = hd;
      if (y > yMax) y = yMin; else if (y < yMin) y = yMax;
      pos.setXYZ(i, x, y, z);
    }
    pos.needsUpdate = true;
  };

  stepField(bgCrimsonSys, 0.003, 0.001, 0.48);
  stepField(bgWhiteSys, -0.002, 0.002, 0.58);
  stepField(shimmerSys, 0.0, 0.006, 0.45);
  stepField(dustSys, S.environmentType === 'indoor_room' ? 0.0025 : sv.x * -0.003, 0, 0.35 + sunStrength * 0.45);

  if (energySys) {
    const pos = energySys.geometry.attributes.position;
    const panels = S.panels || [];
    const cables = S.cables || [];
    energySys.material.opacity = up && panels.length ? (0.45 + sunStrength * 0.5) : 0.0;
    if (up && panels.length) {
      const { meta } = energySys.userData;
      for (let i = 0; i < pos.count; i++) {
        const m = meta[i];
        m.t = (m.t + (m.mode === 'cable' ? 0.012 : 0.015) * (0.4 + sunStrength)) % 1.0;
        if (m.mode === 'cable' && cables.length) {
          const cb = cables[m.idx % cables.length];
          const pts = cb.points;
          const segF = m.t * (pts.length - 1);
          const si = Math.min(pts.length - 2, Math.floor(segF));
          const f = segF - si;
          pos.setXYZ(
            i,
            pts[si][0] + (pts[si + 1][0] - pts[si][0]) * f,
            pts[si][1] + (pts[si + 1][1] - pts[si][1]) * f + 0.04,
            pts[si][2] + (pts[si + 1][2] - pts[si][2]) * f
          );
        } else {
          const p = panels[m.idx % panels.length];
          const e = panelMap.get(p.id);
          const baseY = e ? e.mesh.position.y + (e.group.position.y || 0) : 0.6;
          const dist = (1.0 - m.t) * 2.8;
          pos.setXYZ(
            i,
            p.x + sv.x * dist + Math.sin(m.idx * 2.3) * 0.28,
            Math.max(0.1, baseY + Math.max(0.15, sv.y) * dist),
            p.z + sv.z * dist + Math.cos(m.idx * 1.7) * 0.28
          );
        }
      }
      pos.needsUpdate = true;
    }
  }
}

async function setLayerMode(m) {
  layerMode = m;
  document.querySelectorAll('[data-layer]').forEach(b => b.classList.toggle('on', b.dataset.layer === m));
  const isDepth = m === 'depth' && depthGroup.children.length > 0;
  const isSight = m === 'sightline';

  $('stage').classList.toggle('ar', isSight);
  $('sightline-bar').classList.toggle('hidden', !isSight);

  if (isSight) {
    if (!arStream) {
      const pick = uploadedPhotos.find(p => p.view === 'front' || p.view === 'rooftop') || uploadedPhotos[0];
      if (pick) {
        $('ar-photo').src = pick.url;
        $('ar-photo').style.display = 'block';
        $('ar-video').style.display = 'none';
      } else {
        $('ar-photo').style.display = 'none';
        setStatus('Upload a photo in Step 1 (or click "Use Live Camera") for Street Sightline Preview.', 'ok');
      }
    }
    applySightlineTransform();
  } else {
    $('ar-photo').style.display = 'none';
    $('ar-video').style.display = 'none';
    if (arStream) { arStream.getTracks().forEach(t => t.stop()); arStream = null; $('ar-video').srcObject = null; }
    sightlineRoot.scale.set(1, 1, 1);
    sightlineRoot.rotation.y = 0;
    canvas.style.opacity = '1';
  }

  const isIndoor = S.environmentType === 'indoor_room';
  archGroup.visible = !isDepth;
  panelGroup.visible = !isDepth;
  surrGroup.visible = !isDepth && !isSight && !isIndoor;
  depthGroup.visible = isDepth;
  particleGroup.visible = particlesEnabled && !isSight;
  skyDome.visible = !isSight && !isIndoor;
  ground.visible = !isSight && !isIndoor;
  compass.visible = !isSight && !isDepth && !isIndoor;
  sunPathLine.visible = !isSight && !isDepth && !isIndoor;
  moonPathLine.visible = !isSight && !isDepth && !isIndoor;
  arShadowPlane.visible = isSight;
  renderer.setClearColor(isIndoor ? 0x09090b : 0x000000, isSight ? 0 : 1);
  scene3.background = null;
  scene3.fog = (!isIndoor && !isSight && !isDepth) ? new THREE.FogExp2(0x1b0d11, 0.0055) : null;
  if ($('hud-labels')) $('hud-labels').style.display = (labelsEnabled && !isSight) ? 'block' : 'none';
  if (isDepth) {
    orbit.target.set(0, 1.4, -2.5);
    camera.position.set(3.4, 2.2, 11.2);
    camera.lookAt(orbit.target);
    orbit.update();
  }
  updateSun();
}

function applySightlineTransform() {
  if (layerMode !== 'sightline') return;
  const op = (+$('sl-opacity').value) / 100;
  const sc = (+$('sl-scale').value) / 100;
  const rot = (+$('sl-rot').value) * RAD;
  canvas.style.opacity = String(clamp(op, 0.08, 1));
  sightlineRoot.scale.set(sc, sc, sc);
  sightlineRoot.rotation.y = rot;
}

function disposeObj(o) {
  o.traverse(n => {
    n.geometry?.dispose?.();
    const m = n.material;
    if (m) (Array.isArray(m) ? m : [m]).forEach(x => { if (x.map && x.map !== panelTex && !texCache.has(x.map)) x.map.dispose?.(); x.dispose?.(); });
  });
}

function buildSlopedRoofGeometry(roof) {
  const hw = roof.width / 2 + 0.3, hd = roof.depth / 2 + 0.3;
  const tanP = Math.tan((roof.pitch || 0) * RAD);
  const verts = [], uvs = [], tris = [];
  const addQuad = (a, b, c, d) => {
    const base = verts.length / 3;
    [a, b, c, d].forEach(p => { verts.push(p[0], p[1], p[2]); uvs.push((p[0] + hw) / (2 * hw), 1 - (p[2] + hd) / (2 * hd)); });
    tris.push(base, base + 1, base + 2, base, base + 2, base + 3);
  };
  if (roof.type === 'shed') {
    const topY = (roof.depth + 0.6) * tanP;
    addQuad([-hw, 0, hd], [hw, 0, hd], [hw, topY, -hd], [-hw, topY, -hd]);
  } else if (roof.type === 'gable') {
    if (roof.ridgeAxis === 'z') {
      const rh = hw * tanP;
      addQuad([0, rh, -hd], [hw, 0, -hd], [hw, 0, hd], [0, rh, hd]);
      addQuad([-hw, 0, -hd], [0, rh, -hd], [0, rh, hd], [-hw, 0, hd]);
    } else {
      const rh = hd * tanP;
      addQuad([-hw, 0, hd], [hw, 0, hd], [hw, rh, 0], [-hw, rh, 0]);
      addQuad([-hw, rh, 0], [hw, rh, 0], [hw, 0, -hd], [-hw, 0, -hd]);
    }
  } else {
    const rh = Math.min(hw, hd) * tanP;
    const rx = Math.max(0, hw - Math.min(hw, hd)), rz = Math.max(0, hd - Math.min(hw, hd));
    addQuad([-hw, 0, hd], [hw, 0, hd], [rx, rh, rz], [-rx, rh, rz]);
    addQuad([hw, 0, -hd], [-hw, 0, -hd], [-rx, rh, -rz], [rx, rh, -rz]);
    addQuad([hw, 0, hd], [hw, 0, -hd], [rx, rh, -rz], [rx, rh, rz]);
    addQuad([-hw, 0, -hd], [-hw, 0, hd], [-rx, rh, rz], [-rx, rh, -rz]);
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(verts, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setIndex(tris);
  geo.computeVertexNormals();
  return geo;
}

function buildGableEndWalls(roof, wallMat) {
  const hw = roof.width / 2, hd = roof.depth / 2, tanP = Math.tan((roof.pitch || 0) * RAD);
  const verts = [];
  const pushTri = (a, b, c) => verts.push(...a, ...b, ...c);
  if (roof.type === 'gable') {
    if (roof.ridgeAxis === 'z') {
      const rh = hw * tanP;
      pushTri([-hw, 0, hd], [hw, 0, hd], [0, rh, hd]);
      pushTri([hw, 0, -hd], [-hw, 0, -hd], [0, rh, -hd]);
    } else {
      const rh = hd * tanP;
      pushTri([hw, 0, hd], [hw, 0, -hd], [hw, rh, 0]);
      pushTri([-hw, 0, -hd], [-hw, 0, hd], [-hw, rh, 0]);
    }
  } else if (roof.type === 'shed') {
    const topY = roof.depth * tanP;
    pushTri([hw, 0, hd], [hw, 0, -hd], [hw, topY, -hd]);
    pushTri([-hw, 0, -hd], [-hw, 0, hd], [-hw, topY, -hd]);
    pushTri([-hw, 0, -hd], [hw, 0, -hd], [hw, topY, -hd]);
    pushTri([-hw, 0, -hd], [hw, topY, -hd], [-hw, topY, -hd]);
  }
  if (!verts.length) return null;
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(verts, 3));
  geo.computeVertexNormals();
  const mat = wallMat.clone(); mat.side = THREE.DoubleSide;
  const mesh = new THREE.Mesh(geo, mat);
  mesh.castShadow = mesh.receiveShadow = true;
  return mesh;
}

function b64ToTyped(b64, Ctor) {
  const bin = atob(b64), bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new Ctor(bytes.buffer);
}

function rebuildDepthMeshes() {
  while (depthGroup.children.length) disposeObj(depthGroup.children.pop());
  const hasD = Boolean(envAssets.depthMeshes?.length);
  $('btn-depth-view').classList.toggle('hidden', !hasD);
  if (!hasD) {
    if (layerMode === 'depth') setLayerMode('arch');
    return;
  }
  envAssets.depthMeshes.forEach(dm => {
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(b64ToTyped(dm.positions, Float32Array), 3));
    geo.setAttribute('normal', new THREE.BufferAttribute(b64ToTyped(dm.normals, Float32Array), 3));
    geo.setAttribute('uv', new THREE.BufferAttribute(b64ToTyped(dm.uvs, Float32Array), 2));
    geo.setIndex(new THREE.BufferAttribute(b64ToTyped(dm.indices, Uint32Array), 1));
    geo.computeBoundingBox();
    const bb = geo.boundingBox;
    const mesh = new THREE.Mesh(geo, new THREE.MeshStandardMaterial({ map: dataUrlTexture(dm.texture), roughness: 0.85, side: THREE.DoubleSide }));
    mesh.castShadow = mesh.receiveShadow = true;
    depthGroup.add(mesh);
    if (bb) {
      const sz = new THREE.Vector3(), ctr = new THREE.Vector3();
      bb.getSize(sz); bb.getCenter(ctr);
      const plinth = new THREE.Mesh(
        new THREE.BoxGeometry(Math.max(2, sz.x * 1.02), 0.16, Math.max(2, sz.z * 1.02)),
        new THREE.MeshStandardMaterial({ color: 0x1e293b, roughness: 0.9 })
      );
      plinth.position.set(ctr.x, bb.min.y - 0.09, ctr.z);
      plinth.receiveShadow = true;
      depthGroup.add(plinth);
    }
  });
  setLayerMode(layerMode);
}

const edgeMat = new THREE.LineBasicMaterial({ color: 0x1e2833, transparent: true, opacity: 0.48 });
function addEdges(mesh, threshold = 22) {
  mesh.add(new THREE.LineSegments(new THREE.EdgesGeometry(mesh.geometry, threshold), edgeMat));
  return mesh;
}

function makeConcreteTexture(baseHex = '#d5cdc0', pattern = 'stone') {
  const c = document.createElement('canvas'); c.width = c.height = 256;
  const g = c.getContext('2d');
  g.fillStyle = baseHex; g.fillRect(0, 0, 256, 256);
  for (let i = 0; i < 1400; i++) {
    g.fillStyle = i % 2 ? 'rgba(255,255,255,0.03)' : 'rgba(0,0,0,0.035)';
    g.fillRect((i * 73) % 256, (i * 137) % 256, 4, 3);
  }
  if (pattern === 'tile') {
    g.strokeStyle = 'rgba(0,0,0,0.12)'; g.lineWidth = 2;
    for (let p = 0; p < 256; p += 64) { g.beginPath(); g.moveTo(p, 0); g.lineTo(p, 256); g.moveTo(0, p); g.lineTo(256, p); g.stroke(); }
  } else if (pattern === 'wood') {
    g.strokeStyle = 'rgba(60,35,15,0.14)'; g.lineWidth = 1.5;
    for (let y = 0; y < 256; y += 32) { g.beginPath(); g.moveTo(0, y); g.lineTo(256, y); g.stroke(); }
  }
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace;
  t.wrapS = t.wrapT = THREE.RepeatWrapping; t.repeat.set(5, 5);
  return t;
}

function addFacadeDetails(W, H, D) {
  const winMat = sharedWinMat;
  const frameMat = new THREE.MeshStandardMaterial({ color: 0xf4f1ea, roughness: 0.8 });
  const trimMat = new THREE.MeshStandardMaterial({ color: 0xbfb7a8, roughness: 0.88 });
  const plinthMat = new THREE.MeshStandardMaterial({ color: 0x7c776e, roughness: 0.92 });
  const doorMat = new THREE.MeshStandardMaterial({ color: 0x5d3d29, roughness: 0.7 });
  const floors = Math.max(1, Math.min(3, Math.round(H / 3.2)));

  const plinth = addEdges(new THREE.Mesh(new THREE.BoxGeometry(W + 0.14, 0.48, D + 0.14), plinthMat));
  plinth.position.y = -H + 0.24; plinth.castShadow = plinth.receiveShadow = true; archGroup.add(plinth);
  for (let fl = 1; fl < floors; fl++) {
    const band = addEdges(new THREE.Mesh(new THREE.BoxGeometry(W + 0.16, 0.14, D + 0.16), trimMat));
    band.position.y = -H + fl * (H / floors); archGroup.add(band);
  }

  const makeWindow = (w, h) => {
    const g = new THREE.Group();
    g.add(new THREE.Mesh(new THREE.BoxGeometry(w + 0.14, h + 0.14, 0.06), frameMat));
    g.add(new THREE.Mesh(new THREE.BoxGeometry(w, h, 0.08), winMat));
    g.add(new THREE.Mesh(new THREE.BoxGeometry(0.05, h, 0.095), frameMat));
    const chajja = addEdges(new THREE.Mesh(new THREE.BoxGeometry(w + 0.34, 0.08, 0.34), trimMat));
    chajja.position.set(0, h / 2 + 0.09, 0.14); chajja.castShadow = true;
    const sill = new THREE.Mesh(new THREE.BoxGeometry(w + 0.22, 0.06, 0.16), trimMat);
    sill.position.set(0, -h / 2 - 0.07, 0.05);
    g.add(chajja, sill);
    return g;
  };
  const makeDoor = (w, h) => {
    const g = new THREE.Group();
    g.add(new THREE.Mesh(new THREE.BoxGeometry(w + 0.18, h + 0.1, 0.08), frameMat));
    g.add(new THREE.Mesh(new THREE.BoxGeometry(w, h, 0.1), doorMat));
    const canopy = addEdges(new THREE.Mesh(new THREE.BoxGeometry(w + 0.9, 0.12, 0.85), trimMat));
    canopy.position.set(0, h / 2 + 0.14, 0.4); canopy.castShadow = true;
    const step1 = new THREE.Mesh(new THREE.BoxGeometry(w + 0.7, 0.14, 0.65), trimMat);
    step1.position.set(0, -h / 2 + 0.07, 0.34);
    const sconce = new THREE.Mesh(new THREE.SphereGeometry(0.08, 8, 8), new THREE.MeshStandardMaterial({ color: 0xfff0cc, emissive: 0xffb85c, emissiveIntensity: 0.7 }));
    sconce.position.set(w / 2 + 0.22, h * 0.3, 0.08);
    g.add(canopy, step1, sconce);
    return g;
  };

  if ((S.openings || []).length) {
    S.openings.forEach(op => {
      const span = (op.wall === 'front' || op.wall === 'back') ? W : D;
      const uPos = Math.abs(op.u) <= 0.5 ? op.u * span : clamp(op.u, -span * 0.42, span * 0.42);
      const fl = Math.min(op.floor, floors - 1);
      const wy = op.kind === 'door' ? -H + op.height / 2 : -H + (fl + 0.55) * (H / floors);
      const g = op.kind === 'door' ? makeDoor(op.width, op.height) : makeWindow(op.width, op.height);
      if (op.wall === 'front') g.position.set(uPos, wy, D / 2 + 0.03);
      else if (op.wall === 'back') { g.position.set(-uPos, wy, -D / 2 - 0.03); g.rotation.y = Math.PI; }
      else if (op.wall === 'east') { g.position.set(W / 2 + 0.03, wy, -uPos); g.rotation.y = Math.PI / 2; }
      else { g.position.set(-W / 2 - 0.03, wy, uPos); g.rotation.y = -Math.PI / 2; }
      archGroup.add(g);
    });
    return;
  }

  const cols = Math.max(2, Math.min(5, Math.floor(W / 2.6)));
  for (let fl = 0; fl < floors; fl++) {
    const wy = -H + (fl + 0.55) * (H / floors);
    for (let ci = 0; ci < cols; ci++) {
      const wx = -W * 0.36 + (cols > 1 ? (ci / (cols - 1)) * W * 0.72 : 0);
      if (fl === 0 && ci === Math.floor(cols / 2)) {
        const d = makeDoor(1.05, 2.1); d.position.set(wx, -H + 1.05, D / 2 + 0.02); archGroup.add(d);
        continue;
      }
      const win = makeWindow(1.06, 1.12); win.position.set(wx, wy, D / 2 + 0.02); archGroup.add(win);
    }
  }
}

function buildSurroundings(W, D, H) {
  while (surrGroup.children.length) disposeObj(surrGroup.children.pop());
  nightLampMats = []; nightPointLights = [];
  const y0 = -H, lotW = W + 6.5, lotD = D + 6.5;
  const cwMat = new THREE.MeshStandardMaterial({ color: 0xd8d1c4, roughness: 0.92 });
  const cwCap = new THREE.MeshStandardMaterial({ color: 0x8f887d, roughness: 0.88 });
  const addWall = (w, h, d, x, z) => {
    const m = addEdges(new THREE.Mesh(new THREE.BoxGeometry(w, h, d), cwMat));
    m.position.set(x, y0 + h / 2, z); m.castShadow = m.receiveShadow = true;
    const cap = new THREE.Mesh(new THREE.BoxGeometry(w + 0.06, 0.08, d + 0.06), cwCap);
    cap.position.set(x, y0 + h + 0.04, z);
    surrGroup.add(m, cap);
  };
  addWall(lotW, 1.35, 0.2, 0, -lotD / 2);
  addWall(0.2, 1.35, lotD, -lotW / 2, 0);
  addWall(0.2, 1.35, lotD, lotW / 2, 0);
  const sideSeg = (lotW - 3.4) / 2;
  addWall(sideSeg, 1.35, 0.22, -lotW / 2 + sideSeg / 2, lotD / 2);
  addWall(sideSeg, 1.35, 0.22, lotW / 2 - sideSeg / 2, lotD / 2);
  for (const gx of [-1.7, 1.7]) {
    const pil = addEdges(new THREE.Mesh(new THREE.BoxGeometry(0.45, 1.85, 0.45), cwCap));
    pil.position.set(gx, y0 + 0.925, lotD / 2); pil.castShadow = true; surrGroup.add(pil);
  }
  const hedgeMat = new THREE.MeshStandardMaterial({ color: 0x366932, roughness: 0.92 });
  for (const sx of [-1, 1]) {
    const hLen = Math.max(1.2, sideSeg - 0.8);
    const hedge = new THREE.Mesh(new THREE.BoxGeometry(hLen, 0.55, 0.65), hedgeMat);
    hedge.position.set(sx * (1.9 + hLen / 2 + 0.2), y0 + 0.275, lotD / 2 - 0.65);
    hedge.castShadow = hedge.receiveShadow = true; surrGroup.add(hedge);
  }
  const drive = new THREE.Mesh(new THREE.BoxGeometry(3.4, 0.045, 5.4), new THREE.MeshStandardMaterial({ color: 0x8d8982, roughness: 0.94 }));
  drive.position.set(0, y0 + 0.022, D / 2 + 2.7); drive.receiveShadow = true; surrGroup.add(drive);

  // Continuous horizon-to-horizon front avenue + curbs + lane markings + perpendicular corner street
  const roadZ = lotD / 2 + 5.4;
  const swMat = new THREE.MeshStandardMaterial({ color: 0xb7b2a8, roughness: 0.92 });
  const curbMat = new THREE.MeshStandardMaterial({ color: 0x8f8a82, roughness: 0.9 });
  const roadMat = new THREE.MeshStandardMaterial({ color: 0x242830, roughness: 0.95 });
  const dashMat = new THREE.MeshBasicMaterial({ color: 0xe5c86b });
  const lineMat = new THREE.MeshBasicMaterial({ color: 0xe2e8f0 });

  const sidewalk = new THREE.Mesh(new THREE.BoxGeometry(148, 0.1, 2.2), swMat);
  sidewalk.position.set(0, y0 + 0.05, lotD / 2 + 1.25); sidewalk.receiveShadow = true; surrGroup.add(sidewalk);
  const farSidewalk = new THREE.Mesh(new THREE.BoxGeometry(148, 0.1, 1.8), swMat);
  farSidewalk.position.set(0, y0 + 0.05, roadZ + 4.1); farSidewalk.receiveShadow = true; surrGroup.add(farSidewalk);

  const road = new THREE.Mesh(new THREE.BoxGeometry(150, 0.03, 6.4), roadMat);
  road.position.set(0, y0 + 0.015, roadZ); road.receiveShadow = true; surrGroup.add(road);

  for (const ez of [roadZ - 3.05, roadZ + 3.05]) {
    const edge = new THREE.Mesh(new THREE.PlaneGeometry(148, 0.1), lineMat);
    edge.rotation.x = -Math.PI / 2; edge.position.set(0, y0 + 0.034, ez); surrGroup.add(edge);
  }
  for (let dx = -70; dx <= 70; dx += 4.5) {
    const dash = new THREE.Mesh(new THREE.PlaneGeometry(2.2, 0.14), dashMat);
    dash.rotation.x = -Math.PI / 2; dash.position.set(dx, y0 + 0.036, roadZ); surrGroup.add(dash);
  }

  // Continuous perpendicular cross-avenue + zebra crossing
  const crossX = -lotW / 2 - 14.5;
  const crossRoad = new THREE.Mesh(new THREE.BoxGeometry(6.0, 0.028, 150), roadMat);
  crossRoad.position.set(crossX, y0 + 0.014, 0); crossRoad.receiveShadow = true; surrGroup.add(crossRoad);
  const crossCurb = new THREE.Mesh(new THREE.BoxGeometry(1.7, 0.09, 148), curbMat);
  crossCurb.position.set(crossX + 3.85, y0 + 0.045, 0); crossCurb.receiveShadow = true; surrGroup.add(crossCurb);
  for (let dz = -70; dz <= 70; dz += 4.5) {
    if (Math.abs(dz - roadZ) < 4.5) continue;
    const cdash = new THREE.Mesh(new THREE.PlaneGeometry(0.14, 2.2), dashMat);
    cdash.rotation.x = -Math.PI / 2; cdash.position.set(crossX, y0 + 0.035, dz); surrGroup.add(cdash);
  }
  for (let cz = -2.2; cz <= 2.2; cz += 0.85) {
    const zbar = new THREE.Mesh(new THREE.PlaneGeometry(2.1, 0.36), lineMat);
    zbar.rotation.x = -Math.PI / 2; zbar.position.set(crossX + 4.4, y0 + 0.037, roadZ + cz); surrGroup.add(zbar);
  }

  const carG = new THREE.Group();
  const carBodyMat = new THREE.MeshStandardMaterial({ color: 0xcfd6de, roughness: 0.35, metalness: 0.45 });
  const glassMat = new THREE.MeshStandardMaterial({ color: 0x253344, roughness: 0.2, metalness: 0.6 });
  const tireMat = new THREE.MeshStandardMaterial({ color: 0x1a1e24, roughness: 0.9 });
  const lower = addEdges(new THREE.Mesh(new THREE.BoxGeometry(3.8, 0.65, 1.75), carBodyMat)); lower.position.y = 0.52;
  const cabin = addEdges(new THREE.Mesh(new THREE.BoxGeometry(2.1, 0.55, 1.5), glassMat)); cabin.position.set(-0.15, 1.08, 0);
  lower.castShadow = cabin.castShadow = true; carG.add(lower, cabin);
  for (const wx of [-1.2, 1.2]) for (const wz of [-0.82, 0.82]) {
    const wh = new THREE.Mesh(new THREE.CylinderGeometry(0.32, 0.32, 0.22, 14), tireMat);
    wh.rotation.x = Math.PI / 2; wh.position.set(wx, 0.32, wz); carG.add(wh);
  }
  carG.position.set(lotW * 0.42, y0 + 0.03, roadZ - 1.5); surrGroup.add(carG);

  const poleMat = new THREE.MeshStandardMaterial({ color: 0x3d4652, metalness: 0.6, roughness: 0.4 });
  for (const lx of [-46, -24, -lotW * 0.68, lotW * 0.68, 28, 50]) {
    const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.06, 0.09, 4.4, 8), poleMat);
    pole.position.set(lx, y0 + 2.2, lotD / 2 + 1.4); pole.castShadow = true;
    const arm = new THREE.Mesh(new THREE.BoxGeometry(0.1, 0.08, 0.85), poleMat);
    arm.position.set(lx, y0 + 4.35, lotD / 2 + 1.75);
    const bulbMat = new THREE.MeshStandardMaterial({ color: 0xfff3d4, emissive: 0xffbe55, emissiveIntensity: 0 });
    const bulb = new THREE.Mesh(new THREE.SphereGeometry(0.16, 10, 8), bulbMat);
    bulb.position.set(lx, y0 + 4.25, lotD / 2 + 2.1);
    const pt = new THREE.PointLight(0xffb95c, 0, 18, 1.6);
    pt.position.set(lx, y0 + 4.1, lotD / 2 + 2.1);
    nightLampMats.push(bulbMat); nightPointLights.push(pt);
    surrGroup.add(pole, arm, bulb, pt);
  }
}

function buildWallWithCutout(wallName, span, H, thick, wallMat, ops) {
  const grp = new THREE.Group();
  const trimMat = new THREE.MeshStandardMaterial({ color: 0xd9d2c5, roughness: 0.85 });
  const frameMat = new THREE.MeshStandardMaterial({ color: 0xf1f5f9, roughness: 0.7 });
  const doorMat = new THREE.MeshStandardMaterial({ color: 0x6b472f, roughness: 0.72 });

  const placeOnWall = (obj, xLocal, yCenter, zOffset = 0) => {
    if (wallName === 'north') obj.position.set(xLocal, yCenter, zOffset);
    else { obj.rotation.y = Math.PI / 2; obj.position.set(zOffset, yCenter, -xLocal); }
    grp.add(obj);
  };
  const placeWallPiece = (w, h, xLocal, yCenter) => {
    if (w < 0.06 || h < 0.06) return;
    const m = addEdges(new THREE.Mesh(new THREE.BoxGeometry(w, h, thick), wallMat));
    m.castShadow = m.receiveShadow = true;
    roofMeshes.push(m);
    placeOnWall(m, xLocal, yCenter);
  };

  // Baseboard skirting & crown molding
  const skirt = new THREE.Mesh(new THREE.BoxGeometry(span, 0.12, thick + 0.04), trimMat);
  placeOnWall(skirt, 0, 0.06);
  const crown = new THREE.Mesh(new THREE.BoxGeometry(span, 0.1, thick + 0.05), trimMat);
  placeOnWall(crown, 0, H - 0.05);

  const cutouts = ops
    .filter(o => o.wall === wallName && (o.kind === 'window' || o.kind === 'archway' || o.kind === 'door'))
    .map(o => {
      const uc = Math.abs(o.u) <= 0.5 ? o.u * span : clamp(o.u, -span * 0.42, span * 0.42);
      const ww = clamp(o.width, 0.6, span * 0.75);
      const wh = clamp(o.height, 0.6, H - 0.25);
      const wy = o.kind === 'window'
        ? clamp(o.y ?? H * 0.5, wh / 2 + 0.15, H - wh / 2 - 0.15)
        : wh / 2;
      return { ...o, x0: clamp(uc - ww / 2, -span / 2 + 0.15, span / 2 - 0.75), x1: clamp(uc + ww / 2, -span / 2 + 0.75, span / 2 - 0.15), wy, wh };
    })
    .sort((a, b) => a.x0 - b.x0);

  if (!cutouts.length) {
    placeWallPiece(span, H, 0, H / 2);
    return grp;
  }

  let cursor = -span / 2;
  cutouts.forEach(c => {
    if (c.x0 > cursor + 0.06) placeWallPiece(c.x0 - cursor, H, (cursor + c.x0) / 2, H / 2);
    const cw = c.x1 - c.x0, cx = (c.x0 + c.x1) / 2;
    const yB = c.wy - c.wh / 2, yT = c.wy + c.wh / 2;
    if (yB > 0.06) placeWallPiece(cw, yB, cx, yB / 2);
    if (H - yT > 0.06) placeWallPiece(cw, H - yT, cx, (yT + H) / 2);

    if (c.kind === 'window') {
      const wg = new THREE.Group();
      wg.add(new THREE.Mesh(new THREE.BoxGeometry(cw, c.wh, 0.03), new THREE.MeshPhysicalMaterial({ color: 0xdbeafe, transparent: true, opacity: 0.18, roughness: 0.1 })));
      const cols = Math.max(2, Math.round(cw / 1.1));
      for (let i = 0; i <= cols; i++) {
        const bar = new THREE.Mesh(new THREE.BoxGeometry(0.06, c.wh, 0.09), frameMat);
        bar.position.x = -cw / 2 + (i / cols) * cw; bar.castShadow = true; wg.add(bar); roofMeshes.push(bar);
      }
      for (let j = 0; j <= 2; j++) {
        const bar = new THREE.Mesh(new THREE.BoxGeometry(cw, 0.06, 0.09), frameMat);
        bar.position.y = -c.wh / 2 + (j / 2) * c.wh; bar.castShadow = true; wg.add(bar); roofMeshes.push(bar);
      }
      placeOnWall(wg, cx, c.wy);
    } else if (c.kind === 'archway') {
      // Hallway recess & trim portal
      const portal = addEdges(new THREE.Mesh(new THREE.BoxGeometry(cw + 0.14, 0.1, thick + 0.08), trimMat));
      placeOnWall(portal, cx, yT + 0.04);
      const hallBack = new THREE.Mesh(new THREE.BoxGeometry(cw + 0.6, H, 0.12), wallMat);
      placeOnWall(hallBack, cx, H / 2, -1.8);
    } else {
      const dg = new THREE.Group();
      dg.add(addEdges(new THREE.Mesh(new THREE.BoxGeometry(cw, c.wh, 0.08), doorMat)));
      const knob = new THREE.Mesh(new THREE.SphereGeometry(0.04, 8, 8), new THREE.MeshStandardMaterial({ color: 0xd4af37, metalness: 0.8 }));
      knob.position.set(cw * 0.36, -0.05, 0.06); dg.add(knob);
      placeOnWall(dg, cx, c.wy);
    }
    cursor = Math.max(cursor, c.x1);
  });
  if (span / 2 > cursor + 0.06) placeWallPiece(span / 2 - cursor, H, (cursor + span / 2) / 2, H / 2);
  return grp;
}

function buildPropsAndCables() {
  const darkMetal = new THREE.MeshStandardMaterial({ color: 0x262d36, roughness: 0.5, metalness: 0.45 });
  const chromeMat = new THREE.MeshStandardMaterial({ color: 0xd1d5db, roughness: 0.3, metalness: 0.7 });
  const woodMat = new THREE.MeshStandardMaterial({ color: 0xa47551, roughness: 0.8 });
  const leafPalette = [0x2f6d34, 0x3b7d3e, 0x255929];

  (S.props || []).forEach((pr, idx) => {
    const pg = new THREE.Group();
    const { width: w, depth: d, height: h, color } = pr;
    const matMain = new THREE.MeshStandardMaterial({ color: color || '#94a3b8', roughness: 0.78 });

    if (pr.type === 'power_station') {
      const body = addEdges(new THREE.Mesh(new THREE.BoxGeometry(w, h * 0.85, d), new THREE.MeshStandardMaterial({ color: 0x22262c, roughness: 0.5 })));
      body.position.y = h * 0.425; body.castShadow = true;
      const side = new THREE.Mesh(new THREE.BoxGeometry(w + 0.02, h * 0.65, d * 0.65), new THREE.MeshStandardMaterial({ color: color || '#e86a24', roughness: 0.45 }));
      side.position.y = h * 0.4;
      const handle = new THREE.Mesh(new THREE.BoxGeometry(w * 0.7, 0.04, 0.05), darkMetal); handle.position.y = h * 0.92;
      const screen = new THREE.Mesh(new THREE.BoxGeometry(w * 0.35, h * 0.22, 0.02), new THREE.MeshBasicMaterial({ color: 0x38bdf8 }));
      screen.position.set(-w * 0.15, h * 0.52, d / 2 + 0.01);
      pg.add(body, side, handle, screen);
    } else if (pr.type === 'battery') {
      const box = addEdges(new THREE.Mesh(new THREE.BoxGeometry(w, h, d), new THREE.MeshStandardMaterial({ color: color || '#1f2329', roughness: 0.55 })));
      box.position.y = h / 2; box.castShadow = true;
      const tRed = new THREE.Mesh(new THREE.CylinderGeometry(0.025, 0.025, 0.04, 8), new THREE.MeshStandardMaterial({ color: 0xdc2626 }));
      tRed.position.set(-w * 0.25, h + 0.02, 0);
      const tBlk = new THREE.Mesh(new THREE.CylinderGeometry(0.025, 0.025, 0.04, 8), darkMetal);
      tBlk.position.set(w * 0.25, h + 0.02, 0);
      pg.add(box, tRed, tBlk);
    } else if (pr.type === 'chair') {
      const seatY = h * 0.52;
      const seat = addEdges(new THREE.Mesh(new THREE.BoxGeometry(w, 0.05, d), matMain)); seat.position.y = seatY; seat.castShadow = true;
      const back = addEdges(new THREE.Mesh(new THREE.BoxGeometry(w, h * 0.44, 0.05), matMain)); back.position.set(0, seatY + h * 0.25, -d * 0.44); back.castShadow = true;
      pg.add(seat, back);
      for (const lx of [-w * 0.42, w * 0.42]) for (const lz of [-d * 0.42, d * 0.42]) {
        const leg = new THREE.Mesh(new THREE.CylinderGeometry(0.018, 0.014, seatY, 8), chromeMat);
        leg.position.set(lx, seatY / 2, lz); leg.castShadow = true; pg.add(leg);
      }
    } else if (pr.type === 'sofa') {
      const base = addEdges(new THREE.Mesh(new THREE.BoxGeometry(w, h * 0.42, d), matMain)); base.position.y = h * 0.26; base.castShadow = true;
      const back = addEdges(new THREE.Mesh(new THREE.BoxGeometry(w, h * 0.6, d * 0.24), matMain)); back.position.set(0, h * 0.58, -d * 0.38); back.castShadow = true;
      pg.add(base, back);
      for (const ax of [-w * 0.45, w * 0.45]) {
        const arm = addEdges(new THREE.Mesh(new THREE.BoxGeometry(w * 0.1, h * 0.52, d * 0.92), matMain));
        arm.position.set(ax, h * 0.42, 0); arm.castShadow = true; pg.add(arm);
      }
    } else if (pr.type === 'bed') {
      const frame = addEdges(new THREE.Mesh(new THREE.BoxGeometry(w, h * 0.35, d), woodMat)); frame.position.y = h * 0.2; frame.castShadow = true;
      const matt = addEdges(new THREE.Mesh(new THREE.BoxGeometry(w * 0.94, h * 0.3, d * 0.94), new THREE.MeshStandardMaterial({ color: 0xf8fafc, roughness: 0.9 }))); matt.position.y = h * 0.48;
      const head = addEdges(new THREE.Mesh(new THREE.BoxGeometry(w, h * 0.95, 0.09), woodMat)); head.position.set(0, h * 0.48, -d * 0.47);
      const blanket = new THREE.Mesh(new THREE.BoxGeometry(w * 0.95, h * 0.32, d * 0.55), matMain); blanket.position.set(0, h * 0.49, d * 0.18);
      pg.add(frame, matt, head, blanket);
      for (const px of [-w * 0.24, w * 0.24]) {
        const pil = new THREE.Mesh(new THREE.BoxGeometry(w * 0.34, 0.12, 0.35), new THREE.MeshStandardMaterial({ color: 0xffffff }));
        pil.position.set(px, h * 0.68, -d * 0.3); pg.add(pil);
      }
    } else if (pr.type === 'folded_table') {
      const board = addEdges(new THREE.Mesh(new THREE.BoxGeometry(w, h, 0.08), new THREE.MeshStandardMaterial({ color: color || '#e2e8f0', roughness: 0.65 })));
      board.position.y = h / 2; board.rotation.x = -0.1; board.castShadow = true;
      const frame = new THREE.Mesh(new THREE.BoxGeometry(w * 0.72, h * 0.72, 0.03), darkMetal);
      frame.position.set(0, h / 2, 0.045); frame.rotation.x = -0.1;
      pg.add(board, frame);
    } else if (pr.type === 'table' || pr.type === 'desk') {
      const top = addEdges(new THREE.Mesh(new THREE.BoxGeometry(w, 0.06, d), new THREE.MeshStandardMaterial({ color: color || '#e5e7eb', roughness: 0.7 })));
      top.position.y = h; top.castShadow = top.receiveShadow = true; pg.add(top);
      for (const lx of [-w * 0.44, w * 0.44]) for (const lz of [-d * 0.4, d * 0.4]) {
        const leg = new THREE.Mesh(new THREE.BoxGeometry(0.05, h, 0.05), darkMetal);
        leg.position.set(lx, h / 2, lz); leg.castShadow = true; pg.add(leg);
      }
    } else if (pr.type === 'bookshelf' || pr.type === 'cabinet' || pr.type === 'kitchen_counter') {
      const body = addEdges(new THREE.Mesh(new THREE.BoxGeometry(w, h, d), matMain)); body.position.y = h / 2; body.castShadow = true; pg.add(body);
      if (pr.type === 'bookshelf') {
        for (let s = 1; s < 4; s++) {
          const sh = new THREE.Mesh(new THREE.BoxGeometry(w * 0.94, 0.03, d + 0.02), woodMat);
          sh.position.y = (s / 4) * h; pg.add(sh);
        }
      }
    } else if (pr.type === 'tv') {
      const scr = addEdges(new THREE.Mesh(new THREE.BoxGeometry(w, h * 0.85, 0.05), new THREE.MeshStandardMaterial({ color: 0x0f172a, roughness: 0.2, metalness: 0.5 })));
      scr.position.y = h * 0.55; scr.castShadow = true;
      const stand = new THREE.Mesh(new THREE.BoxGeometry(w * 0.35, 0.04, d), darkMetal); stand.position.y = 0.02;
      pg.add(scr, stand);
    } else if (pr.type === 'refrigerator') {
      const box = addEdges(new THREE.Mesh(new THREE.BoxGeometry(w, h, d), new THREE.MeshStandardMaterial({ color: color || '#d1d5db', metalness: 0.4, roughness: 0.35 })));
      box.position.y = h / 2; box.castShadow = true; pg.add(box);
    } else if (pr.type === 'rug') {
      const rug = new THREE.Mesh(new THREE.BoxGeometry(w, 0.02, d), new THREE.MeshStandardMaterial({ color: color || '#8b7355', roughness: 0.96 }));
      rug.position.y = 0.01; rug.receiveShadow = true; pg.add(rug);
    } else if (pr.type === 'ceiling_fan') {
      const rod = new THREE.Mesh(new THREE.CylinderGeometry(0.025, 0.025, 0.38, 8), chromeMat); rod.position.y = -0.19;
      const hub = new THREE.Mesh(new THREE.CylinderGeometry(0.14, 0.14, 0.1, 16), chromeMat); hub.position.y = -0.38;
      const blades = new THREE.Group(); blades.position.y = -0.38;
      for (let b = 0; b < 4; b++) {
        const bl = addEdges(new THREE.Mesh(new THREE.BoxGeometry(w * 0.45, 0.015, 0.14), new THREE.MeshStandardMaterial({ color: color || '#e2e8f0' })));
        bl.position.set(Math.cos(b * Math.PI / 2) * w * 0.25, 0, Math.sin(b * Math.PI / 2) * w * 0.25);
        bl.rotation.y = -b * Math.PI / 2; bl.castShadow = true; blades.add(bl);
      }
      ceilingFans.push(blades); pg.add(rod, hub, blades);
    } else if (pr.type === 'lamp' || pr.type === 'floor_lamp') {
      const shade = new THREE.Mesh(new THREE.ConeGeometry(w * 0.45, h * 0.35, 16), new THREE.MeshStandardMaterial({ color: color || '#f8fafc', emissive: 0xffe4a0, emissiveIntensity: 0.45 }));
      shade.position.y = h * 0.8; pg.add(shade);
      if (pr.type === 'floor_lamp') {
        const stem = new THREE.Mesh(new THREE.CylinderGeometry(0.02, 0.03, h * 0.8, 8), darkMetal); stem.position.y = h * 0.4; pg.add(stem);
      }
    } else if (pr.type === 'potted_plant') {
      const pot = addEdges(new THREE.Mesh(new THREE.CylinderGeometry(w * 0.28, w * 0.2, h * 0.26, 12), new THREE.MeshStandardMaterial({ color: 0x9c6244, roughness: 0.85 })));
      pot.position.y = h * 0.13; pot.castShadow = true; pg.add(pot);
      for (let i = 0; i < 7; i++) {
        const ang = (i / 7) * Math.PI * 2;
        const leaf = new THREE.Mesh(new THREE.ConeGeometry(w * 0.22, h * 0.75, 5), new THREE.MeshStandardMaterial({ color: leafPalette[(idx + i) % 3], roughness: 0.88 }));
        leaf.position.set(Math.cos(ang) * w * 0.16, h * 0.56, Math.sin(ang) * w * 0.16);
        leaf.rotation.z = -0.35; leaf.rotation.y = ang; leaf.castShadow = true; pg.add(leaf);
      }
    } else if (pr.type === 'board' || pr.type === 'picture_frame' || pr.type === 'mirror') {
      const fr = addEdges(new THREE.Mesh(new THREE.BoxGeometry(w + 0.08, h + 0.08, 0.05), woodMat));
      const inner = new THREE.Mesh(new THREE.BoxGeometry(w, h, 0.06), new THREE.MeshStandardMaterial({ color: color || (pr.type === 'mirror' ? '#bfdbfe' : '#b8895a'), roughness: pr.type === 'mirror' ? 0.1 : 0.9, metalness: pr.type === 'mirror' ? 0.8 : 0 }));
      fr.position.y = inner.position.y = h / 2; pg.add(fr, inner);
      if (pr.type === 'board') {
        [[-0.3, 0.2, 0xfef08a], [0.15, 0.25, 0xfca5a5], [-0.1, -0.1, 0xbae6fd], [0.32, -0.15, 0xfde047]].forEach(([nx, ny, nc]) => {
          const note = new THREE.Mesh(new THREE.BoxGeometry(w * 0.18, h * 0.24, 0.015), new THREE.MeshStandardMaterial({ color: nc }));
          note.position.set(nx * w, h / 2 + ny * h, 0.038); pg.add(note);
        });
      }
    } else if (pr.type === 'wall_clock') {
      const rim = new THREE.Mesh(new THREE.CylinderGeometry(w * 0.5, w * 0.5, 0.05, 20), darkMetal);
      rim.rotation.x = Math.PI / 2; rim.position.y = h / 2;
      const dial = new THREE.Mesh(new THREE.CylinderGeometry(w * 0.44, w * 0.44, 0.06, 20), new THREE.MeshStandardMaterial({ color: 0xffffff }));
      dial.rotation.x = Math.PI / 2; dial.position.y = h / 2; pg.add(rim, dial);
    } else if (pr.type === 'water_cooler') {
      const base = addEdges(new THREE.Mesh(new THREE.BoxGeometry(w, h * 0.72, d), new THREE.MeshStandardMaterial({ color: 0xf1f5f9, roughness: 0.4 })));
      base.position.y = h * 0.36; base.castShadow = true;
      const jug = new THREE.Mesh(new THREE.CylinderGeometry(w * 0.38, w * 0.38, h * 0.32, 14), new THREE.MeshPhysicalMaterial({ color: 0x38bdf8, transparent: true, opacity: 0.72 }));
      jug.position.y = h * 0.88; pg.add(base, jug);
    } else if (pr.type === 'trash_bin') {
      const bin = addEdges(new THREE.Mesh(new THREE.CylinderGeometry(w * 0.46, w * 0.34, h, 14), matMain));
      bin.position.y = h / 2; bin.castShadow = true; pg.add(bin);
    } else if (pr.type === 'ac_unit') {
      const ac = addEdges(new THREE.Mesh(new THREE.BoxGeometry(w, h, d), new THREE.MeshStandardMaterial({ color: color || '#f8fafc', roughness: 0.4 })));
      ac.position.y = h / 2; ac.castShadow = true; pg.add(ac);
    } else if (pr.type === 'stairs') {
      const steps = 6;
      for (let s = 0; s < steps; s++) {
        const st = addEdges(new THREE.Mesh(new THREE.BoxGeometry(w, h / steps, d / steps), matMain));
        st.position.set(0, ((s + 0.5) * h) / steps, -d / 2 + ((s + 0.5) * d) / steps); st.castShadow = true; pg.add(st);
      }
    } else {
      const m = addEdges(new THREE.Mesh(new THREE.BoxGeometry(w, h, d), matMain));
      m.position.y = h / 2; m.castShadow = m.receiveShadow = true; pg.add(m);
    }

    const parts = [];
    pg.traverse(ch => {
      if (ch.isMesh) {
        ch.userData.propId = pr.id;
        propMeshes.push(ch);
        parts.push(ch);
      }
    });
    propGroupMap.set(pr.id, parts);
    pg.position.set(pr.x, pr.y, pr.z);
    pg.rotation.y = (pr.rotationY || 0) * RAD;
    archGroup.add(pg);
  });

  (S.cables || []).forEach(cb => {
    const pts = cb.points.map(pt => new THREE.Vector3(pt[0], pt[1], pt[2]));
    const curve = new THREE.CatmullRomCurve3(pts);
    const tube = new THREE.Mesh(new THREE.TubeGeometry(curve, 24, 0.018, 6, false), new THREE.MeshStandardMaterial({ color: cb.color || '#18181b', roughness: 0.6 }));
    tube.castShadow = true;
    archGroup.add(tube);
  });
}

function rebuild() {
  while (archGroup.children.length) disposeObj(archGroup.children.pop());
  while (surrGroup.children.length) disposeObj(surrGroup.children.pop());
  while (panelGroup.children.length) disposeObj(panelGroup.children.pop());
  panelMap = new Map(); obstacleMeshes = []; parapetMeshes = []; roofMeshes = []; treeMeshes = []; neighborMeshes = []; propMeshes = []; ceilingFans = [];
  treeGroupMap = new Map(); obstacleGroupMap = new Map(); propGroupMap = new Map();
  nightLampMats = []; nightPointLights = [];

  const r = S.roof;
  const { width: W, depth: D, buildingHeight: H, parapetHeight: ph, parapetThickness: pt } = r;
  const useTex = $('use-tex').checked;
  const T = envAssets.textures || {};
  const isIndoor = S.environmentType === 'indoor_room';
  const isGround = S.environmentType === 'ground_field';

  const wallMat = new THREE.MeshStandardMaterial({ color: r.wallColor || '#e4dccb', roughness: 0.9, side: THREE.DoubleSide });
  const roofTexUrl = T.top;
  const roofMat = new THREE.MeshStandardMaterial({
    color: '#ffffff', roughness: 0.9,
    map: (useTex && roofTexUrl) ? dataUrlTexture(roofTexUrl) : makeConcreteTexture(r.roofColor || '#cbc4b6', r.floorPattern || (isIndoor ? 'tile' : 'stone')),
    side: THREE.DoubleSide
  });

  if (isIndoor) {
    // Open-front sunlit 3D room with cutout window mullions, optional photo back-wall projection, and courtyard view
    const floor = addEdges(new THREE.Mesh(new THREE.BoxGeometry(W, 0.16, D), roofMat));
    floor.position.y = -0.08; floor.receiveShadow = true; archGroup.add(floor);
    const nw = buildWallWithCutout('north', W, H, 0.18, wallMat, S.openings);
    nw.position.set(0, 0, -D / 2); archGroup.add(nw);
    const ww = buildWallWithCutout('west', D, H, 0.18, wallMat, S.openings);
    ww.position.set(-W / 2, 0, 0); archGroup.add(ww);
    const ew = buildWallWithCutout('east', D, H, 0.18, wallMat, S.openings);
    ew.position.set(W / 2, 0, 0); archGroup.add(ew);
    // Frosted overhead ceiling beams (open center so inside stays visible from above)
    const beamMat = new THREE.MeshStandardMaterial({ color: r.wallColor || '#e4dccb', roughness: 0.88 });
    for (const bz of [-D * 0.44, D * 0.44]) {
      const bm = new THREE.Mesh(new THREE.BoxGeometry(W + 0.18, 0.14, 0.48), beamMat);
      bm.position.set(0, H + 0.05, bz); bm.castShadow = true; archGroup.add(bm);
    }
    // Project uploaded photo cleanly onto the interior north feature wall when enabled
    if (useTex && T.front) {
      const muralTex = dataUrlTexture(T.front);
      const mural = new THREE.Mesh(
        new THREE.PlaneGeometry(W * 0.94, H * 0.92),
        new THREE.MeshStandardMaterial({ map: muralTex, roughness: 0.78, transparent: true, opacity: 0.9 })
      );
      mural.position.set(0, H * 0.49, -D / 2 + 0.11);
      archGroup.add(mural);
    }
    // Warm indoor pendant lights (room-only studio stage: no outdoor grass/yard)
    for (const lx of [-W * 0.22, W * 0.22]) {
      const cord = new THREE.Mesh(new THREE.CylinderGeometry(0.015, 0.015, 0.8, 6), new THREE.MeshBasicMaterial({ color: 0x334155 }));
      cord.position.set(lx, H - 0.4, -D * 0.15);
      const shade = new THREE.Mesh(new THREE.ConeGeometry(0.32, 0.22, 16), new THREE.MeshStandardMaterial({ color: 0xe2e8f0, emissive: 0xfff0c2, emissiveIntensity: 0.25 }));
      shade.position.set(lx, H - 0.85, -D * 0.15);
      const fill = new THREE.PointLight(0xfff4d6, 0.55, 16);
      fill.position.set(lx, H - 1.1, -D * 0.15);
      archGroup.add(cord, shade, fill);
    }
    ground.position.y = -0.22;
    arShadowPlane.position.y = -0.005;
    groundMat.color.set(r.groundColor || '#b8a080');
    buildPropsAndCables();
  } else if (isGround) {
    ground.position.y = -0.01;
    arShadowPlane.position.y = -0.005;
    groundMat.color.set(r.groundColor || '#6b8558');
    buildPropsAndCables();
  } else {
    const body = addEdges(new THREE.Mesh(new THREE.BoxGeometry(W, H, D), [wallMat, wallMat, roofMat, wallMat, wallMat, wallMat]));
    body.position.y = -H / 2; body.castShadow = body.receiveShadow = true;
    archGroup.add(body); roofMeshes.push(body);
    addFacadeDetails(W, H, D);

    ground.position.y = -H - 0.01;
    arShadowPlane.position.y = -H - 0.005;
    groundMat.color.set(r.groundColor || '#6a8458');
    buildSurroundings(W, D, H);
    buildPropsAndCables();

    if (r.type === 'flat') {
      const pmat = new THREE.MeshStandardMaterial({ color: r.wallColor || '#dcd4c4', roughness: 0.88 });
      const capMat = new THREE.MeshStandardMaterial({ color: '#b4aca0', roughness: 0.85 });
      const addPar = (w, d, x, z, h = ph) => {
        const m = addEdges(new THREE.Mesh(new THREE.BoxGeometry(w, h, d), pmat));
        m.position.set(x, h / 2, z); m.castShadow = m.receiveShadow = true;
        archGroup.add(m); parapetMeshes.push(m);
        const cap = new THREE.Mesh(new THREE.BoxGeometry(w + 0.06, 0.06, d + 0.06), capMat);
        cap.position.set(x, h + 0.03, z); archGroup.add(cap);
      };
      if (ph > 0.01) {
        addPar(W, pt, 0, -D / 2 + pt / 2); addPar(W, pt, 0, D / 2 - pt / 2);
        addPar(pt, D - 2 * pt, -W / 2 + pt / 2, 0); addPar(pt, D - 2 * pt, W / 2 - pt / 2, 0);
        const pw = pt * 1.65, pph = ph + 0.08;
        for (const px of [-W / 2 + pw / 2, 0, W / 2 - pw / 2]) { addPar(pw, pw, px, -D / 2 + pw / 2, pph); addPar(pw, pw, px, D / 2 - pw / 2, pph); }
        addPar(pw, pw, -W / 2 + pw / 2, 0, pph); addPar(pw, pw, W / 2 - pw / 2, 0, pph);
      }
    } else {
      const gableWalls = buildGableEndWalls(r, wallMat);
      if (gableWalls) archGroup.add(gableWalls);
      const roofMesh = addEdges(new THREE.Mesh(buildSlopedRoofGeometry(r), roofMat));
      roofMesh.castShadow = roofMesh.receiveShadow = true;
      archGroup.add(roofMesh); roofMeshes.push(roofMesh);
    }
  }

  (S.wings || []).forEach(w => {
    const ww = new THREE.MeshStandardMaterial({ color: w.wallColor || r.wallColor || '#e4dccb', roughness: 0.9 });
    const wr = new THREE.MeshStandardMaterial({ color: w.roofColor || r.roofColor || '#b8b5ad', roughness: 0.9 });
    const wm = addEdges(new THREE.Mesh(new THREE.BoxGeometry(w.width, w.height, w.depth), [ww, ww, wr, ww, ww, ww]));
    wm.position.set(w.x, w.yBase + w.height / 2, w.z); wm.castShadow = wm.receiveShadow = true;
    archGroup.add(wm); roofMeshes.push(wm);
    if (w.roofType === 'flat') {
      const slab = addEdges(new THREE.Mesh(new THREE.BoxGeometry(w.width + 0.24, 0.14, w.depth + 0.24), wr));
      slab.position.set(w.x, w.yBase + w.height + 0.07, w.z); slab.castShadow = true; archGroup.add(slab);
      const door = new THREE.Mesh(new THREE.BoxGeometry(0.08, 2.0, 0.9), new THREE.MeshStandardMaterial({ color: 0x5c412f, roughness: 0.75 }));
      door.position.set(w.x + (w.x >= 0 ? -w.width / 2 - 0.02 : w.width / 2 + 0.02), w.yBase + 1.0, w.z); archGroup.add(door);
    } else if (w.roofType === 'gable' && w.pitch > 1) {
      const wrm = addEdges(new THREE.Mesh(buildSlopedRoofGeometry({ type: 'gable', width: w.width, depth: w.depth, pitch: w.pitch, ridgeAxis: 'x' }), wr));
      wrm.position.set(w.x, w.yBase + w.height, w.z); wrm.castShadow = wrm.receiveShadow = true;
      archGroup.add(wrm); roofMeshes.push(wrm);
    }
  });

  (S.hardware || []).forEach(hw => {
    if (r.type !== 'flat') return;
    const invG = new THREE.Group();
    const invMat = new THREE.MeshStandardMaterial({ color: 0xf1f3f5, roughness: 0.45 });
    const darkMat = new THREE.MeshStandardMaterial({ color: 0x262d36, roughness: 0.5, metalness: 0.4 });
    const box = addEdges(new THREE.Mesh(new THREE.BoxGeometry(0.14, 0.52, 0.42), invMat));
    const screen = new THREE.Mesh(new THREE.BoxGeometry(0.02, 0.12, 0.16), darkMat); screen.position.set(-0.075, 0.06, 0);
    const led = new THREE.Mesh(new THREE.SphereGeometry(0.02, 6, 6), new THREE.MeshBasicMaterial({ color: 0x22c55e })); led.position.set(-0.078, -0.05, 0.05);
    const iso = addEdges(new THREE.Mesh(new THREE.BoxGeometry(0.1, 0.22, 0.18), new THREE.MeshStandardMaterial({ color: 0xd9dee3, roughness: 0.5 }))); iso.position.set(0.01, -0.08, 0.36);
    const dropPipe = new THREE.Mesh(new THREE.CylinderGeometry(0.022, 0.022, 0.45, 8), darkMat); dropPipe.position.set(-0.06, -0.35, -0.06);
    const tray = new THREE.Mesh(new THREE.BoxGeometry(0.08, 0.05, D * 0.55), darkMat); tray.position.set(-0.08, -0.52, 0);
    box.castShadow = tray.castShadow = iso.castShadow = true;
    invG.add(box, screen, led, iso, dropPipe, tray);
    const span = (hw.wall === 'north' || hw.wall === 'south') ? W : D;
    const offM = Math.abs(hw.offset) <= 0.5 ? hw.offset * span : clamp(hw.offset, -span * 0.4, span * 0.4);
    const ex = W / 2 - pt - 0.12;
    invG.position.set(hw.wall === 'west' ? -ex : ex, Math.max(0.55, ph * 0.65), offM);
    if (hw.wall === 'west') invG.rotation.y = Math.PI;
    archGroup.add(invG);
  });

  S.obstacles.forEach(o => {
    const surf = roofSurfaceAt(o.x, o.z, r);
    let baseY = surf.y;
    (S.wings || []).forEach(w => {
      if (Math.abs(o.x - w.x) <= w.width / 2 && Math.abs(o.z - w.z) <= w.depth / 2) baseY = Math.max(baseY, w.yBase + w.height + 0.14);
    });
    const og = new THREE.Group();
    if (o.radius) {
      const standH = 0.25, bodyH = Math.max(0.4, o.height - standH);
      const tMat = new THREE.MeshStandardMaterial({ color: o.color || '#d9dfe6', roughness: 0.55 });
      const legM = new THREE.MeshStandardMaterial({ color: 0x3b4450, metalness: 0.6, roughness: 0.4 });
      const cyl = addEdges(new THREE.Mesh(new THREE.CylinderGeometry(o.radius, o.radius, bodyH, 24), tMat), 30);
      cyl.position.y = standH + bodyH / 2; cyl.castShadow = cyl.receiveShadow = true; cyl.userData.obstacle = o.id;
      const lid = new THREE.Mesh(new THREE.CylinderGeometry(o.radius * 0.45, o.radius * 0.48, 0.08, 16), new THREE.MeshStandardMaterial({ color: 0x2f3842, roughness: 0.6 }));
      lid.position.y = standH + bodyH + 0.04; lid.userData.obstacle = o.id;
      og.add(cyl, lid);
      for (const lx of [-o.radius * 0.55, o.radius * 0.55]) for (const lz of [-o.radius * 0.55, o.radius * 0.55]) {
        const leg = new THREE.Mesh(new THREE.BoxGeometry(0.07, standH, 0.07), legM);
        leg.position.set(lx, standH / 2, lz); leg.castShadow = true; og.add(leg);
      }
      og.position.set(o.x, baseY, o.z);
      archGroup.add(og); obstacleMeshes.push(cyl); obstacleGroupMap.set(o.id, [cyl]);
    } else {
      const m = addEdges(new THREE.Mesh(new THREE.BoxGeometry(o.width, o.height, o.depth), new THREE.MeshStandardMaterial({ color: o.color || (o.type === 'stairwell' ? '#d8cdb8' : '#9aa4b2'), roughness: 0.9 })));
      m.position.set(o.x, baseY + o.height / 2, o.z);
      m.castShadow = m.receiveShadow = true; m.userData.obstacle = o.id;
      if (o.type === 'ac_unit') {
        const fan = new THREE.Mesh(new THREE.CylinderGeometry(Math.min(o.width, o.height) * 0.34, Math.min(o.width, o.height) * 0.34, 0.04, 16), new THREE.MeshStandardMaterial({ color: 0x262d36 }));
        fan.rotation.x = Math.PI / 2; fan.position.z = o.depth / 2 + 0.02; m.add(fan);
      }
      archGroup.add(m); obstacleMeshes.push(m); obstacleGroupMap.set(o.id, [m]);
    }
  });

  (S.neighbors || []).forEach(nb => {
    const nbWall = new THREE.MeshStandardMaterial({ color: nb.wallColor || '#dcd6ca', roughness: 0.92 });
    const nbRoof = new THREE.MeshStandardMaterial({ color: nb.roofColor || '#a69d90', roughness: 0.95 });
    const m = addEdges(new THREE.Mesh(new THREE.BoxGeometry(nb.width, nb.height, nb.depth), [nbWall, nbWall, nbRoof, nbWall, nbWall, nbWall]));
    m.position.set(nb.x, -H + nb.height / 2, nb.z); m.castShadow = m.receiveShadow = true;
    for (const wx of [-nb.width * 0.25, nb.width * 0.25]) {
      const nw = new THREE.Mesh(new THREE.BoxGeometry(0.9, 1.0, 0.06), sharedWinMat);
      nw.position.set(wx, nb.height * 0.15, nb.depth / 2 + 0.03); m.add(nw);
    }
    archGroup.add(m); neighborMeshes.push(m);
    if (nb.roofType === 'gable') {
      const nm = addEdges(new THREE.Mesh(buildSlopedRoofGeometry({ type: 'gable', width: nb.width, depth: nb.depth, pitch: 20, ridgeAxis: 'x' }), nbRoof));
      nm.position.set(nb.x, -H + nb.height, nb.z); nm.castShadow = nm.receiveShadow = true;
      archGroup.add(nm); neighborMeshes.push(nm);
    }
  });

  const trunkMat = new THREE.MeshStandardMaterial({ color: 0x6b4b35, roughness: 0.95 });
  const leafPalette = [0x2f6d34, 0x3b7d3e, 0x255929];
  (S.trees || []).forEach((tr, ti) => {
    const tg = new THREE.Group(), tParts = [];
    if (tr.kind === 'palm') {
      const segs = 6, segH = (tr.height * 0.82) / segs;
      for (let s = 0; s < segs; s++) {
        const seg = new THREE.Mesh(new THREE.CylinderGeometry(0.16 - s * 0.015, 0.19 - s * 0.015, segH + 0.05, 8), trunkMat.clone());
        seg.position.set(tr.x + Math.sin(s * 0.25) * 0.35, -H + (s + 0.5) * segH, tr.z);
        seg.rotation.z = -0.06; seg.castShadow = true; seg.userData.treeId = tr.id;
        tg.add(seg); treeMeshes.push(seg); tParts.push(seg);
      }
      const topY = -H + tr.height * 0.82, topX = tr.x + Math.sin((segs - 1) * 0.25) * 0.35;
      for (let f = 0; f < 9; f++) {
        const ang = (f / 9) * Math.PI * 2;
        const frond = new THREE.Mesh(new THREE.ConeGeometry(tr.radius * 0.26, tr.radius * 1.15, 5), new THREE.MeshStandardMaterial({ color: leafPalette[f % 3], roughness: 0.88 }));
        frond.position.set(topX + Math.cos(ang) * tr.radius * 0.45, topY + 0.1, tr.z + Math.sin(ang) * tr.radius * 0.45);
        frond.rotation.z = -Math.PI * 0.38; frond.rotation.y = -ang; frond.castShadow = true; frond.userData.treeId = tr.id;
        tg.add(frond); treeMeshes.push(frond); tParts.push(frond);
      }
    } else {
      const trunkH = tr.height * 0.45;
      const trunk = new THREE.Mesh(new THREE.CylinderGeometry(tr.radius * 0.11, tr.radius * 0.17, trunkH, 10), trunkMat.clone());
      trunk.position.set(tr.x, -H + trunkH / 2, tr.z); trunk.castShadow = trunk.receiveShadow = true; trunk.userData.treeId = tr.id;
      tg.add(trunk); treeMeshes.push(trunk); tParts.push(trunk);
      const baseY = -H + trunkH + tr.radius * 0.35;
      [[0, 0.35, 0, 0.85], [-0.45, 0.05, 0.25, 0.65], [0.45, 0.08, -0.2, 0.65], [0.1, 0.1, 0.45, 0.6], [-0.15, 0.12, -0.45, 0.6]].forEach(([ox, oy, oz, sc], ci) => {
        const puff = new THREE.Mesh(new THREE.IcosahedronGeometry(tr.radius * sc, 1), new THREE.MeshStandardMaterial({ color: leafPalette[(ti + ci) % 3], roughness: 0.88 }));
        puff.position.set(tr.x + ox * tr.radius, baseY + oy * tr.radius, tr.z + oz * tr.radius);
        puff.castShadow = puff.receiveShadow = true; puff.userData.treeId = tr.id;
        tg.add(puff); treeMeshes.push(puff); tParts.push(puff);
      });
    }
    treeGroupMap.set(tr.id, tParts);
    archGroup.add(tg);
  });

  const legMat = new THREE.MeshStandardMaterial({ color: 0xbec6cf, metalness: 0.55, roughness: 0.4 });
  const footMat = new THREE.MeshStandardMaterial({ color: 0xa7abaf, roughness: 0.95 });
  S.panels.forEach(p => {
    const mat = new THREE.MeshStandardMaterial({ map: panelTex, color: 0xffffff, roughness: 0.28, metalness: 0.45, emissive: 0x000000 });
    const mesh = addEdges(new THREE.Mesh(new THREE.BoxGeometry(p.width, 0.045, p.length), mat));
    mesh.castShadow = mesh.receiveShadow = true; mesh.userData.id = p.id;
    const group = new THREE.Group(); group.add(mesh);

    let struts = null;
    if (r.type === 'flat' && !isIndoor) {
      struts = new THREE.Group();
      const legOffsets = [];
      for (const sx of [-p.width * 0.38, p.width * 0.38]) {
        for (const sz of [-p.length * 0.36, p.length * 0.36]) {
          const foot = addEdges(new THREE.Mesh(new THREE.BoxGeometry(0.26, 0.16, 0.28), footMat));
          foot.position.set(sx, 0.08, sz);
          const leg = addEdges(new THREE.Mesh(new THREE.BoxGeometry(0.05, 1.0, 0.05), legMat));
          foot.castShadow = leg.castShadow = true;
          struts.add(foot, leg); legOffsets.push({ sx, sz, leg });
        }
        const brace = new THREE.Mesh(new THREE.BoxGeometry(0.035, 1.0, 0.035), legMat);
        brace.castShadow = true; struts.add(brace); legOffsets.push({ sx, brace });
      }
      const purlin = new THREE.Mesh(new THREE.BoxGeometry(p.width * 0.92, 0.04, 0.045), legMat);
      purlin.castShadow = true; struts.add(purlin);
      struts.userData = { legOffsets, purlin };
      group.add(struts);
    }
    panelGroup.add(group);
    panelMap.set(p.id, { group, mesh, struts });
    placePanel(p);
  });

  if (S.environmentType === 'exterior_house' && useTex && T.front) {
    const facadeTex = dataUrlTexture(T.front);
    const facade = new THREE.Mesh(
      new THREE.PlaneGeometry(W * 0.96, H * 0.96),
      new THREE.MeshStandardMaterial({ map: facadeTex, roughness: 0.82 })
    );
    facade.position.set(0, -H / 2, D / 2 + 0.025);
    archGroup.add(facade);
  }
  const camIsoLabels = { indoor_room: '🏛️ 3D Room View', exterior_house: '🏡 3D House View', ground_field: '🌾 3D Site View' };
  $('btn-cam-iso').textContent = camIsoLabels[S.environmentType] || '🏠 3D Roof View';

  // Populate 3D hardware callout anchors & compact outdoor weather/ESP32/battery props
  pinAnchors = [];
  const tel = getLastLuminousTelemetry();
  const nSeries = Math.max(1, tel?.nSeries || 5);
  S.panels.forEach((p, idx) => {
    const e = panelMap.get(p.id);
    if (!e) return;
    const strChar = String.fromCharCode(65 + Math.floor(idx / nSeries));
    const modNum = (idx % nSeries) + 1;
    const wp = new THREE.Vector3(p.x, (e.group.position.y || 0) + (e.mesh.position.y || 0.5) + 0.52, p.z);
    pinAnchors.push({ kind: 'panel', id: p.id, idx, pos: wp, title: `String ${strChar} · ${strChar}${modNum}`, sub: `${p.wattage || 450} W · ${Math.round(p.tilt)}°` });
  });

  if (isIndoor) {
    (S.props || []).forEach(pr => {
      if (!['power_station', 'battery', 'water_cooler', 'board'].includes(pr.type)) return;
      const lbl = pr.type === 'power_station' ? 'Inverter / Power Station' : (pr.type === 'battery' ? 'Battery Pack · SOC 85%' : pr.type.replace('_', ' '));
      pinAnchors.push({ kind: 'hw', pos: new THREE.Vector3(pr.x, (pr.y || 0) + (pr.height || 0.6) + 0.28, pr.z), title: lbl, sub: pr.type === 'power_station' ? 'INV-01 · Eff: 98.2%' : 'Live Telemetry' });
    });
    if (S.panels.length) {
      pinAnchors.push({ kind: 'hw', pos: new THREE.Vector3(0, 0.55, D * 0.32), title: 'ESP32 · Edge Controller', sub: 'ADS1115 · RPi 5 ELM Live' });
    }
  } else {
    const baseY = isGround ? 0 : 0.02;
    // Compact Weather Station mast on north-west roof/site corner
    const wsMat = new THREE.MeshStandardMaterial({ color: 0x94a3b8, metalness: 0.7, roughness: 0.35 });
    const wsX = -W * 0.42, wsZ = -D * 0.4;
    const mast = new THREE.Mesh(new THREE.CylinderGeometry(0.035, 0.045, 2.2, 8), wsMat);
    mast.position.set(wsX, baseY + 1.1, wsZ); mast.castShadow = true;
    const arm = new THREE.Mesh(new THREE.BoxGeometry(0.65, 0.04, 0.04), wsMat);
    arm.position.set(wsX, baseY + 2.05, wsZ);
    const pyr = new THREE.Mesh(new THREE.CylinderGeometry(0.09, 0.09, 0.08, 10), new THREE.MeshStandardMaterial({ color: 0xffffff }));
    pyr.position.set(wsX + 0.25, baseY + 2.12, wsZ);
    archGroup.add(mast, arm, pyr);
    pinAnchors.push({ kind: 'hw', pos: new THREE.Vector3(wsX, baseY + 2.45, wsZ), title: 'Weather Station', sub: 'Online · 1000 W/m²' });

    // Compact Battery Pack + ESP32 Edge Node beside the array/parapet
    const bx = W * 0.34, bz = D * 0.28;
    const bBox = addEdges(new THREE.Mesh(new THREE.BoxGeometry(0.65, 0.72, 0.42), new THREE.MeshStandardMaterial({ color: 0x18181b, roughness: 0.55 })));
    bBox.position.set(bx, baseY + 0.36, bz); bBox.castShadow = true;
    const bLed = new THREE.Mesh(new THREE.BoxGeometry(0.18, 0.05, 0.03), new THREE.MeshBasicMaterial({ color: 0xef4444 }));
    bLed.position.set(bx, baseY + 0.52, bz + 0.22);
    archGroup.add(bBox, bLed);
    pinAnchors.push({ kind: 'hw', pos: new THREE.Vector3(bx, baseY + 1.02, bz), title: 'Battery Pack', sub: 'BESS-01 · SOC: 85%' });

    const ex = -W * 0.28, ez = D * 0.34;
    const eBox = addEdges(new THREE.Mesh(new THREE.BoxGeometry(0.36, 0.26, 0.24), new THREE.MeshStandardMaterial({ color: 0x27272a, roughness: 0.45 })));
    eBox.position.set(ex, baseY + 0.13, ez);
    archGroup.add(eBox);
    pinAnchors.push({ kind: 'hw', pos: new THREE.Vector3(ex, baseY + 0.55, ez), title: 'ESP32 · Edge Controller', sub: '860 SPS · ELM Active' });

    if ((S.hardware || []).length) {
      const hw = S.hardware[0];
      const hx = hw.wall === 'west' ? -(W / 2 - pt - 0.12) : (W / 2 - pt - 0.12);
      pinAnchors.push({ kind: 'hw', pos: new THREE.Vector3(hx, Math.max(0.95, ph + 0.35), 0), title: 'Inverter', sub: 'INV-01 · Eff: 98.2%' });
    }
  }
  rebuild3DLabels();

  compass.children.forEach(s => s.position.set(s.userData.x * (W / 2 + 1.8), 0.3, s.userData.z * (D / 2 + 1.8)));
  for (const id of [...sel]) if (!panelMap.has(id)) sel.delete(id);
  if (selObject && ((selObject.kind === 'tree' && !treeGroupMap.has(selObject.id)) || (selObject.kind === 'obstacle' && !obstacleGroupMap.has(selObject.id)) || (selObject.kind === 'prop' && !propGroupMap.has(selObject.id)))) selObject = null;
  paintSelection(); updatePivot(); rebuildSunPath(); updateSun(); rebuildParticles(); syncUI();
  setLayerMode(layerMode);
}

function placePanel(p) {
  const e = panelMap.get(p.id); if (!e) return;
  const surf = roofSurfaceAt(p.x, p.z);
  e.group.position.set(p.x, (p.y || 0) + surf.y, p.z);
  e.group.rotation.y = Math.PI - p.azimuth * RAD;
  e.mesh.rotation.x = p.tilt * RAD;
  const baseH = S.environmentType === 'indoor_room' ? 0.03 : (S.roof.type === 'flat' ? 0.24 : 0.14);
  e.mesh.position.y = baseH + Math.sin(p.tilt * RAD) * p.length * 0.5;
  if (e.struts?.userData?.legOffsets) {
    const hFront = Math.max(0.12, baseH - 0.12 + 0.04);
    const hBack = Math.max(0.16, hFront + Math.sin(p.tilt * RAD) * p.length * 0.72);
    const zSpan = p.length * 0.72;
    e.struts.userData.legOffsets.forEach(item => {
      if (item.leg) {
        const lh = item.sz < 0 ? hBack : hFront;
        item.leg.scale.y = lh; item.leg.position.set(item.sx, 0.12 + lh / 2, item.sz);
      } else if (item.brace) {
        const diag = Math.hypot(zSpan, hBack - hFront * 0.3);
        item.brace.scale.y = diag;
        item.brace.position.set(item.sx, 0.14 + (hBack + hFront * 0.3) * 0.45, 0);
        item.brace.rotation.x = Math.atan2(zSpan, hBack - hFront * 0.3);
      }
    });
    e.struts.userData.purlin.position.set(0, 0.12 + (hFront + hBack) * 0.46, 0);
  }
  const anchor = pinAnchors.find(a => a.kind === 'panel' && a.id === p.id);
  if (anchor) anchor.pos.set(p.x, (e.group.position.y || 0) + (e.mesh.position.y || 0.5) + 0.52, p.z);
}

function paintSelection() {
  const useHealth = $('health-tint').checked;
  panelMap.forEach((e, id) => {
    const isSel = sel.has(id);
    e.mesh.material.emissive.setHex(isSel ? 0x2563eb : 0x000000);
    e.mesh.material.emissiveIntensity = isSel ? 0.78 : 0;
    if (useHealth && panelHealthMap.has(id) && !isSel) {
      const lit = panelHealthMap.get(id);
      if (lit >= 0.92) e.mesh.material.color.setHex(0x86efac);
      else if (lit >= 0.7) e.mesh.material.color.setHex(0xfde047);
      else e.mesh.material.color.setHex(0xfca5a5);
    } else {
      e.mesh.material.color.setHex(0xffffff);
    }
  });
  treeGroupMap.forEach((parts, id) => {
    const active = selObject?.kind === 'tree' && selObject.id === id;
    parts.forEach(m => { m.material.emissive.setHex(active ? 0x38bdf8 : 0x000000); m.material.emissiveIntensity = active ? 0.5 : 0; });
  });
  obstacleGroupMap.forEach((parts, id) => {
    const active = selObject?.kind === 'obstacle' && selObject.id === id;
    parts.forEach(m => { m.material.emissive.setHex(active ? 0xf59e0b : 0x000000); m.material.emissiveIntensity = active ? 0.55 : 0; });
  });
  propGroupMap.forEach((parts, id) => {
    const active = selObject?.kind === 'prop' && selObject.id === id;
    parts.forEach(m => { if (m.material?.emissive) { m.material.emissive.setHex(active ? 0x38bdf8 : 0x000000); m.material.emissiveIntensity = active ? 0.45 : 0; } });
  });
}

/* ------------------------------------------- snap-to-grid & alignment guides */
function clearGuides() { while (guideGroup.children.length) disposeObj(guideGroup.children.pop()); }
function drawGuide(x1, z1, x2, z2, y = 0.05) {
  const g = new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(x1, y, z1), new THREE.Vector3(x2, y, z2)]);
  guideGroup.add(new THREE.Line(g, new THREE.LineBasicMaterial({ color: 0x38bdf8, transparent: true, opacity: 0.9 })));
}
function snapPanelWithGuides(p) {
  clearGuides();
  const pt = S.roof.parapetThickness + 0.15;
  const maxX = Math.max(0.5, S.roof.width / 2 - pt - p.width / 2);
  const maxZ = Math.max(0.5, S.roof.depth / 2 - pt - (p.length * Math.cos(p.tilt * RAD)) / 2);
  // Subtle 0.15m grid snap first
  let nx = Math.round(p.x / 0.15) * 0.15;
  let nzPos = Math.round(p.z / 0.15) * 0.15;
  const others = S.panels.filter(o => !sel.has(o.id));
  let snappedX = false, snappedZ = false;
  for (const o of others) {
    if (!snappedX && Math.abs(nx - o.x) < 0.25) {
      nx = o.x; snappedX = true;
      drawGuide(nx, -S.roof.depth / 2, nx, S.roof.depth / 2, roofSurfaceAt(nx, p.z).y + 0.06);
    }
    if (!snappedX && Math.abs(Math.abs(nx - o.x) - (p.width + 0.06)) < 0.22) {
      nx = o.x + (nx >= o.x ? 1 : -1) * (p.width + 0.06); snappedX = true;
      drawGuide(nx, -S.roof.depth / 2, nx, S.roof.depth / 2, roofSurfaceAt(nx, p.z).y + 0.06);
    }
    if (!snappedZ && Math.abs(nzPos - o.z) < 0.25) {
      nzPos = o.z; snappedZ = true;
      drawGuide(-S.roof.width / 2, nzPos, S.roof.width / 2, nzPos, roofSurfaceAt(p.x, nzPos).y + 0.06);
    }
  }
  p.x = clamp(nx, -maxX, maxX);
  p.z = clamp(nzPos, -maxZ, maxZ);
}

/* --------------------------------------------------------------- gizmo */
const tc = new TransformControls(camera, canvas);
scene3.add(tc.getHelper ? tc.getHelper() : tc);
tc.setSpace('world');
const pivot = new THREE.Object3D(); scene3.add(pivot);
const last = { pos: new THREE.Vector3(), yaw: 0 };
let mode = 'translate';
function setMode(m) {
  mode = m; tc.setMode(m);
  tc.showX = m === 'translate'; tc.showY = m === 'rotate'; tc.showZ = m === 'translate';
  document.querySelectorAll('[data-mode]').forEach(b => b.classList.toggle('on', b.dataset.mode === m));
}
function selectedPanels() { return S.panels.filter(p => sel.has(p.id)); }
function updatePivot() {
  const ps = selectedPanels();
  if (!ps.length) { tc.detach(); return; }
  const cx = ps.reduce((a, p) => a + p.x, 0) / ps.length, cz = ps.reduce((a, p) => a + p.z, 0) / ps.length;
  pivot.position.set(cx, roofSurfaceAt(cx, cz).y + 0.25, cz); pivot.quaternion.identity(); pivot.updateMatrixWorld(true);
  last.pos.copy(pivot.position); last.yaw = 0;
  tc.attach(pivot);
}
tc.addEventListener('dragging-changed', e => {
  orbit.enabled = !e.value;
  if (e.value) snapshot(); else { clearGuides(); updatePivot(); syncUI(); runLive(); }
});
tc.addEventListener('objectChange', () => {
  pivot.position.y = roofSurfaceAt(pivot.position.x, pivot.position.z).y + 0.25;
  const v = new THREE.Vector3(0, 0, 1).applyQuaternion(pivot.quaternion);
  const yaw = Math.atan2(v.x, v.z);
  let dy = yaw - last.yaw; dy = Math.atan2(Math.sin(dy), Math.cos(dy));
  const dp = pivot.position.clone().sub(last.pos);
  selectedPanels().forEach(p => {
    if (Math.abs(dy) > 1e-7) {
      const rx = p.x - pivot.position.x, rz = p.z - pivot.position.z;
      p.x = pivot.position.x + rx * Math.cos(dy) + rz * Math.sin(dy);
      p.z = pivot.position.z - rx * Math.sin(dy) + rz * Math.cos(dy);
      p.azimuth = wrap360(p.azimuth - dy / RAD);
    }
    p.x += dp.x; p.z += dp.z;
    if (mode === 'translate' && sel.size === 1) snapPanelWithGuides(p);
    else {
      const pt = S.roof.parapetThickness + 0.12;
      p.x = clamp(p.x, -S.roof.width / 2 + pt, S.roof.width / 2 - pt);
      p.z = clamp(p.z, -S.roof.depth / 2 + pt, S.roof.depth / 2 - pt);
    }
    placePanel(p);
  });
  last.yaw = yaw; last.pos.copy(pivot.position);
  syncUI(true); runLive();
});

/* ------------------------------------------------------------- picking */
const ray = new THREE.Raycaster();
let downPos = null;
canvas.addEventListener('pointerdown', e => { downPos = [e.clientX, e.clientY]; });
canvas.addEventListener('pointerup', e => {
  if (!downPos) return;
  const moved = Math.hypot(e.clientX - downPos[0], e.clientY - downPos[1]) > 4; downPos = null;
  if (moved || tc.dragging || tc.axis) return;
  const r = canvas.getBoundingClientRect();
  ray.setFromCamera(new THREE.Vector2(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1), camera);

  const pickables = [...[...panelMap.values()].map(x => x.mesh), ...obstacleMeshes, ...treeMeshes, ...propMeshes];
  const hit = ray.intersectObjects(pickables, false)[0];
  if (hit) {
    const ud = hit.object.userData;
    if (ud.id) {
      selObject = null;
      if (e.shiftKey) sel.has(ud.id) ? sel.delete(ud.id) : sel.add(ud.id);
      else { sel.clear(); sel.add(ud.id); }
    } else if (ud.treeId) {
      sel.clear();
      selObject = { kind: 'tree', id: ud.treeId };
    } else if (ud.obstacle) {
      sel.clear();
      selObject = { kind: 'obstacle', id: ud.obstacle };
    } else if (ud.propId) {
      sel.clear();
      selObject = { kind: 'prop', id: ud.propId };
    }
  } else if (!e.shiftKey) {
    sel.clear(); selObject = null;
  }
  paintSelection(); updatePivot(); syncUI();
});

/* ------------------------------------------------------------ sun, moon & season */
function tz() { return nz($('tz').value, 5.5); }
function dateParts() { const [y, m, d] = $('date').value.split('-').map(Number); return { y, m, d }; }
function msAt(hour, parts = dateParts()) { return Date.UTC(parts.y, parts.m - 1, parts.d) + (hour - tz()) * 3600000; }
function fmtHour(h) {
  const hh24 = Math.floor(h) % 24, mm = Math.round((h - Math.floor(h)) * 60) % 60;
  const suf = hh24 >= 12 ? 'PM' : 'AM', h12 = hh24 % 12 || 12;
  return `${h12}:${String(mm).padStart(2, '0')} ${suf}`;
}

function rebuildSunPath() {
  const lat = nz($('lat').value, 8.5), lon = nz($('lon').value, 77), pts = [], mpts = [];
  for (let h = 0; h <= 24; h += 0.25) {
    const s = sunPosition(msAt(h), lat, lon);
    if (s.alt > 0) pts.push(sunVector(s.alt, s.az).multiplyScalar(25));
    const mn = moonPosition(msAt(h), lat, lon);
    if (mn.alt > 0) mpts.push(sunVector(mn.alt, mn.az).multiplyScalar(25));
  }
  sunPathLine.geometry.dispose(); sunPathLine.geometry = new THREE.BufferGeometry().setFromPoints(pts);
  moonPathLine.geometry.dispose(); moonPathLine.geometry = new THREE.BufferGeometry().setFromPoints(mpts);
  moonPathLine.computeLineDistances();
}
let curSun = { alt: 0.5, az: 3 };
function updateSun() {
  const h = +$('hour').value;
  const lat = nz($('lat').value, 8.5), lon = nz($('lon').value, 77);
  const ms = msAt(h), s = sunPosition(ms, lat, lon), mn = moonPosition(ms, lat, lon);
  curSun = s;
  const v = sunVector(s.alt, s.az), mv = sunVector(mn.alt, mn.az);
  const up = s.alt > 0, moonUp = mn.alt > 0;

  sunLight.visible = up;
  sunLight.position.copy(v).multiplyScalar(68); sunLight.target.position.set(0, 0, 0); sunLight.target.updateMatrixWorld();
  sunLight.intensity = up ? 2.6 * clamp(Math.sin(s.alt) * 3, 0.18, 1) : 0;
  const golden = clamp(1 - Math.sin(Math.max(0, s.alt)) * 4.5, 0, 1);
  sunLight.color.setRGB(1.0, 0.95 - golden * 0.24, 0.82 - golden * 0.42);
  const isInRoom = S.environmentType === 'indoor_room';
  sunMarker.position.copy(v).multiplyScalar(25); sunMarker.visible = up && !isInRoom;

  const nightAmt = clamp(-Math.sin(s.alt) * 5 + 0.3, 0, 1);
  moonMarker.position.copy(mv).multiplyScalar(25); moonMarker.visible = moonUp && !isInRoom;
  moonLight.visible = moonUp && nightAmt > 0.15;
  moonLight.position.copy(mv).multiplyScalar(65); moonLight.target.position.set(0, 0, 0); moonLight.target.updateMatrixWorld();
  moonLight.intensity = moonUp ? 0.65 * nightAmt * clamp(Math.sin(mn.alt) * 3, 0.25, 1) : 0;

  hemi.intensity = up ? (0.35 + 0.45 * clamp(Math.sin(s.alt) * 3, 0, 1)) : (0.14 + 0.1 * (moonUp ? 1 : 0));
  hemi.color.setHex(up ? 0xbfd8ff : 0x45608a);

  const dayK = clamp(Math.sin(s.alt) * 3.8 + 0.15, 0, 1);
  const duskK = clamp(1 - Math.abs(s.alt / RAD) / 14, 0, 1);
  skyUniforms.uTop.value.setRGB(0.03 + 0.15 * dayK, 0.05 + 0.36 * dayK, 0.11 + 0.64 * dayK);
  skyUniforms.uHorizon.value.setRGB(0.07 + 0.55 * dayK + 0.36 * duskK, 0.10 + 0.68 * dayK + 0.08 * duskK, 0.18 + 0.72 * dayK - 0.08 * duskK);
  skyUniforms.uSunDir.value.copy(v);
  skyUniforms.uSunVis.value = up ? 1.0 : duskK * 0.5;
  starMat.opacity = nightAmt * 0.92;
  starField.visible = nightAmt > 0.05 && skyDome.visible;

  const lampOn = clamp((0.12 - Math.sin(s.alt)) * 4.5, 0, 1);
  sharedWinMat.emissiveIntensity = lampOn * 0.95;
  nightLampMats.forEach(m => { m.emissiveIntensity = lampOn * 1.8; });
  nightPointLights.forEach(pl => { pl.intensity = lampOn * 5.5; });

  $('time-label').textContent = fmtHour(h);
  $('sun-info').textContent = up
    ? `☀ ${(s.alt / RAD).toFixed(0)}° alt`
    : (moonUp ? `☾ Moon ${(mn.alt / RAD).toFixed(0)}°` : '★ Night');
  if (!lcDrivingSun && up) setSunElevationFrom3D(s.alt / RAD);
  runLive();
}

/* --------------------------------------------------------- shading & insights */
const rc = new THREE.Raycaster();
function occluders() { return [...parapetMeshes, ...obstacleMeshes, ...roofMeshes, ...treeMeshes, ...neighborMeshes, ...[...panelMap.values()].map(e => e.mesh)]; }
function buildSamples(nu, nv) {
  scene3.updateMatrixWorld(true);
  return S.panels.map(p => {
    const m = panelMap.get(p.id).mesh, pts = [];
    for (let i = 0; i < nu; i++) for (let j = 0; j < nv; j++)
      pts.push(m.localToWorld(new THREE.Vector3(((i + 0.5) / nu - 0.5) * p.width, 0.022, ((j + 0.5) / nv - 0.5) * p.length)));
    return { p, pts, n: new THREE.Vector3(0, 1, 0).transformDirection(m.matrixWorld) };
  });
}
function litFraction(sm, sv, occ) {
  let lit = 0; rc.far = 100; rc.set(new THREE.Vector3(), sv);
  for (const pt of sm.pts) { rc.ray.origin.copy(pt).addScaledVector(sm.n, 0.015); rc.ray.direction.copy(sv); if (!rc.intersectObjects(occ, false).length) lit++; }
  return lit / sm.pts.length;
}
function panelEff(p, fallbackEff) {
  return p.wattage ? clamp(p.wattage / (p.width * p.length * 1000), 0.1, 0.32) : fallbackEff;
}
function pvPower(sm, sv, sky, lit, eff, pr) {
  const p = sm.p, cos = sm.n.dot(sv);
  const direct = cos > 0 ? sky.dni * cos * lit : 0;
  const diffuse = sky.dhi * (1 + Math.cos(p.tilt * RAD)) / 2;
  return (direct + diffuse) * p.width * p.length * panelEff(p, eff) * pr;
}
function params() { return { eff: nz($('eff').value, 0.2), pr: nz($('pr').value, 0.82), clear: nz($('clear').value, 0.8), lat: nz($('lat').value, 8.5), lon: nz($('lon').value, 77) }; }

function compassQuadrant(x, z) {
  const ns = z < -1 ? 'North' : (z > 1 ? 'South' : '');
  const ew = x > 1 ? 'East' : (x < -1 ? 'West' : '');
  return [ns, ew].filter(Boolean).join('-') || 'center';
}

function buildPlainEnglishInsights(dayRes) {
  const box = $('insights');
  if (!S.panels.length) { box.innerHTML = ''; return; }
  const P = params(), parts = dateParts();
  const samples = buildSamples(2, 3);
  const treeHits = new Map(), obsHits = new Map(), morningShade = new Set(), afternoonShade = new Set();

  // Attribute shading to specific trees & obstacles
  for (const h of [8.5, 10, 14, 16]) {
    const s = sunPosition(msAt(h, parts), P.lat, P.lon);
    if (s.alt <= 0.05) continue;
    const sv = sunVector(s.alt, s.az);
    samples.forEach(sm => {
      if (sm.n.dot(sv) <= 0) return;
      for (const pt of sm.pts) {
        rc.ray.origin.copy(pt).addScaledVector(sm.n, 0.02); rc.ray.direction.copy(sv);
        const hits = rc.intersectObjects([...treeMeshes, ...obstacleMeshes], false);
        if (hits.length) {
          const ud = hits[0].object.userData;
          if (ud.treeId) treeHits.set(ud.treeId, (treeHits.get(ud.treeId) || 0) + 1);
          if (ud.obstacle) obsHits.set(ud.obstacle, (obsHits.get(ud.obstacle) || 0) + 1);
          (h < 12 ? morningShade : afternoonShade).add(sm.p.id);
        }
      }
    });
  }

  const cards = [];
  const totalLoss = dayRes.totalClear > 0 ? (1 - dayRes.total / dayRes.totalClear) * 100 : 0;
  const dailyHomePct = Math.min(180, Math.round((dayRes.total / 12) * 100));
  const monthlyRs = Math.round(dayRes.total * 30 * 7);
  cards.push(`<div class="insight-card good">💡 Covers ~<strong>${dailyHomePct}%</strong> of a typical 3BHK home's daily usage (~12 kWh/day) — est. <strong>₹${monthlyRs.toLocaleString('en-IN')}/month</strong> savings.</div>`);

  let topCulprit = null;
  treeHits.forEach((cnt, id) => { if (!topCulprit || cnt > topCulprit.cnt) topCulprit = { kind: 'tree', id, cnt }; });
  obsHits.forEach((cnt, id) => { if (!topCulprit || cnt > topCulprit.cnt) topCulprit = { kind: 'obstacle', id, cnt }; });

  const shadedPanels = dayRes.per.filter(x => x.kwhClear > 0 && (1 - x.kwh / x.kwhClear) > 0.08);
  const recoverable = shadedPanels.reduce((a, x) => a + (x.kwhClear - x.kwh), 0);

  if (topCulprit && recoverable > 0.15) {
    const obj = topCulprit.kind === 'tree' ? S.trees.find(t => t.id === topCulprit.id) : S.obstacles.find(o => o.id === topCulprit.id);
    const name = topCulprit.kind === 'tree' ? `${obj?.kind === 'palm' ? 'palm ' : ''}tree` : (obj?.type || 'obstacle').replace('_', ' ');
    const where = obj ? compassQuadrant(obj.x, obj.z) : 'nearby';
    const when = afternoonShade.size >= morningShade.size ? 'afternoon' : 'morning';
    const tip = topCulprit.kind === 'tree' ? 'Trimming it or moving those shaded panels away' : 'Shifting those panels clear of its shadow';
    cards.push(`<div class="insight-card warn">⚠️ The <strong>${name}</strong> on the <strong>${where}</strong> side blocks ${when} sun on ${shadedPanels.length} panel(s). ${tip} could gain ~<strong>${recoverable.toFixed(1)} kWh/day</strong>.</div>`);
  } else if (totalLoss < 5) {
    cards.push(`<div class="insight-card good">✅ Great placement! Less than ${totalLoss.toFixed(0)}% shading across the entire array.</div>`);
  } else {
    cards.push(`<div class="insight-card warn">⚠️ ${shadedPanels.length} panel(s) lose ~${totalLoss.toFixed(0)}% energy to parapet/row shadows. Try spacing rows or clicking "Auto-Optimize Tilt & Layout".</div>`);
  }
  box.innerHTML = cards.join('');
}

function simulateDay(parts, { nu = 4, nv = 6, step = 0.5 } = {}) {
  const P = params(), occ = occluders(), samples = buildSamples(nu, nv);
  const per = S.panels.map(p => ({ id: p.id, kwh: 0, kwhClear: 0 })), curve = [];
  for (let t = 0; t < 24; t += step) {
    const mid = t + step / 2, s = sunPosition(msAt(mid, parts), P.lat, P.lon);
    let tot = 0, totC = 0;
    if (s.alt > 0.01) {
      const sv = sunVector(s.alt, s.az), sky = clearSky(s.alt, P.clear);
      samples.forEach((sm, i) => {
        const lit = sm.n.dot(sv) > 0 ? litFraction(sm, sv, occ) : 0;
        const w = pvPower(sm, sv, sky, lit, P.eff, P.pr), wc = pvPower(sm, sv, sky, 1, P.eff, P.pr);
        per[i].kwh += w * step / 1000; per[i].kwhClear += wc * step / 1000; tot += w; totC += wc;
      });
    }
    curve.push({ t: mid, p: tot / 1000, pc: totC / 1000 });
  }
  return { per, curve, total: per.reduce((a, x) => a + x.kwh, 0), totalClear: per.reduce((a, x) => a + x.kwhClear, 0) };
}
function simulateYear(opts = { nu: 3, nv: 4, step: 1 }) {
  const dim = [31, 28.25, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31], y = dateParts().y, monthly = [];
  let total = 0, totalClear = 0;
  for (let m = 1; m <= 12; m++) { const r = simulateDay({ y, m, d: 15 }, opts); monthly.push(r.total * dim[m - 1]); total += r.total * dim[m - 1]; totalClear += r.totalClear * dim[m - 1]; }
  return { monthly, total, totalClear };
}

function rebuild3DLabels() {
  const wrap = $('hud-labels');
  if (!wrap) return;
  wrap.innerHTML = '';
  pinAnchors.forEach(a => {
    const el = document.createElement('div');
    el.className = 'pin3d ' + (a.kind === 'hw' ? 'hw' : '');
    el.innerHTML = `<div class="pin3d-top"><span class="pin3d-dot"></span><span>${a.title}</span></div><div class="pin3d-sub">${a.sub}</div>`;
    if (a.kind === 'panel') {
      el.onclick = () => { sel.clear(); sel.add(a.id); selObject = null; paintSelection(); updatePivot(); syncUI(); };
    }
    wrap.appendChild(el);
    a.el = el;
  });
}

function update3DLabels() {
  const wrap = $('hud-labels');
  if (!wrap || !labelsEnabled || layerMode === 'sightline') return;
  const r = $('stage').getBoundingClientRect();
  if (!r.width || !r.height) return;
  const tel = getLastLuminousTelemetry();
  const irrList = tel?.irrList || [];
  const modV = tel && tel.nSeries ? (tel.vMp / tel.nSeries) : 18.6;

  pinAnchors.forEach(a => {
    if (!a.el) return;
    _projVec.copy(a.pos).project(camera);
    if (_projVec.z > 1 || _projVec.z < -1) { a.el.style.display = 'none'; return; }
    const x = (_projVec.x * 0.5 + 0.5) * r.width;
    const y = (-_projVec.y * 0.5 + 0.5) * r.height;
    if (x < -40 || x > r.width + 40 || y < 10 || y > r.height - 60) { a.el.style.display = 'none'; return; }
    a.el.style.display = 'block';
    a.el.style.transform = `translate3d(${Math.round(x)}px, ${Math.round(y)}px, 0) translate(-50%, -100%)`;

    if (a.kind === 'panel' && irrList.length) {
      const g = irrList[a.idx % irrList.length] ?? 1000;
      const vCell = g < 360 ? -0.7 : (modV * clamp(g / 1000, 0.72, 1.03));
      const subEl = a.el.querySelector('.pin3d-sub');
      if (subEl) subEl.textContent = `${g} W/m² · ${vCell.toFixed(1)}V`;
      a.el.className = 'pin3d ' + (g >= 850 ? '' : (g >= 450 ? 'warn' : 'fault'));
    } else if (a.title === 'Weather Station' && irrList.length) {
      const meanG = Math.round(irrList.reduce((acc, xVal) => acc + xVal, 0) / irrList.length);
      const subEl = a.el.querySelector('.pin3d-sub');
      if (subEl) subEl.textContent = `Online · ${meanG} W/m²`;
    }
  });
}

/* ----------------------------------------------------------------- live KPI */
let liveQueued = false;
function runLive() { if (liveQueued) return; liveQueued = true; requestAnimationFrame(() => { liveQueued = false; liveNow(); }); }
function liveNow() {
  const el = $('live');
  if (!S.panels.length) { el.innerHTML = 'No panels yet'; return; }
  const P = params(), s = curSun;
  const kwp = S.panels.reduce((a, p) => a + (p.wattage || p.width * p.length * P.eff * 1000), 0) / 1000;
  if (s.alt <= 0.01) {
    panelHealthMap.clear(); paintSelection();
    el.innerHTML = `<b>0.00 kW</b><br>Nighttime · ${S.panels.length} panels (${kwp.toFixed(1)} kWp)`;
    return;
  }
  const sv = sunVector(s.alt, s.az), sky = clearSky(s.alt, P.clear), occ = occluders(), samples = buildSamples(3, 4);
  let w = 0, wc = 0;
  samples.forEach(sm => {
    const lit = sm.n.dot(sv) > 0 ? litFraction(sm, sv, occ) : 0;
    panelHealthMap.set(sm.p.id, lit);
    w += pvPower(sm, sv, sky, lit, P.eff, P.pr); wc += pvPower(sm, sv, sky, 1, P.eff, P.pr);
  });
  paintSelection();
  const sunPct = wc > 0 ? Math.round((w / wc) * 100) : 100;
  const tel = getLastLuminousTelemetry();
  const isFault = (tel?.lossPct || 0) >= 8 || sunPct < 80;
  const busV = tel ? tel.vMp.toFixed(1) : '0.0';
  const effPct = tel ? Math.max(0, 100 - tel.lossPct).toFixed(1) : '98.2';
  el.innerHTML =
    `<div class="live-det"><span>● DETECTION ACTIVE</span><span class="live-pill ${isFault ? 'fault' : ''}">${isFault ? 'ALERT' : 'NOMINAL'}</span></div>` +
    `<b>${(w / 1000).toFixed(2)} kW</b> right now<br>${sunPct}% unshaded sun · ${kwp.toFixed(2)} kWp` +
    `<div class="live-grid"><div><span>BUS V</span><strong>${busV} V</strong></div><div><span>EFFICIENCY</span><strong>${effPct}%</strong></div></div>`;
  if (!$('lc-drawer').classList.contains('hidden')) {
    syncLuminousScene({ scene: S, selIds: [...sel], meta: lastReconMeta, healthMap: panelHealthMap });
  }
}

/* ------------------------------------------------------------- results UI */
function drawCurve(curve) {
  const c = $('chart'), g = c.getContext('2d'), W = c.width, H = c.height, pad = 26;
  g.clearRect(0, 0, W, H); g.fillStyle = '#8da0b6'; g.font = '10px sans-serif';
  const mx = Math.max(0.1, ...curve.map(p => p.pc)) * 1.1;
  const X = t => pad + (t / 24) * (W - pad - 6), Y = v => H - 18 - (v / mx) * (H - 30);
  g.strokeStyle = '#263243'; for (let h = 0; h <= 24; h += 6) { g.beginPath(); g.moveTo(X(h), 6); g.lineTo(X(h), H - 18); g.stroke(); g.fillText(h + 'h', X(h) - 6, H - 5); }
  g.fillText(mx.toFixed(1) + ' kW', 2, 12);
  g.setLineDash([4, 3]); g.strokeStyle = '#8da0b6'; g.beginPath(); curve.forEach((p, i) => i ? g.lineTo(X(p.t), Y(p.pc)) : g.moveTo(X(p.t), Y(p.pc))); g.stroke(); g.setLineDash([]);
  g.fillStyle = '#f5a62366'; g.strokeStyle = '#f5a623'; g.beginPath(); g.moveTo(X(curve[0].t), Y(0)); curve.forEach(p => g.lineTo(X(p.t), Y(p.p))); g.lineTo(X(curve.at(-1).t), Y(0)); g.closePath(); g.fill(); g.stroke();
}
function drawBars(monthly) {
  const c = $('chart'), g = c.getContext('2d'), W = c.width, H = c.height; g.clearRect(0, 0, W, H);
  const mx = Math.max(...monthly) * 1.1 || 1, bw = (W - 20) / 12; g.font = '10px sans-serif';
  monthly.forEach((v, i) => { const h = (v / mx) * (H - 34); g.fillStyle = '#f5a623'; g.fillRect(10 + i * bw + 2, H - 18 - h, bw - 4, h); g.fillStyle = '#8da0b6'; g.fillText('JFMAMJJASOND'[i], 10 + i * bw + bw / 2 - 3, H - 5); });
  g.fillText('kWh / month (max ' + mx.toFixed(0) + ')', 4, 11);
}
function showDay(r) {
  const sunScore = r.totalClear > 0 ? Math.round((r.total / r.totalClear) * 100) : 100;
  $('kpi').innerHTML = `<div><b>${r.total.toFixed(1)} kWh</b><span>estimated today</span></div><div><b>${sunScore}%</b><span>unshaded sunlight</span></div>`;
  drawCurve(r.curve);
  r.per.forEach(x => { if (x.kwhClear > 0) panelHealthMap.set(x.id, x.kwh / x.kwhClear); });
  paintSelection();
  buildPlainEnglishInsights(r);
  $('results').innerHTML = '<table><thead><tr><th>Panel</th><th>kWh</th><th>Sun Health</th></tr></thead><tbody>' +
    r.per.map(x => `<tr data-id="${x.id}" class="${sel.has(x.id) ? 'sel' : ''}"><td>${x.id}</td><td>${x.kwh.toFixed(2)}</td><td>${x.kwhClear > 0 ? Math.round((x.kwh / x.kwhClear) * 100) : 100}%</td></tr>`).join('') + '</tbody></table>';
  $('results').querySelectorAll('tr[data-id]').forEach(tr => tr.onclick = ev => { const id = tr.dataset.id; if (!ev.shiftKey) sel.clear(); sel.has(id) ? sel.delete(id) : sel.add(id); paintSelection(); updatePivot(); syncUI(); });
}
function showYear(r) {
  const monthlyRs = Math.round((r.total / 12) * 7);
  const homePct = Math.min(180, Math.round((r.total / (365 * 12)) * 100));
  $('kpi').innerHTML = `<div><b>${Math.round(r.total).toLocaleString()}</b><span>kWh / year</span></div><div><b>₹${monthlyRs.toLocaleString('en-IN')}</b><span>est. savings / month</span></div>`;
  $('insights').innerHTML = `<div class="insight-card good">🏡 Generates enough energy to cover ~<strong>${homePct}%</strong> of an average 3BHK home's annual electricity (~12 kWh/day) and offsets ~<strong>${(r.total * 0.00082).toFixed(1)} tons</strong> CO₂/yr.</div>`;
  drawBars(r.monthly); $('results').innerHTML = '';
}
const setStatus = (t, cls = '') => { const s = $('status'); s.textContent = t; s.className = 'status ' + cls; };

/* ----------------------------------------------------------- optimization & autofill */
async function optimize() {
  const targets = S.panels; if (!targets.length) return setStatus('Add or auto-fill panels first.', 'err');
  snapshot();
  const yearMode = $('opt-obj').value === 'year';
  let best = { e: -1, tilt: 0, az: 180 }, n = 0; const tilts = [0, 5, 10, 15, 20, 25, 30, 35], azs = [135, 150, 165, 180, 195, 210, 225];
  const lat = nz($('lat').value, 8.5), azCenter = lat >= 0 ? 180 : 0, total = tilts.length * azs.length;
  $('btn-opt').disabled = true;
  for (const t of tilts) for (const a of azs) {
    targets.forEach(p => { p.tilt = t; p.azimuth = wrap360(a - 180 + azCenter); placePanel(p); });
    const e = yearMode ? simulateYear({ nu: 2, nv: 3, step: 1 }).total : simulateDay(dateParts(), { nu: 2, nv: 3, step: 1 }).total;
    if (e > best.e) best = { e, tilt: t, az: wrap360(a - 180 + azCenter) };
    if (++n % 3 === 0) { setStatus(`Finding best angle… ${Math.round(n / total * 100)}%`); await new Promise(r => setTimeout(r)); }
  }
  targets.forEach(p => { p.tilt = best.tilt; p.azimuth = best.az; placePanel(p); });
  $('btn-opt').disabled = false; syncUI();
  setStatus(`Optimized all panels to ${best.tilt}° tilt facing ${best.az === 180 ? 'South' : best.az + '°'} for maximum annual output.`, 'ok');
  showDay(simulateDay(dateParts()));
  runLive();
}

function autoFillPanels() {
  snapshot();
  const pt = S.roof.parapetThickness + 0.35;
  const w = 1.13, l = 1.95, tilt = S.roof.type === 'flat' ? 16 : (S.roof.pitch || 18);
  const rowStep = l * Math.cos(tilt * RAD) + 0.65;
  const colStep = w + 0.08;
  const hw = S.roof.width / 2 - pt - w / 2, hd = S.roof.depth / 2 - pt - l * 0.5;
  let added = 0;
  for (let z = hd; z >= -hd; z -= rowStep) {
    for (let x = -hw; x <= hw; x += colStep) {
      const blocks = [...S.panels.map(footprint), ...S.obstacles.map(o => ({ x: o.x, z: o.z, w: (o.radius ? o.radius * 2 : o.width) + 0.35, d: (o.radius ? o.radius * 2 : o.depth) + 0.35 })), ...(S.wings || []).map(wg => ({ x: wg.x, z: wg.z, w: wg.width + 0.35, d: wg.depth + 0.35 }))];
      const fp = { x, z, w, d: l * Math.cos(tilt * RAD) + 0.06 };
      if (!blocks.some(b => overlaps(fp, b))) {
        const surf = roofSurfaceAt(x, z);
        S.panels.push({ id: newId(), x: +x.toFixed(2), z: +z.toFixed(2), width: w, length: l, tilt: S.roof.type === 'flat' ? tilt : surf.tilt, azimuth: S.roof.type === 'flat' ? 180 : surf.azimuth, wattage: 450 });
        added++;
        if (added >= 16) break;
      }
    }
    if (added >= 16) break;
  }
  rebuild();
  setStatus(added ? `Added ${added} suggested panel(s) cleanly within roof boundaries.` : 'No open roof space left to auto-fill.', added ? 'ok' : 'err');
}

/* ------------------------------------------------------------ panel ops */
function overlaps(a, b) { return Math.abs(a.x - b.x) < (a.w + b.w) / 2 && Math.abs(a.z - b.z) < (a.d + b.d) / 2; }
function footprint(p) { return { x: p.x, z: p.z, w: p.width, d: p.length * Math.cos(p.tilt * RAD) + 0.05 }; }
function findFreeSpot(w, l, tilt) {
  const fp = { w, d: l * Math.cos(tilt * RAD) + 0.05 }, pt = S.roof.parapetThickness + 0.15;
  const hw = S.roof.width / 2 - pt - w / 2, hd = S.roof.depth / 2 - pt - fp.d / 2;
  const blocks = [...S.panels.map(footprint), ...S.obstacles.map(o => ({ x: o.x, z: o.z, w: (o.radius ? o.radius * 2 : o.width) + 0.3, d: (o.radius ? o.radius * 2 : o.depth) + 0.3 }))];
  for (let z = hd; z >= -hd; z -= 0.25) for (let x = -hw; x <= hw; x += 0.25)
    if (!blocks.some(b => overlaps({ x, z, ...fp }, b))) return { x, z };
  return { x: 0, z: 0 };
}
function newId() { let n = S.panels.length + 1; while (S.panels.some(p => p.id === 'p' + n)) n++; return 'p' + n; }
function addPanel(src) {
  const base = src ? { ...src } : { width: 1.13, length: 1.95, tilt: S.panels.at(-1)?.tilt ?? (S.roof.pitch || 16), azimuth: S.panels.at(-1)?.azimuth ?? 180, wattage: 450 };
  const spot = findFreeSpot(base.width, base.length, base.tilt);
  const surf = roofSurfaceAt(spot.x, spot.z);
  const p = { ...base, id: newId(), x: spot.x, z: spot.z, tilt: S.roof.type !== 'flat' && !src ? surf.tilt : base.tilt, azimuth: S.roof.type !== 'flat' && !src ? surf.azimuth : base.azimuth };
  S.panels.push(p); return p;
}

/* ------------------------------------------------------------ NL Copilot */
const COMPASS = [['north-east', 45], ['north-west', 315], ['south-east', 135], ['south-west', 225], ['northeast', 45], ['northwest', 315], ['southeast', 135], ['southwest', 225], ['north', 0], ['east', 90], ['south', 180], ['west', 270]];
async function localCommand(text) {
  const t = text.toLowerCase(), targets = sel.size ? selectedPanels() : S.panels, done = [];
  if (/optimi[sz]e/.test(t)) { await optimize(); return 'Optimization complete.'; }
  let m;
  if ((m = t.match(/tree.*?(?:taller|shorter|height).*?(\d+(?:\.\d+)?)/))) {
    const delta = /shorter/.test(t) ? -(+m[1]) : +m[1];
    S.trees.forEach(tr => { if (!/palm/.test(t) || tr.kind === 'palm') tr.height = clamp(tr.height + delta, 2, 22); });
    return `Updated tree height by ${delta > 0 ? '+' : ''}${delta} m.`;
  }
  if ((m = t.match(/add\s+(\d+)\s+(?:more\s+)?panels?/))) { const n = Math.min(+m[1], 40); const added = []; for (let i = 0; i < n; i++) added.push(addPanel(S.panels.at(-1))); sel.clear(); added.forEach(p => sel.add(p.id)); done.push(`added ${n} panel(s)`); }
  else if (/(remove|delete)\b/.test(t) && sel.size) { S.panels = S.panels.filter(p => !sel.has(p.id)); sel.clear(); done.push('deleted selection'); }
  if ((m = t.match(/tilt[^0-9-]{0,14}(-?\d+(?:\.\d+)?)/) || t.match(/(\d+(?:\.\d+)?)\s*(?:°|deg(?:rees?)?)\s*tilt/))) { targets.forEach(p => p.tilt = clamp(+m[1], 0, 75)); done.push(`tilt ${m[1]}°`); }
  if ((m = t.match(/azimuth[^0-9]{0,14}(\d+(?:\.\d+)?)/))) { targets.forEach(p => p.azimuth = wrap360(+m[1])); done.push(`azimuth ${m[1]}°`); }
  else if ((m = t.match(/(?:face|facing|point|towards?)\s+(?:the\s+)?([a-z-]+)/))) { const c = COMPASS.find(([k]) => k === m[1]); if (c) { targets.forEach(p => p.azimuth = c[1]); done.push(`facing ${c[0]}`); } }
  return done.length ? 'Applied: ' + done.join(', ') + '.' : null;
}

let backendInfo = { ok: false, geminiConfigured: false };

async function applyPrompt() {
  const text = $('prompt').value.trim(); if (!text) return;
  snapshot();
  const badge = $('copilot-source-badge');
  try {
    setStatus('Copilot is applying your request…');
    const ctx = { roof: S.roof, obstacles: S.obstacles, trees: S.trees, panels: S.panels, selectedPanelIds: [...sel], latitude: nz($('lat').value, 8.5) };
    const res = await fetch('/api/prompt', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ instruction: text, scene: ctx, gemini_key: $('gemini-key').value.trim() })
    });
    if (!res.ok) throw new Error('API ' + res.status + ': ' + (await res.text()).slice(0, 220));
    const j = await res.json();
    if (badge) badge.classList.toggle('hidden', j.source !== 'offline-fallback');

    if (j.action === 'view') {
      const vc = j.viewCommand || j.view;
      if (vc === 'indoor') {
        envAssets = { textures: {}, depthMeshes: [] };
        S = makePreset('indoor'); sel.clear(); selObject = null; panelHealthMap.clear();
        loadLocation(); rebuild(); rebuildDepthMeshes(); setLayerMode('arch'); frameCamera('iso');
        setLuminousScenario('healthy');
      } else if (vc === 'outdoor') {
        envAssets = { textures: {}, depthMeshes: [] };
        S = makePreset('terrace'); sel.clear(); selObject = null; panelHealthMap.clear();
        loadLocation(); rebuild(); rebuildDepthMeshes(); setLayerMode('arch'); updateSun(); frameCamera('iso');
        setLuminousScenario('healthy');
      } else if (vc === 'street') {
        setLayerMode('sightline');
      } else if (vc === 'reset') {
        setLayerMode('arch'); frameCamera('reset');
      }
      syncLuminousScene({ scene: S, selIds: [...sel], meta: lastReconMeta, healthMap: panelHealthMap });
      setStatus(j.message || 'View updated.', 'ok');
      return;
    }

    if (j.panels || j.trees || j.obstacles || j.roof) {
      S = normalizeScene({ ...S, ...j }, S);
      rebuild();
    }
    if (j.action === 'scenario' && j.scenarioId) {
      setLuminousScenario(j.scenarioId);
      runLive();
    } else if (j.action === 'mitigate') {
      triggerLuminousMitigation();
      if (/optimi[sz]e/i.test(text) && S.panels.length) await optimize();
    } else if (j.action === 'reset') {
      setLuminousScenario('healthy');
      runLive();
    } else if (/optimi[sz]e/i.test(text) && j.source === 'offline-fallback') {
      await optimize();
    }
    syncLuminousScene({ scene: S, selIds: [...sel], meta: lastReconMeta, healthMap: panelHealthMap });
    setStatus(j.message || 'Done.', 'ok');
  } catch (e) {
    const msg = await localCommand(text);
    if (msg) {
      if (badge) badge.classList.remove('hidden');
      rebuild(); setStatus(msg, 'ok');
    } else {
      setStatus(String(e.message || e), 'err');
    }
  }
}

/* ------------------------------------------------------ photo → 3D */
const uploadedPhotos = [];
let photoCounter = 1;
function guessViewFromName(name, idx) {
  const n = name.toLowerCase();
  if (/top|aerial|drone|roof|plan/.test(n)) return 'top';
  if (/front|street|facade/.test(n)) return 'front';
  if (/side|left|right/.test(n)) return 'side';
  if (/back|rear/.test(n)) return 'back';
  return idx === 0 ? 'auto' : 'auto';
}
function renderPhotoList() {
  const list = $('photo-list'); list.innerHTML = '';
  uploadedPhotos.forEach(item => {
    const card = document.createElement('div'); card.className = 'photo-card';
    const img = document.createElement('img'); img.src = item.url; img.alt = item.file.name;
    const bar = document.createElement('div'); bar.className = 'photo-bar';
    const selEl = document.createElement('select');
    [['auto', 'Auto'], ['rooftop', 'Rooftop'], ['front', 'Front'], ['side', 'Side'], ['back', 'Back'], ['top', 'Top/Aerial']].forEach(([val, lbl]) => {
      const o = document.createElement('option'); o.value = val; o.textContent = lbl; if (item.view === val) o.selected = true; selEl.appendChild(o);
    });
    selEl.onchange = () => { item.view = selEl.value; };
    const rm = document.createElement('button'); rm.textContent = '×';
    rm.onclick = () => { URL.revokeObjectURL(item.url); const i = uploadedPhotos.indexOf(item); if (i >= 0) uploadedPhotos.splice(i, 1); renderPhotoList(); };
    bar.append(selEl, rm); card.append(img, bar); list.appendChild(card);
  });
}
function addFiles(fileList) {
  Array.from(fileList || []).forEach(file => {
    if (!file.type.startsWith('image/')) return;
    uploadedPhotos.push({ id: photoCounter++, file, url: URL.createObjectURL(file), view: guessViewFromName(file.name, uploadedPhotos.length) });
  });
  renderPhotoList();
  if (uploadedPhotos.length) setStatus(`${uploadedPhotos.length} photo(s) ready — click "Generate 3D Roof from Photos".`, 'ok');
}
$('img-multi').addEventListener('change', e => { addFiles(e.target.files); e.target.value = ''; });
const dz = $('drop-zone');
['dragenter', 'dragover'].forEach(ev => dz.addEventListener(ev, e => { e.preventDefault(); dz.classList.add('drag'); }));
['dragleave', 'drop'].forEach(ev => dz.addEventListener(ev, e => { e.preventDefault(); dz.classList.remove('drag'); }));
dz.addEventListener('drop', e => addFiles(e.dataTransfer?.files));

async function checkBackend() {
  const badge = $('backend-badge');
  try {
    const r = await fetch('/api/health'); if (!r.ok) throw new Error();
    const d = await r.json(); backendInfo = d;
    if (d.geminiConfigured) {
      badge.className = 'badge ok';
      badge.textContent = 'AI Ready (Gemini)';
    } else if (d.localAiAvailable === false) {
      badge.className = 'badge warn';
      badge.textContent = 'Add Gemini Key';
    } else {
      badge.className = 'badge ok';
      badge.textContent = d.modelsLoaded ? 'Offline AI Ready' : 'AI Warming Up…';
    }
    if (d.localAiAvailable !== false && !d.modelsLoaded) setTimeout(checkBackend, 2500);
  } catch {
    badge.className = 'badge warn'; badge.textContent = 'Offline Mode';
  }
}

async function compressPhotoForUpload(file, maxSide = 1280, quality = 0.86) {
  if (!file || (file.size <= 450 * 1024 && file.type === 'image/jpeg')) return file;
  try {
    const bmp = await createImageBitmap(file);
    const scale = Math.min(1, maxSide / Math.max(bmp.width, bmp.height));
    const w = Math.max(16, Math.round(bmp.width * scale));
    const h = Math.max(16, Math.round(bmp.height * scale));
    const cv = document.createElement('canvas'); cv.width = w; cv.height = h;
    cv.getContext('2d').drawImage(bmp, 0, 0, w, h);
    bmp.close();
    const blob = await new Promise(res => cv.toBlob(res, 'image/jpeg', quality));
    if (!blob || (scale === 1 && blob.size >= file.size)) return file;
    const base = (file.name || 'photo').replace(/\.[^.]+$/, '');
    return new File([blob], `${base}.jpg`, { type: 'image/jpeg' });
  } catch {
    return file;
  }
}

async function reconstructLocalAI() {
  if (!uploadedPhotos.length) return setStatus('Upload at least one house or rooftop photo first.', 'err');
  $('btn-recon').disabled = true;
  setStatus('Preparing photos & building your 3D environment…');
  try {
    const fd = new FormData(), views = [];
    const prepared = await Promise.all(uploadedPhotos.map(item => compressPhotoForUpload(item.file)));
    uploadedPhotos.forEach((item, idx) => { fd.append('photos', prepared[idx]); views.push(item.view); });
    fd.append('views', JSON.stringify(views));
    fd.append('known_width', String(nz($('known-w').value, 0)));
    fd.append('roof_hint', $('roof-hint').value);
    fd.append('include_depth_mesh', String($('use-depth').checked));
    fd.append('engine', $('recon-engine').value);
    const gkey = $('gemini-key').value.trim(); if (gkey) fd.append('gemini_key', gkey);

    snapshot();
    const res = await fetch('/api/reconstruct', { method: 'POST', body: fd });
    if (!res.ok) throw new Error('Server ' + res.status + ': ' + (await res.text()).slice(0, 240));
    const data = await res.json();
    envAssets = { textures: data.textures || {}, depthMeshes: data.depthMeshes || [] };
    lastReconMeta = data.meta || null;
    S = normalizeScene(data, S);
    sel.clear(); selObject = null; panelHealthMap.clear();
    rebuild(); rebuildDepthMeshes();
    const genericPhoto = envAssets.depthMeshes.length > 0 && S.props.length < 2 && S.panels.length === 0 && S.environmentType !== 'rooftop';
    if (genericPhoto) {
      setLayerMode('depth');
    } else {
      setLayerMode('arch');
      frameCamera('iso');
    }
    const envLabel = { indoor_room: '3D room/hall', rooftop: '3D rooftop', exterior_house: '3D house & yard', ground_field: '3D ground site' }[S.environmentType] || '3D scene';
    const via = data.meta?.provider === 'gemini' ? 'Gemini Vision' : 'Local 3D AI';
    setStatus(`Built ${envLabel} via ${via} (${S.props.length} objects, ${S.panels.length} panels, ${S.openings.length} openings). Use "🧊 3D Photo Model" for the sculpted photo relief.`, 'ok');
    syncLuminousScene({ scene: S, selIds: [...sel], meta: lastReconMeta, healthMap: panelHealthMap });
    if (uploadedPhotos[0]?.url) setUploadedPhotoPVFromUrl(uploadedPhotos[0].url, lastReconMeta);
    if (S.environmentType !== 'indoor_room' || S.panels.length > 0) goStep(2);
  } catch (e) { setStatus(String(e.message || e), 'err'); }
  $('btn-recon').disabled = false;
}

/* --------------------------------------------------------------- Wizard & UI sync */
function goStep(n) {
  document.querySelectorAll('.wstep').forEach(b => {
    const s = +b.dataset.step;
    b.classList.toggle('on', s === n);
    b.classList.toggle('done', s < n);
  });
  document.querySelectorAll('.step-pane').forEach(p => p.classList.toggle('on', p.id === 'step-' + n));
  if (n === 3 && S.panels.length) showDay(simulateDay(dateParts()));
}
document.querySelectorAll('.wstep').forEach(b => b.onclick = () => goStep(+b.dataset.step));
document.querySelectorAll('[data-next]').forEach(b => b.onclick = () => goStep(+b.dataset.next));

let jsonFocus = false;
function syncUI(light = false) {
  const insp = $('inspector');
  const ps = selectedPanels();
  if (ps.length) {
    insp.classList.remove('hidden');
    $('insp-panel-fields').classList.remove('hidden');
    $('insp-obj-fields').classList.add('hidden');
    $('insp-title').textContent = ps.length === 1 ? `Solar Panel (${ps[0].id})` : `${ps.length} Panels Selected`;
    $('s-tilt').value = clamp(ps[0].tilt, 0, 85); $('o-tilt').textContent = Math.round(ps[0].tilt);
    $('s-az').value = ps[0].azimuth; $('o-az').textContent = Math.round(ps[0].azimuth);
    $('s-watt').value = String(ps[0].wattage || 450);
  } else if (selObject) {
    const obj = selObject.kind === 'tree'
      ? S.trees.find(t => t.id === selObject.id)
      : (selObject.kind === 'prop' ? S.props.find(p => p.id === selObject.id) : S.obstacles.find(o => o.id === selObject.id));
    if (obj) {
      insp.classList.remove('hidden');
      $('insp-panel-fields').classList.add('hidden');
      $('insp-obj-fields').classList.remove('hidden');
      $('insp-title').textContent = selObject.kind === 'tree'
        ? `Tree (${obj.kind || 'broadleaf'})`
        : `${selObject.kind === 'prop' ? 'Object' : 'Obstacle'} (${String(obj.type).replace('_', ' ')})`;
      $('s-obj-h').value = obj.height; $('o-obj-h').textContent = obj.height.toFixed(1);
      const dist = Math.hypot(obj.x, obj.z);
      $('s-obj-d').value = clamp(dist, 1, 25); $('o-obj-d').textContent = dist.toFixed(1);
    } else insp.classList.add('hidden');
  } else {
    insp.classList.add('hidden');
  }

  if (!jsonFocus && !light) $('json').value = JSON.stringify(S, null, 1);
  $('results').querySelectorAll('tr[data-id]').forEach(tr => tr.classList.toggle('sel', sel.has(tr.dataset.id)));
  syncLuminousScene({ scene: S, selIds: [...sel], meta: lastReconMeta, healthMap: panelHealthMap });
}

$('insp-close').onclick = () => { sel.clear(); selObject = null; paintSelection(); updatePivot(); syncUI(); };
['tilt', 'az'].forEach(k => {
  const el = $('s-' + k);
  el.addEventListener('pointerdown', snapshot);
  el.addEventListener('input', () => {
    selectedPanels().forEach(p => { if (k === 'tilt') p.tilt = +el.value; else p.azimuth = +el.value; placePanel(p); });
    $('o-' + k).textContent = el.value; runLive();
  });
  el.addEventListener('change', () => syncUI());
});
$('s-watt').addEventListener('change', () => {
  snapshot();
  const w = +$('s-watt').value;
  selectedPanels().forEach(p => p.wattage = w);
  syncUI(); runLive();
});
document.querySelectorAll('[data-az]').forEach(b => b.onclick = () => {
  snapshot();
  const az = +b.dataset.az;
  selectedPanels().forEach(p => { p.azimuth = az; placePanel(p); });
  syncUI(); runLive();
});

function activeSelectedObject() {
  if (!selObject) return null;
  if (selObject.kind === 'tree') return S.trees.find(t => t.id === selObject.id);
  if (selObject.kind === 'prop') return S.props.find(p => p.id === selObject.id);
  return S.obstacles.find(o => o.id === selObject.id);
}
$('s-obj-h').addEventListener('pointerdown', snapshot);
$('s-obj-h').addEventListener('input', () => {
  const obj = activeSelectedObject(); if (!obj) return;
  obj.height = +$('s-obj-h').value;
  $('o-obj-h').textContent = obj.height.toFixed(1);
  rebuild();
});
$('s-obj-d').addEventListener('pointerdown', snapshot);
$('s-obj-d').addEventListener('input', () => {
  const obj = activeSelectedObject(); if (!obj) return;
  const newD = +$('s-obj-d').value, oldD = Math.hypot(obj.x, obj.z) || 1;
  obj.x = +(obj.x / oldD * newD).toFixed(2);
  obj.z = +(obj.z / oldD * newD).toFixed(2);
  $('o-obj-d').textContent = newD.toFixed(1);
  rebuild();
});
$('btn-obj-del').onclick = () => {
  if (!selObject) return;
  snapshot();
  if (selObject.kind === 'tree') S.trees = S.trees.filter(t => t.id !== selObject.id);
  else if (selObject.kind === 'prop') S.props = S.props.filter(p => p.id !== selObject.id);
  else S.obstacles = S.obstacles.filter(o => o.id !== selObject.id);
  selObject = null; rebuild();
};

$('json').addEventListener('focus', () => jsonFocus = true);
$('json').addEventListener('blur', () => jsonFocus = false);
$('btn-json-apply').onclick = () => { try { snapshot(); S = normalizeScene(JSON.parse($('json').value), S); sel.clear(); rebuild(); setStatus('Scene JSON applied.', 'ok'); } catch (e) { setStatus('Invalid JSON: ' + e.message, 'err'); } };
$('btn-json-dl').onclick = () => { const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([JSON.stringify(S, null, 2)], { type: 'application/json' })); a.download = 'solartwin-project.json'; a.click(); };
$('btn-demo').onclick = () => { snapshot(); envAssets = { textures: {}, depthMeshes: [] }; S = makePreset('terrace'); sel.clear(); selObject = null; loadLocation(); rebuild(); rebuildDepthMeshes(); frameCamera('iso'); setStatus('Demo scene restored.', 'ok'); };
document.querySelectorAll('[data-preset]').forEach(b => b.onclick = () => {
  snapshot(); envAssets = { textures: {}, depthMeshes: [] };
  S = makePreset(b.dataset.preset); sel.clear(); selObject = null; panelHealthMap.clear();
  loadLocation(); rebuild(); rebuildDepthMeshes(); setLayerMode('arch'); updateSun(); frameCamera('iso');
  setStatus(`Loaded "${S.name}" preset with ${S.panels.length} panels.`, 'ok');
  goStep(2);
});
document.querySelectorAll('[data-demo-preset]').forEach(b => b.onclick = () => {
  const kind = b.dataset.demoPreset;
  snapshot(); envAssets = { textures: {}, depthMeshes: [] }; sel.clear(); selObject = null; panelHealthMap.clear();
  let scen = 'healthy';
  if (kind === 'rooftop_shade') {
    S = makePreset('terrace');
    scen = 'single_shade';
  } else if (kind === 'outdoor_house') {
    S = makePreset('sloped');
    scen = 'healthy';
  } else {
    S = makePreset('indoor');
    scen = 'healthy';
  }
  loadLocation(); rebuild(); rebuildDepthMeshes();
  setLayerMode('arch'); updateSun(); frameCamera('iso');
  setLuminousScenario(scen);
  syncLuminousScene({ scene: S, selIds: [...sel], meta: lastReconMeta, healthMap: panelHealthMap });
  setStatus(`Demo preset loaded: ${S.name} (${scen === 'single_shade' ? 'Partial Shade' : 'Baseline'}).`, 'ok');
  goStep(2);
});

$('btn-autofill').onclick = autoFillPanels;
$('btn-add').onclick = () => { snapshot(); const p = addPanel(selectedPanels()[0] || S.panels.at(-1)); sel.clear(); sel.add(p.id); rebuild(); };
$('btn-dup').onclick = () => { if (!sel.size) return; snapshot(); const src = selectedPanels(), added = src.map(p => addPanel(p)); sel.clear(); added.forEach(p => sel.add(p.id)); rebuild(); };
$('btn-del').onclick = () => { if (!sel.size) return; snapshot(); S.panels = S.panels.filter(p => !sel.has(p.id)); sel.clear(); rebuild(); };
$('btn-all').onclick = () => { selObject = null; S.panels.forEach(p => sel.add(p.id)); paintSelection(); updatePivot(); syncUI(); };
$('btn-snap').onclick = () => {
  const targets = sel.size ? selectedPanels() : S.panels; if (!targets.length) return;
  snapshot(); targets.forEach(p => { const s = roofSurfaceAt(p.x, p.z); p.tilt = s.tilt; p.azimuth = s.azimuth; placePanel(p); });
  syncUI(); runLive(); setStatus(`Snapped ${targets.length} panel(s) to roof slope.`, 'ok');
};
$('btn-undo').onclick = () => { const j = undoStack.pop(); if (!j) return; S = JSON.parse(j); loadLocation(); rebuild(); };
window.addEventListener('keydown', e => {
  const tag = (document.activeElement?.tagName || '').toLowerCase();
  if (tag === 'input' || tag === 'textarea' || tag === 'select') return;
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
    e.preventDefault(); $('btn-undo').click();
  } else if (e.key === 'Delete' || e.key === 'Backspace') {
    if (sel.size) { e.preventDefault(); $('btn-del').click(); }
    else if (selObject) { e.preventDefault(); $('btn-obj-del').click(); }
  } else if (e.key === 'Escape') {
    sel.clear(); selObject = null; paintSelection(); updatePivot(); syncUI();
  }
});

$('btn-prompt').onclick = applyPrompt;
$('prompt').addEventListener('keydown', e => { if (e.key === 'Enter') applyPrompt(); });
document.querySelectorAll('[data-chip]').forEach(b => b.onclick = () => { $('prompt').value = b.dataset.chip; applyPrompt(); });

$('btn-recon').onclick = reconstructLocalAI;
$('btn-opt').onclick = optimize;
$('btn-day').onclick = () => showDay(simulateDay(dateParts()));
$('btn-year').onclick = () => { setStatus('Computing annual savings…'); setTimeout(() => { showYear(simulateYear()); setStatus('Annual estimate ready.', 'ok'); }, 20); };
$('use-tex').onchange = rebuild;
$('use-depth').onchange = () => { if (!$('use-depth').checked) { envAssets.depthMeshes = []; rebuildDepthMeshes(); } else if (uploadedPhotos.length) { reconstructLocalAI(); } else { rebuildDepthMeshes(); } };
$('btn-particles').onclick = () => {
  particlesEnabled = !particlesEnabled;
  $('btn-particles').classList.toggle('on', particlesEnabled);
  particleGroup.visible = particlesEnabled && layerMode !== 'sightline';
};
$('btn-labels').onclick = () => {
  labelsEnabled = !labelsEnabled;
  $('btn-labels').classList.toggle('on', labelsEnabled);
  if ($('hud-labels')) $('hud-labels').style.display = (labelsEnabled && layerMode !== 'sightline') ? 'block' : 'none';
};
$('btn-snapshot').onclick = () => {
  renderer.render(scene3, camera);
  const a = document.createElement('a');
  a.href = renderer.domElement.toDataURL('image/png');
  a.download = `solartwin-${S.environmentType || '3d'}.png`;
  a.click();
  setStatus('Saved 3D view snapshot PNG.', 'ok');
};
$('health-tint').onchange = paintSelection;

document.querySelectorAll('[data-mode]').forEach(b => b.onclick = () => setMode(b.dataset.mode));
document.querySelectorAll('[data-cam]').forEach(b => b.onclick = () => frameCamera(b.dataset.cam));
document.querySelectorAll('[data-layer]').forEach(b => b.onclick = () => setLayerMode(layerMode === b.dataset.layer && b.dataset.layer !== 'arch' ? 'arch' : b.dataset.layer));
document.querySelectorAll('[data-time]').forEach(b => b.onclick = () => { playing = false; $('btn-play').textContent = '▶ Animate Day'; $('hour').value = b.dataset.time; updateSun(); });

// Season selector (Summer / Monsoon / Winter)
const SEASONS = { summer: ['05-15', 0.85], monsoon: ['07-15', 0.45], winter: ['12-15', 0.78] };
document.querySelectorAll('[data-season]').forEach(b => b.onclick = () => {
  document.querySelectorAll('[data-season]').forEach(x => x.classList.toggle('on', x === b));
  const [mmdd, clr] = SEASONS[b.dataset.season];
  const yr = new Date().getFullYear();
  $('date').value = `${yr}-${mmdd}`;
  $('clear').value = clr;
  rebuildSunPath(); updateSun();
  if (S.panels.length) showDay(simulateDay(dateParts()));
});

// Sightline Preview controls
['sl-opacity', 'sl-scale', 'sl-rot'].forEach(id => $(id).addEventListener('input', applySightlineTransform));
$('btn-sl-exit').onclick = () => setLayerMode('arch');
$('btn-live-cam').onclick = async () => {
  if (!navigator.mediaDevices?.getUserMedia) return setStatus('Camera API unavailable in this browser.', 'err');
  try {
    arStream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' }, audio: false });
    $('ar-video').srcObject = arStream;
    $('ar-video').style.display = 'block';
    $('ar-photo').style.display = 'none';
  } catch (err) { setStatus('Camera unavailable: ' + (err.message || err), 'err'); }
};

['lat', 'lon', 'tz'].forEach(id => $(id).addEventListener('change', () => { S.location = { lat: nz($('lat').value, 8.5), lon: nz($('lon').value, 77), tz: tz() }; rebuildSunPath(); updateSun(); }));
['eff', 'pr', 'clear'].forEach(id => $(id).addEventListener('change', runLive));
$('date').addEventListener('change', () => { rebuildSunPath(); updateSun(); });
$('hour').addEventListener('input', updateSun);

function frameCamera(kind) {
  document.querySelectorAll('[data-cam]').forEach(b => b.classList.toggle('on', b.dataset.cam === kind));
  const R = Math.max(S.roof.width, S.roof.depth);
  const isIn = S.environmentType === 'indoor_room';
  const H = S.roof.buildingHeight || 4.0;
  const t = isIn
    ? orbit.target.set(0, H * 0.36, -S.roof.depth * 0.12)
    : orbit.target.set(0, 0.5, 0);
  if (kind === 'sun') {
    const s = curSun.alt > 0.08 ? curSun : sunPosition(msAt(12), nz($('lat').value, 8.5), nz($('lon').value, 77));
    const sv = sunVector(Math.max(s.alt, 0.25), s.az).multiplyScalar(R * 2.1);
    camera.position.copy(sv); camera.lookAt(t); orbit.update();
    return;
  }
  const isoPos = isIn
    ? [S.roof.width * 0.14, Math.min(2.15, H * 0.56), S.roof.depth * 0.96]
    : [R * 1.15, R * 0.85, R * 1.45];
  const pos = {
    iso: isoPos,
    reset: isoPos,
    top: [0.001, R * 2.15, 0.001]
  }[kind] || isoPos;
  camera.position.set(...pos); camera.lookAt(t); orbit.update();
}
let playing = false;
$('btn-play').onclick = () => { playing = !playing; $('btn-play').textContent = playing ? '⏸ Pause' : '▶ Animate Day'; };
function loadLocation() { $('lat').value = S.location.lat; $('lon').value = S.location.lon; $('tz').value = S.location.tz; }

function resize() { const r = $('stage').getBoundingClientRect(); renderer.setSize(r.width, r.height, false); camera.aspect = r.width / r.height; camera.updateProjectionMatrix(); }
new ResizeObserver(resize).observe($('stage'));
function loop() {
  requestAnimationFrame(loop);
  if (playing) { let h = +$('hour').value + 0.05; if (h > 18) h = 6; $('hour').value = h; updateSun(); }
  ceilingFans.forEach(f => { f.rotation.y += 0.06; });
  updateParticles();
  orbit.target.y = clamp(orbit.target.y, -S.roof.buildingHeight + 0.5, 10);
  orbit.update(); renderer.render(scene3, camera);
  update3DLabels();
}

/* ------------------------------------------------------------------ boot */
const now = new Date(); $('date').value = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
loadLocation(); setMode('translate'); setLayerMode('arch'); rebuild(); frameCamera('iso'); loop(); checkBackend();
initLuminousPanel({
  onVisual: tel => {
    if (!S.panels.length || !tel?.irrList?.length) return;
    if (tel.lossPct > 0.5 || tel.mitigated) {
      S.panels.forEach((p, idx) => {
        if (tel.mitigated) {
          panelHealthMap.set(p.id, 1.0);
        } else {
          const g = tel.irrList[idx % tel.irrList.length] ?? 1000;
          panelHealthMap.set(p.id, g >= 850 ? 1.0 : (g >= 450 ? 0.78 : 0.45));
        }
      });
      paintSelection();
    }
  },
  onSunChange: elDeg => {
    lcDrivingSun = true;
    curSun = { alt: elDeg * RAD, az: curSun.az || Math.PI };
    const v = sunVector(curSun.alt, curSun.az);
    sunLight.visible = true;
    sunLight.position.copy(v).multiplyScalar(68); sunLight.target.updateMatrixWorld();
    sunMarker.position.copy(v).multiplyScalar(25); sunMarker.visible = true;
    skyUniforms.uSunDir.value.copy(v);
    $('sun-info').textContent = `☀ ${elDeg}° alt`;
    runLive();
    lcDrivingSun = false;
  },
  onSelectPanels: ids => {
    sel.clear();
    ids.forEach(id => sel.add(id));
    selObject = null;
    paintSelection(); updatePivot(); syncUI();
  },
  onEditPanel: patch => {
    const targets = selectedPanels();
    if (!targets.length) return;
    snapshot();
    targets.forEach(p => { Object.assign(p, patch); placePanel(p); });
    syncUI(); runLive();
  }
});
syncLuminousScene({ scene: S, selIds: [...sel], meta: lastReconMeta, healthMap: panelHealthMap });
resize();
window.__solartwin = { get S() { return S; }, simulateDay, simulateYear, sunPosition, dateParts, roofSurfaceAt };
