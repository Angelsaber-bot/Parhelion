"""Update Arena's game-compatible transformer with on-policy self-play trajectories."""

import argparse
import hashlib
from importlib import import_module
import itertools
import json
import math
from pathlib import Path
import sys

import torch
from torch import nn
from torch.distributions import Bernoulli, Categorical, Normal, kl_divergence
from torch.nn import functional as F
from torch.utils.data import DataLoader
from arena_camera_intent import calibrate_yaw
from arena_recent_replay import RecentReplay

bc = import_module("train-arena-policy")
AXIS_STD = 0.35
CHECKPOINT_KIND = "arena-self-play-v1"
PREDICTION_HORIZON = 3
CONTROLLER = "learned-input-v1"
CONTROLLER_VERSIONS = {"perceptual-options-v1": 2, "perceptual-options-v2": 3, CONTROLLER: 4}
UNLABELED = 2.0
SEARCH_AXES = (0, 2, 3)


@torch.no_grad()
def search_demonstrations(states, rules):
    """Query the learned exploration teacher on this rollout's own empty views."""
    root = Path(__file__).resolve().parent
    base_path = root.parent / "shared/directPolicy.json"
    readout = json.loads((root / "challengers/spawn-search-head.json").read_bytes())
    base_bytes = base_path.read_bytes()
    base = json.loads(base_bytes)
    if (hashlib.sha256(base_bytes).hexdigest() != readout["baseSha256"] or
            base["context"] != states.shape[1] or base["rulesVersion"] != rules):
        return None
    teacher = import_module("fit-match-movement").actor_from_json(base)

    def head(source):
        return states.new_tensor(source["weight"]), states.new_tensor(source["bias"])

    ordinary = head(readout)
    escape = head(readout["stalled"])
    # The last three scene features are the recency and bearing of an actual
    # sighting. Preserve the human imitation objective throughout contact loss.
    # This search specialist was fitted on clear approaches. Smoke at the rim
    # has its own training exercise and can appear without a current contact.
    camera_depths = states[:, :, bc.OBSERVATIONS + 6:bc.OBSERVATIONS + 9]
    eligible = ((states[:, :, 0] == 0).all(dim=1) & (states[:, -1, -3] == 0)
                & (camera_depths >= 0).all(dim=(1, 2)))
    labels = states.new_zeros(len(states), len(SEARCH_AXES))
    for indices in eligible.nonzero().flatten().split(256):
        if len(indices):
            history = states[indices]
            encoded = teacher.encode(history)
            # Wait for a full stalled context before switching movement and yaw labels.
            labels[indices] = torch.where(stalled_search(history)[:, None],
                                          F.linear(encoded, *escape), F.linear(encoded, *ordinary))
    return eligible, labels


@torch.no_grad()
def anchor_rollout_controls(prior_logits, states, search_examples, incumbent):
    # Anchor in raw policy space, before tanh. Otherwise the prior KL pulls the
    # movement rows back toward the imitation reference on the very same views.
    if search_examples is not None:
        empty, teacher = search_examples
        prior_logits[empty, 2:4] = teacher[empty, 1:3]
    if incumbent is None:
        return 0
    model = json.loads(incumbent.read_bytes())
    if (model.get("version") != 4 or model.get("synthetic") or
            model["context"] != states.shape[1]):
        return 0
    close = (states[:, -1, 0] == 1) & (states[:, -1, 3] <= 12 / 45)
    actor = import_module("fit-match-movement").actor_from_json(model)
    for indices in close.nonzero().flatten().split(256):
        if len(indices):
            prior_logits[indices] = actor(states[indices])
    return int(close.sum())


def stalled_search(history):
    positions = history[:, :, [bc.OBSERVATIONS, bc.OBSERVATIONS + 2]]
    excursion = (positions - positions[:, :1]).norm(dim=-1).amax(dim=1)
    return (history[:, :, 5] > 0).all(dim=1) & (excursion < .01)


def search_imitation_loss(logits, controls, states):
    # The caller supplies only empty views with expired contact memory. Give
    # extra weight to the movement teacher when recent positions barely changed.
    errors = F.smooth_l1_loss(logits[:, SEARCH_AXES].tanh(), controls, beta=.2, reduction="none").mean(dim=1)
    history = states[:, -4:]
    stalled = stalled_search(history)
    # On a clear approach, correct weak forward input up to the demonstrated
    # action. A teacher that slows down must still be able to set the pace.
    center_depth = history[:, -2:, bc.OBSERVATIONS + 7]
    clear = (center_depth >= .25).all(dim=1) & (history[:, -2:, 5] > 0).all(dim=1)
    teacher_advances = controls[:, 2] > .3
    shortfall = (controls[:, 2] - logits[:, 3].tanh()).clamp_min(0)
    forward_loss = F.smooth_l1_loss(shortfall, torch.zeros_like(shortfall), beta=.2, reduction="none")
    return (errors * (1 + stalled.float()) + forward_loss * clear * teacher_advances).mean()


def load_practice(path):
    rows = torch.tensor(json.loads(path.read_bytes()), dtype=torch.float32)
    if rows.ndim != 2 or rows.shape[1] not in (bc.FEATURES + 3, 2 * bc.FEATURES + 3) or not torch.isfinite(rows).all():
        raise ValueError("Invalid Arena practice observations")
    if len(rows) == 0 or not torch.isin(rows[:, 0], torch.tensor([0., 1., 2.])).all():
        raise ValueError("Empty or unrecognized Arena practice trials")
    return [rows[rows[:, 0] == kind] for kind in (0, 1, 2)]


def search_outcome_loss(axes, successes, bandwidth):
    # Several different turns can reveal the same unseen target. Favor a
    # neighborhood of successful sampled actions, including when their mean fails.
    error = (axes - successes).square().sum(dim=1)
    return -torch.exp(-.5 * error / bandwidth**2).mean()


def practice_loss(actor, batch_size, context, groups):
    # Uniform camera probes are retained for actual hits or reacquisitions.
    # Probe shots include both misses and hits; triggers learn their outcomes.
    losses = []
    for kind, group in enumerate(groups):
        if not len(group):
            continue
        sample = group[torch.randint(len(group), (min(32, batch_size),))]
        # These observations belong to one probe, in time order. Older samples
        # contain one frame. Match the policy's zero padding at the start of a life.
        frames = sample[:, 1:-2].reshape(len(sample), -1, bc.FEATURES)[:, -context:]
        windows = F.pad(frames, (0, 0, context - frames.shape[1], 0))
        output = actor(windows)
        if kind == 0:
            losses.append(F.binary_cross_entropy_with_logits(output[:, 4], sample[:, -2]))
        elif kind == 2:
            losses.append(search_outcome_loss(output[:, :2].tanh(), sample[:, -2:], bandwidth=.32))
        else:
            losses.append(F.smooth_l1_loss(output[:, :2].tanh(), sample[:, -2:], beta=.12))
    return torch.stack(losses).mean()


def checked_vector(row, key, length, limit):
    values = row[key]
    if not isinstance(values, list) or len(values) != length or any(not bc.bounded(v, limit) for v in values):
        raise ValueError(f"Invalid rollout {key}")
    return values


def read_trajectories(path, parent_hash, rules, context):
    doc = json.loads(path.read_bytes())
    if (doc["version"] not in (1, 2) or doc["actorHash"] != parent_hash or doc["rulesVersion"] != rules
            or doc["axisStd"] != AXIS_STD or not doc["episodes"]):
        raise ValueError("Rollout does not match the frozen behavior policy, rules, or sampling distribution")
    observations, actions, logp, rewards, ends, resets = [], [], [], [], [], []
    streams, coaching = [], []
    counts = {"games": len(doc["episodes"]), "environmentSteps": 0, "policyTrajectories": 0, "partnerDecisions": 0}
    for episode in doc["episodes"]:
        if not bc.integer(episode["ticks"], 1, 10**8):
            raise ValueError("Invalid number of simulated game ticks")
        counts["environmentSteps"] += episode["ticks"]
        if doc["version"] == 1:
            streams.append(episode["steps"])
            continue
        seats = ("pilot", "partner") if episode["layout"] == "2v2" else ("pilot",)
        trajectories = episode["trajectories"]
        if (episode["layout"] not in ("1v1", "2v2") or not isinstance(trajectories, dict)
                or set(trajectories) != set(seats) or any(not isinstance(trajectories[s], list) for s in seats)):
            raise ValueError("Rollout trajectories must cover each friendly seat in this match")
        streams.extend(trajectories[seat] for seat in seats)
        counts["partnerDecisions"] += len(trajectories.get("partner", []))
    counts["policyTrajectories"] = len(streams)
    for steps in streams:
        if not steps or steps[0]["reset"] is not True:
            raise ValueError("Each actor trajectory must begin at a fresh policy context")
        history = []
        for step in steps:
            if type(step["reset"]) is not bool:
                raise ValueError("Invalid policy reset marker")
            resets.append(step["reset"])
            if step["reset"]:
                history = []
            history = (history + [checked_vector(step, "obs", bc.FEATURES, 64)])[-context:]
            observations.append([[0.0] * bc.FEATURES] * (context - len(history)) + history)
            axes = checked_vector(step, "axes", 4, 512)
            buttons = checked_vector(step, "buttons", bc.BUTTONS, 1)
            if not all(b in (0, 1) for b in buttons) or not bc.integer(step["weapon"], 0, 2):
                raise ValueError("Invalid rollout button or weapon")
            if not bc.bounded(step["logp"], 1e6) or not bc.bounded(step["reward"], 1e4):
                raise ValueError("Invalid rollout log probability or reward")
            actions.append([*axes, *buttons, step["weapon"]])
            logp.append(step["logp"])
            rewards.append(step["reward"])
            labels = step.get("coach", [None] * 5)
            if (not isinstance(labels, list) or len(labels) != 5
                    or any(value is not None and not bc.bounded(value, 1) for value in labels)
                    or labels[4] not in (None, 0, 1)):
                raise ValueError("Invalid corrective action labels")
            coaching.append([UNLABELED if value is None else value for value in labels])
        ends.append(len(actions))
    tensors = [torch.tensor(rows, dtype=torch.float32) for rows in (observations, actions, logp, rewards)]
    # Each actor trajectory begins with a reset. A successor belongs to the same life only
    # if it exists and the actor did not clear its memory at that decision.
    successors = ~torch.tensor(resets[1:] + [True], dtype=torch.bool)
    return (*tensors, ends, counts, successors, torch.tensor(coaching, dtype=torch.float32))


def correction_loss(logits, labels):
    # Only supervised axes contribute. Compute a per-axis mean so rare escapes are not diluted
    # by thousands of ordinary no-contact decisions. Positive and negative triggers count equally.
    axes = labels[:, :4]
    known = axes != UNLABELED
    count = known.sum(dim=0)
    error = F.smooth_l1_loss(logits[:, :4].tanh(), axes, beta=.2, reduction="none")
    axes_loss = ((error * known).sum(dim=0) / count.clamp_min(1)).sum() / (count > 0).sum().clamp_min(1)
    fire = labels[:, 4]
    classes = torch.stack((fire == 0, fire == 1))
    count = classes.sum(dim=1)
    # A well separated trigger needs no further push toward saturation.
    margin = torch.stack((-logits[:, 4], logits[:, 4]))
    fire_loss = ((F.relu(.75 - margin) * classes).sum(dim=1) / count.clamp_min(1)).sum() / (count > 0).sum().clamp_min(1)
    return axes_loss + .5 * fire_loss


def aggregate_corrections(previous, states, labels, random):
    # Uniform priority reservoirs within behavior groups. Keep rare firing opportunities and
    # escapes across generations without storing trajectories or any human demonstration.
    keep = (labels != UNLABELED).any(dim=1)
    states, labels = states[keep].half(), labels[keep]
    keys = torch.rand(len(labels), generator=random)
    if previous:
        states = torch.cat((previous["states"], states))
        labels = torch.cat((previous["labels"], labels))
        keys = torch.cat((previous["keys"], keys))
    group = torch.zeros(len(labels), dtype=torch.long)
    group[labels[:, 0] != UNLABELED] = 1  # search turn
    group[states[:, -1, 0] > 0] = 2     # observed contact
    group[labels[:, 2] != UNLABELED] = 3  # blocked movement
    group[labels[:, 4] == 1] = 4          # actionable trigger
    picks = []
    for kind in range(5):
        indices = torch.where(group == kind)[0]
        picks.append(indices[keys[indices].argsort(descending=True)[:40]])
    selected = torch.cat(picks)
    return {"states": states[selected], "labels": labels[selected], "keys": keys[selected]}


def distributions(logits):
    return Normal(logits[:, :4], AXIS_STD), Bernoulli(logits=logits[:, 4:11]), Categorical(logits=logits[:, 11:])


def joint_log_probability(parts, actions):
    axes, buttons, weapon = parts
    return (axes.log_prob(actions[:, :4]).sum(-1) + buttons.log_prob(actions[:, 4:11]).sum(-1)
            + weapon.log_prob(actions[:, 11].long()))


def divergence(new, old):
    return (kl_divergence(new[0], old[0]).sum(-1) + kl_divergence(new[1], old[1]).sum(-1)
            + kl_divergence(new[2], old[2]))


def generalized_advantages(rewards, values, ends):
    # Death resets the actor's memory. Rewards continue through a respawn within the same game.
    advantages = torch.empty_like(values)
    start = 0
    for end in ends:
        tail = next_value = 0.0
        for step in range(end - 1, start - 1, -1):
            delta = rewards[step] + .99 * next_value - values[step]
            tail = delta + .99 * .95 * tail
            advantages[step], next_value = tail, values[step]
        start = end
    returns = advantages + values
    return (advantages - advantages.mean()) / advantages.std(unbiased=False).clamp_min(1e-6), returns


def human_data(path, split, rules, context, include_holdout, train_ranges=None, mouse_targets=False, camera_sources=None):
    _, batches = bc.load_captures(path, rules, allow_empty=True)
    eligible = {"train", "holdout"} if include_holdout else {"train"}
    captures = bc.usable_captures({key: rows for key, rows in batches.items() if split.get(key) in eligible},
                                 include_smoke=True, mouse_targets=mouse_targets, camera_sources=camera_sources)
    groups = [[rows for capture, rows in captures.items() if split.get(capture) == name]
              for name in ("train", "holdout")]
    if not groups[0]:
        return None
    train = bc.ArenaDataset(groups[0], context)
    holdout = bc.ArenaDataset(groups[1], context) if include_holdout and groups[1] else None
    positive = train.targets[:, 4:11].sum(dim=0)
    weights = ((len(train) - positive) / positive.clamp_min(1)).sqrt().clamp(1, 12)
    capture_ends = list(itertools.accumulate(map(len, groups[0])))
    if train_ranges is not None:
        keys = (capture for capture in captures if split.get(capture) == "train")
        train_ranges.update(zip(keys, zip([0] + capture_ends[:-1], capture_ends)))
    return train, holdout, weights, len(groups[1]), capture_ends


def replay_route_loss(actor, dataset, ends):
    from arena_route_learning import route_indices, route_loss
    routes = route_indices(dataset.starts, ends)
    if not len(routes):
        return dataset.targets.new_zeros(())
    indices, inverse = routes.flatten().unique(return_inverse=True)
    contexts = torch.stack([dataset[i][0] for i in indices.tolist()])
    controls = actor(contexts)[:, 2:4].tanh()[inverse].reshape(len(routes), -1, 2)
    return route_loss(controls, dataset.targets[routes, 2:4], dataset.features[routes, 21:23])


def movement_transition_loss(actor, dataset, indices, predicted, targets):
    """Imitate the demonstrated change of input across two adjacent decisions in one life."""
    pairs = [(row, i - 1) for row, i in enumerate(indices) if i > dataset.starts[i]]
    if not pairs:
        return predicted.sum() * 0
    rows, previous = zip(*pairs)
    before = torch.stack([dataset[i][0] for i in previous])
    target_change = targets[list(rows), 2:4] - dataset.targets[list(previous), 2:4]
    predicted_change = predicted[list(rows), 2:4].tanh() - actor(before)[:, 2:4].tanh()
    return F.smooth_l1_loss(predicted_change, target_change, beta=.2)


def replay_weights(dataset):
    # Only sightings in this decision's causal context count, including after gaps or respawns.
    turning = dataset.targets[:, 0].abs() * bc.YAW_SCALE >= bc.SEARCH_TURN_RADIANS
    contact = dataset.features[:, 0] > 0
    index = torch.arange(len(dataset))
    last_seen = torch.where(contact, index, -1).cummax(dim=0).values
    first = torch.maximum(torch.tensor(dataset.starts), index - dataset.context + 1)
    lost = ~contact & (last_seen >= first)
    # Retain quiet responses as well as turns after losing sight. The labels always
    # come from the player. Keep the original natural-frequency mix and exposure cap.
    group = torch.where(contact, 4, turning.long() + 2 * lost.long())
    # Rebalance clear close contacts so their demonstrated strafe, yaw and weapon
    # choices have coverage without sampling held-out players or adding labels.
    near = (dataset.features[:, 0] == 1) & (dataset.features[:, 3] <= 12 / 45)
    group = torch.where(near, 5, group)
    counts = torch.bincount(group, minlength=6)
    balanced = len(dataset) / (counts[group] * counts.count_nonzero())
    return .5 + .5 * balanced.clamp_max(7)


def replay_comparison(challenger, incumbent, loader, weights, signature, context):
    """Score both frozen policies against the same reserved human input windows."""
    result = {}
    for label, contents in (("incumbent", incumbent.read_bytes()),
                            ("challenger", challenger.read_bytes())):
        model = json.loads(contents)
        if (model.get("controller") != "learned-input-v1" or model.get("synthetic")
                or model["rulesVersion"] != signature["rulesVersion"] or model["context"] != context):
            raise ValueError("Incompatible replay comparison policy")
        actor = import_module("fit-match-movement").actor_from_json(model)
        result[label] = {"digest": hashlib.sha256(contents).hexdigest(),
                         "holdout": bc.evaluate(actor, loader, "cpu", weights)}
    return result


def load_saved(path):
    saved = torch.load(path, map_location="cpu", weights_only=True)
    if saved.get("kind") not in (None, CHECKPOINT_KIND) or "signature" not in saved or "model" not in saved:
        raise ValueError("Expected an Arena imitation or self-play checkpoint")
    return saved


def warm_start_controls(previous, reference):
    """Carry the run lineage forward while starting the new action space from human demonstrations."""
    if reference.get("kind") is not None or reference["signature"] != previous["signature"]:
        raise ValueError("Direct controls require a compatible imitation checkpoint")
    if any(group != previous["split"].get(capture, group) for capture, group in reference["split"].items()):
        raise ValueError("Human reference reassigns a previously seen capture")
    counters = {key: previous.get(key, 0) for key in
                ("generation", "optimizerSteps", "totalSteps", "totalGames", "totalEnvironmentSteps")}
    return {**counters, "signature": reference["signature"], "model": reference["model"],
            "split": {**previous["split"], **reference["split"]}, "controller": CONTROLLER, "practiceSchema": 2}


def file_hash(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def actor_json(actor, signature, controller=None):
    model = bc.wire_model(actor, signature["rulesVersion"], signature["synthetic"])
    if controller is not None:
        if controller not in CONTROLLER_VERSIONS:
            raise ValueError("Unsupported Arena motor controller")
        model["version"] = CONTROLLER_VERSIONS[controller]
        model["controller"] = controller
    return model


@torch.no_grad()
def behavior(actor, critic, reference, states, actions, logged):
    latents, old_logits, reference_logits, parity_errors = [], [], [], []
    for x, a, p in zip(states.split(256), actions.split(256), logged.split(256)):
        encoded = actor.encode(x)
        latents.append(encoded)
        logits = actor.out(encoded)
        old_logits.append(logits)
        replayed = joint_log_probability(distributions(logits), a)
        parity_errors.append((replayed - p).abs().max())
        reference_logits.append(reference(x))
    error = torch.stack(parity_errors).max().item()
    if not math.isfinite(error) or error > .003:
        raise ValueError(f"PyTorch and game sampling log probabilities disagree (max error {error})")
    targets = torch.cat(latents)
    return critic(targets).squeeze(-1), targets, torch.cat(old_logits), torch.cat(reference_logits), error


class LatentDynamics(nn.Module):
    """Training-only recurrent transition from a decision embedding and the sampled control proposal."""

    def __init__(self, width):
        super().__init__()
        self.next_state = nn.GRUCell(4 + bc.BUTTONS + 3, width)

    def forward(self, state, actions):
        weapon = F.one_hot(actions[:, 11].long(), num_classes=3).to(state.dtype)
        controls = torch.cat([actions[:, :4].tanh(), actions[:, 4:11], weapon], dim=1)
        return self.next_state(controls, state)


def prediction_loss(dynamics, encoded, indices, actions, targets, successors):
    # The targets come from the frozen pre-update encoder. Roll forward with actual
    # sampled actions and discard the remainder of a sequence at death or game end.
    total, pairs = encoded.new_zeros(()), 0
    for _ in range(PREDICTION_HORIZON):
        valid = successors[indices]
        indices = indices[valid]
        if not len(indices):
            break
        encoded = dynamics(encoded[valid], actions[indices])
        indices = indices + 1
        total = total + (1 - F.cosine_similarity(encoded, targets[indices])).sum()
        pairs += len(indices)
    return total / max(1, pairs), pairs


@torch.no_grad()
def rollout_kl(actor, states, old_logits):
    total = 0.
    for x, old in zip(states.split(256), old_logits.split(256)):
        total += divergence(distributions(old), distributions(actor(x))).sum().item()
    return max(0., total / len(states))


def run(args):
    saved = load_saved(args.resume)
    if args.command == "warm-start":
        reference = load_saved(args.prior)
        if args.player_actor:
            base = json.loads(args.player_actor.read_bytes())
            if base.get("version") != 4 or base.get("synthetic") or base["rulesVersion"] != reference["signature"]["rulesVersion"]:
                raise ValueError("Expected compatible player controls")
            state = import_module("fit-match-movement").actor_from_json(base).state_dict()
            initial = {k: saved.get(k, 0) for k in ("generation", "optimizerSteps", "totalSteps", "totalGames", "totalEnvironmentSteps")}
            initial.update(signature=reference["signature"], model=state, split=reference["split"],
                           controller=CONTROLLER, practiceSchema=2, playerBase=file_hash(args.player_actor))
        else:
            initial = warm_start_controls(saved, reference)
        bc.atomic_write(args.output, lambda path: torch.save(initial, path))
        return
    signature = saved["signature"]
    config = bc.Config(**signature["config"])
    generation = saved.get("generation", 0)
    seed = getattr(args, "seed", 0) + generation
    torch.manual_seed(seed)
    torch.set_num_threads(min(4, torch.get_num_threads()))
    actor = bc.ArenaPolicy(config).eval()
    actor.load_state_dict(saved["model"])
    if args.command == "export":
        bc.write_json(args.output, actor_json(actor, signature, saved.get("controller")))
        if args.report_practice:
            print(json.dumps({"practiceSchema": saved.get("practiceSchema", 0), "playerBase": saved.get("playerBase")}))
        return

    direct_controls = saved.get("controller") == CONTROLLER
    output_controller = CONTROLLER if direct_controls else "perceptual-options-v2"
    parent_hash = file_hash(args.actor)
    if json.loads(args.actor.read_bytes()) != actor_json(actor, signature, saved.get("controller")):
        raise ValueError("Rollout actor and source checkpoint weights differ")
    states, actions, logged, rewards, ends, counts, successors, coaching = read_trajectories(
        args.rollout, parent_hash, signature["rulesVersion"], config.context)
    if direct_controls and (coaching != UNLABELED).any():
        raise ValueError("Direct controls train on human actions and match rewards; rollout contains scripted action labels")
    practice = load_practice(args.practice) if direct_controls and args.practice else None
    prior = load_saved(args.prior) if args.prior else saved
    if (args.prior and prior.get("kind") is not None) or prior["signature"] != signature:
        raise ValueError("Frozen reference must match the actor's model, rules, and human data split configuration")
    if any(saved["split"][capture] != group for capture, group in prior["split"].items() if capture in saved["split"]):
        raise ValueError("The new human reference reassigns a previously seen capture across train and holdout")
    reference = bc.ArenaPolicy(config).eval().requires_grad_(False)
    reference.load_state_dict(prior.get("reference", prior["model"]))
    human_split = {**saved["split"], **prior["split"]}
    train_ranges = {}
    camera_sources = {}
    human = human_data(args.dataset, human_split, signature["rulesVersion"], config.context,
                       not args.skip_holdout, train_ranges, mouse_targets=direct_controls, camera_sources=camera_sources) if args.dataset else None
    recent = RecentReplay(args.dataset, human_split, train_ranges)
    if args.dataset and not human:
        print("The retained corpus has no assigned human training captures. Continuing with the frozen reference.",
              file=sys.stderr)
    critic = nn.Linear(config.width, 1)
    if saved.get("kind") == CHECKPOINT_KIND:
        critic.load_state_dict(saved["critic"])
    else:
        nn.init.zeros_(critic.weight)
        nn.init.zeros_(critic.bias)
    params = list(itertools.chain(actor.parameters(), critic.parameters()))
    optimizer = torch.optim.Adam(params, lr=args.learning_rate)
    if saved.get("kind") == CHECKPOINT_KIND:
        optimizer.load_state_dict(saved["optimizer"])
        for group in optimizer.param_groups:
            group["lr"] = args.learning_rate
    # A separate optimizer lets pre-SPR self-play checkpoints keep their actor and critic momentum.
    dynamics = LatentDynamics(config.width)
    dynamics_optimizer = torch.optim.Adam(dynamics.parameters(), lr=1e-3)
    if "dynamics" in saved:
        dynamics.load_state_dict(saved["dynamics"])
        dynamics_optimizer.load_state_dict(saved["dynamicsOptimizer"])
    values, targets, old_logits, prior_logits, parity_error = behavior(actor, critic, reference, states, actions, logged)
    demo_weights = replay_weights(human[0]) if human else None
    search_examples = search_demonstrations(states, signature["rulesVersion"]) if direct_controls and not signature.get("synthetic") else None
    close_anchors = anchor_rollout_controls(prior_logits, states, search_examples,
                                           args.incumbent if direct_controls else None)
    advantage, returns = generalized_advantages(rewards, values, ends)
    previous_updates = saved.get("optimizerSteps", 0)
    updates, objectives, prediction_sum, prediction_pairs = 0, [], 0., 0
    replayed_windows = 0
    coached_generations = saved.get("coachedGenerations", 0)
    coached_decisions = int((coaching != UNLABELED).any(dim=1).sum())
    coach_weight = args.coach_weight / math.sqrt(1 + coached_generations / 24) if coached_decisions else 0.
    previous_coaching = None if direct_controls else saved.get("coachArchive")
    coach_random = torch.Generator().manual_seed(seed + 9815)
    coach_replays = 0
    stopped = False
    # Observe a fixed, seeded sample after each optimizer step. Rollout-wide KL is
    # reported separately; the normal, Bernoulli and categorical KLs are all analytic.
    audit = torch.randperm(len(actions))[:256]
    audit_states, audit_logits = states[audit], old_logits[audit]
    for _ in range(args.epochs):
        for ix in torch.randperm(len(actions)).split(args.batch_size):
            encoded = actor.encode(states[ix])
            logits = actor.out(encoded)
            pred = critic(encoded).squeeze(-1)
            parts = distributions(logits)
            logp = joint_log_probability(parts, actions[ix])
            ratio = (logp - logged[ix]).clamp(-20, 20).exp()
            surrogate = torch.minimum(ratio * advantage[ix], ratio.clamp(.8, 1.2) * advantage[ix]).mean()
            value_loss = F.smooth_l1_loss(pred, returns[ix])
            prior_kl = divergence(parts, distributions(prior_logits[ix])).mean()
            entropy = parts[1].entropy().sum(-1).mean() + parts[2].entropy().mean()
            auxiliary, pairs = prediction_loss(dynamics, encoded, ix, actions, targets, successors)
            loss = -surrogate + .5 * value_loss + .08 * prior_kl - .001 * entropy + .1 * auxiliary
            if search_examples is not None:
                eligible, controls = search_examples
                mask = eligible[ix]
                if mask.any():
                    loss += .18 * search_imitation_loss(logits[mask], controls[ix[mask]].tanh(), states[ix[mask]])
            if practice:
                loss = loss + .12 * practice_loss(actor, len(ix), config.context, practice)
            if coach_weight:
                correction = correction_loss(logits, coaching[ix])
                if previous_coaching and len(previous_coaching["labels"]):
                    rows = torch.randint(len(previous_coaching["labels"]), (min(32, len(ix)),), generator=coach_random)
                    remembered = actor(previous_coaching["states"][rows].float())
                    correction = .75 * correction + .25 * correction_loss(remembered, previous_coaching["labels"][rows])
                    coach_replays += len(rows)
                loss = loss + coach_weight * correction
            if human:
                human_train, _, weights, _, _ = human
                selection = recent.draw(demo_weights, min(len(ix), 64))
                replayed_windows += len(selection)
                demo_x, demo_y = zip(*(human_train[i] for i in selection.tolist()))
                demonstrated = torch.stack(demo_y)
                predicted = actor(torch.stack(demo_x))
                loss = loss + .15 * bc.losses(predicted, demonstrated, weights).mean()
                if direct_controls:
                    loss = loss + .12 * movement_transition_loss(
                        actor, human_train, selection.tolist(), predicted, demonstrated)
                    loss = loss + .12 * replay_route_loss(actor, human_train, selection[:12].tolist())
            optimizer.zero_grad(set_to_none=True)
            dynamics_optimizer.zero_grad(set_to_none=True)
            loss.backward()
            nn.utils.clip_grad_norm_(params, .5, error_if_nonfinite=True)
            nn.utils.clip_grad_norm_(dynamics.parameters(), .5, error_if_nonfinite=True)
            optimizer.step()
            dynamics_optimizer.step()
            updates += 1
            objectives.append(loss.item())
            prediction_sum += auxiliary.item() * pairs
            prediction_pairs += pairs
            if rollout_kl(actor, audit_states, audit_logits) >= args.target_kl:
                stopped = True
                break
        if stopped:
            break

    behavior_kl = rollout_kl(actor, states, old_logits)
    camera_fit = {"status": "no_training_captures" if not human else "disabled"}
    if human and not args.skip_camera_calibration:
        camera_fit = calibrate_yaw(actor, reference, human[0], human[4], states, old_logits, behavior_kl, args.target_kl,
                                   AXIS_STD, bc.YAW_SCALE, bc.SEARCH_TURN_RADIANS)
        if camera_fit["status"] == "applied":
            behavior_kl = rollout_kl(actor, states, old_logits)
            for parameter in (actor.out.weight, actor.out.bias):
                optimizer.state[parameter]["exp_avg"][0].zero_()
    bc.write_json(args.output, actor_json(actor, signature, output_controller))
    actor_hash = file_hash(args.output)
    if actor_hash == parent_hash:
        raise ValueError("Self-play update produced unchanged policy weights")
    archive = aggregate_corrections(previous_coaching, states, coaching, coach_random)
    metrics = {
        "controller": output_controller, "generation": generation + 1, "optimizerSteps": previous_updates + updates, "updates": updates,
        "cameraLabelWindows": camera_sources,
        **counts, "steps": len(rewards), "parentHash": parent_hash, "actorHash": actor_hash,
        "totalSteps": saved.get("totalSteps", 0) + len(rewards), "totalGames": saved.get("totalGames", 0) + counts["games"],
        "totalEnvironmentSteps": saved.get("totalEnvironmentSteps", 0) + counts["environmentSteps"],
        "samplingParityMaxError": parity_error, "objective": sum(objectives) / len(objectives),
        "behaviorKL": behavior_kl, "targetKL": args.target_kl, "klStopped": stopped, "cameraIntent": camera_fit,
        "predictionHorizon": PREDICTION_HORIZON, "predictionPairs": prediction_pairs,
        "predictionLoss": prediction_sum / prediction_pairs if prediction_pairs else None,
        "practiceSamples": [len(group) for group in practice] if practice else [],
        "incumbentCloseWindows": close_anchors,
        "learnedSearchWindows": int(search_examples[0].sum()) if search_examples is not None else 0,
        "humanReplayWindows": replayed_windows, "humanReplayCoverage": recent.report(),
        "coachedDecisions": coached_decisions, "coachWeight": coach_weight,
        "coachArchiveWindows": len(archive["labels"]), "coachReplayWindows": coach_replays,
        "coachTargetsByControl": (coaching != UNLABELED).sum(dim=0).tolist(),
        "coachPositiveTriggers": int((coaching[:, 4] == 1).sum()),
        "rewardSum": rewards.sum().item(), "nonzeroRewards": int(rewards.count_nonzero()),
        "holdoutWindows": 0, "holdoutCaptures": 0,
    }
    if human and human[1] is not None:
        _, test, weights, capture_count, _ = human
        loader = DataLoader(test, batch_size=256)
        metrics.update(holdout=bc.evaluate(actor, loader, "cpu", weights),
                       referenceHoldout=bc.evaluate(reference, loader, "cpu", weights),
                       holdoutWindows=len(test), holdoutCaptures=capture_count)
        if getattr(args, "replay_challenger", None) and args.incumbent:
            try:
                with torch.random.fork_rng(devices=[]):
                    metrics["replayComparison"] = replay_comparison(
                        args.replay_challenger, args.incumbent, loader, weights, signature, config.context)
            except (OSError, EOFError, ValueError, KeyError, RuntimeError) as error:
                print(f"Research replay comparison unavailable: {error}", file=sys.stderr)

    state = {"kind": CHECKPOINT_KIND, "signature": signature, "model": actor.state_dict(), "critic": critic.state_dict(),
             "practiceSchema": saved.get("practiceSchema", 0),
             "controller": output_controller, "coachedGenerations": coached_generations + int(coach_weight > 0),
             "coachArchive": archive,
             "playerBase": saved.get("playerBase"), "optimizer": optimizer.state_dict(), "reference": reference.state_dict(), "split": human_split,
             "dynamics": dynamics.state_dict(), "dynamicsOptimizer": dynamics_optimizer.state_dict(),
             **{k: metrics[k] for k in ("generation", "optimizerSteps", "totalSteps", "totalGames", "totalEnvironmentSteps", "actorHash")}}
    if "replayComparison" in metrics:
        # The authenticated checkpoint carries the audit. Public logs keep the normal optimizer summary.
        state["replayComparison"] = {"generation": generation + 1, "actors": metrics["replayComparison"],
                                     "controller": output_controller, "windows": len(test),
                                     "captures": capture_count, "reference": metrics["referenceHoldout"]}
    elif "replayComparison" in saved:
        state["replayComparison"] = saved["replayComparison"]
    bc.atomic_write(args.checkpoint, lambda path: torch.save(state, path))
    bc.write_json(args.metrics, metrics)
    public_metrics = {key: value for key, value in metrics.items() if key != "replayComparison"}
    print(json.dumps(public_metrics, allow_nan=False), flush=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest="command", required=True)
    export = commands.add_parser("export")
    export.add_argument("--report-practice", action="store_true")
    update = commands.add_parser("update")
    warm_start = commands.add_parser("warm-start")
    warm_start.add_argument("--player-actor", type=Path)
    warm_start.add_argument("--prior", type=Path, required=True)
    for command in (export, update, warm_start):
        command.add_argument("--resume", type=Path, required=True)
        command.add_argument("--output", type=Path, required=True)
    for name in ("actor", "rollout", "checkpoint", "metrics"):
        update.add_argument("--" + name, type=Path, required=True)
    update.add_argument("--prior", type=Path)
    update.add_argument("--incumbent", type=Path, help="Frozen deployed opponent used for this rollout")
    update.add_argument("--dataset", type=Path)
    update.add_argument("--practice", type=Path)
    update.add_argument("--replay-challenger", type=Path,
                        help="Also evaluate a research actor on the reserved human windows")
    update.add_argument("--skip-holdout", action="store_true",
                        help="Rehearse assigned human training captures and skip release evaluation for this update")
    update.add_argument("--epochs", type=int, default=3)
    update.add_argument("--batch-size", type=int, default=128)
    update.add_argument("--learning-rate", type=float, default=5e-5)
    update.add_argument("--target-kl", type=float, default=.03,
                        help="Stop PPO minibatches when the measured old-to-new joint action KL reaches this many nats")
    update.add_argument("--coach-weight", type=float, default=.65,
                        help="Initial corrective imitation weight; zero disables coaching for an ablation")
    update.add_argument("--skip-camera-calibration", action="store_true",
                        help="Keep the PPO yaw readout for a paired ablation")
    update.add_argument("--seed", type=int, default=61855)
    args = parser.parse_args()
    if args.command == "update" and not (1 <= args.epochs <= 50 and 1 <= args.batch_size <= 4096
                                          and 0 < args.learning_rate <= .01 and 0 < args.target_kl <= 10
                                          and 0 <= args.coach_weight <= 2):
        parser.error("Invalid PPO training settings")
    try:
        run(args)
    except (OSError, KeyError, ValueError, RuntimeError) as error:
        print(f"Arena self-play: {error}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
