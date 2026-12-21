"""Build the two display meshes from the licensed Jubilee sample (requires NumPy and fast-simplification)."""
from pathlib import Path
from fast_simplification import simplify
import gzip
import json
import numpy as np

site = Path(__file__).resolve().parents[1]
sample = site / "public/samples/jubilee-groovemount"
scene = json.loads((sample / "scene.json").read_text())
data = (sample / "geometry.bin").read_bytes()
# Match the orthographic camera of the two Cycles renders, 183 mm across.
camera = np.array([[.530131, -.845155, .068372], [.618596, .440646, .650515], [-.579914, -.302564, .756409]])


def build(side):
    triangles = []
    for i, part in enumerate(scene[side]):
        mesh = scene["meshes"][part["g"]]
        points = np.frombuffer(data, "<f4", mesh["v"] * 3, mesh["po"]).reshape(-1, 3)
        faces = np.frombuffer(data, "<u2" if mesh["u16"] else "<u4", mesh["i"], mesh["io"]).reshape(-1, 3)
        matrix = np.array(part["m"]).reshape(3, 4)
        world = points @ matrix[:, :3].T + matrix[:, 3] - [-5, 62, 10]
        view = world @ camera.T
        # Only the display mesh is simplified. Small fasteners contain most of the triangles.
        pos, mapping = np.unique(view.round(5), axis=0, return_inverse=True)
        faces = mapping.ravel()[faces]
        _, unique = np.unique(np.sort(faces, axis=1), axis=0, return_index=True)
        faces = faces[np.sort(unique)]
        detail = any(key in part["name"].lower() for key in ("screw", "insert", "gear"))
        if len(faces) > 350:
            pos, faces = simplify(pos, faces.astype(np.int32), target_count=220 if detail else min(len(faces), 2700))
        material = 1 if "fan_with_shroud" in part["name"] else -1 if i in [5, 6, 14, 57] else 0
        triangles.append(np.column_stack([pos / 91.5, np.full(len(pos), material)])[faces])
    verts, indices = np.unique(np.concatenate(triangles).reshape(-1, 4), axis=0, return_inverse=True)
    faces = indices.reshape(-1, 3)
    keys = np.sort(faces, axis=1)
    valid = np.all(np.diff(keys, axis=1) != 0, axis=1)
    _, unique = np.unique(keys[valid], axis=0, return_index=True)
    faces = faces[valid][np.sort(unique)]
    assert abs(verts).max() <= 1 and len(verts) < 65536
    # Four normalized shorts per vertex (xyz and finish), followed by triangle indices.
    raw = (len(verts).to_bytes(4, "little") + np.rint(verts * 32767).astype("<i2").tobytes()
           + faces.astype("<u2").tobytes())
    (site / f"public/media/jubilee-{side}.mesh").write_bytes(gzip.compress(raw, mtime=0))
    print(side, len(verts), len(faces))


for revision in ("head", "base"):
    build(revision)
