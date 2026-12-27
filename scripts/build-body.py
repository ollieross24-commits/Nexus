"""Bake the body surface from the MakeHuman base mesh (CC0).

Usage: pip download --no-deps anny==0.6.2 && unzip anny-*.whl
       python scripts/build-body.py anny/data/mpfb2 web/assets/body.bin

Faces nobody can see from outside the head (mouth cavity, eye sockets, nostrils)
are dropped and the holes they leave are closed. Takes a few minutes.

Output, little endian: uint32 vertex count V, uint32 index count I,
int16 x,y,z per vertex (metres * 16000, feet at y=0), int8 nx,ny,nz per vertex
(* 127), uint8 region per vertex, uint16 triangle indices.
Regions: 0 head, 1 neck, 2 chest, 3 abdomen, 4 upper arm, 5 forearm, 6 hand,
7 pelvis, 8 thigh, 9 calf, 10 foot.
"""
import json, sys
from collections import Counter
import numpy as np

HEIGHT = 1.8
src, out = sys.argv[1:3]

verts, faces, group = [], [], None
for line in open(f"{src}/3dobjs/base.obj"):
    p = line.split()
    if not p: continue
    if p[0] == "v": verts.append([float(c) for c in p[1:4]])
    elif p[0] == "g": group = p[1]
    elif p[0] == "f" and group == "body":
        i = [int(c.split("/")[0]) - 1 for c in p[1:]]
        faces += [i[:3]] + ([[i[0], i[2], i[3]]] if len(i) == 4 else [])
v, f = np.array(verts), np.array(faces)

BONES = [("head", 0), ("neck", 1), ("clavicle", 2), ("shoulder", 2), ("breast", 2), ("spine01", 2),
         ("spine02", 2), ("spine03", 3), ("spine04", 3), ("spine05", 3), ("upperarm", 4), ("lowerarm", 5),
         ("wrist", 6), ("finger", 6), ("metacarpal", 6), ("pelvis", 7), ("root", 7), ("upperleg", 8),
         ("lowerleg", 9), ("foot", 10), ("toe", 10)]
weights = json.load(open(f"{src}/rigs/standard/weights.default.json"))["weights"]
score = np.zeros((len(v), 11))
for bone, pairs in weights.items():
    region = next((r for k, r in BONES if k in bone), 0)  # everything left over is a face bone
    for i, w in pairs: score[int(i), region] += w
region = score.argmax(1)

used = v[np.unique(f)]
scale = HEIGHT / np.ptp(used[:, 1])
v = (v - [0, used[:, 1].min(), (used[:, 2].min() + used[:, 2].max()) / 2]) * scale

# A head face is inside when almost no ray from it, over its outer side, gets clear of the head.
a, e1, e2 = v[f[:, 0]], v[f[:, 1]] - v[f[:, 0]], v[f[:, 2]] - v[f[:, 0]]
fn = np.cross(e1, e2)
fn /= np.linalg.norm(fn, axis=1, keepdims=True) + 1e-12
centre = a + (e1 + e2) / 3
head = np.where(region[f].max(1) == 0)[0]
block = np.where(centre[:, 1] > 1.4)[0]
A, E1, E2 = a[block], e1[block], e2[block]
k = np.arange(96) + 0.5
phi, z = k * 2.399963, 1 - 2 * k / 96
sphere = np.stack([np.sqrt(1 - z * z) * np.cos(phi), np.sqrt(1 - z * z) * np.sin(phi), z], 1)
inside = np.zeros(len(f), bool)
for i in head:
    d = sphere[sphere @ fn[i] > 0.1]
    s = centre[i] + fn[i] * 2e-4 - A
    q = np.cross(s, E1)
    p = np.cross(d[:, None], E2[None])
    det = (p * E1).sum(2)
    det[np.abs(det) < 1e-12] = 1e-12
    u = (p * s).sum(2) / det
    w = (d @ q.T) / det
    t = (q * E2).sum(1) / det
    hit = (u >= 0) & (w >= 0) & (u + w <= 1) & (t > 0)
    inside[i] = (~hit.any(1)).mean() < 0.12
f = f[~inside]

# Close the holes left behind with a fan to each rim's centre.
directed = [(t[i], t[(i + 1) % 3]) for t in f.tolist() for i in range(3)]
seen = Counter(tuple(sorted(e)) for e in directed)
rim = {a_: b for a_, b in directed if seen[tuple(sorted((a_, b)))] == 1}
caps, extra, extra_region, loops = [], [], [], []
while rim:
    start, at = next(iter(rim.items()))
    del rim[start]
    loop = [start]
    while at != start and at in rim:
        loop.append(at)
        at = rim.pop(at)
    if len(loop) < 3 or v[loop, 1].min() < 1.4: continue
    c = len(v) + len(extra)
    extra.append(v[loop].mean(0))
    extra_region.append(region[loop[0]])
    caps += [[loop[(i + 1) % len(loop)], loop[i], c] for i in range(len(loop))]
    loops.append(len(loop))
if extra:
    v, region = np.vstack([v, extra]), np.append(region, extra_region)
    f = np.vstack([f, caps])
print("dropped", int(inside.sum()), "faces; closed holes of", loops)

keep, f = np.unique(f, return_inverse=True)
f, v, region = f.reshape(-1, 3), v[keep], region[keep]
assert len(v) < 65536
n = np.cross(v[f[:, 1]] - v[f[:, 0]], v[f[:, 2]] - v[f[:, 0]])
vn = np.zeros_like(v)
for k in range(3): np.add.at(vn, f[:, k], n)
vn /= np.linalg.norm(vn, axis=1, keepdims=True) + 1e-12

with open(out, "wb") as o:
    for part in (np.array([len(v), f.size], "<u4"), np.round(v * 16000).astype("<i2"),
                 np.round(vn * 127).astype("i1"), region.astype("u1"), f.astype("<u2")):
        o.write(part.tobytes())
    print(o.tell(), "bytes,", len(v), "vertices,", len(f), "triangles", v.min(0).round(2), v.max(0).round(2))
