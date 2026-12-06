"""Measure branching and response to the last sighting on matched Arena starts."""
import argparse
import json
import subprocess
from pathlib import Path


def measure(script, model, seed, destination):
    with destination.open("w", encoding="utf-8") as output:
        subprocess.run(["node", "--import", "tsx", f"scripts/arena-rl/{script}.ts", str(model),
                        "--seed", str(seed)], stdout=output, check=True)
    return json.loads(destination.read_text())


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("role", choices=["live", "candidate", "bundled"])
    parser.add_argument("model", type=Path)
    parser.add_argument("directory", type=Path)
    parser.add_argument("--seed", type=int, required=True)
    args = parser.parse_args()
    args.directory.mkdir(parents=True, exist_ok=True)
    opening = measure("opening-path-audit", args.model, args.seed, args.directory / f"{args.role}-openings.json")
    contact = measure("contact-history-audit", args.model, args.seed, args.directory / f"{args.role}-contact.json")
    print(f"#### {args.role} release {opening['release']} on seed {opening['seed']}")
    for at, counts in opening["totals"].items():
        print(f"- At {at}s: {counts['fixturesWithFork']}/{counts['fixtures']} starts took paths separated by cover; "
              f"{counts['fixturesWithPreSightFork']} split before clear sight.")
    for name, sides in opening["byMap"].items():
        observed = [f"{side} {times['16']['fixturesWithFork']}/{times['16']['fixtures']}" for side, times in sides.items()]
        print(f"- {name} at 16s: {', '.join(observed)} starts with a fork.")
    for item in contact["report"]:
        for row in item["horizons"]:
            print(f"- {item['scenario']} {row['seconds']}s: {row['pairs']} paired observations, "
                  f"matched-path separation {row['meanMatchedPathSeparationM']} m, "
                  f"advantage toward the last sighting {row['meanOwnTargetAdvantageM']} m.")
