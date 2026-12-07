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
    def test_without_lanes_removes_dependent_respawn_option(self):
        with tempfile.TemporaryDirectory() as tmp:
            source = Path(tmp) / "candidate.json"
            report = Path(tmp) / "gate.json"
            for retained in ({"memory": "match", "reacquired": True}, {}):
                original = {"observe": {"lanes": 3, "lanesPerLife": True, **retained}, "release": 9}
                source.write_text(json.dumps(original))
                target = Path(rl.without_lanes(source, report, "candidate"))
                expected = {"release": 9, **({"observe": retained} if retained else {})}
                self.assertEqual(json.loads(target.read_text()), expected)
                self.assertEqual(json.loads(source.read_text()), original)
                self.assertEqual(rl.without_lanes(target, report, "candidate"), target)

    def test_midroute_pair_preserves_reserved_rows(self):
        starts = [{"encounter": False, "seed": 37, "team": "A", "layout": "1v1", "opponentName": "earlier", **extra}
                  for extra in ({"encounter": True}, {"spawnReview": True}, {"stationaryOpening": True},
                                {"incumbentPractice": True}, {}, {})]
        previous = starts.copy()
        rl.practice_live_exchange(starts, BUNDLED)
        self.assertEqual(starts[:4], previous[:4])
        a, b = starts[4:]
        self.assertEqual([a["liveExchangeLeg"], b["liveExchangeLeg"]], [0, 1])
        self.assertEqual({**a, "liveExchangeLeg": 1}, b)
        self.assertEqual(a["opponent"], {"kind": "model", "path": str(BUNDLED)})

    def test_midroute_snapshot_and_release_use_the_same_learned_rival_in_both_legs(self):
        ordinary = {"encounter": False, "layout": "1v1", "team": "B", "seed": 700}
        league = rl.League({}, .4)
        league.add("snapshot-4", {"kind": "model", "path": str(BUNDLED), "sample": True})
        league.add("snapshot-7", {"kind": "model", "path": "/path/absent"})
        league.add("snapshot-8", {"kind": "scripted", "skill": "hard"})
        for iteration, source in enumerate(["published", "snapshot", "published", "snapshot"]):
            batch = [ordinary, ordinary]
            self.assertEqual(rl.practice_live_exchange(batch, BUNDLED, iteration, league), source)
            self.assertEqual(batch[0]["opponent"], batch[1]["opponent"])
            self.assertEqual(batch[0]["opponent"].get("sample", False), source == "snapshot")
        league.entries.pop("snapshot-4")
        self.assertEqual(rl.practice_live_exchange([ordinary, ordinary], BUNDLED, 3, league), "published")

    def test_midroute_keeps_drawn_roster_map_and_seed_independent_of_opponent(self):
        league = rl.League({}, .4)
        league.add("snapshot-7", {"kind": "model", "path": str(BUNDLED), "sample": True})
        for iteration, source in enumerate(["published", "snapshot"]):
            for layout in ("1v1", "2v2"):
                for map_name in rl.MAPS:
                    with self.subTest(iteration=iteration, layout=layout, map=map_name):
                        drawn = {"encounter": False, "layout": layout, "map": map_name, "team": "B", "seed": 772}
                        reserved = [{**drawn, **extra} for extra in ({"midfightSmoke": 0}, {"liveExchangeLeg": 1}, {"layout": "1v2"})]
                        specs = [*reserved, drawn, {**drawn, "seed": 773}]
                        self.assertEqual(rl.practice_live_exchange(specs, BUNDLED, iteration, league), source)
                        self.assertEqual(specs[:3], reserved)
                        left, right = specs[3:]
                        self.assertEqual({**left, "liveExchangeLeg": 1}, right)
                        for key in ("layout", "map", "team", "seed"):
                            self.assertEqual(left[key], drawn[key])

    def test_midroute_same_corridor_pace_or_unseen_change_does_not_count(self):
        def leg(index, horizontal, cue):
            rival = [[i, 0, 0] if horizontal else [0, 0, i] for i in range(5)]
            return {"liveExchange": {"start": 25, "leg": index, "rival": rival, "pilot": rival, "dealt": 10 * index,
                                     "taken": 0, "intent": [[index, 0]] * 5, "seen": [[1, cue, 0, .2]] * 5}}
        a, b = leg(0, True, 0), leg(1, False, 0)
        self.assertEqual(rl.exchange_summary([b, a])["learnerMovedDifferently"], 0)
        b["liveExchange"]["seen"] = [[1, .2, 0, .2]] * 5
        self.assertEqual(rl.exchange_summary([a, b])["damageMarginDifference"], 10)
        b["liveExchange"]["rival"] = [[i * 2, 0, 0] for i in range(5)]
        self.assertEqual(rl.exchange_summary([a, b])["rivalMovedDifferently"], 0)

    def test_midroute_counts_only_new_travel_after_a_visible_difference(self):
        def leg(index, pilot):
            return {"liveExchange": {"start": 25, "leg": index, "pilot": pilot,
                    "rival": [[0, 0, i] if index else [i, 0, 0] for i in range(9)],
                    "seen": [[1, .2 * index if i >= 4 else 0, 0, .2] for i in range(9)],
                    "intent": [[index if i >= 4 else 0, 0] for i in range(9)],
                    "dealt": 0, "taken": 0}}
        straight = leg(0, [[i, 0, 0] for i in range(9)])
        # The pilot arrives at the cue from a different direction but then walks parallel.
        offset = leg(1, [[max(0, i - 4), 0, min(i, 4)] for i in range(9)])
        same = rl.exchange_summary([straight, offset])
        self.assertEqual((same["differentSeenCue"], same["changedMovementIntent"]), (1, 1))
        self.assertEqual(same["learnerMovedDifferently"], 0)
        # Starting at the same offset, a new sustained difference after the cue does count.
        turning = leg(1, [[0, 0, i] for i in range(9)])
        self.assertEqual(rl.exchange_summary([straight, turning])["learnerMovedDifferently"], 1)
        straight["liveExchange"]["rivalId"] = "opponent-1"
        turning["liveExchange"]["rivalId"] = "opponent-2"
        self.assertEqual(rl.exchange_summary([straight, turning])["met"], 0)
        turning["liveExchange"]["rivalId"] = "opponent-1"
        # A different target before the first distinct cue ends attribution for this pair.
        turning["liveExchange"]["seen"][2] = [-1, 0, 0, 0]
        early_switch = rl.exchange_summary([straight, turning])
        self.assertEqual((early_switch["otherTargetBeforeCue"], early_switch["differentSeenCue"],
                          early_switch["learnerMovedDifferently"]), (1, 0, 0))
        turning["liveExchange"]["seen"][2] = [1, 0, 0, .2]
        # Another player draws attention one decision after the cue, before the response holds.
        turning["liveExchange"]["seen"][5] = [-1, 0, 0, 0]
        switched = rl.exchange_summary([straight, turning])
        self.assertEqual((switched["differentSeenCue"], switched["changedMovementIntent"]), (1, 0))
        turning["liveExchange"]["seen"][4:] = [[-1, 0, 0, 0]] * 5
        self.assertEqual(rl.exchange_summary([straight, turning])["differentSeenCue"], 0)

    def test_opening_confirmation_cannot_pool_away_one_bad_campaign_or_spawn_side(self):
        seeds = [17, 101]
        def audit(seed, digest, hits):
            return {"seed": seed, "digest": digest, "runsPerMapSide": 4,
                    "byMap": {map_id: {side: {"16": {"fixtures": 4, "fixturesWithFork": 4,
                                                      "fixturesWithPreSightFork": hits}} for side in ("A", "B")}
                              for map_id in rl.MAPS}}
        campaigns = [[audit(seed, "candidate", 3), audit(seed, "live", 2)] for seed in seeds]
        compare = lambda: rl.compare_openings(campaigns, seeds, ["candidate", "live"])
        self.assertTrue(compare()["passed"])
        for candidate, live in campaigns:
            candidate["byMap"]["aster"]["A"]["16"]["fixturesWithPreSightFork"] = 1
            live["byMap"]["aster"]["A"]["16"]["fixturesWithPreSightFork"] = 4
        result = compare()
        self.assertTrue(all(c["passed"] for c in result["campaigns"]))
        weak, = [row for row in result["bySide"] if not row["passed"]]
        self.assertEqual((weak["map"], weak["side"], weak["candidate"], weak["minimum"]), ("aster", "A", 2, 6))
        self.assertFalse(result["passed"])
        campaigns[0] = [audit(seeds[0], "candidate", 2), audit(seeds[0], "live", 1)]
        campaigns[1] = [audit(seeds[1], "candidate", 4), audit(seeds[1], "live", 1)]
        result = compare()
        self.assertEqual([c["passed"] for c in result["campaigns"]], [False, True])
        self.assertTrue(all(side["passed"] for side in result["bySide"]))
        self.assertFalse(result["passed"])
        campaigns[0] = [audit(seeds[0], "candidate", 3), audit(seeds[0], "live", 4)]
        self.assertFalse(compare()["passed"])
        with self.assertRaises(ValueError):
            rl.compare_openings(campaigns, [17, 17], ["candidate", "live"])
        campaigns[0][0]["digest"] = "different weights"
        with self.assertRaises(ValueError):
            compare()


    def test_incumbent_practice_preserves_special_starts_and_covers_both_sides(self):
        league = rl.League({}, 1.)
        league.add("normal", {"kind": "scripted", "skill": "normal"})
        covered = set()
        for iteration in range(2 * len(rl.MAPS)):
            rng = random.Random(iteration + 60000)
            specs = rl.match_specs(rng, league, 21, 90, encounter=.1, smoke=.15, spawn_review=.25)
            rl.practice_spawn_pair(specs, iteration, review_league=league, rng=rng)
            previous = list(specs)
            self.assertEqual(rl.practice_incumbent_pair(specs, iteration, BUNDLED), 2)
            pair = [s for i, s in enumerate(specs) if s is not previous[i]]
            self.assertEqual([s["team"] for s in pair], ["A", "B"])
            self.assertEqual({**pair[0], "team": "B"}, pair[1])
            self.assertEqual(pair[0]["opponent"], {"kind": "model", "path": str(BUNDLED)})
            self.assertFalse(any(s["encounter"] or s.get("spawnReview") for s in pair))
            self.assertTrue(all(specs[i] is s for i, s in enumerate(previous)
                                if s["encounter"] or s.get("spawnReview") or s["layout"] == "1v2"))
            covered.add((pair[0]["map"], pair[0]["layout"]))
        self.assertEqual(len(covered), len(rl.MAPS) * 2)
        too_few = [s for s in previous if s.get("spawnReview")]
        self.assertEqual(rl.practice_incumbent_pair(too_few, 1, BUNDLED), 0)

    def test_midfight_smoke_leaves_matching_and_review_intact(self):
        matches = [{"encounter": False, **extra} for extra in (
            {"spawnReview": True}, {"incumbentPractice": True}, {"liveExchangeLeg": 0},
            {"liveExchangeLeg": 1}, {"stationaryOpening": True}, {"encounter": True}, {})]
        rl.practice_midfight_smoke(matches, 1., random.Random(7))
        self.assertEqual([i for i, s in enumerate(matches) if "midfightSmoke" in s], [6])
        self.assertIn(matches[-1]["midfightSmoke"], (0, 1))

    def test_spawn_review_reserves_ordinary_starts_without_changing_the_drawn_matches(self):
        league = rl.League({}, 0.)
        league.add("normal", {"kind": "scripted", "skill": "normal"})
        for curriculum in ({"smoke": 1.}, {"loadout": 1.}, {"ledge": 1.}, {"lost": 1., "far": 1.}):
            base = rl.match_specs(random.Random(19), league, 21, 90, **curriculum)
            specs = rl.match_specs(random.Random(19), league, 21, 90, spawn_review=.25, **curriculum)
            self.assertEqual(sum(bool(s.get("spawnReview")) for s in specs), 6)
            for before, after in zip(base, specs):
                for key in ("map", "layout", "team", "clockStart", "seed", "opponent", "opponentName"):
                    self.assertEqual(after[key], before[key])
                if not after.get("spawnReview"):
                    self.assertEqual(after, before)
                    continue
                self.assertFalse(after["encounter"])
                self.assertEqual(after["seconds"], 90)
                self.assertFalse(set(after) & {"smoke", "loadout", "ledge", "stationaryOpening", "sightlineEdge", "lostContact", "far"})

    def test_spawn_review_is_bounded_and_repeatable(self):
        league = rl.League({}, 1.)
        for share in (0., .25, 1.):
            first = rl.match_specs(random.Random(21), league, 21, 90, encounter=1., spawn_review=share)
            again = rl.match_specs(random.Random(21), league, 21, 90, encounter=1., spawn_review=share)
            self.assertEqual(first, again)
            self.assertEqual(sum(bool(s.get("spawnReview")) for s in first), {0.: 0, .25: 6, 1.: 21}[share])
        for invalid in (-.1, 1.1, float("nan"), float("inf")):
            with self.assertRaises(ValueError):
                rl.match_specs(random.Random(1), league, 21, 90, spawn_review=invalid)

    def test_mirrored_spawn_drills_review_the_same_shortest_route_observation(self):
        specs = [{"map": "aster", "layout": "1v1", "team": "A", "seconds": 90, "encounter": False,
                  "seed": i, "opponent": {"kind": "scripted", "skill": "normal"}} for i in range(21)]
        for iteration in range(6):
            batch = [dict(s) for s in specs]
            rl.practice_spawn_pair(batch, iteration)
            self.assertTrue(batch[0]["spawnReview"])
            self.assertTrue(batch[1]["spawnReview"])
            self.assertEqual(batch[0]["team"], "A")
            self.assertEqual(batch[1]["team"], "B")
            self.assertEqual({k: v for k, v in batch[0].items() if k != "team"},
                             {k: v for k, v in batch[1].items() if k != "team"})
            self.assertEqual(batch[2:], specs[2:])

    def test_reserved_waiting_pairs_cover_every_map_and_side_even_with_all_self_play(self):
        league = rl.League({}, 1.)
        league.add("normal", {"kind": "scripted", "skill": "normal"})
        covered = []
        frostcourt = []
        edges = []
        for iteration in range(48):
            rng = random.Random(100 + iteration)
            specs = rl.match_specs(rng, league, 21, 90, smoke=1., spawn_review=.25)
            before = [dict(s) for s in specs]
            self.assertTrue(all(s["opponent"]["kind"] == "self" for s in specs))
            rl.practice_spawn_pair(specs, iteration, review_league=league, rng=rng)
            pair = [s for s in specs if s.get("spawnReview") and s.get("stationaryOpening")]
            self.assertEqual(len(pair), 2)
            self.assertEqual({s["team"] for s in pair}, {"A", "B"})
            self.assertEqual({s["layout"] for s in pair}, {"1v1"})
            self.assertEqual({s["opponent"]["kind"] for s in pair}, {"scripted"})
            self.assertEqual({s["opponentName"] for s in pair}, {"normal"})
            self.assertEqual({k: v for k, v in pair[0].items() if k != "team"},
                             {k: v for k, v in pair[1].items() if k != "team"})
            self.assertEqual(sum(bool(s.get("spawnReview")) for s in specs), 6)
            self.assertEqual(sum(s["encounter"] for s in specs), 15)
            self.assertEqual(sum(a != b for a, b in zip(before, specs)), 2)
            for old, new in zip(before, specs):
                if not old.get("spawnReview"):
                    self.assertEqual(new, old)
            covered.append(pair[0]["map"])
            if pair[0]["map"] == "frostcourt":
                frostcourt.append(iteration)
                if "sightlineEdge" in pair[0]:
                    edges.append((iteration, pair[0]["sightlineEdge"]))
        for start in range(len(covered) - 9):
            self.assertEqual(set(covered[start:start + 10]), set(rl.MAPS))
        self.assertEqual(frostcourt, list(range(2, 48, 6)))
        self.assertEqual(edges, [(14, "occluded"), (38, "visible")])

    def test_small_positive_review_share_still_reserves_a_pair_when_the_batch_has_room(self):
        league = rl.League({}, 1.)
        league.add("normal", {"kind": "scripted", "skill": "normal"})
        rng = random.Random(23)
        specs = rl.match_specs(rng, league, 2, 90, smoke=1., spawn_review=.01)
        rl.practice_spawn_pair(specs, 0, review_league=league, rng=rng)
        self.assertTrue(all(s.get("spawnReview") and s.get("stationaryOpening") for s in specs))
        self.assertEqual({s["team"] for s in specs}, {"A", "B"})

    def test_frozen_route_head_round_trip_and_contact_gating(self):
        shape = dict(features=120, context=2, width=8, heads=2, layers=1, ff=16)
        base = rl.Actor(**shape).eval()
        model = base.export(1, 6)
        # Use a real transformer output for the first residual row and independent direct inputs.
        weights = torch.zeros(3, 8)
        weights[0] = base.out.weight[7].detach()
        skip = torch.zeros(3, 120)
        skip[1, 7] = 2
        model["routeHead"] = {"out": {"weight": weights.tolist(), "bias": [1., -2., 4.]},
                              "skip": {"weight": skip.tolist()}}
        windows = torch.zeros(8, 2, 120)
        windows[:, -1, 7] = .5
        windows[:, -1, 52] = .5
        for row, cue in enumerate((0, 56, 57, 59, 62, 103), 1):
            windows[row, -1, cue] = .25
        windows[7, -1, 52] = .1
        expected = base(windows).detach()
        expected[0, 0] += expected[0, 7] - base.out.bias[7].detach() + 1.
        expected[0, 2] -= 1.
        expected[0, 3] += 4.
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "policy.json"
            path.write_text(json.dumps(model))
            actor, _ = rl.load_export(path)
            torch.testing.assert_close(actor(windows), expected)
            self.assertFalse(any(name.startswith("route_") for name, _ in actor.named_parameters()))
            self.assertEqual(actor.export(1, 6), model)
            path.write_text(json.dumps(actor.export(1, 6)))
            wider, _ = rl.load_export(path, features=128, head_scale=3.)
            widened = torch.cat((windows, torch.ones(8, 2, 8)), dim=-1)
            torch.testing.assert_close(wider(widened), expected)
            checkpoint = {"actor": actor.state_dict(), "critic": rl.Critic(120, 2).state_dict()}
            rl.widen_checkpoint(checkpoint, 128, 2)
            restored = rl.Actor(**{**shape, "features": 128})
            restored.load_state_dict(checkpoint["actor"])
            torch.testing.assert_close(restored(widened), expected)
            self.assertEqual(restored.export(1, 6)["routeHead"], wider.export(1, 6)["routeHead"])
            actor.load_state_dict(base.state_dict())
            self.assertNotIn("routeHead", actor.export(1, 6))
            torch.testing.assert_close(actor(windows), base(windows))

    def test_exported_weights_load_back_exactly(self):
        actor, model = rl.load_export(BUNDLED)
        again = actor.export(model["rulesVersion"], model["interval"], model.get("play"), digits=6,
                             release=model.get("release"), observe=model.get("observe"))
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
