"""Confirm that changes in recent visual information produce directed, walkable route changes before a release."""
import hashlib
import json
import math
import subprocess
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]


def indexed(report, seed, digest, reference, maps):
    expected = {(m, side, seed + i * 7919) for m in maps for side in ("A", "B") for i in range(2)}
    rows = {(r["map"], r["team"], r["seed"]): r for r in report["cases"]}
    if (report["seed"] != seed or report["runs"] != 2 or report["digest"] != digest
            or report["referenceDigest"] != reference or set(rows) != expected or len(report["cases"]) != len(expected)):
        raise ValueError("Mid-match audit has the wrong weights, campaign, or map-side fixtures")
    for row in rows.values():
        if "reason" in row:
            if "response" in row:
                raise ValueError("Ineligible mid-match fixture has a response")
            continue
        if (row["controlVerified"] is not True or len(row["beforeCue"]) != 64 or len(row["commonState"]) != 64
                or row["control"]["directedMetres"] is not None or row["control"]["forkMetres"] is not None
                or row["control"]["advantageAtSixMetres"] not in (0, None)):
            raise ValueError("Mid-match audit lacks a clean identical-clue control")
        fixture = row["fixture"]
        if (fixture["tick"] < 4 * 60 or not math.isfinite(fixture["approachMetres"]) or fixture["approachMetres"] < 8
                or fixture["left"] == fixture["right"]):
            raise ValueError("Mid-match cue was not distinct or not presented after a moving approach")
        response = row["response"]
        travelled = response["matchedMetres"]
        if type(travelled) is not int or travelled < 0:
            raise ValueError("Invalid travelled distance")
        for metric in ("directedMetres", "forkMetres"):
            at = response[metric]
            if at is not None and (type(at) is not int or not 6 <= at <= travelled):
                raise ValueError("Response is outside the paired movement interval")
        if response["forkMetres"] is not None and (response["directedMetres"] is None
                                                   or response["directedMetres"] > response["forkMetres"]):
            raise ValueError("Cover split lacks a directed response")
    return rows


def compare_campaign(candidate, live, seed, digests, maps, map_totals):
    current = indexed(candidate, seed, digests[0], digests[1], maps)
    previous = indexed(live, seed, digests[1], digests[1], maps)
    common = 0
    eligible = [0, 0]
    moving = [0, 0]
    directed = [0, 0]
    forks = [0, 0]
    for key, candidate_row in current.items():
        live_row = previous[key]
        for i, row in enumerate((candidate_row, live_row)):
            eligible[i] += "response" in row
            moving[i] += "response" in row and row["response"]["matchedMetres"] >= 6
        if "response" not in candidate_row or "response" not in live_row:
            continue
        if any(candidate_row[k] != live_row[k] for k in ("fixture", "beforeCue", "commonState", "geometry")):
            raise ValueError("Compared different pre-cue states or physical starts")
        common += 1
        total = map_totals[key[0]]
        total["eligible"] += 1
        responses = [r["response"] for r in (candidate_row, live_row)]
        # Evaluate both on the same blind walking distance. Censoring, staying still, or
        # a longer blind interval cannot generate a win over a shorter reference path.
        budget = min(r["matchedMetres"] for r in responses)
        for i, r in enumerate(responses):
            directed_hit = r["directedMetres"] is not None and r["directedMetres"] <= budget
            fork_hit = r["forkMetres"] is not None and r["forkMetres"] <= budget
            directed[i] += directed_hit
            forks[i] += fork_hit
            if i == 0:
                total["directed"] += directed_hit
                total["coverForks"] += fork_hit
    # Count all common eligible starts in the floor, including early reacquisitions or stalls.
    # Some cues lie in open space: a cover split is a stricter subset of a directed route change.
    minimum_directed = max(math.ceil(common / 3), directed[1])
    minimum_forks = max(math.ceil(common / 8), forks[1])
    checks = {"fixtureCoverage": common >= 2 * len(maps) and eligible[0] >= eligible[1] - 1,
              "blindMovement": moving[0] >= moving[1] - 1,
              "directedRoutes": directed[0] >= minimum_directed,
              "directedCoverForks": forks[0] >= minimum_forks}
    return dict(seed=seed, attempted=len(current), common=common, eligible=eligible, movedSixMetres=moving,
                directed=directed, minimumDirected=minimum_directed, coverForks=forks, minimumForks=minimum_forks,
                checks=checks, passed=all(checks.values()))


def compare_midmatch(campaigns, seeds, digests, maps):
    if len(seeds) != 2 or len(set(seeds)) != 2 or len(campaigns) != 2 or len(digests) != 2 or not maps:
        raise ValueError("Expected two distinct mid-match campaigns for a candidate and incumbent")
    by_map = {m: {"eligible": 0, "directed": 0, "coverForks": 0} for m in maps}
    results = [compare_campaign(c, l, seed, digests, maps, by_map) for (c, l), seed in zip(campaigns, seeds)]
    coverage = {"allMapsMeasured": all(r["eligible"] >= 2 for r in by_map.values()),
                "directedOnMostMaps": sum(r["directed"] > 0 for r in by_map.values()) >= math.ceil(len(maps) / 2),
                "coverOnMultipleMaps": sum(r["coverForks"] > 0 for r in by_map.values()) >= min(3, len(maps))}
    return dict(candidateDigest=digests[0], liveDigest=digests[1], byMap=by_map, campaigns=results,
                coverage=coverage, passed=all(r["passed"] for r in results) and all(coverage.values()))


def confirm_midmatch(candidate, live, seed, report_path, maps):
    digests = [hashlib.sha256(p.read_bytes()).hexdigest() for p in (candidate, live)]
    seeds = [seed ^ 0x1C7A53D1, seed ^ 0x5A8C131B]
    campaigns = []
    for campaign_seed in seeds:
        reports = []
        for role, path in (("candidate", candidate), ("live", live)):
            dest = report_path.with_suffix(f".{role}-midmatch-{campaign_seed}.json")
            with dest.open("w", encoding="utf-8") as out:
                subprocess.run(["node", "--import", "tsx", "scripts/arena-rl/midmatch-path-audit.ts", str(path),
                                "--reference", str(live), "--runs", "2", "--seed", str(campaign_seed)],
                               cwd=ROOT, stdout=out, check=True)
            reports.append(json.loads(dest.read_text()))
        campaigns.append(reports)
    return compare_midmatch(campaigns, seeds, digests, maps)
