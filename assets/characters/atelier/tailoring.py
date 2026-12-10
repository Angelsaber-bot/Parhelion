"""Pattern pieces in metres in the original bind pose; u crosses a panel and v follows its fall."""

from math import sin, cos, pi, exp
import numpy as np
from scipy.spatial import cKDTree
from scipy.ndimage import gaussian_filter
from scipy.interpolate import RectBivariateSpline
from PIL import Image, ImageDraw
from glb import SurfaceBatch

TAU = 2 * pi
WHITE = (0.94, 0.95, 0.97)


def brocade(hero):
    size = 768
    ground, accent, thread = {
        "jeanne": ("#343951", "#566589", "#d7bf8d"),
        "qin-shi-huang": ("#153d41", "#35716b", "#c9ad70"),
    }[hero]
    im = Image.new("RGB", (size, size), ground)
    pen = ImageDraw.Draw(im)

    def line(points, color, width):
        pen.line(
            [(round(x * size), round(y * size)) for x, y in points], fill=color, width=width, joint="curve"
        )

    def leaf(x, y, w, h, color):
        t = np.linspace(0, 1, 21)
        points = [(x + w * sin(pi * k) ** 0.86, y + h * k) for k in t] + [
            (x - w * sin(pi * k) ** 0.86, y + h * k) for k in t[::-1]
        ]
        pen.polygon([(a * size, b * size) for a, b in points], fill=color)

    for y in np.arange(-0.10, 1.12, 0.125):
        for x in np.arange(-0.1, 1.12, 0.20):
            if hero == "jeanne":
                line([(x, y), (x + 0.1, y + 0.056), (x + 0.2, y), (x + 0.1, y - 0.056), (x, y)], accent, 2)
                leaf(x + 0.1, y - 0.022, 0.012, 0.043, accent)
            else:
                t = np.linspace(0, 1, 40)
                line(
                    [
                        (
                            x + 0.14 * k + 0.024 * sin(TAU * k),
                            y + 0.025 * sin(pi * k) ** 2 + 0.015 * sin(TAU * k),
                        )
                        for k in t
                    ],
                    accent,
                    3,
                )
    for x in (0.042, 0.062, 0.938, 0.958):
        line([(x, 0), (x, 1)], thread, 4 if x in (0.042, 0.958) else 2)
    for y in (0.11, 0.52, 0.84):
        if hero == "jeanne":
            leaf(0.50, y - 0.092, 0.035, 0.137, thread)
            for side in (-1, 1):
                t = np.linspace(0, 1, 48)
                line(
                    [
                        (
                            0.5 + side * (0.108 * sin(pi * k) ** 1.1 + 0.037 * k),
                            y + 0.051 - 0.086 * k + 0.021 * sin(TAU * k),
                        )
                        for k in t
                    ],
                    thread,
                    8,
                )
            line([(0.44, y + 0.032), (0.56, y + 0.032)], thread, 7)
        else:
            for side in (-1, 1):
                t = np.linspace(0, 1, 61)
                line(
                    [
                        (
                            0.50 + side * (0.23 * sin(pi * k) + 0.075 * sin(TAU * k)),
                            y + 0.067 - 0.115 * k + 0.026 * sin(TAU * k),
                        )
                        for k in t
                    ],
                    thread,
                    5,
                )
            leaf(0.5, y - 0.067, 0.015, 0.09, thread)
    return im.resize((384, 512), Image.Resampling.LANCZOS)


class Tailor:
    def __init__(self, model, hero):
        self.model, self.hero = model, hero
        self.mesh = model.doc["meshes"][1 if hero == "qin-shi-huang" else 0]
        self.batches = {}

    def patch(self, finish, cols, rows, sample):
        self.batches.setdefault(finish, SurfaceBatch()).patch(cols, rows, sample)

    def front(self, materials):
        points = np.concatenate(
            [
                self.model.array(p["attributes"]["POSITION"]).copy()
                for p in self.mesh["primitives"]
                if p["material"] in materials
            ]
        )
        # Only the front skin of this selected garment contributes to the tracing surface.
        points = points[points[:, 2] > 0.015]
        tree = cKDTree(points[:, :2])
        gx, gy = np.linspace(-0.23, 0.23, 86), np.linspace(1.08, 1.53, 84)
        grid = np.stack(np.meshgrid(gx, gy, indexing="ij"), axis=-1)
        dist, idx = tree.query(grid, k=16)
        depth = points[idx, 2]
        weight = np.exp(
            -2 * (dist / np.maximum(0.005, dist[:, :, -1:])) ** 2
            + (depth - depth.max(axis=2, keepdims=True)) / 0.005
        )
        field = (depth * weight).sum(axis=2) / weight.sum(axis=2)
        smooth = RectBivariateSpline(gx, gy, gaussian_filter(field, 1.4))

        def surface(x, y):
            return float(smooth.ev(x, y))

        return surface

    def lock(self, points, width, thickness, color, joint, finish="fibre"):
        """Lens-shaped lock, four sculpted longitudinal planes and a swept pointed tip."""
        p = np.array(points)

        def sample(u, v):
            centre = (
                (1 - v) ** 3 * p[0] + 3 * v * (1 - v) ** 2 * p[1] + 3 * v * v * (1 - v) * p[2] + v**3 * p[3]
            )
            tangent = (
                3 * (1 - v) ** 2 * (p[1] - p[0])
                + 6 * v * (1 - v) * (p[2] - p[1])
                + 3 * v * v * (p[3] - p[2])
            )
            side = np.cross(tangent, [0, 0, 1.0])
            side /= max(np.linalg.norm(side), 1e-9)
            depth = np.cross(side, tangent)
            depth /= max(np.linalg.norm(depth), 1e-9)
            taper = (0.62 + 0.38 * sin(pi * v)) * (1 - v**1.8) + 0.008
            theta = TAU * u
            point = centre + taper * (width * cos(theta) * side + thickness * sin(theta) * depth)
            tint = 0.77 + 0.23 * (0.5 + 0.5 * cos(theta + 0.4)) + 0.08 * max(0, sin(theta)) ** 8
            return point, np.array(color) * tint, {joint: 1}

        self.patch(finish, 10, 16, sample)

    def finish(self):
        settings = {
            "brocade": (0.02, 0.70),
            "undercloth": (0.015, 0.8),
            "metal": (0.64, 0.39),
            "fibre": (0.02, 0.60),
        }
        for finish, batch in self.batches.items():
            metal, rough = settings[finish]
            pbr = dict(baseColorFactor=[1, 1, 1, 1], metallicFactor=metal, roughnessFactor=rough)
            if finish == "brocade":
                doc = self.model.doc
                i = len(doc["images"])
                doc["images"].append({"name": self.hero + " | woven repeat"})
                self.model.set_image(i, brocade(self.hero))
                pbr["baseColorTexture"] = {"index": len(doc["textures"])}
                doc["textures"].append({"source": i})
            mat = {"name": self.hero + " | " + finish, "doubleSided": True, "pbrMetallicRoughness": pbr}
            idx = len(self.model.doc["materials"])
            self.model.doc["materials"].append(mat)
            batch.finish(self.model, self.mesh, idx)


def jeanne(t):
    # The authored shell and lining already have opposite winding. Rendering the
    # back of each one causes patches of dark lining to overdraw the Arena LOD.
    for mat in (20, 21):
        t.model.doc["materials"][mat]["doubleSided"] = False

    # Continuous fluted underdress under the individually articulated outer skirt panels.
    def skirt(u, v):
        a = TAU * u
        folds = 0.013 * v * cos(14 * a + 1.5 * v)
        r = 0.126 + 0.084 * v + folds
        y = 1.013 - 0.732 * v + 0.018 * v * cos(7 * a)
        pos = (sin(a) * r, y, cos(a) * (0.094 + 0.052 * v + folds) - 0.007)
        f = (a / TAU * 8) % 8
        sector = int(f)
        weight = min(1, v * 3)
        weights = {
            "Hips": 1 - weight,
            "Skirt.%02d" % sector: weight * (1 - f % 1),
            "Skirt.%02d" % ((sector + 1) % 8): weight * (f % 1),
        }
        hue = 0.71 + 0.17 * cos(14 * a + v) + 0.12 * cos(2 * a)
        if v > 0.95:
            color = np.array([0.122, 0.10, 0.18]) * hue
        else:
            color = np.array([0.071, 0.063, 0.142]) * hue
        return pos, color, weights

    t.patch("undercloth", 96, 16, skirt)

    def fall(u, v):
        q = 2 * u - 1
        width = 0.065 + 0.039 * sin(pi * v) - 0.018 * v
        return (
            (
                q * width,
                1.044 - 0.641 * v + 0.095 * v**6 * abs(q),
                0.135 + 0.040 * v + 0.009 * cos(q * 2 * pi) * v - 0.012 * q * q,
            ),
            WHITE,
            {"Hips": 1 - min(1, 3 * v), "Skirt.00": min(1, 3 * v)},
        )

    t.patch("brocade", 22, 36, fall)
    surface = t.front([11, 20, 23, 25])

    # Raised repoussé breastplate lobes meet along a medial keel under a rolled neckline.
    def breast(u, v):
        q = 2 * u - 1
        x = q * (0.12 + 0.028 * sin(pi * v) - 0.035 * v)
        top = 1.362 - 0.043 * (1 - abs(q)) ** 1.4
        y = top - v * (top - (1.17 + 0.046 * abs(q) ** 1.5))
        z = surface(x, y) + 0.006 + 0.012 * (1 - q * q) * sin(pi * v) + 0.003 * exp(-((q / 0.10) ** 2))
        bevel = min(u, 1 - u, v, 1 - v)
        tint = np.array([0.36, 0.45, 0.55]) * (0.78 + 0.20 * (1 - q * q) + 0.1 * sin(pi * v))
        if bevel < 0.04:
            tint = np.array([0.61, 0.65, 0.66])
        return (x, y, z), tint, {"Chest": 1}

    t.patch("metal", 36, 30, breast)
    # A short, split shoulder mantle sits over the rear plate and under the braid.
    for side in (-1, 1):

        def mantle(u, v):
            a = 0.025 + u * 1.22
            width = 0.145 + 0.048 * sin(pi * v) + 0.025 * v
            x = side * (0.018 * v + sin(a) * width)
            y = 1.365 - 0.39 * v - 0.065 * v * sin(pi * u) - 0.058 * u
            z = -cos(a) * (0.110 + 0.046 * v + 0.009 * v * cos(5 * pi * u)) - 0.019
            blend = 0.26 * v
            shade = np.array([0.047, 0.035, 0.076]) * (0.82 + 0.18 * cos(5 * pi * u))
            if v > 0.95:
                shade = np.array([0.24, 0.20, 0.26])
            return (x, y, z), shade, {"Chest": 1 - blend, "Spine": blend}

        t.patch("undercloth", 28, 18, mantle)
    # Open fan of chased ridges across each side of the plate, traced on its curvature.
    for side in (-1, 1):
        for j in range(3):

            def flute(u, v):
                a = (
                    0.5
                    + side * (0.035 + 0.32 * v + (0.10 * j) * v * (1 - v))
                    + (u - 0.5) * (0.014 * sin(pi * v) + 0.001)
                )
                b = 0.80 - 0.53 * v - 0.10 * j * v
                pos, _, w = breast(a, b)
                x, y, z = pos
                return (x, y, z + 0.0007 + 0.0015 * sin(pi * u)), (0.58, 0.63, 0.69), w

            t.patch("metal", 4, 16, flute)
        t.lock(
            [
                (side * 0.056, 1.656, 0.041),
                (side * 0.104, 1.608, 0.068),
                (side * 0.077, 1.525, 0.086),
                (side * 0.091, 1.467, 0.055),
            ],
            0.013,
            0.0048,
            (0.77, 0.61, 0.32),
            "Head",
        )
        t.lock(
            [
                (side * 0.069, 1.64, 0.030),
                (side * 0.093, 1.60, 0.053),
                (side * 0.116, 1.51, 0.026),
                (side * 0.112, 1.482, 0.019),
            ],
            0.010,
            0.004,
            (0.71, 0.55, 0.27),
            "Head",
        )
    t.lock(
        [(-0.057, 1.669, 0.061), (-0.044, 1.637, 0.11), (-0.006, 1.61, 0.121), (0.014, 1.565, 0.095)],
        0.012,
        0.0038,
        (0.78, 0.62, 0.34),
        "Head",
    )


def ozy(t):
    surface = t.front([7, 4, 0, 1, 2])

    # Broad collar laid directly across the linen. The lapis cells have recessed edges.
    def collar(u, v):
        a = (2 * u - 1) * 1.34
        x = (0.062 + 0.126 * v) * sin(a)
        y = 1.50 - 0.044 * v - (0.034 + 0.092 * v) * cos(a)
        z = surface(x, y) + 0.006 + 0.003 * sin(pi * v)
        return x, y, z

    def ground(u, v):
        return collar(u, v), (0.53, 0.30, 0.074) if 0.05 < v < 0.94 else (0.81, 0.57, 0.23), {"chest": 1}

    t.patch("metal", 60, 16, ground)
    for row, count in enumerate((15, 19, 23)):
        for i in range(count):

            def tessera(u, v):
                a = (i + 0.11 + 0.78 * u) / count
                b = 0.09 + row * 0.28 + 0.21 * v
                x, y, z = collar(a, b)
                ridge = sin(pi * u) * sin(pi * v)
                color = [(0.011, 0.075, 0.135), (0.025, 0.22, 0.23), (0.40, 0.122, 0.046)][
                    (i + 2 * row) % 3
                ]
                return (
                    (x, y, z + 0.0014 + 0.0025 * ridge),
                    np.array(color) * (0.8 + 0.2 * ridge),
                    {"chest": 1},
                )

            t.patch("metal", 3, 3, tessera)
    # Overlapping asymmetrical bangs replace the straight exposed hairline.
    for k, (x, end, length) in enumerate(
        [
            (-0.074, -0.061, 0.071),
            (-0.055, -0.023, 0.062),
            (-0.032, 0.006, 0.043),
            (-0.005, 0.041, 0.039),
            (0.024, 0.061, 0.033),
            (0.049, 0.075, 0.040),
        ]
    ):
        top = 1.736 - 0.016 * abs(x) / 0.074
        t.lock(
            [
                (x - 0.020, top, -0.006),
                (x - 0.008, top + 0.004, 0.063),
                (end - 0.016, top - 0.020, 0.10 - abs(x) * 0.24),
                (end, top - length, 0.074 - abs(end) * 0.3),
            ],
            0.012 + 0.003 * (k % 2),
            0.0065,
            (0.008 + 0.001 * (k % 3), 0.005, 0.004),
            "head",
        )
    # Hammered leaf ends on the collar, integrated into the last row.
    for side in (-1, 1):
        for i in range(4):
            u = 0.5 + side * (0.035 + 0.066 * i)

            def dart(a, v):
                x, y, z = collar(u + (a - 0.5) * 0.026 * (1 - v * 0.97), 0.96)
                return (
                    (x, y - v * (0.034 - 0.004 * i), z + 0.001 + v * 0.003),
                    (0.63, 0.38, 0.10),
                    {"chest": 1},
                )

            t.patch("metal", 4, 7, dart)
    # Break up the mirror-like native gold across bracelets, greaves and waist plates.
    for midx in (0, 2):
        pbr = t.model.doc["materials"][midx]["pbrMetallicRoughness"]
        pbr["metallicFactor"] = 0.75
        pbr["roughnessFactor"] = 0.58


def qin(t):
    # Wraparound split robe, with free edges following the existing left/right ribbon controls.
    for s in (-1, 1):
        suffix = "L" if s == 1 else "R"

        def robe(u, v):
            a = 0.06 + u * 2.99 + 0.26 * v
            r = 0.144 + 0.091 * v + 0.028 * sin(pi * v) + 0.011 * v * cos(5 * pi * u - 0.9 * v)
            x = s * (sin(a) * r + 0.037 * v * v)
            y = 1.083 - v * (0.856 - 0.13 * cos(pi * u) ** 4) - 0.052 * sin(pi * u) * v
            z = cos(a) * (0.113 + 0.052 * v + 0.010 * v * cos(6 * pi * u)) - 0.005 - 0.061 * v * v
            w = 0.70 * v * v
            return (x, y, z), WHITE, {"pelvis": 1 - w, "ribbon." + suffix: w}

        t.patch("brocade", 26, 22, robe)

        def sleeve(u, v):
            a = TAU * u
            x = s * (0.257 + 0.277 * v + 0.026 * v * sin(a))
            drop = 0.071 + 0.113 * v * v
            y = (
                1.449
                - 0.019 * v
                + (0.061 + 0.009 * cos(7 * a) * v) * cos(a)
                - drop * max(0, -cos(a)) ** 1.7
            )
            z = 0.006 + (0.062 + 0.029 * v + 0.006 * cos(7 * a) * v) * sin(a)
            w = min(1, max(0, (v - 0.20) / 0.58))
            w = w * w * (3 - 2 * w)
            return (x, y, z), WHITE, {"upper_arm." + suffix: 1 - w, "forearm." + suffix: w}

        t.patch("brocade", 32, 15, sleeve)

        # Thin returned facing makes the open cuff read as a sewn edge.
        def cuff(u, v):
            (x, y, z), _, w = sleeve(u, 1)
            return (
                (
                    x - s * 0.012 * v,
                    1.43 + (y - 1.43) * (1 - 0.055 * v),
                    0.006 + (z - 0.006) * (1 - 0.055 * v),
                ),
                (0.29, 0.23, 0.12),
                w,
            )

        t.patch("undercloth", 40, 3, cuff)
        # Openwork diadem. Two leaf ribs share their root and terminal,
        # with a narrow return band crossing the hairline above the original jade.
        for width in (-1, 1):
            t.lock(
                [
                    (s * 0.026, 1.729, 0.085),
                    (s * (0.033 + 0.011 * width), 1.75, 0.078),
                    (s * (0.056 + 0.008 * width), 1.762, 0.065),
                    (s * 0.064, 1.778, 0.044),
                ],
                0.0032,
                0.002,
                (0.48, 0.34, 0.15),
                "head",
                "metal",
            )

        def circlet(u, v):
            a = 1.70 * v
            x = s * (0.095 - 0.014 * v**3) * sin(a)
            y = 1.729 + 0.027 * sin(a) ** 2 + 0.003 * cos(pi * u) + (u - 0.5) * 0.008
            z = 0.091 * cos(a) - 0.001
            return (x, y, z), (0.52, 0.40, 0.21), {"head": 1}

        t.patch("metal", 5, 30, circlet)
        t.lock(
            [
                (s * 0.017, 1.793, -0.014),
                (s * 0.070, 1.79, 0.066),
                (s * 0.087, 1.728, 0.068),
                (s * 0.074, 1.683, 0.057),
            ],
            0.010,
            0.0038,
            (0.004, 0.009, 0.016),
            "head",
        )
    surface = t.front([4, 5, 17, 18, 22])
    # Folded crossing lapels follow the porcelain chest and join above the sash.
    for s in (-1, 1):

        def lapel(u, v):
            x = s * (0.095 - 0.137 * v) + (0.5 - u) * (0.036 + 0.010 * sin(pi * v))
            y = 1.484 - 0.354 * v
            z = surface(x, y) + 0.006 + 0.004 * sin(pi * u) + (0.007 if s == 1 else 0)
            return (
                (x, y, z),
                (0.48, 0.57, 0.49) if u < 0.08 else (0.023, 0.092, 0.088),
                {"chest": 1 - v * 0.32, "spine": v * 0.32},
            )

        t.patch("undercloth", 15, 36, lapel)

    def sash(u, v):
        a = TAU * u
        return (
            (0.148 * sin(a), 1.082 + 0.083 * v + 0.008 * cos(a), 0.119 * cos(a)),
            (0.36, 0.26, 0.11) if v < 0.10 or v > 0.9 else (0.038, 0.13, 0.11),
            {"pelvis": 1},
        )

    t.patch("metal", 64, 12, sash)
