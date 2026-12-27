// The body: skin dots, brain, one dot per note, raw items in the stomach.
import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { assignSlots, skin, hashUnit } from "/shared/anatomy.js";
import { makeBrain, makeStomach, rng, BRAIN_CENTRE, SPINE, STOMACH, stomachRadius } from "./body/organs.js";

const THEMES = {
  dark: { bg: "#131312", ink: "#e9e2d3", accent: "#e5533d", neutral: "#a9a397",
    folders: ["#d9a441", "#7fa66b", "#6f9ec4", "#c07a9e", "#5fb0a3", "#c98a5e", "#9c8fd0", "#b9b45a", "#c96b6b", "#8fb4d9"] },
  light: { bg: "#efe9dc", ink: "#26221c", accent: "#d0402a", neutral: "#6d675c",
    folders: ["#a06d0c", "#47743a", "#2f648f", "#8f3f6b", "#1f776c", "#93501f", "#5d4ea3", "#716c14", "#972f37", "#3d6f9e"] },
};
const DOT = `
  float dotMask(float size) { return clamp((0.5 - length(gl_PointCoord - 0.5)) * size + 0.5, 0.0, 1.0); }`;
const HIDE = "gl_Position = vec4(2.0, 2.0, 2.0, 1.0); gl_PointSize = 0.0;";

const skinVertex = `
  attribute float aQ; attribute float aR;
  uniform float uCov, uDen, uScale, uDpr, uInk;
  varying float vA, vSize;
  void main() {
    vec4 mv = modelViewMatrix * vec4(position, 1.0);
    vec3 n = normalize(normalMatrix * normal);
    float facing = dot(n, normalize(-mv.xyz));
    float rim = pow(1.0 - abs(facing), 1.7);
    float lam = max(dot(n, normalize(vec3(-0.5, 0.6, 0.62))), 0.0);
    float tone = mix(0.55 + 0.75 * lam, 1.25 - 0.6 * lam, uInk);
    float a = (0.3 * tone + 0.62 * rim) * mix(0.05, 1.0, smoothstep(-0.12, 0.22, facing));
    float shown;
    if (aQ < 0.0) shown = aR < 0.45 ? mix(0.14, 0.36, rim) * (1.0 + 0.4 * uInk) : 0.0;
    else {
      float jitter = fract(aR * 7919.13) * 0.035;
      float edge = clamp((uCov * 1.075 - aQ - jitter) / 0.04, 0.0, 1.0);
      shown = edge * clamp((uDen - aR) * 40.0 + 0.5, 0.0, 1.0);
    }
    if (aR < 0.04) shown = max(shown, 0.4);
    vA = a * shown;
    vSize = max(1.0, 0.0042 * uScale / -mv.z) ;
    vSize = clamp(vSize, 1.25 * uDpr, 3.4 * uDpr);
    gl_PointSize = vSize + 1.0;
    gl_Position = projectionMatrix * mv;
    if (vA < 0.01) { ${HIDE} }
  }`;

const organVertex = `
  attribute float groove;
  uniform float uScale, uDpr, uInk, uAlpha, uRim;
  varying float vA, vSize;
  void main() {
    vec4 mv = modelViewMatrix * vec4(position, 1.0);
    vec3 n = normalize(normalMatrix * normal);
    float facing = dot(n, normalize(-mv.xyz));
    float lam = max(dot(n, normalize(vec3(-0.45, 0.65, 0.6))), 0.0);
    // dark theme: lit crowns are ivory, sulci empty. light theme: sulci and shade take the ink.
    float dark = (0.14 + 0.86 * lam) * (1.0 - 0.96 * groove);
    float light = 0.12 + 0.5 * (1.0 - lam) + 0.8 * groove;
    float a = mix(dark, light, uInk);
    // an outline keeps the brain readable when the whole body is on screen and gyri are only a few pixels wide
    float small = smoothstep(0.6, 2.0, -mv.z) * (1.0 - uRim);
    a = max(a * (1.0 + 0.5 * small), 0.8 * small * pow(1.0 - abs(facing), 1.6));
    a = mix(a, pow(1.0 - abs(facing), 1.5), uRim) * smoothstep(-0.25, 0.15, facing);
    vA = a * uAlpha;
    vSize = clamp(0.0017 * uScale / -mv.z, 1.2 * uDpr, 2.6 * uDpr);
    gl_PointSize = vSize + 1.0;
    gl_Position = projectionMatrix * mv;
    if (vA < 0.01) { ${HIDE} }
  }`;

const inkFragment = `
  uniform vec3 uColor;
  uniform float uDim;
  varying float vA, vSize;
  ${DOT}
  void main() {
    gl_FragColor = vec4(uColor, vA * uDim * dotMask(vSize));
  }`;

const nodeVertex = `
  attribute vec3 aFrom; attribute vec3 aVia; attribute vec3 aNormal; attribute vec3 color;
  attribute float aDelay; attribute float aSize; attribute float aRing; attribute float aDim;
  uniform float uTime, uZoom, uDpr;
  varying vec3 vColor; varying float vA, vSize, vRing;
  void main() {
    float t = clamp((uTime - aDelay) / 0.9, 0.0, 1.0);
    t = t * t * (3.0 - 2.0 * t);
    vec3 p = mix(mix(aFrom, aVia, t), mix(aVia, position, t), t);
    vec4 mv = modelViewMatrix * vec4(p, 1.0);
    float facing = dot(normalize(normalMatrix * aNormal + vec3(0.0, 0.0, 1e-5)), normalize(-mv.xyz));
    bool free = dot(aNormal, aNormal) < 0.5;
    float lit = step(1.5, aDim); // one of a few notes in focus: larger, and seen through the body
    vA = min(aDim, 1.0) * (free || lit > 0.5 ? 1.0 : mix(0.16, 1.0, smoothstep(-0.25, 0.2, facing))) * step(aDelay, uTime);
    vColor = color; vRing = aRing;
    vSize = aSize * (1.0 + 0.7 * lit) * uZoom * uDpr;
    gl_PointSize = vSize + 2.0;
    gl_Position = projectionMatrix * mv;
  }`;

const nodeFragment = `
  uniform vec3 uBg;
  uniform float uDpr;
  varying vec3 vColor; varying float vA, vSize, vRing;
  void main() {
    float r = length(gl_PointCoord - 0.5) * (vSize + 2.0);
    float outer = clamp(vSize * 0.5 - r + 0.5, 0.0, 1.0);
    float halo = clamp(vSize * 0.5 + 1.0 - r, 0.0, 1.0);
    vec3 c; float a;
    if (vRing > 0.5) {
      a = outer * clamp(r - (vSize * 0.5 - 1.35 * uDpr) + 0.5, 0.0, 1.0);
      c = vColor;
    } else {
      // a rim of page colour keeps neighbouring nodes and skin dots apart
      float core = clamp(vSize * 0.5 - min(0.8 * uDpr, vSize * 0.11) - r + 0.5, 0.0, 1.0);
      c = mix(uBg, vColor, core); a = halo * mix(0.75, 1.0, core);
    }
    if (a * vA < 0.01) discard;
    gl_FragColor = vec4(c, a * vA);
  }`;

const MOUTH = [0, 1.61, 0.045], THROAT = [0, 1.45, -0.02];
const VIEWS = { // target, theta, phi, height and width to fit
  body: [[0, 0.9, -0.06], 0.42, 1.5, 2.02, 1.3],
  front: [[0, 0.9, -0.06], 0, 1.54, 2.02, 1.3],
  head: [[0, 1.69, -0.055], 1.05, 1.45, 0.42, 0.34],
  stomach: [[0.02, 1.13, -0.04], 0.25, 1.5, 0.55, 0.5],
};
const ANCHORS = [ // id, point, outward direction (null: inside the body)
  ["brainstem", [0, 1.645, -0.085], null], ["brain", [0, 1.775, -0.06], null],
  ["neck", [0, 1.535, -0.03], [0, 0, 1]], ["chest", [0.08, 1.35, 0.02], [0, 0, 1]],
  ["stomach", [0.075, 1.13, -0.02], null], ["abdomen", [-0.07, 0.98, 0.02], [0, 0, 1]],
  ["arms", [0.33, 1.2, -0.09], [1, 0, 0]], ["legs", [0.13, 0.55, -0.04], [0, 0, 1]], ["feet", [0.2, 0.04, 0], [0, 0, 1]],
];
const PART_OF_REGION = ["neck", "neck", "chest", "abdomen", "arms", "arms", "arms", "abdomen", "legs", "legs", "feet"];

const topFolder = (note) => (note.folder || "").split("/")[0];
const ease = (t) => (t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2);

export async function createBody(canvas, { onHover, onSelect, onAnchors } = {}) {
  let renderer;
  try {
    renderer = new THREE.WebGLRenderer({ canvas, antialias: false });
  } catch {
    throw new Error("This browser could not start WebGL, so the body cannot be drawn.");
  }
  const res = await fetch(new URL("./assets/body.bin", import.meta.url));
  if (!res.ok) { renderer.dispose(); throw new Error("The body model could not be loaded."); }
  const data = new DataView(await res.arrayBuffer());

  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(30, 1, 0.02, 30);
  const controls = new OrbitControls(camera, canvas);
  Object.assign(controls, { enableDamping: true, dampingFactor: 0.09, minDistance: 0.4, maxDistance: 7,
    minPolarAngle: 0.25, maxPolarAngle: 2.5, autoRotateSpeed: 0.9 });
  const calm = matchMedia("(prefers-reduced-motion: reduce)");

  const U = {
    uScale: { value: 1000 }, uDpr: { value: 1 }, uInk: { value: 0 }, uColor: { value: new THREE.Color() },
    uBg: { value: new THREE.Color() }, uCov: { value: 0 }, uDen: { value: 0 }, uTime: { value: 99 }, uZoom: { value: 1 }, uDim: { value: 1 },
  };
  const inkMaterial = (vertexShader, extra) => new THREE.ShaderMaterial({
    uniforms: { ...U, ...extra }, vertexShader, fragmentShader: inkFragment, transparent: true, depthWrite: false,
  });
  const add = (object, order) => { object.renderOrder = order; object.frustumCulled = false; scene.add(object); return object; };

  // Skin
  const N = data.byteLength / 10;
  const skinPos = new Float32Array(N * 3), skinNor = new Float32Array(N * 3), skinRegion = new Uint8Array(N);
  const aQ = new Float32Array(N).fill(-1), aR = new Float32Array(N);
  for (let i = 0; i < N; i++) {
    for (let k = 0; k < 3; k++) {
      skinPos[i * 3 + k] = data.getInt16(i * 10 + k * 2, true) / 16000;
      skinNor[i * 3 + k] = data.getInt8(i * 10 + 6 + k) / 127;
    }
    skinRegion[i] = data.getUint8(i * 10 + 9);
    aR[i] = i / N; // file order is random
  }
  // The mesh includes the mouth cavity and eye sockets; drop head points well inside the face.
  const bins = new Map();
  const binOf = (i) => Math.round(skinPos[i * 3 + 1] * 80) * 64 + Math.round(Math.atan2(skinPos[i * 3], skinPos[i * 3 + 2] + 0.05) * 4);
  const reach = (i) => Math.hypot(skinPos[i * 3], skinPos[i * 3 + 2] + 0.05);
  for (let i = 0; i < N; i++) if (skinRegion[i] === 0) bins.set(binOf(i), Math.max(bins.get(binOf(i)) || 0, reach(i)));
  for (let i = 0; i < N; i++) if (skinRegion[i] === 0 && skinPos[i * 3 + 1] < 1.7 && reach(i) < bins.get(binOf(i)) - 0.024) aR[i] = 2;
  const byHeight = Uint32Array.from({ length: N }, (_, i) => i).filter((i) => skinRegion[i] !== 0)
    .sort((a, b) => skinPos[b * 3 + 1] - skinPos[a * 3 + 1]);
  byHeight.forEach((i, rank) => { aQ[i] = rank / (byHeight.length - 1); });
  add(new THREE.Points(new THREE.BufferGeometry()
    .setAttribute("position", new THREE.BufferAttribute(skinPos, 3))
    .setAttribute("normal", new THREE.BufferAttribute(skinNor, 3))
    .setAttribute("aQ", new THREE.BufferAttribute(aQ, 1))
    .setAttribute("aR", new THREE.BufferAttribute(aR, 1)), inkMaterial(skinVertex)), 3);

  // Brain: depth-only shells first so the far side stays hidden, then the dots.
  const brain = makeBrain();
  const shellMaterial = new THREE.MeshBasicMaterial({ colorWrite: false, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: 2, polygonOffsetUnits: 4 });
  for (const geo of brain.occluders) {
    const shell = add(new THREE.Mesh(geo, shellMaterial), 0);
    shell.scale.setScalar(0.985);
    shell.position.copy(BRAIN_CENTRE).multiplyScalar(0.015);
  }
  const brainPoints = add(new THREE.Points(brain.geometry, inkMaterial(organVertex, { uAlpha: { value: 1 }, uRim: { value: 0 } })), 1);
  const stomachBag = add(new THREE.Points(makeStomach(), inkMaterial(organVertex, { uAlpha: { value: 1 }, uRim: { value: 0.88 } })), 2);
  stomachBag.visible = false;

  // Nodes
  const nodeMaterial = new THREE.ShaderMaterial({ uniforms: U, vertexShader: nodeVertex, fragmentShader: nodeFragment,
    transparent: true, depthWrite: false, depthTest: false });
  const nodes = add(new THREE.Points(new THREE.BufferGeometry(), nodeMaterial), 5);
  const FIELDS = { position: 3, aFrom: 3, aVia: 3, aNormal: 3, color: 3, aDelay: 1, aSize: 1, aRing: 1, aDim: 1 };
  let capacity = 0, A = {};
  function reserve(n) {
    if (n <= capacity) return;
    capacity = Math.max(256, Math.ceil(n * 1.3));
    nodes.geometry.dispose();
    nodes.geometry = new THREE.BufferGeometry();
    for (const [name, size] of Object.entries(FIELDS)) {
      A[name] = new Float32Array(capacity * size);
      nodes.geometry.setAttribute(name, new THREE.BufferAttribute(A[name], size));
    }
  }

  const LINKS = 512;
  const linkGeo = new THREE.BufferGeometry().setAttribute("position", new THREE.BufferAttribute(new Float32Array(LINKS * 6), 3));
  const linkMaterial = new THREE.LineBasicMaterial({ transparent: true, opacity: 0.55, depthTest: false });
  add(new THREE.LineSegments(linkGeo, linkMaterial), 4);
  linkGeo.setDrawRange(0, 0);

  const ringMaterial = () => new THREE.ShaderMaterial({
    uniforms: { uColor: { value: new THREE.Color() }, uSize: { value: 16 }, uDpr: U.uDpr }, transparent: true, depthTest: false,
    vertexShader: `uniform float uSize, uDpr; void main() { gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); gl_PointSize = uSize * uDpr; }`,
    fragmentShader: `uniform vec3 uColor; uniform float uSize, uDpr; void main() {
      float s = uSize * uDpr, r = length(gl_PointCoord - 0.5) * s;
      float a = clamp(s * 0.5 - r, 0.0, 1.0) * clamp(r - s * 0.5 + 1.6 * uDpr + 1.0, 0.0, 1.0);
      if (a < 0.01) discard; gl_FragColor = vec4(uColor, a); }`,
  });
  const marker = () => {
    const m = add(new THREE.Points(new THREE.BufferGeometry().setAttribute("position", new THREE.BufferAttribute(new Float32Array(3), 3)), ringMaterial()), 6);
    m.visible = false;
    return m;
  };
  const selRing = marker(), hoverRing = marker();

  // State
  let list = [], byPath = new Map(), folders = [], theme = THEMES.dark;
  let selected = null, hovered = null, focus = null, autoTurn = true, down = null;
  let flight = null, dataStart = -1e9, dataEnd = 0, fill = null;
  const counts = Object.fromEntries(ANCHORS.map(([id]) => [id, 0]));

  const colorOf = (note) => {
    const f = topFolder(note);
    if (!f) return theme.neutral;
    let i = folders.indexOf(f);
    if (i < 0) i = Math.floor(hashUnit(f) * 10);
    return theme.folders[i % theme.folders.length];
  };

  const tmpColor = new THREE.Color();
  function paint() {
    const few = focus && focus.size > 0 && focus.size <= 20;
    U.uDim.value = focus ? 0.4 : 1;
    list.forEach((node, i) => {
      tmpColor.set(node.region === "brainstem" ? theme.accent : node.raw ? theme.ink : colorOf(node.item));
      // raw ShaderMaterial output is sRGB already
      tmpColor.convertLinearToSRGB().toArray(A.color, i * 3);
      A.aDim[i] = !focus ? 1 : focus.has(node.path) ? (few ? 2 : 1) : 0.1;
    });
    if (capacity) nodes.geometry.attributes.color.needsUpdate = nodes.geometry.attributes.aDim.needsUpdate = true;
  }

  // Where a node is right now, matching the vertex shader.
  function positionOf(i, out, time = U.uTime.value) {
    let t = Math.min(1, Math.max(0, (time - A.aDelay[i]) / 0.9));
    t = t * t * (3 - 2 * t);
    const a = (1 - t) * (1 - t), b = 2 * t * (1 - t), c = t * t, j = i * 3;
    return out.set(
      a * A.aFrom[j] + b * A.aVia[j] + c * A.position[j],
      a * A.aFrom[j + 1] + b * A.aVia[j + 1] + c * A.position[j + 1],
      a * A.aFrom[j + 2] + b * A.aVia[j + 2] + c * A.position[j + 2]);
  }

  // Layout: fills node.p (place), node.n (outward normal, zero = never dimmed by facing) and node.part.
  function layout(next) {
    const cells = new Map(), CELL = 0.016;
    const cellKey = (i, j, k) => (i + 512) * 1048576 + (j + 512) * 1024 + k + 512;
    const free = (x, y, z, min) => {
      const cx = Math.floor(x / CELL), cy = Math.floor(y / CELL), cz = Math.floor(z / CELL);
      for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) for (let k = -1; k <= 1; k++) {
        const cell = cells.get(cellKey(cx + i, cy + j, cz + k));
        if (cell) for (const q of cell) if ((q[0] - x) ** 2 + (q[1] - y) ** 2 + (q[2] - z) ** 2 < min * min) return false;
      }
      return true;
    };
    const take = (p) => {
      const key = cellKey(Math.floor(p[0] / CELL), Math.floor(p[1] / CELL), Math.floor(p[2] / CELL));
      if (!cells.has(key)) cells.set(key, []);
      cells.get(key).push(p);
    };

    const stem = next.filter((n) => n.region === "brainstem");
    const v = new THREE.Vector3();
    stem.forEach((node, i) => {
      // golden-angle beads round the stem, most important highest
      const t = stem.length > 1 ? 0.02 + (i / (stem.length - 1)) * Math.min(0.4, 0.028 * stem.length) : 0.09;
      SPINE.getPointAt(t, v);
      const a = i * 2.39996, r = stem.length > 1 ? 0.017 - 0.008 * Math.min(1, t * 6) : 0;
      node.p = [v.x + Math.cos(a) * r, v.y, v.z + Math.sin(a) * r];
      node.n = [0, 0, 0];
      node.part = "brainstem";
    });

    const cortex = next.filter((n) => n.region === "brain")
      .sort((a, b) => topFolder(a.item).localeCompare(topFolder(b.item)) || hashUnit(a.path) - hashUnit(b.path));
    cortex.forEach((node, i) => {
      const step = brain.sites.length / cortex.length;
      let at = Math.floor((i + 0.5) * step), site = brain.sites[at];
      // sites within a run are unordered across the slice, so jump by hash and keep clear of neighbours
      for (let k = 0; k < 24; k++) {
        const s = brain.sites[Math.min(brain.sites.length - 1, Math.floor((i + hashUnit(node.path + k)) * step))];
        site = s;
        if (free(s.p[0], s.p[1], s.p[2], k < 16 ? 0.011 : 0.005)) break;
      }
      take(site.p);
      node.p = [site.p[0] + site.n[0] * 0.003, site.p[1] + site.n[1] * 0.003, site.p[2] + site.n[2] * 0.003];
      node.n = site.n;
      node.part = "brain";
    });

    const body = next.filter((n) => n.region === "body");
    const slots = assignSlots(body.map((n) => n.item));
    const M = byHeight.length, window = Math.max(1400, (M / Math.max(1, body.length)) | 0);
    body.sort((a, b) => slots.get(a.path) - slots.get(b.path) || (a.path < b.path ? -1 : 1));
    for (const node of body) {
      const rank = slots.get(node.path) * (M - 1);
      let i, p;
      for (let k = 0; k < 20; k++) {
        const at = Math.round(rank + (hashUnit(node.path + "#" + k) - 0.5) * window);
        i = byHeight[Math.abs(at) < M ? Math.abs(at) : 2 * (M - 1) - at];
        p = [skinPos[i * 3] - skinNor[i * 3] * 0.008, skinPos[i * 3 + 1] - skinNor[i * 3 + 1] * 0.008, skinPos[i * 3 + 2] - skinNor[i * 3 + 2] * 0.008];
        if (free(p[0], p[1], p[2], k < 10 ? 0.022 : k < 16 ? 0.012 : 0.005)) break;
      }
      take(p);
      node.p = p;
      node.n = skinNor.subarray(i * 3, i * 3 + 3);
      node.part = PART_OF_REGION[skinRegion[i]];
    }

    const raw = next.filter((n) => n.raw);
    const min = Math.min(0.02, 0.085 / Math.cbrt(raw.length || 1));
    for (const node of raw) {
      const random = rng((hashUnit(node.path) * 4294967296) | 0);
      let p;
      for (let k = 0; k < 20; k++) {
        const t = 0.08 + random() * 0.84, r = stomachRadius(t) * 0.82 * Math.sqrt(random()), a = random() * Math.PI * 2;
        STOMACH.getPointAt(t, v);
        p = [v.x + Math.cos(a) * r * 0.8, v.y + Math.sin(a) * r * 0.8, v.z + (random() - 0.5) * r];
        if (free(p[0], p[1], p[2], min)) break;
      }
      take(p);
      node.p = p;
      node.n = [0, 0, 0];
      node.part = "stomach";
    }
  }

  let loaded = false;
  function setData({ notes = [], raw = [] }) {
    const now = performance.now() / 1000;
    const time = now - dataStart, still = calm.matches;
    const old = byPath, v = new THREE.Vector3(), from = new Map();
    for (const [path, node] of old) from.set(path, positionOf(node.index, v, time).toArray());

    folders = [...new Set(notes.map(topFolder).filter(Boolean))].sort();
    const next = notes.map((item) => ({ path: item.path, item, region: item.region, raw: false }))
      .concat(raw.filter((r) => r.note === null).map((item) => ({ path: item.path, item, region: "stomach", raw: true })));
    next.sort((a, b) => (b.item.importance || 0) - (a.item.importance || 0) || (a.path < b.path ? -1 : 1));
    layout(next);

    reserve(next.length);
    byPath = new Map();
    for (const id in counts) counts[id] = 0;
    let fresh = 0;
    const freshTotal = next.reduce((s, n) => s + (old.has(n.path) ? 0 : 1), 0);
    next.forEach((node, i) => {
      node.index = i;
      byPath.set(node.path, node);
      counts[node.part]++;
      const known = from.get(node.path);
      const start = still ? node.p : known || MOUTH;
      A.position.set(node.p, i * 3);
      A.aFrom.set(start, i * 3);
      A.aVia.set(known || still ? [(start[0] + node.p[0]) / 2, (start[1] + node.p[1]) / 2, (start[2] + node.p[2]) / 2] : node.raw || node.region !== "body" ? MOUTH : THROAT, i * 3);
      A.aNormal.set(node.n, i * 3);
      A.aDelay[i] = known || still ? 0 : (fresh++ / Math.max(1, freshTotal)) * 1.1;
      const words = node.item.words || 0;
      const grow = 1 + Math.min(1, Math.log10(1 + words / 100) / 1.7) * 0.6;
      // crowded bodies need smaller dots to stay separate
      const crowd = Math.max(0.5, Math.min(1, (300 / next.length) ** 0.26));
      A.aSize[i] = node.raw ? 8.5 * Math.max(0.7, crowd) : (node.region === "brainstem" ? 7.5 : 6.2) * grow * crowd;
      A.aRing[i] = node.raw ? 1 : 0;
    });
    list = next;
    nodes.geometry.setDrawRange(0, list.length);
    for (const attr of Object.values(nodes.geometry.attributes)) attr.needsUpdate = true;
    paint();
    dataStart = now;
    dataEnd = still ? 0 : 2.1;
    U.uTime.value = still ? 99 : 0;

    stomachBag.visible = counts.stomach > 0;
    const goal = skin(list.filter((n) => n.region === "body").length);
    if (still) { U.uCov.value = goal.coverage; U.uDen.value = goal.density; fill = null; }
    else fill = { start: now, ms: loaded ? 0.9 : 2, c0: U.uCov.value, d0: loaded ? U.uDen.value : goal.density, c1: goal.coverage, d1: goal.density };
    if (!loaded) U.uDen.value = goal.density;
    loaded = true;

    if (selected && !byPath.has(selected)) selected = null;
    if (hovered && !byPath.has(hovered)) hovered = null;
    moved = true;
    invalidate();
  }

  // Selection, hover, links
  const v = new THREE.Vector3();
  function decorate() {
    for (const [ring, path, size] of [[selRing, selected, 11], [hoverRing, hovered, 8]]) {
      const node = path && byPath.get(path);
      ring.visible = !!node;
      if (!node) continue;
      positionOf(node.index, v).toArray(ring.geometry.attributes.position.array);
      ring.geometry.attributes.position.needsUpdate = true;
      ring.material.uniforms.uSize.value = A.aSize[node.index] * U.uZoom.value + size;
    }
    const pos = linkGeo.attributes.position.array;
    let n = 0;
    for (const path of [selected, hovered !== selected ? hovered : null]) {
      const node = path && byPath.get(path);
      if (!node || node.raw) continue;
      for (const links of [node.item.links, node.item.backlinks])
        for (const other of links || []) {
          const to = byPath.get(other);
          if (!to || n >= LINKS) continue;
          positionOf(node.index, v).toArray(pos, n * 6);
          positionOf(to.index, v).toArray(pos, n * 6 + 3);
          n++;
        }
    }
    linkGeo.setDrawRange(0, n * 2);
    linkGeo.attributes.position.needsUpdate = true;
  }

  // Camera
  const fitDistance = (h, w) => Math.max(h, w / camera.aspect) / (2 * Math.tan(THREE.MathUtils.degToRad(camera.fov / 2)));
  function flyTo(target, theta, phi, radius) {
    const s = new THREE.Spherical().setFromVector3(v.copy(camera.position).sub(controls.target));
    theta = s.theta + Math.atan2(Math.sin(theta - s.theta), Math.cos(theta - s.theta));
    flight = { start: performance.now(), ms: calm.matches ? 0 : 700, t0: controls.target.clone(), t1: new THREE.Vector3(...target),
      s0: s, s1: new THREE.Spherical(radius, phi, theta) };
    invalidate();
  }
  const view = (name) => {
    const [target, theta, phi, h, w] = VIEWS[name] || VIEWS.body;
    flyTo(target, theta, phi, fitDistance(h, w));
  };
  function select(path) {
    selected = byPath.has(path) ? path : null;
    if (selected) {
      const node = byPath.get(selected), [x, y, z] = node.n;
      const s = new THREE.Spherical().setFromVector3(v.copy(camera.position).sub(controls.target));
      // turn to face the node; inner ones keep the current side
      let theta = s.theta, phi = 1.45;
      if (x || y || z) { theta = Math.atan2(x, z); phi = Math.min(1.9, Math.max(0.8, Math.acos(Math.max(-1, Math.min(1, y))))); }
      const near = node.region === "body" ? 1.1 : node.raw ? 0.8 : 0.7;
      flyTo(node.p, theta, phi, near);
    }
    moved = true;
    invalidate();
  }

  // Frames are drawn only while something moves.
  let frameId = 0, last = 0, moved = true, width = 1, height = 1, disposed = false;
  function invalidate() { if (!frameId && !disposed) frameId = requestAnimationFrame(frame); }

  function frame(ms) {
    frameId = 0;
    const now = performance.now() / 1000, dt = last ? Math.min(0.05, (ms - last) / 1000) : 1 / 60;
    last = ms;
    let busy = false;
    if (dataEnd) {
      U.uTime.value = now - dataStart;
      if (U.uTime.value > dataEnd) { U.uTime.value = 99; dataEnd = 0; }
      busy = true;
      moved = true;
    }
    if (fill) {
      const t = Math.min(1, (now - fill.start) / fill.ms), e = ease(t);
      U.uCov.value = fill.c0 + (fill.c1 - fill.c0) * e;
      U.uDen.value = fill.d0 + (fill.d1 - fill.d0) * e;
      if (t === 1) fill = null;
      busy = true;
    }
    if (flight) {
      const t = flight.ms ? Math.min(1, (performance.now() - flight.start) / flight.ms) : 1, e = ease(t);
      const { s0, s1, t0, t1 } = flight;
      controls.target.lerpVectors(t0, t1, e);
      camera.position.setFromSphericalCoords(s0.radius + (s1.radius - s0.radius) * e, s0.phi + (s1.phi - s0.phi) * e,
        s0.theta + (s1.theta - s0.theta) * e).add(controls.target);
      camera.lookAt(controls.target);
      if (t === 1) flight = null;
      busy = true;
      moved = true;
    } else {
      controls.autoRotate = autoTurn && !down && !selected && !hovered && !calm.matches;
      if (controls.update(dt)) { busy = true; moved = true; }
    }

    const dist = camera.position.distanceTo(controls.target);
    const px = U.uScale.value / U.uDpr.value; // CSS px per metre at 1 m
    U.uZoom.value = Math.min(1.7, Math.max(0.6, ((px / dist) / 420) ** 0.45));
    // brain dot count follows its size on screen so it never turns into a solid blob
    const rb = (0.08 * px) / camera.position.distanceTo(BRAIN_CENTRE);
    const total = brain.geometry.attributes.position.count;
    brain.geometry.setDrawRange(0, Math.min(total, Math.max(3000, (rb * rb * 2.4) | 0)));

    decorate();
    renderer.render(scene, camera);
    if (moved && onAnchors) emitAnchors();
    moved = false;
    if (busy) invalidate(); else last = 0;
  }

  const anchors = ANCHORS.map(([id]) => ({ id, x: 0, y: 0, visible: false, count: 0 }));
  function emitAnchors() {
    camera.updateMatrixWorld();
    ANCHORS.forEach(([id, p, normal], i) => {
      // limbs: take whichever side faces the camera
      const flip = (id === "arms" || id === "legs" || id === "feet") && camera.position.x - controls.target.x < -0.4 ? -1 : 1;
      v.set(p[0] * flip, p[1], p[2]);
      let visible = true;
      if (normal) visible = (camera.position.x - v.x) * normal[0] * flip + (camera.position.z - v.z) * normal[2] > -0.25 * camera.position.distanceTo(v);
      v.project(camera);
      const a = anchors[i];
      a.x = (v.x * 0.5 + 0.5) * width;
      a.y = (0.5 - v.y * 0.5) * height;
      a.visible = visible && v.z < 1 && Math.abs(v.x) <= 1 && Math.abs(v.y) <= 1;
      a.count = counts[id];
    });
    onAnchors(anchors);
  }

  // Picking in screen space
  const m = new THREE.Matrix4();
  function pick(x, y) {
    m.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    const e = m.elements, cp = camera.position, time = U.uTime.value;
    let best = null, score = 1e9;
    for (let i = 0; i < list.length; i++) {
      positionOf(i, v, time);
      const nx = A.aNormal[i * 3], ny = A.aNormal[i * 3 + 1], nz = A.aNormal[i * 3 + 2];
      let back = 0;
      if (nx || ny || nz) back = nx * (cp.x - v.x) + ny * (cp.y - v.y) + nz * (cp.z - v.z) < 0 ? 1 : 0;
      if (back && list[i].region === "brain") continue;
      const w = e[3] * v.x + e[7] * v.y + e[11] * v.z + e[15];
      if (w <= 0) continue;
      const sx = ((e[0] * v.x + e[4] * v.y + e[8] * v.z + e[12]) / w * 0.5 + 0.5) * width;
      const sy = (0.5 - (e[1] * v.x + e[5] * v.y + e[9] * v.z + e[13]) / w * 0.5) * height;
      const d = Math.hypot(sx - x, sy - y);
      if (d > 10 + A.aSize[i] * U.uZoom.value * 0.25) continue;
      const s = d + back * 12 + (A.aDim[i] < 1 ? 8 : 0);
      if (s < score) { score = s; best = list[i]; }
    }
    return best;
  }
  const itemOf = (node) => node && { type: node.raw ? "raw" : "note", path: node.path };

  const events = new AbortController();
  const listen = (type, fn) => canvas.addEventListener(type, fn, { signal: events.signal });
  function hover(node, x, y) {
    const path = node ? node.path : null;
    if (path === hovered) return;
    hovered = path;
    canvas.style.cursor = node ? "pointer" : "";
    onHover?.(itemOf(node), { x, y });
    invalidate();
  }
  listen("pointerdown", (ev) => {
    down = { x: ev.clientX, y: ev.clientY, button: ev.button, drag: false };
    flight = null;
    invalidate();
  });
  listen("pointermove", (ev) => {
    if (down) {
      if (Math.hypot(ev.clientX - down.x, ev.clientY - down.y) > 5) down.drag = true;
      if (down.drag) hover(null, ev.offsetX, ev.offsetY);
    } else hover(pick(ev.offsetX, ev.offsetY), ev.offsetX, ev.offsetY);
    invalidate();
  });
  const release = (ev) => {
    const was = down;
    down = null;
    if (ev.type === "pointerup" && was && !was.drag && was.button === 0) {
      const node = pick(ev.offsetX, ev.offsetY);
      selected = node ? node.path : null;
      moved = true;
      onSelect?.(itemOf(node));
    }
    invalidate();
  };
  // capture: OrbitControls releases pointer capture in its own pointerup
  listen("pointerup", release);
  listen("pointercancel", release);
  listen("pointerleave", (ev) => hover(null, ev.offsetX, ev.offsetY));
  listen("wheel", () => { flight = null; invalidate(); });
  // three.js rebuilds its GPU state itself once the context returns
  listen("webglcontextrestored", () => { renderer.setClearColor(theme.bg); moved = true; invalidate(); });

  controls.addEventListener("change", () => {
    const t = controls.target;
    v.copy(t);
    t.set(Math.min(0.5, Math.max(-0.5, t.x)), Math.min(1.8, Math.max(0.05, t.y)), Math.min(0.3, Math.max(-0.4, t.z)));
    camera.position.add(t).sub(v);
    invalidate();
  });
  calm.addEventListener("change", invalidate, { signal: events.signal });

  function setTheme(name) {
    theme = THEMES[name] || THEMES.dark;
    renderer.setClearColor(theme.bg);
    U.uInk.value = name === "light" ? 1 : 0;
    // custom shaders write sRGB directly, so keep these colours unconverted
    U.uColor.value.set(theme.ink).convertLinearToSRGB();
    U.uBg.value.set(theme.bg).convertLinearToSRGB();
    selRing.material.uniforms.uColor.value.set(theme.accent).convertLinearToSRGB();
    hoverRing.material.uniforms.uColor.value.copy(U.uColor.value);
    linkMaterial.color.set(theme.ink);
    paint();
    invalidate();
  }

  let framed = false;
  const resize = () => {
    width = canvas.clientWidth || 1;
    height = canvas.clientHeight || 1;
    const dpr = Math.min(2, devicePixelRatio || 1);
    renderer.setPixelRatio(dpr);
    renderer.setSize(width, height, false);
    camera.aspect = width / height;
    camera.updateProjectionMatrix();
    U.uDpr.value = dpr;
    U.uScale.value = (height * dpr) / (2 * Math.tan(THREE.MathUtils.degToRad(camera.fov / 2)));
    if (!framed && canvas.clientWidth > 1) {
      const [target, theta, phi, h, w] = VIEWS.body;
      controls.target.set(...target);
      camera.position.setFromSphericalCoords(fitDistance(h, w), phi, theta).add(controls.target);
      camera.lookAt(controls.target);
      framed = true;
    }
    moved = true;
    invalidate();
  };
  const observer = new ResizeObserver(resize);
  observer.observe(canvas);
  setTheme("dark");
  resize();

  return {
    setData,
    setFocus(set) { focus = set; paint(); invalidate(); },
    select,
    view,
    setTheme,
    setAutoTurn(on) { autoTurn = !!on; invalidate(); },
    colorOf,
    pathsIn: (id) => list.filter((n) => n.part === id).map((n) => n.path),
    dispose() {
      disposed = true;
      cancelAnimationFrame(frameId);
      observer.disconnect();
      events.abort();
      controls.dispose();
      scene.traverse((o) => { o.geometry?.dispose(); o.material?.dispose(); });
      renderer.dispose();
    },
  };
}
