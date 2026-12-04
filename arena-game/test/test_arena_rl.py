"""Unit tests for the cloud-loop parts of tools/arena_rl.py (no simulator needed)."""
import argparse
import json
import random
import sys
import tempfile
import unittest
from pathlib import Path

import torch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "tools"))
import arena_rl as rl  # noqa: E402

BUNDLED = ROOT / "shared/directPolicyV5.json"


class FakeWorker:
    """Answers an eval command with one result per match, tagged with the match's position."""

    def __init__(self):
        self.calls = []

    def call(self, command):
        self.calls.append(command)
        return {"ok": True, "results": [{"tag": (m["seed"], m["team"])} for m in command["matches"]]}


class ArenaRlTest(unittest.TestCase):
    def test_exported_weights_load_back_exactly(self):
        actor, model = rl.load_export(BUNDLED)
        again = actor.export(model["rulesVersion"], model["interval"], model.get("play"), digits=6, release=model.get("release"))
        self.assertEqual(json.loads(json.dumps(again)), json.loads(BUNDLED.read_text()))
        features = len(json.loads(BUNDLED.read_text())["embed"]["weight"][0])
        self.assertEqual(actor.shape, {"features": features, "context": 6, "width": 64, "heads": 4, "layers": 2, "ff": 128})

    def test_sign_test_and_pair_outcomes(self):
        self.assertAlmostEqual(rl.sign_test(9, 1), 11 / 1024)
        self.assertEqual(rl.sign_test(0, 0), 1.)
        self.assertLessEqual(rl.sign_test(20, 10), .05)
        self.assertGreater(rl.sign_test(19, 10), .05)
        legs = [{"margin": m} for m in (2, -1, 0, 0, -3, 1, 1, 1)]
        self.assertEqual(rl.pair_outcomes(legs), (2, 1, 1))

    def test_paired_specs_mirror_every_map_and_layout(self):
        specs = rl.paired_specs(random.Random(1), 36, 120, {"kind": "scripted", "skill": "normal"}, "scripted-normal")
        self.assertEqual(len(specs), 72)
        for a, b in zip(specs[::2], specs[1::2]):
            self.assertEqual((a["map"], a["layout"], a["seed"]), (b["map"], b["layout"], b["seed"]))
            self.assertEqual((a["team"], b["team"]), ("A", "B"))
        self.assertEqual({s["map"] for s in specs}, set(rl.MAPS))
        self.assertEqual({(s["map"], s["layout"]) for s in specs}, {(m, l) for m in rl.MAPS for l in ("1v1", "2v2")})

    def test_play_specs_returns_results_in_spec_order(self):
        specs = rl.paired_specs(random.Random(2), 7, 60, {"kind": "self"}, "self")
        workers = [FakeWorker() for _ in range(3)]
        results = rl.play_specs(workers, "policy.json", None, specs, False)
        self.assertEqual([r["tag"] for r in results], [(s["seed"], s["team"]) for s in specs])

    def test_restore_league_follows_moved_files_and_drops_missing_ones(self):
        with tempfile.TemporaryDirectory() as tmp:
            run = Path(tmp) / "run"
            (run / "policies").mkdir(parents=True)
            (run / "policies" / "snapshot-25.json").write_text("{}")
            fresh_live = Path(tmp) / "live-new.json"
            league = rl.League({}, .35)
            league.add("sparring", {"kind": "scripted", "skill": "sparring"})
            league.weight("sparring", 1.)
            league.add("live-abc", {"kind": "model", "path": str(fresh_live)})
            saved = {
                "sparring": {"spec": {"kind": "scripted", "skill": "sparring"}, "games": 10., "score": 7., "weight": 3.},
                "live-abc": {"spec": {"kind": "model", "path": "/old/runner/live-abc.json"}, "games": 4., "score": 1.},
                "snapshot-25": {"spec": {"kind": "model", "path": "/old/runner/run/policies/snapshot-25.json", "sample": True},
                                "games": 2., "score": 1.},
                "snapshot-5": {"spec": {"kind": "model", "path": "/old/runner/run/policies/snapshot-5.json"}, "games": 1., "score": 0.},
            }
            rl.restore_league(league, saved, run)
            self.assertEqual(league.entries["sparring"]["games"], 10.)
            self.assertEqual(league.entries["sparring"]["weight"], 1.)
            self.assertEqual(league.entries["live-abc"]["spec"]["path"], str(fresh_live))
            self.assertEqual(league.entries["live-abc"]["games"], 4.)
            self.assertEqual(league.entries["snapshot-25"]["spec"]["path"], str(run / "policies" / "snapshot-25.json"))
            self.assertNotIn("snapshot-5", league.entries)

    def test_export_keeps_the_trained_play_mode_or_succeeds_a_release(self):
        actor, model = rl.load_export(BUNDLED)
        with tempfile.TemporaryDirectory() as tmp:
            checkpoint, out = Path(tmp) / "checkpoint.pt", Path(tmp) / "policy.json"
            torch.save({"actor": actor.state_dict(), "iteration": 1, "args": {**actor.shape, "interval": model["interval"],
                                                                                "play_keys": 72}}, checkpoint)
            options = dict(checkpoint=str(checkpoint), output=str(out), features=103, play_sample=False, play_std=.1, release=None, like=None,
                           play_keys=None, play_thresholds=None, play_slot=None)
            rl.export(argparse.Namespace(**options))
            exported = json.loads(out.read_text())
            self.assertEqual(exported["play"], {"axisStd": 0, "sample": False, "keys": 72})
            self.assertNotIn("release", exported)
            # A cloud candidate plays like the live release it may replace and carries the next release number.
            rl.export(argparse.Namespace(**{**options, "like": str(BUNDLED)}))
            exported = json.loads(out.read_text())
            self.assertEqual(exported["play"], model["play"])
            self.assertEqual(exported["release"], model["release"] + 1)
            self.assertNotIn("observe", exported)
            # Observation options come from training, also for the successor of a release trained without them.
            torch.save({"actor": actor.state_dict(), "iteration": 1, "args": {**actor.shape, "interval": model["interval"],
                        "play_keys": 72, "observe_lanes": 3, "match_memory": True}}, checkpoint)
            rl.export(argparse.Namespace(**{**options, "like": str(BUNDLED)}))
            self.assertEqual(json.loads(out.read_text())["observe"], {"lanes": 3, "memory": "match"})

    def test_audit_flags_only_regressions_beyond_their_limit(self):
        live = {"match": {"loopingSearchPct": 30., "spinningSearchPct": 1., "faceWallPct": 2., "blockedMovePct": 2.7,
                          "secondsToFirstContact": 4.7}, "smokeEdge": {"killedPct": 31.7, "diedPct": 11.7}}
        same = json.loads(json.dumps(live))
        self.assertEqual(rl.audit_regressions(same, live), [])
        worse = json.loads(json.dumps(live))
        worse["match"].update(loopingSearchPct=36., secondsToFirstContact=5.5, faceWallPct=.5)
        worse["smokeEdge"].update(killedPct=20., diedPct=15.)
        self.assertEqual(rl.audit_regressions(worse, live), ["loopingSearchPct", "killedPct"])


if __name__ == "__main__":
    unittest.main()
