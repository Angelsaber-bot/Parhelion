"""Evaluate interpolated weights from a completed training artifact against its bundled parent."""
import argparse
import hashlib
import json
import math
import subprocess
import sys
import zipfile
from pathlib import Path


ROOT = Path(__file__).resolve().parents[2]
TENSORS = {"embed", "position", "layers", "norm", "out", "skip"}
OPTIONS = ((1.0, 0.0), (1.0, 0.35), (1.0, 0.70), (0.75, 0.65))
MASKS = (0, 0x4F1BBCDD, 0x1C7A53D1, 0x5A8C131B)


def digest(data):
    return hashlib.sha256(data).hexdigest()


def blend(base, candidate, fraction):
    """Blend tensors only, checking every dimension and leaf against the bundled network."""
    if isinstance(base, dict) and isinstance(candidate, dict) and base.keys() == candidate.keys():
        return {k: blend(base[k], candidate[k], fraction) for k in base}
    if isinstance(base, list) and isinstance(candidate, list) and len(base) == len(candidate):
        return [blend(a, b, fraction) for a, b in zip(base, candidate)]
    if type(base) in (float, int) and type(candidate) in (float, int) and math.isfinite(base) and math.isfinite(candidate):
        return (1 - fraction) * base + fraction * candidate
    raise ValueError("Incompatible or nonfinite neural tensor")


def load_candidate(archive_path, expected_digest, run_id, baseline_bytes):
    if archive_path.stat().st_size > 32 * 1024**2 or digest(archive_path.read_bytes()) != expected_digest:
        raise ValueError("Unexpected artifact size or SHA-256")
    with zipfile.ZipFile(archive_path) as archive:
        # Read only named JSON members. No archive paths are extracted or executed.
        def read(name):
            info = archive.getinfo(name)
            if archive.namelist().count(name) != 1 or info.file_size > 8 * 1024**2:
                raise ValueError(f"Unexpected size or duplicate artifact member {name}")
            return archive.read(info)

        raw = read("out/candidate.json")
        history = json.loads(read("run/gate-history.jsonl").splitlines()[-1])
        source_gate = json.loads(read("out/gate.json"))
        measured = json.loads(read("out/candidate-openings.json"))
        baseline_audit = json.loads(read("out/live-openings.json"))
    parent_hash = digest(baseline_bytes)
    if (history["run"] != str(run_id) or source_gate["seed"] != run_id or history["live"] != parent_hash
            or baseline_audit["digest"] != parent_hash or measured["digest"] != digest(raw)):
        raise ValueError("Candidate, parent or training run differs from the audited artifact")
    baseline, candidate = json.loads(baseline_bytes), json.loads(raw)
    def metadata(policy):
        return {k: v for k, v in policy.items() if k not in TENSORS and k != "release"}
    if (baseline["version"] != 5 or baseline["controller"] != "learned-input-v2"
            or candidate["release"] != baseline["release"] + 1 or candidate.keys() != baseline.keys()
            or metadata(baseline) != metadata(candidate)):
        raise ValueError("Policy architecture, observations, play settings or release lineage differ")
    return baseline, candidate, raw


def campaign_seeds(run_id, residual):
    used = set(residual["trainSeeds"] + residual["heldOut"])
    used.update((run_id % 2**31) ^ mask for mask in MASKS)
    seeds = []
    for index in range(64):
        seed = int(digest(f"arena-blind-transfer-v1/{run_id}/{index}".encode())[:8], 16) % (2**31)
        family = {seed ^ mask for mask in MASKS}
        if used.isdisjoint(family):
            seeds.append(seed)
            used.update(family)
        if len(seeds) == 3:
            return seeds
    raise ValueError("Cannot draw disjoint source, screening and confirmation campaigns")


def apply_residual(model, learned, strength):
    for layer in ("embed", "skip"):
        for row in model[layer]["weight"]:
            if not 120 <= len(row) <= 128 or any(row[120:]):
                raise ValueError("An adapted source cannot be widened as an unadapted network")
            row.extend([0] * (128 - len(row)))
    for index, action in enumerate((0, 2, 3)):
        model["skip"]["weight"][action][123:125] = [x * strength for x in learned[2 * index : 2 * index + 2]]
    return model


def prepare(args):
    base_path = ROOT / "shared/directPolicyV5.json"
    baseline_bytes = base_path.read_bytes()
    base, source, raw = load_candidate(args.archive, args.sha256, args.run, baseline_bytes)
    residual = json.loads(Path(__file__).with_name("blind-residual.json").read_text())
    if len(residual["weights"]) != 6 or not all(math.isfinite(w) for w in residual["weights"]):
        raise ValueError("Invalid learned residual")
    args.output.mkdir(parents=True, exist_ok=False)
    variants = []
    for index, (fraction, strength) in enumerate(OPTIONS):
        tensors = {k: blend(base[k], source[k], fraction) for k in TENSORS if k in source}
        model = apply_residual({**source, **tensors}, residual["weights"], strength)
        path = args.output / f"variant-{index}.json"
        path.write_text(json.dumps(model, separators=(",", ":"), allow_nan=False))
        variants.append({"index": index, "sourceFraction": fraction, "residualStrength": strength, "digest": digest(path.read_bytes())})
    plan = {"sourceRun": args.run, "artifactDigest": args.sha256, "sourceDigest": digest(raw),
            "baseDigest": digest(baseline_bytes), "residualSource": residual["policyDigest"],
            "seeds": campaign_seeds(args.run, residual), "variants": variants}
    (args.output / "plan.json").write_text(json.dumps(plan, indent=2))
    print(json.dumps(plan))


def selection_key(row):
    # Only learned response variants can win. Prefer passing all tactical/route checks, then ordinary
    # matched combat strength. The plain source variant separately measures the cost of transfer.
    return (row["midmatch"]["passed"], row["spawn"]["spawnSearchProgress"],
            row["spawn"]["closeMovingDamage"] and row["spawn"]["closeStationaryDamage"],
            row["opening"]["passed"], -row["combat"]["p"], -row["index"])


def measure(args):
    plan = json.loads((args.models / "plan.json").read_text())
    if args.phase == "screen":
        seed = plan["seeds"][0]
        index = args.index
    else:
        scored = [json.loads((args.screenings / f"screen-{i}.json").read_text()) for i in range(len(OPTIONS))]
        if any(r["seed"] != plan["seeds"][0] or r["index"] != i or r["digest"] != plan["variants"][i]["digest"]
               for i, r in enumerate(scored)):
            raise ValueError("Screening mismatch")
        index = max((x for x in scored if x["residualStrength"] > 0), key=selection_key)["index"]
        seed = plan["seeds"][args.index + 1]
    expected = plan["variants"][index]
    model = (args.models / f"variant-{index}.json").resolve()
    baseline = ROOT / "shared/directPolicyV5.json"
    if digest(model.read_bytes()) != expected["digest"] or digest(baseline.read_bytes()) != plan["baseDigest"]:
        raise ValueError("Prepared candidate or bundled parent changed")
    args.output.mkdir(parents=True, exist_ok=False)
    report_path = (args.output / "gate.json").resolve()
    command = [sys.executable, "tools/arena_rl.py", "gate", "--candidate", str(model), "--live", str(baseline),
               "--report", str(report_path), "--seed", str(seed), "--diagnose-all"]
    if args.phase == "screen":
        command.extend(["--pairs", "24", "--min-legs", "48", "--bot-pairs", "8", "--audit-matches", "8",
                        "--audit-smoke", "32", "--route-runs", "2"])
    print(f"Trial {args.phase} {args.index}, frozen variant {index}, seed {seed}", flush=True)
    subprocess.run(command, cwd=ROOT, check=True)
    report = json.loads(report_path.read_text())
    result = {**expected, "phase": args.phase, "seed": seed, "combat": report["live"],
              "failed": report["failed"], "passed": report["promote"], "spawn": report["spawnContactGates"],
              "opening": report["openingGate"], "midmatch": report["midmatchGate"]}
    path = args.output / f"{args.phase}-{args.index}.json"
    path.write_text(json.dumps(result, indent=2))
    campaigns = result["midmatch"]["campaigns"]
    print(json.dumps({"phase": args.phase, "variant": index, "seed": seed, "digest": expected["digest"],
                      "pairedCombat": [report["live"][m] for m in ("pairWins", "pairLosses", "pairTies", "p")],
                      "spawn": result["spawn"], "opening": result["opening"]["campaigns"],
                      "midmatch": campaigns, "passed": result["passed"], "failed": result["failed"]}), flush=True)
    return result


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    sub = parser.add_subparsers(dest="mode", required=True)
    prep = sub.add_parser("prepare")
    prep.add_argument("--archive", required=True, type=Path)
    prep.add_argument("--sha256", required=True)
    prep.add_argument("--run", required=True, type=int)
    prep.add_argument("--output", required=True, type=Path)
    check = sub.add_parser("measure")
    check.add_argument("--phase", required=True, choices=("screen", "holdout"))
    check.add_argument("--models", required=True, type=Path)
    check.add_argument("--screenings", type=Path)
    check.add_argument("--index", required=True, type=int)
    check.add_argument("--output", required=True, type=Path)
    args = parser.parse_args()
    if args.mode == "prepare":
        prepare(args)
    else:
        result = measure(args)
