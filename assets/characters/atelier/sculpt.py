"""Bind-space tailoring. Smooth coordinate fields also transform the authored split normals."""

import numpy as np
from scipy.interpolate import LinearNDInterpolator
from PIL import Image


def bell(x, centre, radius):
    return np.exp(-(((x - centre) / radius) ** 2))


def smooth(x):
    t = np.clip(x, 0, 1)
    return t * t * (3 - 2 * t)


def field(hero, material, xyz):
    x, y, z = xyz.T
    ax = abs(x)
    out = xyz.copy()
    dx, dy, dz = np.zeros_like(x), np.zeros_like(x), np.zeros_like(x)
    eye, lip, chin = {
        "jeanne": (1.525, 1.459, 1.418),
        "ozymandias": (1.63, 1.572, 1.528),
        "qin-shi-huang": (1.671, 1.598, 1.54),
    }[hero]
    face = smooth((z + 0.015) / 0.06)
    # Keep the jaw/neck join while redistributing the muzzle, zygoma and lower lid.
    dx += x * face * (-0.065 * bell(y, lip, 0.031) + 0.035 * bell(y, eye - 0.017, 0.025))
    dy += face * (
        0.005 * bell(y, chin, 0.027) - 0.004 * bell(ax, 0.029, 0.013) * bell(y, eye + 0.028, 0.016)
    )
    dz += face * (
        0.005 * bell(ax, 0.046, 0.026) * bell(y, eye - 0.022, 0.023)
        + 0.006 * bell(x, 0, 0.011) * bell(y, eye - 0.02, 0.033)
        + 0.003 * bell(x, 0, 0.023) * bell(y, lip, 0.012)
    )
    if hero == "jeanne":
        if material in (0, 26):
            crown = smooth((y - 1.52) / 0.15)
            dx += x * (0.10 * crown + 0.12 * bell(y, 1.505, 0.055))
            dz -= 0.011 * crown * smooth(-z / 0.08)
            dy += 0.009 * crown
            braid = smooth((1.45 - y) / 0.15)
            dx += braid * (0.014 * np.sin(7 * y) + 0.012)
        if material in (20, 21, 22, 17, 18):
            hem = smooth((1.00 - y) / 0.69)
            az = np.arctan2(x, z)
            fold = hem * (0.015 * np.cos(13 * az + 2 * y) + 0.037)
            dx += np.sin(az) * fold
            dz += np.cos(az) * fold * 0.72
            dy += hem * 0.012 * np.sin(7 * az + 0.4)
        if material not in (2, 6, 8, 9):
            dx -= x * 0.048 * bell(y, 1.10, 0.085) * bell(ax, 0.08, 0.09)
        if material in (11, 12, 15, 16):
            dz += 0.012 * smooth((0.11 - y) / 0.08) * smooth((z - 0.06) / 0.08)
        if material == 27:
            dy += 0.008 * bell(x, 0, 0.04) * smooth((y - 1.615) / 0.055)
    elif hero == "ozymandias":
        # Broaden the pectoral arch, separate deltoid from biceps, bring in the flanks.
        dx += x * (
            0.085 * bell(y, 1.395, 0.082) * bell(ax, 0.14, 0.102)
            - 0.09 * bell(y, 1.112, 0.10) * bell(ax, 0.08, 0.08)
        )
        dz += smooth((z + 0.015) / 0.085) * (
            0.017 * bell(ax, 0.076, 0.06) * bell(y, 1.35, 0.08)
            + 0.009 * bell(ax, 0.038, 0.028) * bell(y, 1.18, 0.10)
            - 0.005 * bell(x, 0, 0.013) * bell(y, 1.28, 0.15)
        )
        dz += 0.012 * bell(ax, 0.27, 0.052) * bell(y, 1.30, 0.11) * np.tanh(z / 0.035)
        dy += face * 0.004 * bell(x, 0.024, 0.012) * bell(y, lip, 0.011)
        if material == 9:
            h = smooth((y - 1.63) / 0.14)
            dx += 0.004 * h + x * 0.11 * bell(y, 1.70, 0.07)
            dy += 0.009 * h
            dz += h * (0.009 * smooth(z / 0.04) - 0.019 * smooth(-z / 0.04))
        if material == 7:
            drape = smooth((1.43 - y) / 0.56) * smooth((-z - 0.035) / 0.07)
            dz += drape * (0.021 * np.cos(31 * x + 2 * y) + 0.010 * np.cos(61 * x - y))
            dx += drape * 0.018 * np.sin(6 * y)
    else:
        if material in (9, 10, 11, 24, 25):
            dx += 0.012 * np.sin(7 * y) * smooth((1.65 - y) / 0.3) + x * 0.09 * bell(y, 1.775, 0.07)
            dz -= 0.012 * bell(y, 1.78, 0.09)
        if material in (13, 16, 18, 19, 21):
            outer = smooth((ax - 0.22) / 0.4)
            dz += outer * (0.025 * np.sin(8 * y + 5 * ax) + 0.012 * np.sin(15 * y - 8 * ax))
        dx -= x * 0.035 * bell(y, 1.13, 0.11) * bell(ax, 0.09, 0.07)
        dy += 0.004 * face * bell(ax, 0.063, 0.018) * bell(y, eye, 0.034)
    out[:, 0] += dx
    out[:, 1] += dy
    out[:, 2] += dz
    return out


def sculpt(model, hero):
    for mesh in model.doc["meshes"]:
        for p in mesh["primitives"]:
            attrs, mat = p["attributes"], p["material"]
            xyz = model.array(attrs["POSITION"]).astype("f8")
            shaped = field(hero, mat, xyz)
            uv = model.array(attrs["TEXCOORD_0"])
            if "targets" in p and mat in (0, 10, 28):
                # Fit both iris discs just above the convex sclera, underneath the lids.
                for side in (-1, 1):
                    iris = (
                        (uv[:, 1] > 0.28) & (uv[:, 1] < 0.445) & (uv[:, 0] > 0.66) & (xyz[:, 0] * side > 0)
                    )
                    white = (
                        (uv[:, 1] > 0.48) & (uv[:, 1] < 0.70) & (uv[:, 0] > 0.65) & (xyz[:, 0] * side > 0)
                    )
                    if iris.any() and white.any():
                        surface = LinearNDInterpolator(shaped[white, :2], shaped[white, 2])(
                            shaped[iris, :2]
                        )
                        shaped[iris, 2] = np.maximum(shaped[iris, 2], np.nan_to_num(surface) + 0.0012)
            # Model the knuckles in the radial plane around each phalanx. Joint
            # endpoints retain their width, preserving the posed grip and nail seams.
            if hero in ("jeanne", "ozymandias") and "targets" not in p:
                joints = model.array(attrs["JOINTS_0"])
                weights = model.array(attrs["WEIGHTS_0"])
                major = joints[np.arange(len(joints)), weights.argmax(1)]
                for idx in np.unique(major):
                    label = model.joints[idx].lower()
                    if not label.startswith(("finger", "index.", "middle.", "pinky.", "ring.", "thumb.")):
                        continue
                    section = major == idx
                    pts = xyz[section]
                    if len(pts) < 12:
                        continue
                    centre = pts.mean(axis=0)
                    _, _, axes = np.linalg.svd(pts - centre, full_matrices=False)
                    along = (pts - centre) @ axes[0]
                    radial = pts - centre - along[:, None] * axes[0]
                    length = max(np.ptp(along), 0.001)
                    shaped[section] += radial * (0.105 * bell(along, 0, length * 0.32))[:, None]
            model.array(attrs["POSITION"])[:] = shaped
            model.bounds(attrs["POSITION"])
            delta = 0.00005
            jac = np.stack(
                [
                    (field(hero, mat, xyz + e) - field(hero, mat, xyz - e)) / (2 * delta)
                    for e in np.eye(3) * delta
                ],
                axis=2,
            )
            normal = np.linalg.solve(jac.transpose(0, 2, 1), model.array(attrs["NORMAL"])[:, :, None])[
                :, :, 0
            ]
            model.array(attrs["NORMAL"])[:] = normal / np.maximum(
                np.linalg.norm(normal, axis=1, keepdims=True), 1e-9
            )


def paint_face(model, hero, material):
    texture = model.doc["materials"][material]["pbrMetallicRoughness"]["baseColorTexture"]["index"]
    if hero == "ozymandias":
        # The iris precedes the sclera in this primitive. Alpha blending sorted the
        # entire head as one surface, so the white triangles overwrote both irises.
        model.doc["materials"][material].update(alphaMode="MASK", alphaCutoff=0.4)
    source = model.doc["textures"][texture]["source"]
    im = np.array(model.image(source))
    h, w = im.shape[:2]
    v, u = np.mgrid[:h, :w] / np.array([h, w])[:, None, None]
    palette = {
        "jeanne": ([24, 47, 87], [64, 151, 209], [153, 219, 242]),
        "ozymandias": ([53, 27, 24], [190, 112, 31], [250, 198, 80]),
        "qin-shi-huang": ([65, 17, 42], [188, 42, 46], [252, 128, 83]),
    }[hero]
    for cx, cy in ((0.745, 0.361), (0.920, 0.366)):
        x, y = (u - cx) / 0.066, (v - cy) / 0.075
        rad = np.hypot(x, y)
        mask = rad < 1.13
        t = np.clip(0.5 + 0.57 * y, 0, 1)
        top, mid, bottom = map(np.array, palette)
        col = (
            top
            + (mid - top) * smooth(t / 0.66)[:, :, None]
            + (bottom - mid) * smooth((t - 0.58) / 0.42)[:, :, None]
        )
        fibers = np.cos(29 * np.arctan2(y, x) + 4 * rad) * 0.5 + np.sin(43 * np.arctan2(y, x)) * 0.5
        col += (8 * fibers * bell(rad, 0.68, 0.19))[:, :, None]
        for pigment, alpha in (
            (top * 0.52, smooth((rad - 0.76) / 0.18)),
            (top * 0.37, 1 - smooth((np.hypot(x / 0.26, (y + 0.02) / 0.43) - 0.85) / 0.22)),
            (
                np.array([255, 249, 227]),
                1 - smooth((np.hypot((x + 0.28) / 0.16, (y + 0.31) / 0.12) - 0.8) / 0.4),
            ),
            (
                np.array([240, 245, 240]),
                1 - smooth((np.hypot((x - 0.32) / 0.068, (y - 0.30) / 0.07) - 0.75) / 0.45),
            ),
        ):
            col += (pigment - col) * alpha[:, :, None]
        im[mask, :3] = np.clip(col[mask], 0, 255)
    # Face atlas has intentional transparent islands. Preserve their silhouette.
    rgb = im[:, :, :3].astype(float)
    for cx, cy, rx, ry, amount, color in [
        (0.227, 0.397, 0.062, 0.028, 0.13, [211, 116, 117]),
        (0.413, 0.397, 0.062, 0.028, 0.13, [211, 116, 117]),
        (0.321, 0.479, 0.033, 0.006, 0.50, [167, 85, 85]),
        (0.32, 0.49, 0.024, 0.005, 0.27, [230, 150, 143]),
        (0.32, 0.414, 0.013, 0.01, 0.15, [204, 121, 111]),
    ]:
        alpha = amount * bell(u, cx, rx) * bell(v, cy, ry)
        rgb += (np.array(color) - rgb) * alpha[:, :, None]
    if hero == "jeanne":
        brow = (u > 0.615) & (v > 0.016) & (v < 0.062)
        rgb[brow] *= [0.73, 0.59, 0.47]
    im[:, :, :3] = np.clip(rgb, 0, 255)
    model.set_image(source, Image.fromarray(im))
