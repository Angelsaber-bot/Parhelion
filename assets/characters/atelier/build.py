"""Regenerate the tailored World GLBs from the shipped feb4c3c bind meshes.

Run with Python 3, NumPy, Pillow and SciPy. Pass --publish to update World transports.
Then build the three matching Arena copies with world/tools/build-arena-heroes.ts.
"""

import argparse
import gzip
from pathlib import Path
import subprocess

from glb import Model
from sculpt import sculpt, paint_face
from tailoring import Tailor, jeanne, ozy, qin

ROOT = Path(__file__).resolve().parents[3]
BASE = "feb4c3c"
RECIPES = {"jeanne": (28, jeanne), "ozymandias": (10, ozy), "qin-shi-huang": (0, qin)}


def build(hero, output, publish):
    folder = Path("assets/characters") / hero / "final_20261110"
    names = ["runtime.part1.bin", "runtime.part2.bin"] if hero == "jeanne" else ["runtime.glb.gz"]
    parts = [
        subprocess.check_output(["git", "show", f"{BASE}:{folder / name}"], cwd=ROOT) for name in names
    ]
    model = Model(gzip.decompress(b"".join(parts)))
    sculpt(model, hero)
    face, pattern = RECIPES[hero]
    paint_face(model, hero, face)
    tailor = Tailor(model, hero)
    pattern(tailor)
    tailor.finish()
    glb = model.bytes()
    (output / (hero + ".polished.glb")).write_bytes(glb)
    if publish:
        compressed = gzip.compress(glb, compresslevel=9, mtime=0)
        boundaries = [0, len(parts[0]), len(compressed)] if len(parts) == 2 else [0, len(compressed)]
        for name, start, end in zip(names, boundaries, boundaries[1:]):
            (ROOT / folder / name).write_bytes(compressed[start:end])
    print(hero, len(glb), flush=True)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output", type=Path, default=ROOT / "world/_local/servant-art")
    parser.add_argument("--publish", action="store_true")
    args = parser.parse_args()
    args.output.mkdir(parents=True, exist_ok=True)
    for name in RECIPES:
        build(name, args.output, args.publish)
