"""Bake the skin point cloud from the MakeHuman base mesh (CC0).

Usage: pip download --no-deps anny==0.6.2 && unzip anny-*.whl
       python scripts/build-body.py anny/data/mpfb2 web/assets/body.bin

Output, little endian, POINTS records in random order so any prefix is an even
sample of the whole body: int16 x,y,z (metres * 16000, feet at y=0),
int8 nx,ny,nz (* 127), uint8 region.
Regions: 0 head, 1 neck, 2 chest, 3 abdomen, 4 upper arm, 5 forearm, 6 hand,
7 pelvis, 8 thigh, 9 calf, 10 foot.
"""
import json, sys
import numpy as np

POINTS = 90_000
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

a, b, c = v[f[:, 0]], v[f[:, 1]], v[f[:, 2]]
n = np.cross(b - a, c - a)
area = np.linalg.norm(n, axis=1)
vn = np.zeros_like(v)
for k in range(3): np.add.at(vn, f[:, k], n)
vn /= np.linalg.norm(vn, axis=1, keepdims=True) + 1e-12

rng = np.random.default_rng(7)
t = rng.choice(len(f), POINTS, p=area / area.sum())
u, w = rng.random((2, POINTS, 1))
flip = u + w > 1
u, w = np.where(flip, 1 - u, u), np.where(flip, 1 - w, w)
mix = lambda x: x[f[t, 0]] * (1 - u - w) + x[f[t, 1]] * u + x[f[t, 2]] * w
pos, nor = mix(v), mix(vn)
nor /= np.linalg.norm(nor, axis=1, keepdims=True)

rec = np.zeros(POINTS, dtype=[("p", "<i2", 3), ("n", "i1", 3), ("r", "u1")])
rec["p"], rec["n"], rec["r"] = np.round(pos * 16000), np.round(nor * 127), region[f[t, 0]]
rec.tofile(out)
print(rec.nbytes, "bytes", pos.min(0), pos.max(0), np.bincount(rec["r"], minlength=11))
for r in range(11): print(r, pos[rec["r"] == r].min(0).round(2), pos[rec["r"] == r].max(0).round(2))
