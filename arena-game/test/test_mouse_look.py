import importlib
import json
from pathlib import Path
import sys
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "tools"))
bc = importlib.import_module("train-arena-policy")
rl = importlib.import_module("train-self-play")


class MouseLookTest(unittest.TestCase):
    def test_deployed_actor_replay_selects_measured_mouse_without_relabeling_legacy_windows(self):
        captures = ["1" * 32, "2" * 32]
        base = dict(version=1, rulesVersion=42, sequence=0, start=0, map="aster", views=[],
                    rows=[[1, *([0] * 18), .01, .02, 0, 0, 1, 0] for _ in range(36)],
                    exploration=[[i, *([0] * 12)] for i in (0, 12, 24)])
        measured = dict(base, capture=captures[0], mouseLookV1=[None] + [[0, 0]] * 23 + [[-.01, .01]] * 12)
        legacy = dict(base, capture=captures[1])
        with TemporaryDirectory() as temp, patch.object(bc, "player_scope", return_value=None):
            root = Path(temp)
            for batch in (measured, legacy):
                (root / (batch["capture"] + ".json")).write_text(json.dumps(batch))
            sources = {}
            train, holdout, *_ = rl.human_data(root, dict(zip(captures, ("train", "holdout"))),
                                                42, 2, True, mouse_targets=True, camera_sources=sources)
            self.assertEqual(sources, {"incompleteMouseSkipped": 1, "measuredMouse": 2, "executedView": 3})
            self.assertEqual(train.targets[0, :2].tolist(), [0., 0.])
            self.assertAlmostEqual(train.targets[1, 0].item(), -.12 / bc.YAW_SCALE)
            self.assertAlmostEqual(train.targets[1, 1].item(), .12 / bc.PITCH_SCALE)
            self.assertAlmostEqual(holdout.targets[0, 0].item(), .12 / bc.YAW_SCALE)
            self.assertAlmostEqual(holdout.targets[0, 1].item(), .24 / bc.PITCH_SCALE)
            old_actor, *_ = rl.human_data(root, {captures[0]: "train"}, 42, 2, False)
            self.assertEqual(len(old_actor), 3)
            self.assertAlmostEqual(old_actor.targets[0, 1].item(), .24 / bc.PITCH_SCALE)

    def test_missing_sensor_rows_cannot_masquerade_as_stationary_mouse(self):
        batch = dict(start=0, map="aster", rows=[[1, *([0] * 24)] for _ in range(12)],
                     exploration=[[0, *([0] * 12)]], mouseLookV1=[])
        with self.assertRaisesRegex(ValueError, "mouse look"):
            list(bc.capture_windows([batch], mouse_targets=True))
