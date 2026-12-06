"""Live-release side of the cloud training loop (.github/workflows/arena-v5-training.yml).

  fetch    download the policy the Arena Worker serves and check it against its release digest. A release
           this loop did not promote itself (shipped by hand, or a new rules version) becomes the new base:
           the cached training state is set aside and the next run starts again from that release.
  promote  publish a candidate that passed `arena_rl.py gate` through the admin PUT /training/neural, only
           while the release is still the one it was benchmarked against (If-Match), then confirm it is served.
  record   append the run's outcome to the training state's history and print a Markdown summary.

The state directory holds `run/` (cached between runs: checkpoint, snapshots, logs, lineage.json),
`opponents/` (the live release this run played) and `out/` (candidate and gate report, uploaded as an artifact).
"""
import argparse
import datetime
import hashlib
import json
import os
import shutil
import time
import urllib.error
import urllib.request
from pathlib import Path

SERVICE = os.environ.get("ARENA_TRAINING_SERVICE", "https://parhelion-arena.lejiazhang-us.workers.dev/training")
BUNDLED = Path(__file__).resolve().parents[2] / "shared/directPolicyV5.json"
AGENT = "Parhelion-Arena-Training/1.0"
LIMIT = 16 * 1024 ** 2


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args):
        return None


OPENER = urllib.request.build_opener(NoRedirect())


def call(method, path, body=None, headers=None, attempts=4):
    """One request, retried on transient failures. A repeated PUT of the same weights is answered as a success."""
    request = urllib.request.Request(SERVICE + path, data=body, method=method, headers={
        "User-Agent": AGENT, "Accept": "application/json", "Cache-Control": "no-cache", **(headers or {})})
    for attempt in range(attempts):
        try:
            with OPENER.open(request, timeout=60) as response:
                data = response.read(LIMIT + 1)
                if len(data) > LIMIT:
                    raise ValueError("Oversized Arena response")
                return data
        except urllib.error.HTTPError as error:
            if error.code not in (408, 429, 500, 502, 503, 504) or attempt + 1 == attempts:
                raise
        except OSError:
            if attempt + 1 == attempts:
                raise
        time.sleep(5 * 2 ** attempt)


def served():
    """The release the Worker serves now: its digest and exact bytes (their sha256 is the digest)."""
    for _ in range(4):
        digest = json.loads(call("GET", "/status"))["neural"]["digest"]
        body = call("GET", "/neural?version=" + digest)
        if hashlib.sha256(body).hexdigest() == digest:
            return digest, body
        time.sleep(10)  # a promotion landed between the two reads
    raise SystemExit("The served Arena policy does not match its release digest")


def outputs(**values):
    target = os.environ.get("GITHUB_OUTPUT")
    if target:
        with open(target, "a") as out:
            for key, value in values.items():
                print(f"{key}={value}", file=out)


def read_json(path, default=None):
    try:
        return json.loads(Path(path).read_text())
    except (OSError, ValueError):
        return default


def fetch(args):
    state = Path(args.state)
    run = state / "run"
    try:
        digest, body = served()
    except (OSError, ValueError, KeyError, TypeError) as error:
        # The Worker's training store can run into its daily storage limit. The game then plays the bundled
        # release, so train and benchmark against that, and publish nothing until the Worker answers again.
        print(f"::warning::The live release is unavailable ({error}); benchmarking against the bundled release", flush=True)
        digest, body = "", BUNDLED.read_bytes()
    model = json.loads(body)
    if model.get("version") != 5 or model.get("controller") != "learned-input-v2":
        raise SystemExit(f"Live release {digest[:12]} is not a version 5 policy")
    path = state / "opponents" / (f"live-{digest[:12]}.json" if digest else "bundled.json")
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(body)
    lineage = read_json(run / "lineage.json")
    reason = ""
    if (run / "checkpoint.pt").exists():
        if not lineage:
            lineage = {"base": digest or None, "promoted": []}
        elif digest and lineage["base"] is None:
            lineage["base"] = digest  # started while the Worker could not say what it serves
        elif digest and digest != lineage["base"] and digest not in lineage["promoted"]:
            # Someone shipped a policy this loop did not train: continue from it instead of an older line.
            reason = f"live release {digest[:12]} was not promoted by this loop"
            shutil.rmtree(run)
    else:
        reason = "no saved training state"
    if not (run / "checkpoint.pt").exists():
        lineage = {"base": digest or None, "promoted": []}
    run.mkdir(parents=True, exist_ok=True)
    (run / "lineage.json").write_text(json.dumps(lineage))
    (state / "live.json").write_text(json.dumps({"digest": digest, "path": str(path), "available": bool(digest)}))
    cold = not (run / "checkpoint.pt").exists()
    print(f"live release {digest or 'unavailable (bundled)'} -> {path}" + (f"; cold start: {reason}" if cold else ""), flush=True)
    outputs(path=str(path), digest=digest, available=str(bool(digest)).lower(), cold=str(cold).lower(), reason=reason)


def promote(args):
    state = Path(args.state)
    token = os.environ.get("ARENA_NEURAL_CORPUS_TOKEN", "").strip()
    if not token:
        raise SystemExit("Missing ARENA_NEURAL_CORPUS_TOKEN")
    report_path = state / "out" / "gate.json"
    report = json.loads(report_path.read_text())
    if not report.get("promote"):
        raise SystemExit("The candidate did not pass the gate")
    body = Path(args.candidate).read_bytes()
    opening = report.get("openingGate") or {}
    if (opening.get("passed") is not True or opening.get("liveDigest") != args.expect
            or opening.get("candidateDigest") != hashlib.sha256(body).hexdigest()):
        raise SystemExit("Missing passing opening confirmation for this candidate and incumbent")
    midmatch = report.get("midmatchGate") or {}
    if (midmatch.get("passed") is not True or midmatch.get("liveDigest") != args.expect
            or midmatch.get("candidateDigest") != opening["candidateDigest"]):
        raise SystemExit("Missing passing mid-match confirmation for this candidate and incumbent")
    headers = {"Authorization": "Bearer " + token, "Content-Type": "application/json", "If-Match": f'"{args.expect}"'}
    try:
        reply = json.loads(call("PUT", "/neural", body, headers))
    except urllib.error.HTTPError as error:
        if error.code != 412:
            raise
        # The release changed while this candidate was benchmarked; the next run measures against the new one.
        report["release"] = {"published": False, "reason": "live_release_changed"}
        report_path.write_text(json.dumps(report, indent=1))
        print("Not published: the live release changed during the benchmark", flush=True)
        return
    digest = reply["digest"]
    lineage_path = state / "run" / "lineage.json"
    lineage = read_json(lineage_path, {"base": args.expect, "promoted": []})
    lineage["promoted"] = (lineage["promoted"] + [digest])[-50:]
    lineage_path.write_text(json.dumps(lineage))
    report["release"] = {"published": True, "digest": digest, "at": reply.get("at"), "previous": args.expect}
    report_path.write_text(json.dumps(report, indent=1))
    for _ in range(6):
        if served()[0] == digest:
            print(f"Published {digest} (replaced {args.expect})", flush=True)
            outputs(digest=digest)
            return
        time.sleep(10)
    raise SystemExit(f"Published {digest}, but the Worker still serves another release")


def trim(path, keep):
    try:
        lines = path.read_text().splitlines(keepends=True)
    except OSError:
        return
    if len(lines) > keep:
        path.write_text("".join(lines[-keep:]))


def stationary_search_deficits(campaign):
    """Report sides that found fewer waiting opponents on equal numbers of eligible starts."""
    deficits = []
    for row in campaign.get("spawn", []):
        candidate, live = row["candidate"], row["incumbent"]
        trials = candidate.get("stationaryTrials")
        found, baseline = candidate.get("stationaryFound"), live.get("stationaryFound")
        if not trials or trials != live.get("stationaryTrials"):
            continue
        if found is not None and baseline is not None and found < baseline:
            deficits.append((found - baseline, row["map"], row["side"], found, baseline, trials))
    return ", ".join(f"{map_id} {side} {found}/{trials} vs {baseline}/{trials}"
                     for _, map_id, side, found, baseline, trials in sorted(deficits))


def spawn_search_summary(details):
    """Describe pooled checks and stationary discoveries by map and side."""
    def value(number):
        return "unavailable" if number is None else f"{number:.6g}"

    lines = []
    for campaign in (details or {}).get("campaigns", []):
        comparison = campaign.get("spawnSummary", {}).get("comparison")
        deficits = stationary_search_deficits(campaign)
        if deficits:
            lines.append(f"- Fewer stationary opponents found by the candidate on seed {campaign['seed']} "
                         f"(candidate vs live): {deficits}")
        # Some older artifacts have side results but no pooled comparison.
        if not comparison:
            continue
        failures = []
        for name, check in comparison.get("checks", {}).items():
            if check.get("passed") is not False:
                continue
            requirements = []
            for key, sign in (("minimum", ">="), ("maximum", "<="), ("minimumExclusive", ">")):
                if key in check:
                    requirements.append(f"{sign} {value(check[key])}")
            if check.get("mustMatch"):
                requirements.append("equal to live")
            if check.get("requiresPositiveRate"):
                requirements.append("discovery rate > 0")
            failures.append(f"{name}: candidate {value(check.get('candidate'))}, required "
                            f"{' and '.join(requirements)}, live {value(check.get('incumbent'))}")
        lines.append(f"- Spawn search campaign {campaign['seed']}: " + ("; ".join(failures) or "all checks passed"))
    return lines


def record(args):
    state = Path(args.state)
    run, out = state / "run", state / "out"
    session = read_json(run / "session.json", {})
    report = read_json(out / "gate.json")
    release = (report or {}).get("release") or {}
    live = read_json(state / "live.json", {})
    args.live = args.live or live.get("digest", "")
    failed = report["failed"] if report else ["gate_did_not_finish"]
    if report and report.get("promote") and not release.get("published"):
        failed = [release.get("reason") or ("live_release_unavailable" if live and not live.get("available") else "promotion_did_not_finish")]
    entry = {
        "at": datetime.datetime.now(datetime.timezone.utc).isoformat(timespec="seconds"),
        "run": os.environ.get("GITHUB_RUN_ID"), "live": args.live or None,
        "iterations": [session.get("start"), session.get("end")], "minutes": session.get("minutes"),
        "promote": bool(report and report.get("promote")), "failed": failed,
        "p": report["live"]["p"] if report and "live" in report else None,
        "published": release.get("digest") if release.get("published") else None,
    }
    run.mkdir(parents=True, exist_ok=True)
    with (run / "gate-history.jsonl").open("a") as history:
        history.write(json.dumps(entry) + "\n")
    trim(run / "gate-history.jsonl", 3000)
    trim(run / "log.jsonl", 6000)

    lines = ["### Arena v5 training", ""]
    if session:
        start, end = session["start"], session["end"]
        how = "resumed" if session.get("resumed") else "cold start"
        lines.append(f"- Training ({how}): iterations {start} → {end}, {session['rows']:,} decisions, {session['minutes']} min")
        league = session.get("league") or {}
        if league:
            lines.append("- League win rates: " + ", ".join(f"{k} {v:.2f}" for k, v in sorted(league.items())))
    else:
        lines.append("- Training did not finish")
    if live and not live.get("available"):
        lines.append("- The Worker could not serve the live release, so the candidate was measured against the bundled "
                     "release (what the game plays meanwhile) and nothing was published")
    if report and "live" in report:
        h = report["live"]
        against = f"the live release `{args.live[:12]}`" if args.live else "the bundled release"
        lines.append(f"- Against {against}: legs {h['wins']}-{h['draws']}-{h['losses']} (W-D-L), "
                     f"mirrored pairs {h['pairWins']}-{h['pairLosses']} with {h['pairTies']} even, one-sided sign test p = {h['p']:.4f}")
        for skill in ("normal", "hard"):
            bot = report.get(f"scripted-{skill}")
            if bot:
                lines.append(f"- Rule bot ({skill}), same seeds: candidate {bot['candidate']['score']:.3f}, live {bot['live']['score']:.3f}")
        audit = report.get("audit")
        if audit:
            c, l = audit["candidate"], audit["live"]
            pair = lambda section, key, unit="%": f"{c[section][key]}{unit} / {l[section][key]}{unit}"
            lines.append(f"- Behaviour audit, candidate / live: searching loops {pair('match', 'loopingSearchPct')}, "
                         f"spins {pair('match', 'spinningSearchPct')}, walking into walls {pair('match', 'faceWallPct')}, "
                         f"first contact {pair('match', 'secondsToFirstContact', ' s')}, "
                         f"smoke-edge kills {pair('smokeEdge', 'killedPct')}, deaths {pair('smokeEdge', 'diedPct')}"
                         + (f"; worse: {', '.join(audit['worse'])}" if audit["worse"] else ""))
        routes = report.get("routes")
        if routes:
            c, l = routes["candidate"], routes["live"]
            lines.append(f"- Route audit, candidate / live: same start, own randomness only: spread at 8 s {c.get('laneSpread8s')} / "
                         f"{l.get('laneSpread8s')} m; across matches: opening spread at 6 s {c['openingSpread6s']} / {l['openingSpread6s']} m, "
                         f"same opening route {c['sameRouteAt6s']} / {l['sameRouteAt6s']}, "
                         f"closing on a lost enemy {c['lostSightApproachMps']} / {l['lostSightApproachMps']} m/s, "
                         f"far enemy on screen: faced in 1.5 s {c.get('farFaced')} / {l.get('farFaced')}, "
                         f"fired in 2 s {c.get('farFired2s')} / {l.get('farFired2s')}"
                         + (f"; worse: {', '.join(routes['worse'])}" if routes["worse"] else ""))
    if report and report.get("midmatchGate"):
        midmatch = report["midmatchGate"]
        for c in midmatch["campaigns"]:
            lines.append(f"- Mid-match second sighting, seed {c['seed']}, candidate/live: {c['common']} comparable starts, "
                         f"directed routes {c['directed']} (minimum {c['minimumDirected']}), "
                         f"directed cover splits {c['coverForks']} (minimum {c['minimumForks']}).")
        lines.append(f"- Mid-match coverage checks: {midmatch['coverage']}")
    if report and report.get("openingGate"):
        opening = report["openingGate"]
        for campaign in opening["campaigns"]:
            lines.append(f"- Cover-separated openings before sight at 16 s, seed {campaign['seed']}: "
                         f"{campaign['candidate']}/{campaign['fixtures']} starts, live {campaign['live']}, "
                         f"minimum {campaign['minimum']}")
        for row in opening["bySide"]:
            if not row["passed"]:
                lines.append(f"- Opening coverage {row['map']} {row['side']}: {row['candidate']}/{row['fixtures']} "
                             f"starts, live {row['live']}, minimum {row['minimum']}")
    if report and report.get("spawnContactReport"):
        lines.extend(spawn_search_summary(read_json(out / Path(report["spawnContactReport"]).name)))
    if release.get("published"):
        number = (read_json(out / "candidate.json", {}) or {}).get("release")
        lines.append(f"- **Published** release {number} `{release['digest'][:12]}` (replaced `{release['previous'][:12]}`)")
    elif report and report.get("promote"):
        lines.append(f"- Passed the gate but not published: {', '.join(failed)}")
    else:
        lines.append(f"- Kept the live release: {', '.join(failed) or 'no reason recorded'}")
    print("\n".join(lines))


def main():
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = p.add_subparsers(dest="command", required=True)
    f = sub.add_parser("fetch")
    f.add_argument("--state", required=True)
    pr = sub.add_parser("promote")
    pr.add_argument("--state", required=True)
    pr.add_argument("--candidate", required=True)
    pr.add_argument("--expect", required=True, help="digest of the live release the candidate was benchmarked against")
    r = sub.add_parser("record")
    r.add_argument("--state", required=True)
    r.add_argument("--live", default="")
    args = p.parse_args()
    {"fetch": fetch, "promote": promote, "record": record}[args.command](args)


if __name__ == "__main__":
    main()
