"""Small lossless editor for the three Blender GLBs. Preserve untouched accessors verbatim."""

import io
import json
import struct

import numpy as np
from PIL import Image

DTYPE = {5121: "u1", 5123: "<u2", 5125: "<u4", 5126: "<f4"}
WIDTH = {"SCALAR": 1, "VEC2": 2, "VEC3": 3, "VEC4": 4}


class Model:
    def __init__(self, raw):
        size = struct.unpack_from("<I", raw, 12)[0]
        self.doc = json.loads(raw[20 : 20 + size])
        self.bin = bytearray(raw[28 + size :])
        self.joints = [self.doc["nodes"][i]["name"] for i in self.doc["skins"][0]["joints"]]

    def array(self, index):
        a = self.doc["accessors"][index]
        v = self.doc["bufferViews"][a["bufferView"]]
        assert "byteStride" not in v
        return np.frombuffer(
            self.bin,
            DTYPE[a["componentType"]],
            count=a["count"] * WIDTH[a["type"]],
            offset=v.get("byteOffset", 0) + a.get("byteOffset", 0),
        ).reshape(a["count"], -1)

    def bounds(self, index):
        a = self.doc["accessors"][index]
        values = self.array(index)
        a.update(min=values.min(axis=0).tolist(), max=values.max(axis=0).tolist())

    def view(self, payload):
        self.bin.extend(bytes(-len(self.bin) % 4))
        views = self.doc["bufferViews"]
        views.append(dict(buffer=0, byteOffset=len(self.bin), byteLength=len(payload)))
        self.bin.extend(payload)
        return len(views) - 1

    def accessor(self, values, dtype, kind, bounded=False):
        v = np.asarray(values, dtype=DTYPE[dtype]).reshape(-1, WIDTH[kind])
        a = dict(bufferView=self.view(v.tobytes()), componentType=dtype, count=len(v), type=kind)
        self.doc["accessors"].append(a)
        i = len(self.doc["accessors"]) - 1
        if bounded:
            self.bounds(i)
        return i

    def image(self, index):
        view = self.doc["bufferViews"][self.doc["images"][index]["bufferView"]]
        start = view["byteOffset"]
        return Image.open(io.BytesIO(self.bin[start : start + view["byteLength"]])).convert("RGBA")

    def set_image(self, index, image):
        out = io.BytesIO()
        image.save(out, "PNG", optimize=True)
        self.doc["images"][index].update(bufferView=self.view(out.getvalue()), mimeType="image/png")

    def bytes(self):
        # Compact replaced image views and discard padding left by Blender.
        used = {a["bufferView"] for a in self.doc["accessors"] if "bufferView" in a}
        for a in self.doc["accessors"]:
            if "sparse" in a:
                used.update(a["sparse"][k]["bufferView"] for k in ("indices", "values"))
        used.update(im["bufferView"] for im in self.doc["images"])
        data = bytearray()
        for i, view in enumerate(self.doc["bufferViews"]):
            start = view.get("byteOffset", 0)
            if i in used:
                data.extend(bytes(-len(data) % 4))
                view["byteOffset"] = len(data)
                data.extend(self.bin[start : start + view["byteLength"]])
            else:
                # Keep numbering stable for sparse morph references.
                view.update(byteOffset=0, byteLength=4)
        data.extend(bytes(-len(data) % 4))
        self.doc["buffers"][0]["byteLength"] = len(data)
        header = json.dumps(self.doc, separators=(",", ":")).encode()
        header += b" " * (-len(header) % 4)
        return (
            struct.pack("<4sIIII", b"glTF", 2, 28 + len(header) + len(data), len(header), 0x4E4F534A)
            + header
            + struct.pack("<I4s", len(data), b"BIN\0")
            + data
        )


class SurfaceBatch:
    """Parametric panels share a draw with all other panels of the same finish."""

    def __init__(self):
        self.vertices = []
        self.faces = []
        self.uv = []
        self.colors = []
        self.weights = []

    def patch(self, cols, rows, sample):
        base = len(self.vertices)
        for j in range(rows + 1):
            for i in range(cols + 1):
                u, v = i / cols, j / rows
                point, color, weights = sample(u, v)
                self.vertices.append(point)
                self.colors.append(color)
                self.weights.append(weights)
                self.uv.append((u, v))
        for j in range(rows):
            for i in range(cols):
                a = base + j * (cols + 1) + i
                self.faces.extend([(a, a + cols + 1, a + 1), (a + 1, a + cols + 1, a + cols + 2)])

    def finish(self, model, mesh, material):
        xyz = np.array(self.vertices)
        faces = np.array(self.faces)
        corners = xyz[faces]
        normals = np.zeros_like(xyz)
        areas = np.cross(corners[:, 1] - corners[:, 0], corners[:, 2] - corners[:, 0])
        for corner in faces.T:
            np.add.at(normals, corner, areas)
        normals /= np.maximum(np.linalg.norm(normals, axis=1, keepdims=True), 1e-12)
        joints = np.zeros((len(xyz), 4), dtype="u2")
        weights = np.zeros((len(xyz), 4))
        for i, influences in enumerate(self.weights):
            for k, (name, weight) in enumerate(influences.items()):
                joints[i, k], weights[i, k] = model.joints.index(name), weight
        assert np.allclose(weights.sum(axis=1), 1)
        mesh["primitives"].append(
            dict(
                material=material,
                indices=model.accessor(faces, 5123, "SCALAR"),
                attributes={
                    key: model.accessor(values, dtype, kind, key == "POSITION")
                    for key, values, dtype, kind in [
                        ("POSITION", xyz, 5126, "VEC3"),
                        ("NORMAL", normals, 5126, "VEC3"),
                        ("TEXCOORD_0", self.uv, 5126, "VEC2"),
                        ("COLOR_0", self.colors, 5126, "VEC3"),
                        ("JOINTS_0", joints, 5123, "VEC4"),
                        ("WEIGHTS_0", weights, 5126, "VEC4"),
                    ]
                },
            )
        )
