// The body: a smoked glass figure in a dark studio, a platinum brain inside it, and one bead per file.
import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { byRank, brainRoom, stemRoom, bodyPlace, FIRST_PASS, hashUnit } from "/shared/anatomy.js";
import { makeBrain, makeStomach, readBody, sampleSurface, rng, relax, SPINE, STOMACH, stomachRadius } from "./body/organs.js";

const THEMES = {
  dark: { bg: "#08090a", bead: "#eceef0", brain: "#ffffff", accent: "#d8c4a0", link: "#eceef0", light: 0 },
  light: { bg: "#eceeef", bead: "#1b1d20", brain: "#f6f7f8", accent: "#8a6d3b", link: "#1b1d20", light: 1 },
};

// One studio for everything that reflects, fixed to the camera, so highlights glide over a turning body.
// r is a reflected direction in view space (+z points at the camera).
const STUDIO = `
  vec3 studio(vec3 r) {
    vec2 h = r.xz / max(length(r.xz), 1e-4);
    float tall = smoothstep(-0.85, -0.15, r.y) * (1.0 - smoothstep(0.45, 0.95, r.y));
    float left = smoothstep(0.8, 0.985, dot(h, vec2(-0.906, -0.423)));  // wide strip, a touch cool
    float right = smoothstep(0.91, 0.999, dot(h, vec2(0.985, 0.174)));  // narrow strip, a touch warm
    float card = smoothstep(0.55, 1.0, dot(h, vec2(-0.55, 0.835)));      // faint card beside the camera
    float top = smoothstep(0.5, 0.93, r.y);
    return tall * (left * vec3(0.93, 0.965, 1.0) + right * vec3(0.76, 0.72, 0.675) + card * card * 0.22)
      + top * 0.6 + smoothstep(0.15, 1.0, -r.y) * 0.07;
  }`;

// breaks up banding in long dark gradients
const DITHER = `
  float dither() { return (fract(sin(dot(gl_FragCoord.xy, vec2(12.9898, 78.233))) * 43758.5453) - 0.5) / 255.0; }`;

const surfaceVertex = `
  attribute float groove; attribute vec3 soft;
  uniform float uDetail;
  varying vec3 vNormal, vView; varying float vGroove;
  void main() {
    vec4 mv = modelViewMatrix * vec4(position, 1.0);
    #ifdef METAL
      vNormal = normalMatrix * mix(soft, normal, 0.55 * uDetail);
    #else
      vNormal = normalMatrix * normal;
    #endif
    vView = -mv.xyz; vGroove = groove;
    gl_Position = projectionMatrix * mv;
  }`;

// Glass, premultiplied: the page and what is inside show through, reflections lie on top.
const glassFragment = `
  uniform float uDim, uGlass, uLight;
  varying vec3 vNormal, vView;
  ${STUDIO}${DITHER}
  void main() {
    vec3 n = normalize(vNormal), v = normalize(vView);
    float nv = clamp(dot(n, v), 0.0, 1.0), f = 1.0 - nv;
    vec3 env = studio(reflect(-v, n));
    float rim = (1.0 - smoothstep(0.7, 2.4, nv / max(fwidth(nv), 1e-4))) * (1.0 - smoothstep(0.2, 0.45, nv));
    vec3 col; float a;
    if (uLight < 0.5) {
      float side = 0.5 + 0.5 * dot(n, vec3(-0.5, 0.62, 0.6));
      col = env * (0.14 + 0.82 * f * f) + vec3(0.052, 0.056, 0.063) * side * side
        + vec3(0.66, 0.68, 0.72) * (0.55 * rim + 0.3 * f * f * f * f);
      a = 0.14 + 0.3 * f * f;
    } else {
      // porcelain: lit from the upper left, shaded at the flanks
      float side = 0.5 + 0.5 * dot(n, vec3(-0.45, 0.6, 0.66));
      vec3 base = vec3(0.53, 0.545, 0.575) + 0.4 * side * side - 0.22 * f * f - 0.15 * rim;
      float gloss = clamp(env.g * (0.45 + 0.55 * f), 0.0, 1.0);
      a = clamp(0.38 + 0.5 * f * f + 0.3 * gloss + 0.4 * rim, 0.0, 0.96);
      col = mix(base, vec3(1.0), gloss) * a;
    }
    float w = uGlass * uDim;
    gl_FragColor = vec4(col * w + dither(), a * uGlass);
  }`;

// Polished platinum (graphite on the light page), dark in the grooves.
const metalFragment = `
  uniform float uDim, uLight, uDetail;
  uniform vec3 uBg;
  varying vec3 vNormal, vView; varying float vGroove;
  ${STUDIO}${DITHER}
  void main() {
    vec3 n = normalize(vNormal), v = normalize(vView);
    float nv = clamp(dot(n, v), 0.0, 1.0), f = 1.0 - nv;
    vec3 r = reflect(-v, n), env = studio(r);
    float sky = smoothstep(-0.5, 0.9, r.y), key = max(dot(n, vec3(-0.45, 0.6, 0.66)), 0.0);
    float groove = smoothstep(0.0, 0.75, vGroove) * mix(0.6, 1.0, uDetail);
    vec3 col;
    if (uLight < 0.5) {
      col = vec3(0.80, 0.79, 0.775) * (0.07 + 0.2 * sky * sky + 0.3 * key * key + 0.62 * env) + 0.16 * f * f * f;
      col *= 1.0 - 0.86 * groove;
    } else {
      col = vec3(0.085, 0.09, 0.102) + 0.1 * sky + 0.16 * key * key + 0.42 * env + 0.2 * f * f * f;
      col *= 1.0 - 0.62 * groove;
    }
    gl_FragColor = vec4(mix(uBg, col, uDim) + dither(), 1.0);
  }`;

// Each file is a small sphere drawn into a point sprite.
const nodeVertex = `
  attribute vec3 aFrom; attribute vec3 aVia; attribute vec3 aNormal; attribute vec3 color;
  attribute float aDelay; attribute float aDur; attribute float aSize; attribute float aSpace; attribute float aKind; attribute float aDim;
  uniform float uTime, uZoom, uDpr, uScale;
  varying vec3 vColor; varying float vA, vSize, vKind, vLight;
  ${STUDIO}
  void main() {
    // a negative duration: the dot was already under way, so it only slows down (see progress() below)
    float t = clamp((uTime - aDelay) / abs(aDur), 0.0, 1.0);
    t = aDur < 0.0 ? 1.0 - (1.0 - t) * (1.0 - t) * (1.0 - t) : t * t * t * (t * (t * 6.0 - 15.0) + 10.0);
    vec3 p = mix(mix(aFrom, aVia, t), mix(aVia, position, t), t);
    vec4 mv = modelViewMatrix * vec4(p, 1.0);
    vec3 n = normalize(normalMatrix * aNormal + vec3(0.0, 0.0, 1e-5)), v = normalize(-mv.xyz);
    float facing = dot(n, v);
    bool free = dot(aNormal, aNormal) < 0.5;
    float lit = step(1.5, aDim); // one of a few notes in focus: larger, and seen through the body
    float far = aKind > 1.5 ? mix(0.16, 0.55, smoothstep(8.0, 13.0, aSize)) : 0.3; // a few brain files stay easy to find
    vA = min(aDim, 1.0) * (free || lit > 0.5 ? 1.0 : mix(far, 1.0, smoothstep(-0.3, 0.25, facing))) * step(aDelay, uTime);
    // beads catch the light of the surface they sit on, so thousands of them model the figure
    vLight = free ? 1.0 : 0.84 + 0.2 * max(dot(n, vec3(-0.45, 0.6, 0.66)), 0.0) + 0.55 * studio(reflect(-v, n)).g;
    vColor = color; vKind = aKind;
    // never wider than the room between neighbours, so a crowded place stays separate beads
    float room = max((aKind > 1.5 ? 1.3 : 1.8) * uDpr, 0.85 * aSpace * uScale / -mv.z);
    vSize = lit > 0.5 ? aSize * 1.7 * uZoom * uDpr : min(aSize * (aDim > 1.1 ? 1.25 : 1.0) * uZoom * uDpr, room);
    if (aKind > 1.5 && lit < 0.5) vA *= mix(0.6, 1.0, smoothstep(1.5, 5.0, vSize / uDpr)); // a crowded brain stays metal
    gl_PointSize = vSize * 1.6 + 2.0;
    gl_Position = projectionMatrix * mv;
  }`;

const nodeFragment = `
  uniform float uDpr, uLight;
  varying vec3 vColor; varying float vA, vSize, vKind, vLight;
  ${STUDIO}
  void main() {
    vec2 p = (gl_PointCoord - 0.5) * (vSize * 1.6 + 2.0);
    float r = length(p), R = vSize * 0.5;
    float cover = clamp(R - r + 0.5, 0.0, 1.0);
    vec3 col; float a;
    if (vKind > 0.5 && vKind < 1.5) { // raw item: an open ring
      a = cover * clamp(r - (R - 1.25 * uDpr) + 0.5, 0.0, 1.0);
      col = vColor * a;
    } else {
      vec3 n = vec3(p.x, -p.y, 0.0) / max(R, 1.0);
      n.z = sqrt(max(0.0, 1.0 - dot(n.xy, n.xy)));
      n = normalize(n);
      float key = max(dot(n, vec3(-0.45, 0.6, 0.66)), 0.0);
      vec3 env = studio(2.0 * n.z * n - vec3(0.0, 0.0, 1.0));
      vec3 ball = vColor * mix(0.34 + 0.72 * key, 0.75 + 0.6 * key, uLight)
        + env * mix(0.42, 0.3, uLight) + pow(key, 24.0) * 0.55;
      // too small to model: a flat, clean dot
      col = mix(vColor, ball, smoothstep(3.0, 8.0, vSize / uDpr * 1.3)) * mix(vLight, 1.0, uLight) * cover;
      // contact shadow, falling a little below; a tight dark ring round the beads on the brain
      float brain = step(1.5, vKind);
      float shade = 1.0 - smoothstep(R * (0.9 + 0.15 * brain), R * 1.55, length(p - vec2(0.0, R * 0.2 * (1.0 - brain))));
      shade *= mix(mix(0.62, 0.2, uLight), 0.85, brain) * smoothstep(2.0, 6.0, vSize / uDpr);
      a = cover + shade * (1.0 - cover);
    }
    if (a * vA < 0.01) discard;
    gl_FragColor = vec4(col * vA, a * vA);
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
  ["head", [0.055, 1.665, 0.045], [0, 0, 1]], ["neck", [0, 1.535, -0.03], [0, 0, 1]], ["chest", [0.08, 1.35, 0.02], [0, 0, 1]],
  ["stomach", [0.075, 1.13, -0.02], null], ["abdomen", [-0.07, 0.98, 0.02], [0, 0, 1]],
  ["arms", [0.33, 1.2, -0.09], [1, 0, 0]], ["legs", [0.13, 0.55, -0.04], [0, 0, 1]], ["feet", [0.2, 0.04, 0], [0, 0, 1]],
];
const PART_OF_REGION = ["head", "neck", "chest", "abdomen", "arms", "arms", "arms", "abdomen", "legs", "legs", "feet"];

const BRAIN_AREA = 0.075; // m², the part of the brain that notes sit on
const CANDIDATES = 20;

// Points in cells the size of `reach`, to ask how close the nearest one is (squared, capped at reach).
// Stops early once the answer is no more than `enough`.
function grid(reach) {
  const cells = new Map();
  const key = (i, j, k) => (i + 512) * 1048576 + (j + 512) * 1024 + k + 512;
  return {
    add(p) {
      const k = key(Math.floor(p[0] / reach), Math.floor(p[1] / reach), Math.floor(p[2] / reach));
      const cell = cells.get(k);
      if (cell) cell.push(p); else cells.set(k, [p]);
    },
    near(p, enough = -1) {
      const x = Math.floor(p[0] / reach), y = Math.floor(p[1] / reach), z = Math.floor(p[2] / reach);
      let best = reach * reach;
      for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) for (let k = -1; k <= 1; k++) {
        const cell = cells.get(key(x + i, y + j, z + k));
        if (!cell) continue;
        for (const q of cell) {
          const d = (q[0] - p[0]) * (q[0] - p[0]) + (q[1] - p[1]) * (q[1] - p[1]) + (q[2] - p[2]) * (q[2] - p[2]);
          if (d < best) best = d;
        }
        if (best <= enough) return best;
      }
      return best;
    },
  };
}

// Best candidate: of CANDIDATES draws, the one farthest from what is already placed.
function farthest(placed, draw) {
  let best, score = -1;
  for (let k = 0; k < CANDIDATES; k++) {
    const c = draw(), d = placed.near(c.p, score);
    if (d > score) { score = d; best = c; }
  }
  placed.add(best.p);
  return best;
}

const ease = (t) => t * t * t * (t * (t * 6 - 15) + 10); // long and soft at both ends
// How far along a flight a dot is, matching the vertex shader.
const progress = (time, delay, dur) => {
  const t = Math.min(1, Math.max(0, (time - delay) / Math.abs(dur)));
  return dur < 0 ? 1 - (1 - t) ** 3 : ease(t);
};

export async function createBody(canvas, { onHover, onSelect, onAnchors } = {}) {
  let renderer;
  try {
    renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
  } catch {
    throw new Error("This browser could not start WebGL, so the body cannot be drawn.");
  }
  const res = await fetch(new URL("./assets/body.bin", import.meta.url));
  if (!res.ok) { renderer.dispose(); throw new Error("The body model could not be loaded."); }
  const mesh = readBody(await res.arrayBuffer());

  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(30, 1, 0.02, 30);
  const controls = new OrbitControls(camera, canvas);
  Object.assign(controls, { enableDamping: true, dampingFactor: 0.09, minDistance: 0.4, maxDistance: 7,
    minPolarAngle: 0.25, maxPolarAngle: 2.5, autoRotateSpeed: 0.45 });
  const calm = matchMedia("(prefers-reduced-motion: reduce)");

  const U = {
    uScale: { value: 1000 }, uDpr: { value: 1 }, uBg: { value: new THREE.Color() }, uLight: { value: 0 },
    uTime: { value: 0 }, uZoom: { value: 1 }, uDim: { value: 1 }, uDetail: { value: 0 },
  };
  const add = (object, order) => { object.renderOrder = order; object.frustumCulled = false; scene.add(object); return object; };

  const material = (fragmentShader, extra = {}, options = {}) => new THREE.ShaderMaterial({
    uniforms: { ...U, ...extra }, vertexShader: surfaceVertex, fragmentShader, ...options });
  const glass = (strength) => material(glassFragment, { uGlass: { value: strength } },
    { transparent: true, premultipliedAlpha: true, depthWrite: false });

  // Organs first and solid, then the glass over them.
  const brain = makeBrain();
  const metal = material(metalFragment, {}, { defines: { METAL: 1 } });
  for (const geo of brain.geometries) {
    geo.setAttribute("soft", new THREE.BufferAttribute(relax(geo.attributes.normal.array.slice(), geo.index.array, 14), 3));
    add(new THREE.Mesh(geo, metal), 0);
  }
  add(new THREE.Mesh(makeStomach(), glass(0.8)), 0.5); // before the skin's depth, which would hide it

  const skinGeo = new THREE.BufferGeometry()
    .setAttribute("position", new THREE.BufferAttribute(mesh.position, 3))
    .setAttribute("normal", new THREE.BufferAttribute(mesh.normal, 3))
    .setIndex(new THREE.BufferAttribute(mesh.index, 1));
  // Depth first, so far limbs and the back do not shine through. The unsplit triangles do (a quarter of the
  // work), pushed 12 mm back so the smooth skin always lies in front of them.
  const shell = new THREE.BufferGeometry().setAttribute("position", skinGeo.attributes.position).setIndex(new THREE.BufferAttribute(mesh.coarse, 1));
  add(new THREE.Mesh(shell, new THREE.ShaderMaterial({ colorWrite: false, transparent: true,
    vertexShader: "void main() { vec4 mv = modelViewMatrix * vec4(position, 1.0); mv.xyz *= 1.0 + 0.012 / length(mv.xyz); gl_Position = projectionMatrix * mv; }",
    fragmentShader: "void main() { gl_FragColor = vec4(0.0); }" })), 1);
  const skinGlass = glass(1);
  skinGlass.depthWrite = true;
  add(new THREE.Mesh(skinGeo, skinGlass), 2);

  // Places for files on the skin, crown first.
  const skin = sampleSurface(mesh, 60000, rng(7));
  const byHeight = Uint32Array.from({ length: 60000 }, (_, i) => i).sort((a, b) => skin.position[b * 3 + 1] - skin.position[a * 3 + 1]);

  // Nodes
  const nodeMaterial = new THREE.ShaderMaterial({ uniforms: U, vertexShader: nodeVertex, fragmentShader: nodeFragment,
    transparent: true, premultipliedAlpha: true, depthWrite: false, depthTest: false });
  const nodes = add(new THREE.Points(new THREE.BufferGeometry(), nodeMaterial), 5);
  const FIELDS = { position: 3, aFrom: 3, aVia: 3, aNormal: 3, color: 3, aDelay: 1, aDur: 1, aSize: 1, aSpace: 1, aKind: 1, aDim: 1 };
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

  const LINKS = 512, STEPS = 12;
  const linkGeo = new THREE.BufferGeometry().setAttribute("position", new THREE.BufferAttribute(new Float32Array(LINKS * STEPS * 6), 3));
  const linkMaterial = new THREE.LineBasicMaterial({ transparent: true, opacity: 0.32, depthTest: false });
  add(new THREE.LineSegments(linkGeo, linkMaterial), 4);
  linkGeo.setDrawRange(0, 0);

  const ringMaterial = () => new THREE.ShaderMaterial({
    uniforms: { uColor: { value: new THREE.Color() }, uSize: { value: 16 }, uDpr: U.uDpr }, transparent: true, depthTest: false,
    vertexShader: `uniform float uSize, uDpr; void main() { gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); gl_PointSize = uSize * uDpr; }`,
    fragmentShader: `uniform vec3 uColor; uniform float uSize, uDpr; void main() {
      float s = uSize * uDpr, r = length(gl_PointCoord - 0.5) * s;
      float a = clamp(s * 0.5 - r, 0.0, 1.0) * clamp(r - s * 0.5 + 1.1 * uDpr + 1.0, 0.0, 1.0);
      if (a < 0.01) discard; gl_FragColor = vec4(uColor, a); }`,
  });
  const marker = () => {
    const m = add(new THREE.Points(new THREE.BufferGeometry().setAttribute("position", new THREE.BufferAttribute(new Float32Array(3), 3)), ringMaterial()), 6);
    m.visible = false;
    return m;
  };
  const selRing = marker(), hoverRing = marker();

  // State
  let list = [], byPath = new Map(), theme = THEMES.dark;
  let selected = null, hovered = null, focus = null, autoTurn = true, down = null;
  // seconds since the body was made; a flight keeps its start time however often the data changes
  const epoch = performance.now();
  const clock = () => (performance.now() - epoch) / 1000;
  let flight = null, dataEnd = 0;
  const counts = Object.fromEntries(ANCHORS.map(([id]) => [id, 0]));

  // Files are one material: folders no longer colour them.

  const tmpColor = new THREE.Color();
  function paint() {
    const few = focus && focus.size > 0 && focus.size <= 20;
    U.uDim.value = focus ? 0.55 : 1;
    list.forEach((node, i) => {
      const lit = focus?.has(node.path), chosen = node.path === selected;
      const accent = chosen || lit;
      tmpColor.set(accent ? theme.accent : node.region === "brain" || node.region === "brainstem" ? theme.brain : theme.bead);
      // raw ShaderMaterial output is sRGB already
      tmpColor.convertLinearToSRGB();
      if (!accent && node.region === "body") tmpColor.lerp(U.uBg.value, node.fade);
      tmpColor.toArray(A.color, i * 3);
      A.aDim[i] = !focus ? 1 : lit ? (few ? 2 : 1.25) : 0.14;
    });
    if (capacity) nodes.geometry.attributes.color.needsUpdate = nodes.geometry.attributes.aDim.needsUpdate = true;
  }

  // Where a node is right now, matching the vertex shader.
  function positionOf(i, out, time = U.uTime.value) {
    const t = progress(time, A.aDelay[i], A.aDur[i]);
    const a = (1 - t) * (1 - t), b = 2 * t * (1 - t), c = t * t, j = i * 3;
    return out.set(
      a * A.aFrom[j] + b * A.aVia[j] + c * A.position[j],
      a * A.aFrom[j + 1] + b * A.aVia[j + 1] + c * A.position[j + 1],
      a * A.aFrom[j + 2] + b * A.aVia[j + 2] + c * A.position[j + 2]);
  }

  // Layout: fills node.p (place), node.n (outward normal, zero = never dimmed by facing), node.part and
  // node.space (room to its neighbours). `next` is in rank order, and a place depends only on the rank.
  function layout(next) {
    const notes = next.filter((n) => !n.raw);
    const stemSize = stemRoom(notes.length);
    const v = new THREE.Vector3();

    const cortex = notes.filter((n) => n.region === "brain");
    const room = brainRoom(notes.length);
    const onBrain = grid(1.6 * Math.sqrt(BRAIN_AREA / room)), pickSite = rng(23);
    for (const node of cortex) {
      const { p, n } = farthest(onBrain, () => brain.sites[(pickSite() * brain.sites.length) | 0]);
      node.p = [p[0] + n[0] * 0.003, p[1] + n[1] * 0.003, p[2] + n[2] * 0.003];
      node.n = n;
      node.space = Math.sqrt(BRAIN_AREA / cortex.length);
      node.part = "brain";
    }

    notes.filter((n) => n.region === "brainstem").forEach((node, i) => {
      // golden-angle beads round the stem, most important highest
      const t = 0.05 + ((i + 0.5) / stemSize) * 0.15;
      SPINE.getPointAt(Math.min(1, t), v);
      const a = i * 2.39996, r = 0.018;
      node.p = [v.x + Math.cos(a) * r, v.y, v.z + Math.sin(a) * r];
      node.n = [0, 0, 0];
      node.space = Math.sqrt(0.0125 / stemSize);
      node.part = "brainstem";
    });

    const body = notes.filter((n) => n.region === "body");
    const M = byHeight.length, pickSkin = rng(29);
    const spacing = (pass) => Math.sqrt(skin.area / (FIRST_PASS * (2 ** (pass + 1) - 1)));
    const space = body.length ? spacing(bodyPlace(body.length - 1).pass) : 0;
    let placed, current = -1;
    body.forEach((node, rank) => {
      const { pass, size, at } = bodyPlace(rank);
      if (pass !== current) {
        current = pass;
        placed = grid(1.4 * spacing(pass));
        for (let i = 0; i < rank; i++) placed.add(body[i].p);
      }
      const half = Math.max(30, (1.5 * M) / size);
      const found = farthest(placed, () => {
        const s = Math.round(at * M + (pickSkin() * 2 - 1) * half);
        const i = byHeight[Math.min(M - 1, s < 0 ? -s : s >= M ? 2 * (M - 1) - s : s)];
        return { p: Array.from(skin.position.subarray(i * 3, i * 3 + 3)), i };
      });
      node.p = found.p;
      node.n = skin.normal.subarray(found.i * 3, found.i * 3 + 3);
      node.space = space;
      node.part = PART_OF_REGION[mesh.region[skin.vertex[found.i]]];
    });

    const raw = next.filter((n) => n.raw);
    const min = Math.min(0.02, 0.085 / Math.cbrt(raw.length || 1));
    const inStomach = grid(min);
    for (const node of raw) {
      const random = rng((hashUnit(node.path) * 4294967296) | 0);
      let p;
      for (let k = 0; k < 20; k++) {
        const t = 0.08 + random() * 0.84, r = stomachRadius(t) * 0.82 * Math.sqrt(random()), a = random() * Math.PI * 2;
        STOMACH.getPointAt(t, v);
        p = [v.x + Math.cos(a) * r * 0.8, v.y + Math.sin(a) * r * 0.8, v.z + (random() - 0.5) * r];
        if (inStomach.near(p) >= min * min) break;
      }
      inStomach.add(p);
      node.p = p;
      node.n = [0, 0, 0];
      node.space = min * 1.5;
      node.part = "stomach";
    }
  }

  // pace: seconds over which new files set out; flights are never longer than three times that.
  function setData({ notes = [], raw = [] }, { pace: spread = 1.8 } = {}) {
    const time = clock(), still = calm.matches, duration = Math.min(1.6, 3 * spread);
    const old = byPath, v = new THREE.Vector3(), was = new Map();
    for (const [path, { index: i, p }] of old) {
      was.set(path, { to: p, at: positionOf(i, v, time).toArray(), from: A.aFrom.slice(i * 3, i * 3 + 3),
        via: A.aVia.slice(i * 3, i * 3 + 3), delay: A.aDelay[i], dur: A.aDur[i] });
    }

    const next = notes.map((item) => ({ path: item.path, item, region: item.region, raw: false }))
      .concat(raw.filter((r) => r.note === null).map((item) => ({ path: item.path, item, region: "stomach", raw: true })));
    next.sort((a, b) => a.raw - b.raw || (a.raw ? (a.path < b.path ? -1 : 1) : byRank(a.item, b.item)));
    layout(next);

    reserve(next.length);
    byPath = new Map();
    for (const id in counts) counts[id] = 0;
    // clearly visible with few files, finer as they add up
    const base = Math.max(3.4, Math.min(11, 7.4 * (200 / next.length) ** 0.28));
    let fresh = 0, end = 0;
    const freshTotal = next.reduce((s, n) => s + (old.has(n.path) ? 0 : 1), 0);
    next.forEach((node, i) => {
      node.index = i;
      byPath.set(node.path, node);
      counts[node.part]++;
      const prev = was.get(node.path), to = node.p;
      const halfway = (a) => [(a[0] + to[0]) / 2, (a[1] + to[1]) / 2, (a[2] + to[2]) / 2];
      const swallow = () => (node.raw || node.region !== "body" || node.part === "head" ? MOUTH : THROAT);
      let from = to, via = to, delay = time - duration, dur = duration;
      if (still) {
        // there already
      } else if (!prev) {
        from = MOUTH;
        via = swallow();
        delay = time + (fresh++ / Math.max(1, freshTotal)) * spread;
      } else if (prev.to.every((x, k) => Math.abs(x - to[k]) < 1e-5)) {
        ({ from, via, delay, dur } = prev); // same place: waiting or travelling, it carries on untouched
      } else if (prev.delay > time) {
        ({ from, delay, dur } = prev); // not set out yet: only the destination changes
        via = from.every((x, k) => Math.abs(x - MOUTH[k]) < 1e-5) ? swallow() : halfway(from);
      } else {
        from = prev.at;
        delay = time;
        const done = progress(time, prev.delay, prev.dur);
        if (done < 1) { // under way: the rest of its curve, bent to the new place, without stopping first
          via = [0, 1, 2].map((k) => prev.via[k] + (to[k] - prev.via[k]) * done);
          dur = -duration;
        } else via = halfway(from);
      }
      A.position.set(to, i * 3);
      A.aFrom.set(from, i * 3);
      A.aVia.set(via, i * 3);
      A.aDelay[i] = delay;
      A.aDur[i] = dur;
      if (!still) end = Math.max(end, delay + Math.abs(dur));
      A.aNormal.set(node.n, i * 3);
      // importance as subtle steps: the top ranks are larger and brighter
      const q = i / next.length;
      const [grow, fade] = q < 0.02 ? [1.45, 0] : q < 0.12 ? [1.22, 0.04] : q < 0.5 ? [1, 0.12] : [0.86, 0.22];
      node.fade = fade;
      A.aSize[i] = node.raw ? Math.max(6, base * 1.2) : base * grow * ({ brainstem: 0.95, brain: Math.max(0.72, 1.1 - next.length / 90) }[node.region] || 1); // the brain is small on screen
      A.aSpace[i] = node.space * ({ brain: 0.68, brainstem: 0.7 }[node.region] || 1); // metal must show between the beads
      A.aKind[i] = node.raw ? 1 : node.region === "body" ? 0 : 2; // 2: sits on metal
    });
    list = next;
    if (empty !== !list.length) {
      empty = !list.length;
      refit();
    }
    nodes.geometry.setDrawRange(0, list.length);
    for (const attr of Object.values(nodes.geometry.attributes)) attr.needsUpdate = true;
    paint();
    dataEnd = end > time ? end + 0.1 : 0;
    U.uTime.value = time;
    last = 0; // the time this took is not a slow frame

    if (selected && !byPath.has(selected)) selected = null;
    if (hovered && !byPath.has(hovered)) hovered = null;
    moved = true;
    invalidate();
  }

  // Selection, hover, links
  const v = new THREE.Vector3(), w = new THREE.Vector3();
  // CSS size of a dot as the vertex shader draws it.
  function shownSize(i) {
    const room = Math.max(1.8, (0.85 * A.aSpace[i] * U.uScale.value) / U.uDpr.value / camera.position.distanceTo(positionOf(i, v)));
    const size = A.aSize[i] * U.uZoom.value;
    return A.aDim[i] > 1.5 ? size * 1.7 : Math.min(size * (A.aDim[i] > 1.1 ? 1.25 : 1), room);
  }
  function decorate() {
    for (const [ring, path, size] of [[selRing, selected, 12], [hoverRing, hovered, 9]]) {
      const node = path && byPath.get(path);
      ring.visible = !!node;
      if (!node) continue;
      positionOf(node.index, v).toArray(ring.geometry.attributes.position.array);
      ring.geometry.attributes.position.needsUpdate = true;
      ring.material.uniforms.uSize.value = shownSize(node.index) + size;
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
          positionOf(node.index, v);
          positionOf(to.index, w);
          const lift = v.distanceTo(w) * 0.16;
          for (let k = 0; k < STEPS * 2; k++) {
            const t = ((k + 1) >> 1) / STEPS, o = (n * STEPS * 2 + k) * 3;
            pos[o] = v.x + (w.x - v.x) * t;
            pos[o + 1] = v.y + (w.y - v.y) * t + lift * 4 * t * (1 - t);
            pos[o + 2] = v.z + (w.z - v.z) * t;
          }
          n++;
        }
    }
    linkGeo.setDrawRange(0, n * STEPS * 2);
    linkGeo.attributes.position.needsUpdate = true;
  }

  // Camera. A shot is [target, theta, phi, height and width to fit]; it is refitted when the canvas changes
  // size, until the user moves the camera.
  const fitDistance = (h, w) => Math.max(h, w / camera.aspect) / (2 * Math.tan(THREE.MathUtils.degToRad(camera.fov / 2)));
  let shot = null, shotName = "body", empty = false;
  const tall = () => width / height < 0.75; // a phone held upright
  function namedShot(name) {
    let [target, theta, phi, h, w] = VIEWS[name];
    if (name === "body" || name === "front") {
      // turned a little further, the arms take less width and the figure can use the height
      if (tall()) { if (name === "body") theta = 0.9; w = 0.98; }
      if (empty) { // feet stay clear of the words and buttons at the bottom
        h = 1.84 / Math.max(0.5, 1 - 175 / height);
        target = [target[0], 1.83 + (15 / height) * h - h / 2, target[2]];
      }
    }
    return [target, theta, phi, h, w];
  }
  function flyTo([target, theta, phi, h, w]) {
    const s = new THREE.Spherical().setFromVector3(v.copy(camera.position).sub(controls.target));
    theta = s.theta + Math.atan2(Math.sin(theta - s.theta), Math.cos(theta - s.theta));
    flight = { start: performance.now(), ms: calm.matches ? 0 : 1400, t0: controls.target.clone(), t1: new THREE.Vector3(...target),
      s0: s, s1: new THREE.Spherical(fitDistance(h, w), phi, theta) };
    invalidate();
  }
  function refit() {
    if (!shot) return;
    const [target, , , h, w] = shot();
    if (flight) {
      flight.t1.set(...target);
      flight.s1.radius = fitDistance(h, w);
    } else {
      v.copy(camera.position).sub(controls.target).setLength(fitDistance(h, w));
      controls.target.set(...target);
      camera.position.copy(controls.target).add(v);
      camera.lookAt(controls.target);
    }
  }
  const view = (name) => {
    shotName = VIEWS[name] ? name : "body";
    const n = shotName;
    shot = () => namedShot(n);
    flyTo(shot());
  };
  // Close on the dot, but in the head the whole head and neck stay in the picture.
  function shotOf(node) {
    const [x, y, z] = node.n;
    const s = new THREE.Spherical().setFromVector3(v.copy(camera.position).sub(controls.target));
    // turn to face the node; inner ones keep the current side
    let theta = s.theta, phi = 1.45;
    if (x || y || z) { theta = Math.atan2(x, z); phi = Math.min(1.9, Math.max(0.8, Math.acos(Math.max(-1, Math.min(1, y))))); }
    if (node.raw) return [node.p, theta, phi, 0.43, 0.36];
    if (!["brain", "brainstem", "head", "neck"].includes(node.part)) return [node.p, theta, phi, 0.59, 0.46];
    const centre = [0, 1.655, -0.035];
    return [centre.map((c, k) => c + (node.p[k] - c) * 0.15), theta, Math.min(1.6, Math.max(1.25, phi)), 0.47, 0.4];
  }
  function select(path) {
    selected = byPath.has(path) ? path : null;
    if (selected) {
      const chosen = shotOf(byPath.get(selected));
      shot = () => chosen;
      shotName = null;
      flyTo(chosen);
    }
    paint();
    moved = true;
    invalidate();
  }

  // Frames are drawn only while something moves.
  let frameId = 0, last = 0, moved = true, width = 1, height = 1, disposed = false;
  function invalidate() { if (!frameId && !disposed) frameId = requestAnimationFrame(frame); }

  // Without a graphics card a frame can take the whole processor, so there the body stops turning by itself.
  let slow = false, pace = 16, swing = 1;
  function frame(ms) {
    frameId = 0;
    if (last && !slow) {
      pace += (Math.min(200, ms - last) - pace) * 0.05;
      slow = pace > 45;
    }
    const dt = last ? Math.min(0.05, (ms - last) / 1000) : 1 / 60;
    last = ms;
    let busy = false;
    if (dataEnd) {
      U.uTime.value = clock();
      if (U.uTime.value > dataEnd) dataEnd = 0;
      busy = true;
      moved = true;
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
      if (tall() && (shotName === "body" || shotName === "front")) {
        const theta = controls.getAzimuthalAngle();
        if (theta > 1.1) swing = 1;
        else if (theta < 0.7) swing = -1;
      } else swing = 1;
      controls.autoRotateSpeed = 0.45 * swing;
      controls.autoRotate = autoTurn && !slow && !down && !selected && !hovered && !calm.matches;
      if (controls.update(dt)) { busy = true; moved = true; }
    }

    const dist = camera.position.distanceTo(controls.target);
    const px = U.uScale.value / U.uDpr.value; // CSS px per metre at 1 m
    U.uZoom.value = Math.min(1.7, Math.max(0.6, ((px / dist) / 420) ** 0.45));
    U.uDetail.value = Math.min(1, Math.max(0, (2.6 - dist) / 1.8)); // folds come in as the head gets close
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
      if (down.drag) { shot = null; hover(null, ev.offsetX, ev.offsetY); }
    } else hover(pick(ev.offsetX, ev.offsetY), ev.offsetX, ev.offsetY);
    invalidate();
  });
  const release = (ev) => {
    const was = down;
    down = null;
    if (ev.type === "pointerup" && was && !was.drag && was.button === 0) {
      const node = pick(ev.offsetX, ev.offsetY);
      selected = node ? node.path : null;
      paint();
      moved = true;
      onSelect?.(itemOf(node));
    }
    invalidate();
  };
  // capture: OrbitControls releases pointer capture in its own pointerup
  listen("pointerup", release);
  listen("pointercancel", release);
  listen("pointerleave", (ev) => hover(null, ev.offsetX, ev.offsetY));
  listen("wheel", () => { flight = shot = null; invalidate(); });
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
    U.uLight.value = theme.light;
    // custom shaders write sRGB directly, so keep these colours unconverted
    U.uBg.value.set(theme.bg).convertLinearToSRGB();
    selRing.material.uniforms.uColor.value.set(theme.accent).convertLinearToSRGB();
    hoverRing.material.uniforms.uColor.value.set(theme.bead).convertLinearToSRGB();
    linkMaterial.color.set(theme.link);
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
      shot = () => namedShot("body");
      const [target, theta, phi, h, w] = shot();
      controls.target.set(...target);
      camera.position.setFromSphericalCoords(fitDistance(h, w), phi, theta).add(controls.target);
      camera.lookAt(controls.target);
      framed = true;
    } else refit();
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
    setAutoTurn(on) { autoTurn = !!on; slow = false; pace = 16; invalidate(); },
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
