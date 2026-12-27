// The body's surfaces: the baked skin mesh and the procedural organs. Metres, feet at y=0, facing +z.
import * as THREE from "three";

export function rng(seed) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const smooth = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };

// Gradient noise, about -0.7..0.7.
const grad = (i, j, k, x, y, z) => {
  let h = Math.imul(i, 374761393) ^ Math.imul(j, 668265263) ^ Math.imul(k, 2147483647);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  h = (h ^ (h >>> 16)) & 15;
  const u = h < 8 ? x : y, v = h < 4 ? y : h === 12 || h === 14 ? x : z;
  return (h & 1 ? -u : u) + (h & 2 ? -v : v);
};
const fade = (t) => t * t * t * (t * (t * 6 - 15) + 10);
const lerp = THREE.MathUtils.lerp;
function noise(x, y, z) {
  const i = Math.floor(x), j = Math.floor(y), k = Math.floor(z);
  x -= i; y -= j; z -= k;
  const u = fade(x), v = fade(y), w = fade(z);
  return lerp(
    lerp(lerp(grad(i, j, k, x, y, z), grad(i + 1, j, k, x - 1, y, z), u),
      lerp(grad(i, j + 1, k, x, y - 1, z), grad(i + 1, j + 1, k, x - 1, y - 1, z), u), v),
    lerp(lerp(grad(i, j, k + 1, x, y, z - 1), grad(i + 1, j, k + 1, x - 1, y, z - 1), u),
      lerp(grad(i, j + 1, k + 1, x, y - 1, z - 1), grad(i + 1, j + 1, k + 1, x - 1, y - 1, z - 1), u), v), w);
}

export const BRAIN_CENTRE = new THREE.Vector3(0, 1.722, -0.061);

// Winding sulci: the zero crossings of domain-warped noise.
function gyri(x, y, z, side) {
  const s = side * 7, f = 32;
  const wx = noise(x * f + s, y * f, z * f), wy = noise(x * f, y * f + 9, z * f + s), wz = noise(x * f, y * f + s, z * f + 17);
  const n = noise(x * 60 + wx * 2, y * 60 + wy * 2 + s, z * 60 + wz * 2);
  return 1 - smooth(0.035, 0.19, Math.abs(n));
}

// One cerebral hemisphere: d is a unit direction, side is +1 (body's left) or -1. Returns groove depth 0..1.
function cortex(d, side, out) {
  const lat = d.x * side; // +1 outer face, -1 medial wall
  const { y, z } = d;
  let px = lat >= 0 ? lat * 0.065 : lat * 0.006;
  let py = y * lerp(0.033, 0.057 * (1 - 0.1 * smooth(0.3, 1, z) - 0.1 * smooth(0.4, 1, -z)), smooth(-0.55, 0.45, y));
  let pz = z * 0.087;
  px *= 1 - 0.2 * smooth(0.1, 1, z) - 0.12 * smooth(0.55, 1, -z);
  // orbital surface of the frontal lobe sits a little higher than the rest of the base
  if (y < 0) py += 0.006 * smooth(0.35, 0.95, z) * -y;

  const x = px * side + side * 0.0022;
  const groove = gyri(x, py, pz, side);
  // central sulcus: from the crown down and forward
  const central = smooth(0.15, 0.4, lat) * smooth(-0.3, 0, y) * (1 - smooth(0.015, 0.075, Math.abs(z - (-0.16 + (1 - y) * 0.3 + 0.05 * Math.sin(y * 13)))));
  const g = Math.max(groove, central, smooth(0.22, 0.04, lat) * smooth(-0.2, 0.3, y)); // last term: longitudinal fissure
  const depth = -0.0062 * g - 0.002 * central;
  const len = Math.hypot(px, py, pz) || 1;
  const k = 1 + depth / len;
  out.set(x + px * side * (k - 1), BRAIN_CENTRE.y + py * k, BRAIN_CENTRE.z + pz * k);
  return g;
}

// Temporal lobe: its own body under the hemisphere, so the lateral fissure falls out of the gap between them.
function temporal(d, side, out) {
  const g = gyri(d.x * 0.029 + side * 0.037, d.y * 0.022, d.z * 0.058, side * 3);
  const taper = 1 - 0.22 * smooth(0, -1, d.z);
  const k = 1 - 0.1 * g;
  out.set(side * 0.035 + d.x * 0.029 * k * taper, 1.695 + d.y * 0.022 * k * taper - d.z * 0.01, -0.053 + d.z * 0.059 * k);
  return g;
}

function cerebellum(d, _side, out) {
  const notch = 1 - 0.28 * Math.exp(-((d.x / 0.16) ** 2)) * smooth(0.1, -0.7, d.z);
  const fold = Math.abs(Math.sin(d.y * 13 + 3 * d.x * d.x + noise(d.x * 3, d.y * 3, d.z * 3) * 1.2));
  const groove = 1 - smooth(0.1, 0.65, fold);
  const k = notch * (1 - 0.08 * groove);
  out.set(d.x * 0.054 * k, 1.669 + d.y * 0.026 * k, -0.106 + d.z * 0.036 * k);
  return groove;
}

// web/assets/body.bin, written by scripts/build-body.py.
export function readBody(buffer) {
  const [n, m] = new Uint32Array(buffer, 0, 2);
  const position = Float32Array.from(new Int16Array(buffer, 8, n * 3), (c) => c / 16000);
  const normal = Float32Array.from(new Int8Array(buffer, 8 + n * 6, n * 3), (c) => c / 127);
  const region = new Uint8Array(buffer, 8 + n * 9, n);
  const coarse = new Uint16Array(buffer, 8 + n * 10, m); // the triangles before splitting; their corners stay first
  const mesh = smoothed({ position, normal, region, index: coarse });
  relax(mesh.normal, mesh.index, 16); // byte normals and split triangles show up as facets in a glossy highlight
  return { ...mesh, coarse };
}

// Averages every normal with its neighbours, `times` over, in place.
export function relax(normal, index, times) {
  const sum = new Float32Array(normal.length);
  while (times--) {
    sum.set(normal);
    for (let t = 0; t < index.length; t += 3)
      for (let e = 0; e < 3; e++) {
        const a = index[t + e] * 3, b = index[t + ((e + 1) % 3)] * 3;
        for (let k = 0; k < 3; k++) { sum[a + k] += normal[b + k]; sum[b + k] += normal[a + k]; }
      }
    for (let i = 0; i < normal.length; i += 3) {
      const len = Math.hypot(sum[i], sum[i + 1], sum[i + 2]) || 1;
      for (let k = 0; k < 3; k++) normal[i + k] = sum[i + k] / len;
    }
  }
  return normal;
}

// Splits every triangle in four, bulging the new corners along the normals, so silhouettes are not faceted.
function smoothed({ position, normal, region, index }) {
  const P = Array.from(position), N = Array.from(normal), R = Array.from(region), out = [], mids = new Map();
  const mid = (a, b) => {
    const key = a < b ? a * 65536 + b : b * 65536 + a;
    if (mids.has(key)) return mids.get(key);
    const m = [0, 1, 2].map((k) => (position[a * 3 + k] + position[b * 3 + k]) / 2);
    const lift = [a, b].map((v) => [0, 1, 2].reduce((s, k) => s + (position[v * 3 + k] - m[k]) * normal[v * 3 + k], 0));
    const n = [0, 1, 2].map((k) => normal[a * 3 + k] + normal[b * 3 + k]), len = Math.hypot(...n) || 1;
    for (let k = 0; k < 3; k++) {
      P.push(m[k] + 0.375 * (lift[0] * normal[a * 3 + k] + lift[1] * normal[b * 3 + k]));
      N.push(n[k] / len);
    }
    R.push(region[a]);
    mids.set(key, R.length - 1);
    return R.length - 1;
  };
  for (let t = 0; t < index.length; t += 3) {
    const [a, b, c] = index.subarray(t, t + 3), ab = mid(a, b), bc = mid(b, c), ca = mid(c, a);
    out.push(a, ab, ca, ab, b, bc, ca, bc, c, ab, bc, ca);
  }
  return { position: Float32Array.from(P), normal: Float32Array.from(N), region: Uint8Array.from(R), index: Uint32Array.from(out) };
}

/** Area-weighted points on a mesh. `vertex` is a corner of the triangle each one lies on. */
export function sampleSurface({ position: P, normal: N, index }, count, random) {
  const area = new Float64Array(index.length / 3);
  const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3();
  let total = 0;
  for (let t = 0; t < area.length; t++) {
    a.fromArray(P, index[t * 3] * 3); b.fromArray(P, index[t * 3 + 1] * 3); c.fromArray(P, index[t * 3 + 2] * 3);
    total += b.sub(a).cross(c.sub(a)).length() / 2;
    area[t] = total;
  }
  const out = { position: new Float32Array(count * 3), normal: new Float32Array(count * 3), vertex: new Uint32Array(count), area: total };
  for (let i = 0; i < count; i++) {
    const r = ((i + random()) / count) * total; // stratified: even spacing, no clumps
    let lo = 0, hi = area.length - 1;
    while (lo < hi) { const m = (lo + hi) >> 1; if (area[m] < r) lo = m + 1; else hi = m; }
    let u = random(), v = random();
    if (u + v > 1) { u = 1 - u; v = 1 - v; }
    const i0 = index[lo * 3], i1 = index[lo * 3 + 1], i2 = index[lo * 3 + 2], w = 1 - u - v;
    for (let k = 0; k < 3; k++) {
      out.position[i * 3 + k] = P[i0 * 3 + k] * w + P[i1 * 3 + k] * u + P[i2 * 3 + k] * v;
      out.normal[i * 3 + k] = N[i0 * 3 + k] * w + N[i1 * 3 + k] * u + N[i2 * 3 + k] * v;
    }
    out.vertex[i] = i0;
  }
  return out;
}

// Displaced sphere. Normals point outward.
function sculpt(shape, side) {
  const geo = new THREE.SphereGeometry(1, 110, 78).rotateX(Math.PI / 2);
  const pos = geo.attributes.position, d = new THREE.Vector3(), p = new THREE.Vector3();
  const grooves = new Float32Array(pos.count);
  for (let i = 0; i < pos.count; i++) {
    d.fromBufferAttribute(pos, i).normalize();
    grooves[i] = shape(d, side, p);
    pos.setXYZ(i, p.x, p.y, p.z);
  }
  geo.computeVertexNormals();
  geo.setAttribute("groove", new THREE.BufferAttribute(grooves, 1));
  // mirrored shapes flip the winding, so orient normals by the topmost vertex
  const nor = geo.attributes.normal.array;
  let far = 0;
  for (let i = 1; i < pos.count; i++) if (pos.getY(i) > pos.getY(far)) far = i;
  if (nor[far * 3 + 1] < 0) for (let i = 0; i < nor.length; i++) nor[i] *= -1;
  return geo;
}

// Tube with a varying radius along a curve.
function tube(curve, radius, segments) {
  const geo = new THREE.TubeGeometry(curve, segments, 1, 24);
  const pos = geo.attributes.position, c = new THREE.Vector3(), p = new THREE.Vector3();
  for (let i = 0; i < pos.count; i++) {
    const t = Math.floor(i / 25) / segments;
    curve.getPointAt(t, c);
    p.fromBufferAttribute(pos, i).sub(c).multiplyScalar(radius(t)).add(c);
    pos.setXYZ(i, p.x, p.y, p.z);
  }
  return geo;
}

const curveOf = (pts) => new THREE.CatmullRomCurve3(pts.map((p) => new THREE.Vector3(...p)));

// Brainstem running into the spinal cord down the back.
export const SPINE = curveOf([[0, 1.708, -0.062], [0, 1.672, -0.072], [0, 1.636, -0.085], [0, 1.57, -0.098], [0, 1.5, -0.112],
  [0, 1.41, -0.132], [0, 1.31, -0.126], [0, 1.2, -0.106], [0, 1.09, -0.112], [0, 0.99, -0.138]]);

const profile = (stops) => (t) => {
  let i = 1;
  while (i < stops.length - 1 && stops[i][0] < t) i++;
  const [a, ra] = stops[i - 1], [b, rb] = stops[i];
  return lerp(ra, rb, smooth(a, b, t));
};

export const STOMACH = curveOf([[0.012, 1.215, -0.045], [0.05, 1.2, -0.035], [0.074, 1.155, -0.025], [0.068, 1.1, -0.015],
  [0.036, 1.068, -0.01], [-0.004, 1.066, -0.012], [-0.03, 1.084, -0.018]]);
export const stomachRadius = profile([[0, 0.012], [0.14, 0.038], [0.34, 0.052], [0.62, 0.04], [0.82, 0.024], [1, 0.013]]);

export function makeBrain() {
  const random = rng(11);
  const geometries = [sculpt(cortex, 1), sculpt(cortex, -1), sculpt(cerebellum, 1), sculpt(temporal, 1), sculpt(temporal, -1)];
  geometries.push(tube(SPINE, profile([[0, 0.012], [0.05, 0.019], [0.09, 0.016], [0.14, 0.01], [0.25, 0.0058], [1, 0.003]]), 160));

  // cortex sites where notes may sit: outward or upward faces, not the grooves, the hidden medial wall or the base
  const sites = [];
  for (const [at, sx, count] of [[0, 1, 5000], [1, -1, 5000], [3, 1, 1000], [4, -1, 1000]]) {
    const geo = geometries[at];
    const s = sampleSurface({ position: geo.attributes.position.array, normal: geo.attributes.normal.array, index: geo.index.array }, count, random);
    for (let i = 0; i < count; i++) {
      const p = s.position.subarray(i * 3, i * 3 + 3), n = s.normal.subarray(i * 3, i * 3 + 3);
      const nx = n[0] * sx, ny = n[1], x = p[0] * sx;
      if (geo.attributes.groove.getX(s.vertex[i]) > 0.4 || ny < -0.35 || nx < -0.25 || (x < 0.012 && ny < 0.6)) continue;
      sites.push({ p, n });
    }
  }
  return { geometries, sites };
}

export const makeStomach = () => tube(STOMACH, stomachRadius, 80);
