"""Build World transports from the three permanent Blender authoring projects."""

import argparse
import gzip
import os
from pathlib import Path
import shutil
import subprocess

ROOT = Path(__file__).resolve().parents[3]
CHARACTERS = {"jeanne": "Jeanne", "ozymandias": "Ozymandias", "qin-shi-huang": "QinShiHuang"}
MAC_BLENDER = "/Applications/Blender.app/Contents/MacOS/Blender"


def write_transport(hero, glb, folder):
    compressed = gzip.compress(glb, compresslevel=9, mtime=0)
    folder.mkdir(parents=True, exist_ok=True)
    if hero == "jeanne":
        split = len(compressed) // 2
        (folder / "runtime.part1.bin").write_bytes(compressed[:split])
        (folder / "runtime.part2.bin").write_bytes(compressed[split:])
    else:
        (folder / "runtime.glb.gz").write_bytes(compressed)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output", type=Path, default=ROOT / "world/_local/blender-exports")
    parser.add_argument("--blender", default=shutil.which("blender") or MAC_BLENDER)
    parser.add_argument("--hero", choices=CHARACTERS, action="append")
    parser.add_argument("--publish", action="store_true", help="write the World game transports as well")
    args = parser.parse_args()
    for hero in args.hero or CHARACTERS:
        base = ROOT / "assets/characters" / hero
        master = base / "authoring" / (CHARACTERS[hero] + "_Master.blend")
        output = args.output.resolve() / (hero + ".glb")
        subprocess.run([args.blender, "-b", str(master), "-t", "1", "--python-exit-code", "1", "-P",
                        str(Path(__file__).with_name("export_master.py")), "--", str(output)], check=True,
                       env={**os.environ, "OMP_NUM_THREADS": "1"})
        if args.publish:
            write_transport(hero, output.read_bytes(), base / "final_20261110")
