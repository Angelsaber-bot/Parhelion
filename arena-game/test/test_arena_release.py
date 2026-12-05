import contextlib
import importlib.util
import io
import json
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace


spec = importlib.util.spec_from_file_location("arena_release", Path(__file__).resolve().parents[1] / "scripts/arena-rl/release.py")
release = importlib.util.module_from_spec(spec)
spec.loader.exec_module(release)


class SpawnSearchSummaryTest(unittest.TestCase):
    def test_failed_metrics_include_actual_boundaries_and_live(self):
        details = {"campaigns": [{"seed": 42, "spawnSummary": {"comparison": {"checks": {
            "forwardMetersPerSecond": {"candidate": 1.1, "incumbent": 2, "minimum": 1.8, "passed": False},
            "lowDisplacementFraction": {"candidate": .2, "incumbent": .1, "maximum": .15, "passed": False},
            "stationaryFound": {"candidate": 0, "incumbent": 1, "minimum": 0, "requiresPositiveRate": True, "passed": False},
            "reachMeters": {"candidate": 25, "incumbent": 20, "minimum": 18, "passed": True},
        }}}}]}
        line, = release.spawn_search_summary(details)
        self.assertIn("campaign 42", line)
        self.assertIn("forwardMetersPerSecond: candidate 1.1, required >= 1.8, live 2", line)
        self.assertIn("lowDisplacementFraction: candidate 0.2, required <= 0.15, live 0.1", line)
        self.assertIn("stationaryFound: candidate 0, required >= 0 and discovery rate > 0, live 1", line)
        self.assertNotIn("reachMeters", line)

    def test_invalid_coverage_is_described_without_formatting_null_as_number(self):
        details = {"campaigns": [{"seed": 17, "spawnSummary": {"comparison": {"checks": {
            "waitingTrials": {"candidate": 0, "incumbent": 90, "minimumExclusive": 0, "mustMatch": True, "passed": False},
            "lowDisplacementFraction": {"candidate": None, "incumbent": .1, "maximum": .15, "passed": False},
        }}}}]}
        line, = release.spawn_search_summary(details)
        self.assertIn("waitingTrials: candidate 0, required > 0 and equal to live, live 90", line)
        self.assertIn("candidate unavailable", line)

    def test_old_artifacts_and_missing_details_are_compatible(self):
        self.assertEqual(release.spawn_search_summary(None), [])
        self.assertEqual(release.spawn_search_summary({"campaigns": [{"seed": 1, "gates": {"spawnSearchProgress": False}}]}), [])

    def test_record_reads_each_campaign_and_keeps_original_promotion_outcome(self):
        with tempfile.TemporaryDirectory() as directory:
            state = Path(directory)
            (state / "out").mkdir()
            gate = {"failed": ["spawnSearchProgress"], "promote": False, "spawnContactReport": "gate.spawn-contact.json"}
            (state / "out/gate.json").write_text(json.dumps(gate))
            details = {"campaigns": [
                {"seed": 5, "spawnSummary": {"comparison": {"checks": {
                    "reachMeters": {"candidate": 8, "incumbent": 10, "minimum": 9, "passed": False},
                }}}},
                {"seed": 6, "spawnSummary": {"comparison": {"checks": {
                    "reachMeters": {"candidate": 10, "incumbent": 10, "minimum": 9, "passed": True},
                }}}},
            ]}
            (state / "out/gate.spawn-contact.json").write_text(json.dumps(details))
            output = io.StringIO()
            with contextlib.redirect_stdout(output):
                release.record(SimpleNamespace(state=directory, live="baseline"))
            self.assertIn("campaign 5: reachMeters: candidate 8, required >= 9, live 10", output.getvalue())
            self.assertIn("campaign 6: all checks passed", output.getvalue())
            self.assertIn("Kept the live release: spawnSearchProgress", output.getvalue())
            self.assertEqual(json.loads((state / "out/gate.json").read_text()), gate)
            self.assertFalse(json.loads((state / "run/gate-history.jsonl").read_text())["promote"])


if __name__ == "__main__":
    unittest.main()
