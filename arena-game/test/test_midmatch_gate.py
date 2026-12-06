"""Matched mid-match qualification rejects absent or mismatched physical evidence."""
import copy
from pathlib import Path
import sys
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "tools"))
from midmatch_gate import compare_midmatch


class MidmatchGateTest(unittest.TestCase):
    def setUp(self):
        self.maps = ["one", "two", "three"]
        self.seeds = [17, 109]
        self.digests = ["a" * 64, "b" * 64]
        self.campaigns = []
        for seed in self.seeds:
            policies = []
            for i, digest in enumerate(self.digests):
                cases = []
                for map_id in self.maps:
                    for side in ("A", "B"):
                        for k in range(2):
                            hit = 6 if i == 0 else None
                            cases.append({"map": map_id, "team": side, "seed": seed + k * 7919,
                                          "fixture": {"tick": 300, "approachMetres": 10, "left": [-5, 0], "right": [5, 0]}, "beforeCue": "f" * 64, "commonState": "c" * 64,
                                          "geometry": {}, "controlVerified": True,
                                          "control": {"directedMetres": None, "forkMetres": None, "advantageAtSixMetres": 0},
                                          "response": {"matchedMetres": 8, "directedMetres": hit, "forkMetres": hit}})
                policies.append({"seed": seed, "runs": 2, "digest": digest, "referenceDigest": self.digests[1], "cases": cases})
            self.campaigns.append(policies)

    def compare(self):
        return compare_midmatch(self.campaigns, self.seeds, self.digests, self.maps)

    def test_matched_confirmations_and_coverage(self):
        self.assertTrue(self.compare()["passed"])
        for policies in self.campaigns:
            for policy in policies:
                for case in policy["cases"]:
                    if case["map"] == "three":
                        case["reason"] = "noVisibleCluesAndCover"
                        del case["response"]
        self.assertFalse(self.compare()["coverage"]["allMapsMeasured"])
        self.assertFalse(self.compare()["passed"])

    def test_only_overlapping_distance_can_count_and_no_stalling_to_improve_rates(self):
        for case in self.campaigns[0][0]["cases"]:
            case["response"] = {"matchedMetres": 9, "directedMetres": 9, "forkMetres": 9}
        self.assertFalse(self.compare()["passed"])
        self.assertEqual(self.compare()["campaigns"][0]["coverForks"], [0, 0])
        for case in self.campaigns[0][0]["cases"]:
            case["response"] = {"matchedMetres": 5, "directedMetres": None, "forkMetres": None}
        self.assertFalse(self.compare()["campaigns"][0]["checks"]["blindMovement"])

    def test_empty_stale_unpaired_or_nonidentical_controls_are_rejected(self):
        for key, bad in [("digest", "wrong-model"), ("referenceDigest", "wrong-approach"), ("cases", []), ("seed", 110)]:
            invalid = copy.deepcopy(self.campaigns)
            invalid[0][0][key] = bad
            with self.assertRaises(ValueError):
                compare_midmatch(invalid, self.seeds, self.digests, self.maps)
        for key, value in [("commonState", "d" * 64), ("controlVerified", False), ("geometry", {"wrong": 1})]:
            invalid = copy.deepcopy(self.campaigns)
            invalid[0][0]["cases"][0][key] = value
            with self.assertRaises(ValueError):
                compare_midmatch(invalid, self.seeds, self.digests, self.maps)
