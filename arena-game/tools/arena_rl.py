"""Self-play PPO for the version 5 Arena policy ("learned-input-v2").

Rollouts run in Node workers on the real shared simulation (scripts/arena-rl/worker.ts), so the
actor sees exactly the observations the game computes. The learner trains:

* the actor: the small causal transformer the game runs (shared/ai/neuralPolicy.ts), exported as JSON;
* a privileged critic used only in training: the actor observation plus true enemy state,
  with a categorical HL-Gauss value head (Farebrother et al., ICML 2024);
* against a prioritized league (PFSP, as in AlphaStar): itself, frozen snapshots, the rule-based
  bots and earlier released policies.
"""
import argparse
import hashlib
import json
import math
import os
import random
import subprocess
import sys
import threading
import time
from pathlib import Path

from midmatch_gate import confirm_midmatch

import torch
from torch import nn
from torch.distributions import Bernoulli, Categorical, Normal
from torch.nn import functional as F

ROOT = Path(__file__).resolve().parents[1]
WORKER = ROOT / "scripts/arena-rl/worker.ts"
MAPS = ["homeward", "aster", "camlann", "blackflag", "frostcourt", "sakura", "lishan", "suntemple", "orleans"]
MATCH_TICKS = 5 * 60 * 60
OUTPUTS = 14
ACT = 12
# Outputs trained with a larger effective step (see Actor.head_scale): the throw key and the three weapon slots,
# plus the jump key with --scale-jump.
SCALED_ROWS, JUMP_ROW = (10, 11, 12, 13), 5
# Mirror the pre-contact route head in shared/ai/neuralPolicy.ts (V5_FEATURES).
ROUTE_AXES = (0, 2, 3)
ROUTE_DISTANCE = 52
ROUTE_CONTACT_INPUTS = (0, 56, 57, 59, 62, 103)


def scaled_rows(args):
    """Output rows a run (or a checkpoint's saved arguments) trains with head_scale."""
    get = args.get if isinstance(args, dict) else lambda k, d=None: getattr(args, k, d)
    return SCALED_ROWS + ((JUMP_ROW,) if get("scale_jump", False) else ())


def rules_version():
    import re
    return int(re.search(r"export const RULES_VERSION = (\d+)", (ROOT / "shared/protocol.ts").read_text())[1])


# ---------------------------------------------------------------- networks
class Block(nn.Module):
    def __init__(self, width, heads, ff):
        super().__init__()
        self.heads = heads
        self.norm1 = nn.LayerNorm(width, eps=1e-5)
        self.qkv = nn.Linear(width, 3 * width)
        self.attn = nn.Linear(width, width)
        self.norm2 = nn.LayerNorm(width, eps=1e-5)
        self.up = nn.Linear(width, ff)
        self.down = nn.Linear(ff, width)

    def forward(self, x):
        b, t, w = x.shape
        q, k, v = self.qkv(self.norm1(x)).reshape(b, t, 3, self.heads, w // self.heads).permute(2, 0, 3, 1, 4)
        a = F.scaled_dot_product_attention(q, k, v, is_causal=True)
        x = x + self.attn(a.transpose(1, 2).reshape(b, t, w))
        return x + self.down(F.relu(self.up(self.norm2(x))))


class Actor(nn.Module):
    """Mirror of shared/ai/neuralPolicy.ts. Keep every operation in step with the JavaScript runtime."""

    def __init__(self, features, context, width, heads, layers, ff, aim_std=.15, move_std=.4, head_scale=1., rows=SCALED_ROWS):
        super().__init__()
        self.shape = dict(features=features, context=context, width=width, heads=heads, layers=layers, ff=ff)
        # The throw and weapon-slot outputs are computed as head_scale x their weights during training, and exported
        # with the scale folded in, so the game runs the same network. With Adam a weight moves about one learning
        # rate per update, so these outputs learn head_scale times faster than the aim, which needs very small steps
        # (its exploration noise is about 0.05) and sets the learning rate for everything else.
        self.head_scale, self.rows = head_scale, list(rows)
        self.embed = nn.Linear(features, width)
        self.position = nn.Parameter(torch.randn(context, width) * .02)
        self.layers = nn.ModuleList(Block(width, heads, ff) for _ in range(layers))
        self.norm = nn.LayerNorm(width, eps=1e-5)
        self.out = nn.Linear(width, OUTPUTS)
        # Wide and deep: a linear path from the newest observation, so reflexes such as turning
        # toward a seen target are easy to represent. The runtime adds it after the transformer.
        self.skip = nn.Linear(features, OUTPUTS, bias=False)
        nn.init.zeros_(self.skip.weight)
        # Optional immutable residual. Absent buffers keep legacy state dictionaries byte-compatible.
        self.register_buffer("route_out", None)
        self.register_buffer("route_bias", None)
        self.register_buffer("route_skip", None)
        # Exploration noise of the four camera/movement axes, in pre-tanh units.
        # Aim needs fine noise (a target at 10 m spans about 0.03 rad); movement can explore widely.
        self.log_std = nn.Parameter(torch.tensor([aim_std, aim_std, move_std, move_std]).log())
        with torch.no_grad():
            self.out.weight.mul_(.1)
            self.out.bias.zero_()
            self.out.bias[4:11] = -4.    # jump, dash, ability, reload, crouch and throw start rare
            self.out.bias[4] = -.5       # the trigger starts at about 40%
            self.out.bias[11] = 5.       # start on the first weapon instead of swapping every decision

    def _load_from_state_dict(self, state_dict, prefix, *args):
        # Materialize optional buffers only for an actor which actually carries the head.
        has_route = any(prefix + key in state_dict for key in ("route_out", "route_bias", "route_skip"))
        for key, size in (("route_out", (3, self.shape["width"])), ("route_bias", (3,)),
                          ("route_skip", (3, self.shape["features"]))):
            setattr(self, key, self.out.weight.new_empty(size) if has_route else None)
        super()._load_from_state_dict(state_dict, prefix, *args)

    def forward(self, windows):
        x = self.embed(windows) + self.position
        for layer in self.layers:
            x = layer(x)
        normal, latest = self.norm(x[:, -1]), windows[:, -1]
        out = self.out(normal) + self.skip(latest)
        if self.head_scale != 1:
            scale = torch.ones(OUTPUTS, device=out.device, dtype=out.dtype)
            scale[self.rows] = self.head_scale
            out = out * scale
        if self.route_out is not None:
            precontact = (latest[:, ROUTE_DISTANCE] > .1) & (latest[:, ROUTE_CONTACT_INPUTS] == 0).all(dim=1)
            delta = F.linear(normal, self.route_out, self.route_bias) + F.linear(latest, self.route_skip)
            out[:, ROUTE_AXES] += delta * precontact[:, None]
        return out

    def scale_heads(self, state, factor, rows=None):
        """Multiply the scaled outputs' rows in a state dict (out and skip) by `factor` (a number, or one per row)."""
        rows = self.rows if rows is None else list(rows)
        factors = factor if isinstance(factor, (list, tuple)) else [factor] * len(rows)
        for name in ("out.weight", "out.bias", "skip.weight"):
            state[name] = state[name].clone()
            for row, f in zip(rows, factors):
                state[name][row] *= f
        return state

    def export(self, rules, interval, play=None, digits=None, release=None, observe=None):
        def values(t):
            data = t.detach().cpu().double().tolist()
            if digits is None:
                return data
            # Six significant digits keep the shipped JSON small; float32 training weights hold about seven.
            def r(v):
                return [r(x) for x in v] if isinstance(v, list) else float(f"{v:.{digits}g}")
            return r(data)

        def lin(m):
            return {"weight": values(m.weight), "bias": values(m.bias)}

        def nrm(m):
            return {"weight": values(m.weight), "bias": values(m.bias)}

        # Fold the training-time output scale into the exported rows.
        folded = self.scale_heads({"out.weight": self.out.weight.detach(), "out.bias": self.out.bias.detach(),
                                   "skip.weight": self.skip.weight.detach()}, self.head_scale)

        model = {
            "version": 5, "controller": "learned-input-v2", "rulesVersion": rules, "interval": interval,
            "context": self.shape["context"], "width": self.shape["width"], "heads": self.shape["heads"],
            "embed": lin(self.embed), "position": values(self.position),
            "layers": [{"norm1": nrm(l.norm1), "qkv": lin(l.qkv), "attn": lin(l.attn), "norm2": nrm(l.norm2),
                        "up": lin(l.up), "down": lin(l.down)} for l in self.layers],
            "norm": nrm(self.norm), "out": {"weight": values(folded["out.weight"]), "bias": values(folded["out.bias"])},
            "skip": {"weight": values(folded["skip.weight"])},
        }
        if self.route_out is not None:
            model["routeHead"] = {"out": {"weight": values(self.route_out), "bias": values(self.route_bias)},
                                  "skip": {"weight": values(self.route_skip)}}
        if release is not None:
            model["release"] = release
        if play:
            model["play"] = play
        if observe:
            model["observe"] = observe
        return model


def load_export(path, features=None, head_scale=1., rows=SCALED_ROWS):
    """Rebuild an actor from exported weights (the inverse of Actor.export), e.g. the live release. With `features`,
    weights of an earlier release are widened to the current observation (the new inputs start ignored)."""
    model = json.loads(Path(path).read_text())
    if model.get("version") != 5 or model.get("controller") != "learned-input-v2":
        raise ValueError(f"{path} is not a version 5 policy")
    trained = len(model["embed"]["weight"][0])
    features = max(features or trained, trained)
    actor = Actor(features, model["context"], model["width"], model["heads"], len(model["layers"]),
                  len(model["layers"][0]["up"]["bias"]), head_scale=head_scale, rows=rows)
    t = lambda v: torch.tensor(v, dtype=torch.float32)
    state = {"embed.weight": widen(t(model["embed"]["weight"]), features), "embed.bias": t(model["embed"]["bias"]),
             "position": t(model["position"]), "norm.weight": t(model["norm"]["weight"]), "norm.bias": t(model["norm"]["bias"]),
             "out.weight": t(model["out"]["weight"]), "out.bias": t(model["out"]["bias"]),
             "skip.weight": widen(t(model["skip"]["weight"]), features) if "skip" in model else torch.zeros(OUTPUTS, features),
             "log_std": actor.log_std.detach().clone()}
    if "routeHead" in model:
        route = model["routeHead"]
        if trained < 120 or any(len(row) != trained for row in route["skip"]["weight"]):
            raise ValueError(f"{path} has an invalid route head observation width")
        state.update(route_out=t(route["out"]["weight"]), route_bias=t(route["out"]["bias"]),
                     route_skip=widen(t(route["skip"]["weight"]), features))
    for i, layer in enumerate(model["layers"]):
        for name in ("norm1", "qkv", "attn", "norm2", "up", "down"):
            state[f"layers.{i}.{name}.weight"] = t(layer[name]["weight"])
            state[f"layers.{i}.{name}.bias"] = t(layer[name]["bias"])
    actor.load_state_dict(actor.scale_heads(state, 1 / head_scale))
    return actor, model


class HLGauss(nn.Module):
    """Categorical value head trained with Gaussian-smoothed targets (HL-Gauss)."""

    def __init__(self, low=-12., high=12., bins=97, sigma_ratio=.75):
        super().__init__()
        self.register_buffer("edges", torch.linspace(low, high, bins + 1))
        self.register_buffer("centers", (self.edges[1:] + self.edges[:-1]) / 2)
        self.sigma = sigma_ratio * (high - low) / bins
        self.low, self.high, self.bins = low, high, bins

    def target(self, y):
        y = y.clamp(self.low + 1e-3, self.high - 1e-3)
        cdf = torch.special.erf((self.edges[None, :] - y[:, None]) / (math.sqrt(2) * self.sigma))
        p = cdf[:, 1:] - cdf[:, :-1]
        return p / p.sum(dim=1, keepdim=True).clamp_min(1e-8)

    def value(self, logits):
        return (logits.softmax(-1) * self.centers).sum(-1)

    def loss(self, logits, y):
        return -(self.target(y) * logits.log_softmax(-1)).sum(-1)


class Critic(nn.Module):
    def __init__(self, features, priv, width=256):
        super().__init__()
        self.inp = nn.Linear(features + priv, width)
        self.blocks = nn.ModuleList(nn.Sequential(nn.LayerNorm(width), nn.Linear(width, width * 2), nn.SiLU(),
                                                  nn.Linear(width * 2, width)) for _ in range(2))
        self.norm = nn.LayerNorm(width)
        self.head = HLGauss()
        self.out = nn.Linear(width, self.head.bins)

    def forward(self, obs, priv):
        x = self.inp(torch.cat((obs, priv), -1))
        for block in self.blocks:
            x = x + block(x)
        return self.out(F.silu(self.norm(x)))


ABILITY_KEY, THROW_KEY = 7, 10  # logits index of BTN.SHIELD (hero ability) and BTN.THROW
# V5_FEATURES: 'ability.ready', 'ability.active', 'utility.ready', 'utility.smoke', slot0.melee (4 per slot), 'slot.0'
ABILITY_READY_OBS, ABILITY_ACTIVE_OBS, UTILITY_READY_OBS, UTILITY_SMOKE_OBS, SLOTS_OBS, CURRENT_SLOT_OBS = 76, 77, 79, 80, 81, 93
CLIMB_OBS, JUMP_KEY = 112, 5  # V5_FEATURES 'climb.0' (eight directions); logits index of BTN.JUMP


def gun_kinds(obs, slot):
    """Melee, shotgun and sniper flags of a loadout slot from the HUD block (anything else counts as a rifle)."""
    at = SLOTS_OBS + 4 * slot
    melee, auto, reach = obs[:, at] > 0, obs[:, at + 1] > 0, obs[:, at + 2]
    return melee, ~melee & ~auto & (reach < .1), ~melee & ~auto & (reach > .9)


def exploration_logits(logits, obs, bonus=0., slot_bonus=0., throw_bonus=None, jump_bonus=0.):
    """Mirror of explorationLogits in scripts/arena-rl/env.ts: an additive, annealed bonus for trying the ability
    (ready, enemy noticed), a frag (ready, enemy 7-20 m away), a smoke (ready, hurt below half health) and a weapon
    slot that plausibly suits the moment better. Gradients reach the logits."""
    throw_bonus = bonus if throw_bonus is None else throw_bonus
    if not bonus and not slot_bonus and not throw_bonus and not jump_bonus:
        return logits
    extra = torch.zeros_like(logits)
    if jump_bonus and obs.shape[1] > CLIMB_OBS + 7:
        ahead = torch.stack((obs[:, CLIMB_OBS + 7], obs[:, CLIMB_OBS], obs[:, CLIMB_OBS + 1]), -1).amax(-1)
        extra[:, JUMP_KEY] = ((ahead > 0) & (obs[:, 6].abs() < .15)).to(logits.dtype) * jump_bonus
    contact, distance = obs[:, 0] > 0, obs[:, 3] * 45
    if bonus:
        extra[:, ABILITY_KEY] = (contact & (obs[:, ABILITY_READY_OBS] > 0)).to(logits.dtype) * bonus
    if throw_bonus:
        smoke = obs[:, UTILITY_SMOKE_OBS] > 0
        fits = torch.where(smoke, (obs[:, 5] < .5) & (distance >= 5), (distance >= 7) & (distance <= 20))
        extra[:, THROW_KEY] = (contact & (obs[:, UTILITY_READY_OBS] > 0) & fits).to(logits.dtype) * throw_bonus
    if slot_bonus:
        current = obs[:, CURRENT_SLOT_OBS:CURRENT_SLOT_OBS + 3].argmax(-1)
        kinds = [gun_kinds(obs, slot) for slot in range(3)]
        held = [torch.stack([k[i] for k in kinds], -1).gather(1, current[:, None])[:, 0] for i in range(3)]
        held_melee, held_shotgun, held_sniper = held
        empty = ~(obs[:, 8] > 0)
        for slot in range(3):
            melee, shotgun, sniper = kinds[slot]
            usable = (current != slot) & ~melee & (obs[:, SLOTS_OBS + 4 * slot + 3] > 0)
            fit = contact & ((held_sniper & (distance < 12) & ~sniper) | (held_shotgun & (distance > 12) & ~shotgun) |
                             (shotgun & (distance < 6) & ~held_shotgun) | (sniper & (distance > 28) & ~held_sniper))
            better = torch.where(held_melee, ~contact | (distance > 4), empty | fit)
            extra[:, 11 + slot] = (usable & better).to(logits.dtype) * slot_bonus
    return logits + extra


def key_mask(obs):
    """Invalid-action masking (Huang & Ontanon, 2020): a throw with no grenade ready and the ability key while it is
    neither ready nor active change nothing, so they stay out of the likelihood ratio and the entropy instead of
    adding noise to the throw and ability outputs. The game still receives them; they simply have no effect."""
    mask = torch.ones(obs.shape[0], 7, device=obs.device, dtype=obs.dtype)
    mask[:, THROW_KEY - 4] = (obs[:, UTILITY_READY_OBS] > 0).to(obs.dtype)
    mask[:, ABILITY_KEY - 4] = ((obs[:, ABILITY_READY_OBS] > 0) | (obs[:, ABILITY_ACTIVE_OBS] > 0)).to(obs.dtype)
    return mask


def reset_keys(actor, keys, bias):  # bias in logit units
    """Give keys the policy has learned never to press a small, state-independent probability again, so
    self-play can find where they pay off. Clamped floors cannot do this: they pass no gradient below them."""
    with torch.no_grad():
        for k in keys:
            actor.out.weight[k].zero_()
            actor.out.bias[k] = bias / (actor.head_scale if k in actor.rows else 1.)
            actor.skip.weight[k].zero_()


def distributions(logits, log_std, obs, bonus=0., slot_bonus=0., throw_bonus=None, jump_bonus=0.):
    logits = exploration_logits(logits, obs, bonus, slot_bonus, throw_bonus, jump_bonus)
    return (Normal(logits[:, :4], log_std.exp().expand_as(logits[:, :4])), Bernoulli(logits=logits[:, 4:11]),
            Categorical(logits=logits[:, 11:14]), key_mask(obs))


def log_prob(parts, act):
    axes, keys, slot, mask = parts
    return axes.log_prob(act[:, :4]).sum(-1) + (keys.log_prob(act[:, 4:11]) * mask).sum(-1) + slot.log_prob(act[:, 11].long())


def entropy(parts):
    axes, keys, slot, mask = parts
    return axes.entropy().sum(-1), (keys.entropy() * mask).sum(-1) + slot.entropy()


def reset_slots(actor, stick):
    """Weapon choice restarts as 'keep what you hold': each slot's logit is +stick while that slot is held (the HUD
    one-hot), so a tried swap lasts long enough to show what it is worth instead of being undone at the next
    decision, which taught the earlier releases never to swap."""
    with torch.no_grad():
        for k in range(11, 14):
            actor.out.weight[k].zero_()
            actor.out.bias[k] = 0.
            actor.skip.weight[k].zero_()
            actor.skip.weight[k, CURRENT_SLOT_OBS + k - 11] = stick / actor.head_scale


def widen(tensor, columns):
    """Zero-pad the last dimension to `columns`: inputs added since the weights were trained start ignored."""
    if tensor.shape[-1] >= columns:
        return tensor
    return torch.cat((tensor, tensor.new_zeros(*tensor.shape[:-1], columns - tensor.shape[-1])), -1)


def widen_checkpoint(state, features, priv):
    """Let a checkpoint trained on fewer observation or critic inputs continue on the current ones. Optimizer moments
    of the widened weights restart; everything the network computed before is unchanged."""
    actor, critic = state["actor"], state["critic"]
    old_features = actor["embed.weight"].shape[1]
    old_priv = critic["inp.weight"].shape[1] - old_features
    if old_features == features and old_priv == priv:
        return False
    actor["embed.weight"] = widen(actor["embed.weight"], features)
    actor["skip.weight"] = widen(actor["skip.weight"], features)
    if "route_skip" in actor:
        actor["route_skip"] = widen(actor["route_skip"], features)
    w = critic["inp.weight"]
    critic["inp.weight"] = torch.cat((widen(w[:, :old_features], features), widen(w[:, old_features:], priv)), 1)
    for key, names in (("opt_actor", list(actor)), ("opt_critic", list(critic))):
        opt = state.get(key)
        if not opt:
            continue
        params = [n for n in names if n not in ("head.edges", "head.centers", "route_out", "route_bias", "route_skip")]
        for name in ("embed.weight", "skip.weight", "inp.weight"):
            if name in params:
                opt["state"].pop(params.index(name), None)
    return True


# ---------------------------------------------------------------- workers
class Worker:
    def __init__(self, index):
        env = dict(os.environ)
        self.proc = subprocess.Popen(["node", "--import", "tsx", str(WORKER)], cwd=ROOT, stdin=subprocess.PIPE,
                                     stdout=subprocess.PIPE, stderr=sys.stderr, text=True, bufsize=1, env=env)
        self.index = index

    def call(self, command):
        self.proc.stdin.write(json.dumps(command) + "\n")
        self.proc.stdin.flush()
        line = self.proc.stdout.readline()
        if not line:
            raise RuntimeError(f"worker {self.index} exited")
        reply = json.loads(line)
        if not reply.get("ok"):
            raise RuntimeError(f"worker {self.index}: {reply.get('error')}")
        return reply

    def close(self):
        try:
            self.proc.stdin.close()
            self.proc.wait(timeout=5)
        except Exception:
            self.proc.kill()


def parallel(workers, commands):
    replies = [None] * len(commands)
    errors = []

    def run(i):
        try:
            replies[i] = workers[i % len(workers)].call(commands[i])
        except Exception as e:  # noqa: BLE001
            errors.append(e)

    threads = [threading.Thread(target=run, args=(i,)) for i in range(len(commands))]
    for t in threads:
        t.start()
    for t in threads:
        t.join()
    if errors:
        raise errors[0]
    return replies


def read_rollout(prefix, features, priv):
    def load(name, dtype):
        data = bytearray(Path(f"{prefix}.{name}").read_bytes())
        return torch.frombuffer(data, dtype=dtype) if data else torch.empty(0, dtype=dtype)
    obs = load("obs", torch.float32).reshape(-1, features)
    pr = load("priv", torch.float32).reshape(-1, priv)
    act = load("act", torch.float32).reshape(-1, ACT)
    rew = load("rew", torch.float32)
    flags = load("flags", torch.uint8)
    for name in ("obs", "priv", "act", "rew", "flags"):
        Path(f"{prefix}.{name}").unlink(missing_ok=True)
    return obs, pr, act, rew, flags


def window_index(flags, context):
    """Index of each decision's context window: the last `context` rows of the same life, -1 padded."""
    n = len(flags)
    starts, life = [0] * n, 0
    for i, f in enumerate(flags.tolist()):
        if f & 1:
            life = i
        starts[i] = life
    starts = torch.tensor(starts, dtype=torch.long)
    rows = torch.arange(n)[:, None] - torch.arange(context - 1, -1, -1)[None, :]
    return torch.where(rows >= starts[:, None], rows, torch.full_like(rows, -1))


def gae(rew, values, flags, gamma, lam):
    r, v, fl = rew.tolist(), values.tolist(), flags.tolist()
    adv = [0.] * len(r)
    last = 0.
    for i in range(len(r) - 1, -1, -1):
        f = fl[i]
        if f & 2:      # terminal: the match ended
            next_value, last = 0., 0.
        elif f & 4:    # truncated: bootstrap from the final state's own value
            next_value, last = v[i], 0.
        else:
            next_value = v[i + 1]
        last = r[i] + gamma * next_value - v[i] + gamma * lam * last
        adv[i] = last
    adv = torch.tensor(adv)
    return adv, adv + values


# ---------------------------------------------------------------- league
class League:
    def __init__(self, entries, self_play):
        self.entries = entries  # name -> {"spec": ..., "games": float, "score": float}
        self.self_play = self_play

    def add(self, name, spec):
        self.entries[name] = {"spec": spec, "games": 0., "score": 0.}

    def win_rate(self, name):
        e = self.entries[name]
        return (e["score"] + 2.) / (e["games"] + 4.)

    def weight(self, name, value):
        self.entries[name]["weight"] = value

    def pick(self, rng):
        if rng.random() < self.self_play:
            return "self", {"kind": "self"}
        return self.pick_nonself(rng)

    def pick_nonself(self, rng):
        """Use the same PFSP distribution when a curriculum needs a distinct, controllable rival."""
        names = [name for name, entry in self.entries.items() if entry["spec"]["kind"] != "self"]
        if not names:
            raise ValueError("the league has no non-self opponent for spawn review")
        return self.pick_among(rng, names)

    def pick_among(self, rng, names):
        weights = [(1. - self.win_rate(n) + .05) ** 2 * self.entries[n].get("weight", 1.) for n in names]
        name = rng.choices(names, weights)[0]
        return name, self.entries[name]["spec"]

    def observe(self, name, margin):
        if name in self.entries:
            e = self.entries[name]
            e["games"] += 1
            e["score"] += 1. if margin > 0 else .5 if margin == 0 else 0.
            # Forget slowly so the priorities follow the improving learner.
            if e["games"] > 60:
                e["games"] *= .97
                e["score"] *= .97

    def summary(self):
        return {n: round(self.win_rate(n), 3) for n in self.entries}


def match_specs(rng, league, count, seconds, encounter=0., smoke=0., loadout=0., ledge=0., lost=0., far=0., spawn_review=0.):
    if not 0 <= spawn_review <= 1:
        raise ValueError("spawn_review must be between 0 and 1")
    specs = []
    for _ in range(count):
        name, opponent = league.pick(rng)
        layout = rng.choices(["1v1", "2v2", "1v2"], [.45, .45, .1])[0]
        team = rng.choice(["A", "B"])
        full = rng.random() < .25
        clock = MATCH_TICKS if full else rng.randint(seconds * 60, MATCH_TICKS)
        smoked = rng.random() < smoke
        kit = not smoked and rng.random() < loadout
        climb = not smoked and not kit and rng.random() < ledge
        # Lost contact (1v1): start in sight; the rival then slips out of view and waits nearby.
        hide = layout == "1v1" and not smoked and not kit and not climb and rng.random() < lost
        # Long range: start 30-60 m apart in sight of each other.
        distant = not smoked and not kit and not climb and not hide and rng.random() < far
        close = smoked or kit or climb or hide or distant or rng.random() < encounter
        # Encounter starts are short: the first engagement is what they are for.
        specs.append({"map": rng.choice(MAPS), "layout": layout, "team": team, "seconds": max(20, seconds // 3) if close else seconds,
                      "clockStart": clock, "seed": rng.randrange(2**31), "opponent": opponent, "opponentName": name,
                      "encounter": close, **({"smoke": rng.choice(["edge", "edge", "between"])} if smoked else {}),
                      **({"loadout": rng.choice(["sniper", "shotgun", "spareShotgun", "empty"])} if kit else {}),
                      **({"ledge": True, "stationaryOpening": True} if climb else {}),
                      **({"lostContact": True} if hide else {}), **({"far": True} if distant else {})})
    # Reserve whole ordinary starts, rather than adding another chance after the encounter curricula. Keeping the
    # drawn map, layout, equipment seed and opponent avoids turning review into a fixed-map script. These matches
    # use the normal shortest-route observation; the other matches still learn the release's opening lanes.
    review_count = min(count, max(2, math.ceil(count * spawn_review))) if spawn_review else 0
    for index in rng.sample(range(count), review_count) if review_count else []:
        spec = specs[index]
        for key in ("smoke", "loadout", "ledge", "stationaryOpening", "sightlineEdge", "lostContact", "far"):
            spec.pop(key, None)
        spec.update(encounter=False, seconds=seconds, spawnReview=True)
    return specs


def practice_spawn_pair(specs, iteration, *, review_league=None, rng=None):
    """Use two reserved review slots for a guaranteed waiting pair, or retain the older optional stall practice."""
    if review_league is not None:
        starts = [i for i, spec in enumerate(specs) if spec.get("spawnReview")]
        if len(specs) < 2:
            return
        if len(starts) < 2 or rng is None:
            raise ValueError("spawn review needs two reserved starts and a random generator")
        first, second = starts[:2]
        name, opponent = review_league.pick_nonself(rng)
        # Preserve the existing Frostcourt stationary cadence (iteration 2 mod 6), including its two edge drills.
        # Rotate the other five slots over every other map. Any ten consecutive iterations cover all nine maps.
        if iteration % 6 == 2:
            name_map = "frostcourt"
        else:
            maps = [m for m in MAPS if m != "frostcourt"]
            name_map = maps[(iteration - (iteration + 3) // 6) % len(maps)]
        shared = {**specs[first], "map": name_map, "layout": "1v1", "encounter": False,
                  "stationaryOpening": True, "opponent": opponent, "opponentName": name}
        shared.pop("sightlineEdge", None)
        if name_map == "frostcourt":
            cycle = iteration // 6 % 8
            if cycle in (2, 6):
                shared["sightlineEdge"] = "occluded" if cycle == 2 else "visible"
        specs[first] = {**shared, "team": "A"}
        specs[second] = {**shared, "team": "B"}
        return
    if len(specs) < 16:
        return
    starts = [i for i, spec in enumerate(specs)
              if spec["layout"] == "1v1" and not spec["encounter"] and spec["opponent"]["kind"] != "self"]
    if len(starts) < 2:
        return
    first, second = starts[:2]
    # Keep equipment, clock, league opponent and training seed identical across the two legs.
    maps = ("orleans", "suntemple", "frostcourt")
    shared = {**specs[first], "map": maps[iteration % len(maps)], "spawnReview": True}
    if (iteration // len(maps)) % 2 == 0:
        shared["stationaryOpening"] = True
        # Reserve one occluded and one visible edge pair per eight stationary Frostcourt turns.
        # The match seed still controls equipment, heading and sampled actions.
        if shared["map"] == "frostcourt":
            cycle = iteration // (2 * len(maps)) % 8
            if cycle in (2, 6):
                shared["sightlineEdge"] = "occluded" if cycle == 2 else "visible"
    specs[first] = {**shared, "team": "A"}
    specs[second] = {**shared, "team": "B"}


def practice_incumbent_pair(specs, iteration, path):
    """Play the published opponent from both sides, using two ordinary starts already in the batch."""
    slots = [i for i, s in enumerate(specs) if not s["encounter"] and not s.get("spawnReview")
             and not s.get("stationaryOpening") and s["layout"] in ("1v1", "2v2")]
    if len(slots) < 2:
        return 0
    first, second = slots[:2]
    # Reuse a fresh training draw. Test seeds and test outcomes are never consulted here.
    shared = {**specs[first], "map": MAPS[iteration % len(MAPS)],
              "layout": ("1v1", "2v2")[(iteration // len(MAPS)) % 2],
              "opponent": {"kind": "model", "path": str(path)}, "opponentName": path.stem}
    specs[first] = {**shared, "team": "A", "incumbentPractice": True}
    specs[second] = {**shared, "team": "B", "incumbentPractice": True}
    return 2


def practice_midfight_smoke(specs, rate, rng):
    """Alter ordinary on-policy games after the learner moves. Keep reserved review and paired games intact."""
    if not 0 <= rate <= 1:
        raise ValueError("midfight smoke rate must be between 0 and 1")
    if rate == 0:
        return
    for spec in specs:
        if (spec["encounter"] or spec.get("spawnReview") or spec.get("stationaryOpening")
                or spec.get("incumbentPractice") or "liveExchangeLeg" in spec):
            continue
        if rng.random() < rate:
            spec["midfightSmoke"] = rng.randrange(2)


def practice_live_exchange(specs, path, iteration=0, league=None, *, play_to_clock=False):
    """Replay a drawn ordinary 1v1 or 2v2 from the same side, map, and seed with two rival movement samples."""
    eligible = [i for i, s in enumerate(specs) if not s["encounter"] and not s.get("stationaryOpening")
                and not s.get("spawnReview") and not s.get("incumbentPractice") and s["layout"] in ("1v1", "2v2")
                and "midfightSmoke" not in s and "liveExchangeLeg" not in s]
    if len(eligible) < 2:
        return
    first, second = eligible[:2]
    name, opponent = path.stem, {"kind": "model", "path": str(path)}
    source = "published"
    # Reserve every even iteration for the release. Use an archived learner on odd iterations when
    # available; select it once for both legs. Snapshot selection uses a private training-seed draw.
    if iteration % 2 and league:
        snapshots = [n for n, e in league.entries.items() if n.startswith("snapshot-") and n[9:].isdigit()
                     and e["spec"]["kind"] == "model" and e.get("weight", 1.) > 0 and Path(e["spec"]["path"]).is_file()]
        if snapshots:
            name, opponent = league.pick_among(random.Random(specs[first]["seed"] ^ 0x5F5750), snapshots)
            source = "snapshot"
    shared = {**specs[first], "opponent": opponent, "opponentName": name}
    if play_to_clock:
        # Let the ordinary match resolve inside the rollout and earn its existing win reward.
        shared["clockStart"] = min(shared["clockStart"], shared["seconds"] * 60)
    specs[first] = {**shared, "liveExchangeLeg": 0}
    specs[second] = {**shared, "liveExchangeLeg": 1}
    return source


def exchange_meter_samples(points):
    """Horizontal path at one-metre intervals. Different pace along the same path compares equally."""
    samples = []
    travelled = 0.
    for left, right in zip(points, points[1:]):
        dx, dz = right[0] - left[0], right[2] - left[2]
        length = math.hypot(dx, dz)
        while length and len(samples) + 1 <= travelled + length:
            fraction = (len(samples) + 1 - travelled) / length
            samples.append((left[0] + fraction * dx, left[2] + fraction * dz))
        travelled += length
    return samples


def exchange_summary(results):
    legs = sorted((r["liveExchange"] for r in results if "liveExchange" in r), key=lambda leg: leg["leg"])
    report = {"paired": int(len(legs) == 2), "met": 0, "rivalMovedDifferently": 0, "differentSeenCue": 0,
              "changedMovementIntent": 0, "learnerMovedDifferently": 0, "damageMarginDifference": 0,
              "twoMetresAfterCue": 0, "otherTargetAfterCue": 0, "otherTargetBeforeCue": 0}
    if len(legs) != 2:
        return report
    paired_results = [r for r in results if "liveExchange" in r]
    report["terminalLegs"] = sum(bool(r.get("ended")) for r in paired_results)
    report["decisiveTerminalLegs"] = sum(bool(r.get("ended") and r.get("margin")) for r in paired_results)
    layout = paired_results[0].get("layout")
    if layout is not None:
        report["layout"] = layout
    a, b = legs
    if (a["start"] < 0 or a["start"] != b["start"] or a.get("rivalId") != b.get("rivalId")
            or not a["pilot"] or not b["pilot"]):
        return report
    if a["pilot"][0] != b["pilot"][0] or a["rival"][0] != b["rival"][0]:
        return report
    report["met"] = 1
    common = min(len(a["pilot"]), len(b["pilot"]))

    def distinct(role, start=0, end=common):
        # Score travel from each body's own position at the cue. An offset acquired before the
        # learner could see the difference is not evidence of a response to that difference.
        paths = []
        for leg in (a, b):
            points = leg[role][start:end]
            if not points:
                return 0
            x0, _, z0 = points[0]
            paths.append([(x - x0, z - z0) for x, z in exchange_meter_samples(points)])
        gaps = [math.dist(x, y) >= 1.5 for x, y in zip(*paths)]
        return int(any(x and y for x, y in zip(gaps, gaps[1:])))

    report["rivalMovedDifferently"] = distinct("rival")
    # A mere different RNG draw or different hidden rival position does not demonstrate a visible cue.
    views = list(zip(a["seen"][:common], b["seen"][:common]))
    # Once either camera follows someone else, this branch no longer isolates the sampled rival.
    end = next((i for i, (x, y) in enumerate(views) if x[0] < 0 or y[0] < 0), len(views))
    cue = None
    for i, (x, y) in enumerate(views[:end]):
        visible_in_one = (x[0] == 1) != (y[0] == 1)
        moved_in_view = x[0] == y[0] == 1 and (
            abs(x[1] - y[1]) >= .03 or abs(x[2] - y[2]) >= .03 or abs(x[3] - y[3]) >= .05)
        if visible_in_one or moved_in_view:
            cue = i
            break
    report["differentSeenCue"] = int(cue is not None)
    report["otherTargetBeforeCue"] = int(end < len(views) and cue is None)
    if cue is not None:
        # The underlying movement predictions must change for two decisions after the cue. A dash,
        # impact or different pace alone can separate physical tracks with identical movement intent.
        # Two consecutive metre marks are the minimum distance on which distinct() can score.
        report["twoMetresAfterCue"] = int(all(len(exchange_meter_samples(leg["pilot"][cue:end])) >= 2 for leg in legs))
        report["otherTargetAfterCue"] = int(end < len(views))
        changed = [math.dist(x, y) >= .1 for x, y in zip(a["intent"][cue:end], b["intent"][cue:end])]
        report["changedMovementIntent"] = int(any(x and y for x, y in zip(changed, changed[1:])))
        if report["changedMovementIntent"] and distinct("rival", end=end):
            report["learnerMovedDifferently"] = distinct("pilot", cue, end)
    if report["learnerMovedDifferently"]:
        report["damageMarginDifference"] = abs((a["dealt"] - a["taken"]) - (b["dealt"] - b["taken"]))
    return report


def paired_specs(rng, pairs, seconds, opponent, name):
    """Mirrored pairs on every map, 1v1 and 2v2: each map, layout and seed is played once from each side."""
    specs = []
    for i in range(pairs):
        m = MAPS[i % len(MAPS)]
        layout = "1v1" if (i // len(MAPS)) % 2 == 0 else "2v2"
        seed = rng.randrange(2**31)
        for team in ("A", "B"):
            specs.append({"map": m, "layout": layout, "team": team, "seconds": seconds, "clockStart": MATCH_TICKS,
                          "seed": seed, "opponent": opponent, "opponentName": name})
    return specs


def play_specs(workers, policy_path, axis_std, specs, sample):
    """Play `policy_path` on the learner's side of every spec. Results come back in spec order."""
    chunks = [specs[i::len(workers)] for i in range(len(workers))]
    commands = [{"cmd": "eval", "policy": str(policy_path), "axisStd": axis_std, "matches": c, "sample": sample}
                for c in chunks if c]
    results = [None] * len(specs)
    for w, reply in enumerate(parallel(workers, commands)):
        for j, r in enumerate(reply["results"]):
            results[w + j * len(workers)] = r
    return results


USAGE = ("abilities", "throws", "swaps", "frags", "smokes", "fragKills", "fragDeaths", "selfHarm", "flanks", "flanksReached")


def per_minute(results):
    """Ability casts, throws (frags and smokes), weapon swaps, frag kills and deaths, and self-inflicted frag damage,
    per minute alive on the learner's side."""
    minutes = max(1, sum(r["ticks"] for r in results) / 3600)
    return {k: round(sum(r.get(k, 0) for r in results) / minutes, 2) for k in USAGE}


def summarize(results):
    wins = sum(r["margin"] > 0 for r in results)
    losses = sum(r["margin"] < 0 for r in results)
    mine = {k: sum(r["mine"][k] for r in results) for k in results[0]["mine"]}
    theirs = {k: sum(r["theirs"][k] for r in results) for k in results[0]["theirs"]}
    moving = sum(r["moving"] for r in results)
    stuck = sum(r["stuck"] for r in results)
    return {
        "games": len(results), "wins": wins, "draws": len(results) - wins - losses, "losses": losses,
        "score": round((wins + .5 * (len(results) - wins - losses)) / len(results), 3),
        "margin": round(sum(r["margin"] for r in results) / len(results), 2),
        "kd": round(mine["kills"] / max(1, mine["deaths"]), 2),
        "acc": round(mine["hits"] / max(1, mine["shots"]), 3), "oppAcc": round(theirs["hits"] / max(1, theirs["shots"]), 3),
        "stuck": round(stuck / max(1, stuck + moving), 3),
        "perMin": per_minute(results),
        "1v1": round(sum((r["margin"] > 0) + .5 * (r["margin"] == 0) for r in results if r["layout"] == "1v1")
                     / max(1, sum(r["layout"] == "1v1" for r in results)), 3),
        "2v2": round(sum((r["margin"] > 0) + .5 * (r["margin"] == 0) for r in results if r["layout"] == "2v2")
                     / max(1, sum(r["layout"] == "2v2" for r in results)), 3),
    }


def evaluate(workers, policy_path, axis_std, opponents, rng, per_opponent, seconds, sample):
    """Mirrored seats on every map: both sides, 1v1 and 2v2."""
    return {name: summarize(play_specs(workers, policy_path, axis_std, paired_specs(rng, per_opponent, seconds, spec, name), sample))
            for name, spec in opponents.items()}


def sign_test(wins, losses):
    """One-sided sign test: the chance of at least `wins` heads in wins + losses fair coin flips."""
    n = wins + losses
    return sum(math.comb(n, k) for k in range(wins, n + 1)) / 2 ** n if n else 1.


def pair_outcomes(results):
    """Each mirrored pair counts once, by the sign of its two legs' summed score margin. Even pairs are ties."""
    sums = [a["margin"] + b["margin"] for a, b in zip(results[::2], results[1::2])]
    return sum(s > 0 for s in sums), sum(s < 0 for s in sums), sum(s == 0 for s in sums)


AUDIT = ROOT / "scripts/arena-rl/audit.ts"
# Behaviour audit limits: (section, metric, +1 when higher is worse / -1 when lower is worse, largest allowed change).
AUDIT_LIMITS = (
    ("match", "loopingSearchPct", 1, 5.), ("match", "spinningSearchPct", 1, 2.), ("match", "faceWallPct", 1, 2.),
    ("match", "blockedMovePct", 1, 2.), ("match", "secondsToFirstContact", 1, 1.),
    ("smokeEdge", "killedPct", -1, 10.), ("smokeEdge", "diedPct", 1, 10.),
)


def run_audits(paths, matches, smoke, seed):
    """scripts/arena-rl/audit.ts for several policies at once, on the same seeds."""
    procs = [subprocess.Popen(["node", "--import", "tsx", str(AUDIT), str(path), "--matches", str(matches), "--smoke", str(smoke),
                               "--seed", str(seed)], cwd=ROOT, stdout=subprocess.PIPE, text=True) for path in paths]
    reports = []
    for proc in procs:
        out, _ = proc.communicate()
        if proc.returncode:
            raise RuntimeError(f"behaviour audit exited with {proc.returncode}")
        reports.append(json.loads(out.strip().splitlines()[-1]))
    return reports


ROUTE_AUDIT = ROOT / "scripts/arena-rl/route-audit.ts"
# Route audit limits: (metric, +1 when higher is worse / -1 when lower is worse, largest allowed change).
ROUTE_LIMITS = (("laneSpread8s", -1, 1.), ("lostSightApproachMps", -1, .3))


def run_route_audits(paths, runs, seed):
    """scripts/arena-rl/route-audit.ts for several policies at once, on the same match seeds."""
    procs = [subprocess.Popen(["node", "--import", "tsx", str(ROUTE_AUDIT), str(path), "--runs", str(runs), "--seed", str(seed)],
                              cwd=ROOT, stdout=subprocess.PIPE, text=True) for path in paths]
    reports = []
    for proc in procs:
        out, _ = proc.communicate()
        if proc.returncode:
            raise RuntimeError(f"route audit exited with {proc.returncode}")
        reports.append(json.loads(out.strip().splitlines()[-1]))
    return reports


def route_regressions(candidate, live):
    """Route metrics on which the candidate is worse than the live release by more than the allowed change."""
    return [metric for metric, sign, limit in ROUTE_LIMITS
            if candidate[metric] is not None and live[metric] is not None and sign * (candidate[metric] - live[metric]) > limit]


def compare_openings(campaigns, seeds, digests):
    """Before sight at 16s: count starts with at least two actual paths separated by cover at equal progress."""
    if len(seeds) != 2 or len(set(seeds)) != 2 or len(campaigns) != 2:
        raise ValueError("Two distinct opening campaigns are required")
    sides = {(map_id, side): [0, 0] for map_id in MAPS for side in ("A", "B")}
    totals = []
    for seed, policies in zip(seeds, campaigns):
        counts = []
        if len(policies) != 2:
            raise ValueError("Missing candidate or live opening audit")
        for index, (audit, digest) in enumerate(zip(policies, digests)):
            if (audit["seed"] != seed or audit["digest"] != digest or audit["runsPerMapSide"] != 4
                    or set(audit["byMap"]) != set(MAPS)):
                raise ValueError("Opening audit does not match the policy, seed or maps")
            total = 0
            for (map_id, side), pair in sides.items():
                row = audit["byMap"][map_id][side]["16"]
                hits = row["fixturesWithPreSightFork"]
                if row["fixtures"] != 4 or type(hits) is not int or not 0 <= hits <= 4:
                    raise ValueError("Incomplete or invalid opening fixtures")
                pair[index] += hits
                total += hits
            counts.append(total)
        candidate, live = counts
        fixtures = 4 * len(sides)
        # An absolute floor on each campaign and no loss against the same starts of a stronger future incumbent.
        minimum = max(math.ceil(2 * fixtures / 3), live)
        totals.append(dict(seed=seed, candidate=candidate, live=live, fixtures=fixtures, minimum=minimum,
                           passed=candidate >= minimum))
    by_side = []
    for (map_id, side), (candidate, live) in sides.items():
        # At least half of eight starts on every side. Allow a two-start fluctuation from a stronger incumbent.
        minimum = max(4, live - 2)
        by_side.append(dict(map=map_id, side=side, candidate=candidate, live=live, fixtures=8,
                            minimum=minimum, passed=candidate >= minimum))
    return dict(candidateDigest=digests[0], liveDigest=digests[1], campaigns=totals, bySide=by_side,
                passed=all(row["passed"] for row in totals + by_side))


def confirm_openings(candidate, live, seed, report_path):
    """Run only for otherwise promotable candidates, on two held-out campaigns with both weights as shipped."""
    digests = [hashlib.sha256(path.read_bytes()).hexdigest() for path in (candidate, live)]
    seeds = [seed, seed ^ 0x4F1BBCDD]
    campaigns = []
    for campaign_seed in seeds:
        reports = []
        for role, path in (("candidate", candidate), ("live", live)):
            dest = report_path.with_suffix(f".{role}-openings-{campaign_seed}.json")
            with dest.open("w", encoding="utf-8") as out:
                subprocess.run(["node", "--import", "tsx", "scripts/arena-rl/opening-path-audit.ts", str(path),
                                "--runs", "4", "--seed", str(campaign_seed)], cwd=ROOT, stdout=out, check=True)
            reports.append(json.loads(dest.read_text()))
        campaigns.append(reports)
    return compare_openings(campaigns, seeds, digests)


def audit_regressions(candidate, live):
    """Behaviour metrics on which the candidate is worse than the live release by more than the allowed change."""
    return [metric for section, metric, sign, limit in AUDIT_LIMITS
            if sign * (candidate[section][metric] - live[section][metric]) > limit]


def without_lanes(path, report_path, name):
    """The policy at `path` with opening lanes switched off (other observation options kept), or `path` itself."""
    model = json.loads(Path(path).read_text())
    observe = model.get("observe") or {}
    if not observe.get("lanes"):
        return path
    rest = {k: v for k, v in observe.items() if k not in ("lanes", "lanesPerLife")}
    if rest:
        model["observe"] = rest
    else:
        model.pop("observe")
    out = Path(report_path).with_suffix(f".{name}-no-lanes.json")
    out.write_text(json.dumps(model, separators=(",", ":")))
    return out


def gate(args):
    """Release gate of the cloud loop. Both policies play as they do in the game: greedy, plus any `play` mode
    their weights carry. The candidate must beat the live release head to head (one-sided sign test over
    mirrored pairs), and only then is it checked against the rule bots on seeds both policies play."""
    rng = random.Random(args.seed)
    candidate, live = Path(args.candidate).resolve(), Path(args.live).resolve()
    report = {"seed": args.seed, "alpha": args.alpha, "tolerance": args.ground_tolerance}
    t0 = time.time()
    workers = [Worker(i) for i in range(args.workers)]
    try:
        specs = paired_specs(rng, args.pairs, args.seconds, {"kind": "model", "path": str(live)}, "live")
        results = play_specs(workers, candidate, None, specs, False)
        wins, losses, ties = pair_outcomes(results)
        p = sign_test(wins, losses)
        report["live"] = {**summarize(results), "pairWins": wins, "pairLosses": losses, "pairTies": ties, "p": p}
        print(f"head to head: pairs {wins}-{losses}-{ties}, p = {p:.4f}", flush=True)
        failed = []
        if len(results) < args.min_legs:
            failed.append("too_few_legs")
        if p > args.alpha:
            failed.append("not_better_than_live")
        if not failed:
            for skill in ("normal", "hard"):
                specs = paired_specs(rng, args.bot_pairs, args.seconds, {"kind": "scripted", "skill": skill}, f"scripted-{skill}")
                mine = summarize(play_specs(workers, candidate, None, specs, False))
                theirs = summarize(play_specs(workers, live, None, specs, False))
                drop = theirs["score"] - mine["score"]
                report[f"scripted-{skill}"] = {"candidate": mine, "live": theirs, "drop": round(drop, 3)}
                print(f"scripted-{skill}: candidate {mine['score']}, live {theirs['score']}", flush=True)
                if drop > args.ground_tolerance:
                    failed.append(f"lost_ground_{skill}")
        if not failed and args.audit_matches:
            # Searching loops and spins, wall rubbing, time to first contact and smoke-edge duels, on shared seeds.
            mine, theirs = run_audits([candidate, live], args.audit_matches, args.audit_smoke, args.seed % 2**31)
            worse = audit_regressions(mine, theirs)
            report["audit"] = {"candidate": mine, "live": theirs, "worse": worse}
            print(f"behaviour audit: {', '.join(worse) or 'no regressions'}", flush=True)
            failed += [f"audit_{metric}" for metric in worse]
        if args.route_runs:
            # Opening routes that differ from match to match, and going after an enemy that slipped out of sight.
            # Every candidate is measured, so the summaries show the trend; it decides only once all else passed.
            runs = args.route_runs if not failed else max(1, args.route_runs // 2)
            mine, theirs = run_route_audits([candidate, live], runs, args.seed % 2**31)
            worse = route_regressions(mine, theirs)
            report["routes"] = {"candidate": mine, "live": theirs, "worse": worse, "runs": runs}
            print(f"route audit: {', '.join(worse) or 'no regressions'}", flush=True)
            if not failed:
                failed += [f"route_{metric}" for metric in worse]
    finally:
        for w in workers:
            w.close()
    if args.audit_matches:
        # Retain the per-map measurements for losing candidates as well. Fixtures derive their
        # held-out simulation seeds from the campaign, independently of the training rollouts.
        search_report = Path(args.report).with_suffix(".spawn-contact.json")
        seed = args.seed % 2**31
        # Confirm potential promotions on a second campaign. Retain one diagnostic for other candidates.
        campaign_seeds = [seed] if failed else [seed, seed ^ 0x4F1BBCDD]
        # Opening lanes take a randomly drawn route on purpose, so a rival waiting by the usual route can be missed within
        # the 30 s spawn trials (release 7 with lanes found 66 of 90 waiting rivals against 69 without, while leaving
        # spawn faster). Compare the search itself on the usual route: both policies run these fixtures without lanes.
        # What the lanes cost is measured with them on, head to head and against the rule bots.
        audit = subprocess.run(["node", "--import", "tsx", "scripts/audit-spawn-contact.ts",
                                str(without_lanes(candidate, args.report, "candidate")), str(without_lanes(live, args.report, "live")),
                                *map(str, campaign_seeds), "--december-matches"],
                               cwd=ROOT, capture_output=True, text=True)
        if audit.returncode:
            raise RuntimeError(f"spawn/contact audit failed: {audit.stderr[-2000:]}")
        results = json.loads(audit.stdout)
        search_report.write_text(json.dumps(results, separators=(",", ":")))
        report["spawnContactReport"] = search_report.name
        campaigns = results["campaigns"]
        if [campaign["seed"] for campaign in campaigns] != campaign_seeds:
            raise RuntimeError("Incomplete spawn/contact confirmation")
        report["spawnContactGates"] = {
            name: all(campaign["gates"][name] for campaign in campaigns)
            for name in ("spawnSearchProgress", "closeMovingDamage", "closeStationaryDamage")
        }
        failed.extend(name for name, passed in report["spawnContactGates"].items() if not passed)
    if not failed:
        # Endpoint spread can come from walking the same corridor at a different speed.
        report["openingGate"] = confirm_openings(candidate, live, args.seed % 2**31, Path(args.report))
        if not report["openingGate"]["passed"]:
            failed.append("openingForkCoverage")
    if not failed:
        report["midmatchGate"] = confirm_midmatch(candidate, live, args.seed % 2**31, Path(args.report), MAPS)
        if not report["midmatchGate"]["passed"]:
            failed.append("midmatchRouteResponse")
    report.update(failed=failed, promote=not failed)
    report["minutes"] = round((time.time() - t0) / 60, 1)
    Path(args.report).write_text(json.dumps(report, indent=1))
    print(f"promote: {report['promote']} {report['failed']} ({report['minutes']} min)", flush=True)


# ---------------------------------------------------------------- training
def train(args):
    practice_opponent = Path(args.practice_opponent).resolve() if args.practice_opponent else None
    if args.live_exchange and not practice_opponent:
        raise ValueError("--live-exchange requires --practice-opponent")
    if practice_opponent is not None and not practice_opponent.is_file():
        raise ValueError(f"Practice opponent file is missing: {practice_opponent}")
    torch.manual_seed(args.seed)
    rng = random.Random(args.seed)
    torch.set_num_threads(args.threads)
    run = Path(args.run).resolve()
    run.mkdir(parents=True, exist_ok=True)
    (run / "policies").mkdir(exist_ok=True)
    (run / "rollouts").mkdir(exist_ok=True)
    (run / "stop").unlink(missing_ok=True)  # a stop request belongs to the run that saw it
    checkpoint = run / "checkpoint.pt"
    state = torch.load(checkpoint, map_location="cpu", weights_only=False) if args.resume and checkpoint.exists() else None
    exported = None
    if state is not None:
        # A resumed run keeps the network it was trained with, whatever the defaults are now.
        for key in ("context", "width", "heads", "layers", "ff", "interval"):
            setattr(args, key, state["args"][key])
    elif args.init and args.init.endswith(".json"):
        exported, model = load_export(args.init)  # widened below, once the workers report the observation size
        for key in ("context", "width", "heads", "layers", "ff"):
            setattr(args, key, exported.shape[key])
        args.interval = model["interval"]
    rules = rules_version()
    workers = [Worker(i) for i in range(args.workers)]
    info = workers[0].call({"cmd": "info"})
    features, priv = info["features"], info["priv"]
    actor = Actor(features, args.context, args.width, args.heads, args.layers, args.ff, args.aim_std, args.move_std,
                  head_scale=args.head_scale, rows=scaled_rows(args))
    critic = Critic(features, priv)
    opt_actor = torch.optim.Adam(actor.parameters(), lr=args.lr, eps=1e-5)
    opt_critic = torch.optim.Adam(critic.parameters(), lr=args.critic_lr, eps=1e-5)
    start = 0
    league = League({}, args.self_play)
    for name, spec in (("sparring", {"kind": "scripted", "skill": "sparring"}),
                       ("scripted-easy", {"kind": "scripted", "skill": "easy"}),
                       ("scripted-normal", {"kind": "scripted", "skill": "normal"}),
                       ("scripted-hard", {"kind": "scripted", "skill": "hard"})):
        league.add(name, spec)
    league.weight("sparring", args.sparring_weight)
    for path in args.opponent:
        league.add(Path(path).stem, {"kind": "model", "path": str(Path(path).resolve())})
    warmup = 0
    if state is not None:
        if widen_checkpoint(state, features, priv):
            print(f"widened the checkpoint to {features} observation and {priv} critic inputs", flush=True)
        # Convert rows trained with another scale (or not scaled at all) to this run's scale.
        saved_scale, saved_rows = state["args"].get("head_scale", 1.), scaled_rows(state["args"])
        changed = {row: (saved_scale if row in saved_rows else 1.) / (args.head_scale if row in actor.rows else 1.)
                   for row in set(saved_rows) | set(actor.rows)}
        changed = {row: f for row, f in changed.items() if f != 1.}
        actor.load_state_dict(actor.scale_heads(state["actor"], list(changed.values()), list(changed)))
        critic.load_state_dict(state["critic"])
        opt_actor.load_state_dict(state["opt_actor"])
        opt_critic.load_state_dict(state["opt_critic"])
        if changed:
            # The rescaled rows' optimizer moments no longer match their weights: restart them.
            for opt_state in opt_actor.state.values():
                for value in opt_state.values():
                    if torch.is_tensor(value) and value.dim() >= 1 and value.shape[0] == OUTPUTS:
                        value[list(changed)] = 0
            print(f"rescaled output rows {sorted(changed)} for head scale {args.head_scale}", flush=True)
        start = state["iteration"]
        restore_league(league, state["league"], run)
        rng.setstate(state["rng"])
        print(f"resumed at iteration {start}", flush=True)
    elif args.init:
        if exported is not None:
            # Exported weights carry only the actor: the critic starts fresh (train it first with --critic-warmup).
            exported, _ = load_export(args.init, features, args.head_scale, scaled_rows(args))
            actor.load_state_dict(exported.state_dict())
        else:
            init = torch.load(args.init, map_location="cpu", weights_only=False)
            widen_checkpoint(init, features, priv)
            saved = init.get("args", {})
            old = saved.get("head_scale", 1.)
            rows = sorted(set(scaled_rows(saved)) | set(actor.rows))
            factors = [(old if r in scaled_rows(saved) else 1.) / (args.head_scale if r in actor.rows else 1.) for r in rows]
            actor.load_state_dict(actor.scale_heads(init["actor"], factors, rows))
            critic.load_state_dict(init["critic"])
        with torch.no_grad():
            actor.log_std.copy_(torch.tensor([args.aim_std, args.aim_std, args.move_std, args.move_std]).log())
        start = args.start_iteration
        warmup = args.critic_warmup
        print(f"initialized from {args.init} at iteration {start}", flush=True)
    if args.reset_keys:
        reset_keys(actor, [int(k) for k in args.reset_keys.split(",")], args.reset_bias)
        for opt_state in opt_actor.state.values():
            for value in opt_state.values():
                if torch.is_tensor(value) and value.dim() >= 1 and value.shape[0] == OUTPUTS:
                    value[[int(k) for k in args.reset_keys.split(",")]] = 0
        print(f"re-initialized key outputs {args.reset_keys} to bias {args.reset_bias}", flush=True)
    # Save the marker in the same atomic checkpoint as the updated weights and optimizer.
    args.slot_prior_initialized = bool(state and state["args"].get("slot_prior_initialized"))
    if args.reset_slots and (not args.reset_slots_once or not args.slot_prior_initialized):
        reset_slots(actor, args.reset_slots)
        args.slot_prior_initialized = True
        for opt_state in opt_actor.state.values():
            for value in opt_state.values():
                if torch.is_tensor(value) and value.dim() >= 1 and value.shape[0] == OUTPUTS:
                    value[11:14] = 0
        print(f"re-initialized the weapon slot outputs to keep the held slot (+{args.reset_slots})", flush=True)
    device = torch.device(args.device if args.device != "auto" else ("mps" if torch.backends.mps.is_available() else "cpu"))
    actor.to(device)
    critic.to(device)
    for opt in (opt_actor, opt_critic):
        for st in opt.state.values():
            for k, v in st.items():
                if torch.is_tensor(v):
                    st[k] = v.to(device)
    behavior = Actor(features, args.context, args.width, args.heads, args.layers, args.ff, head_scale=args.head_scale,
                     rows=actor.rows).to(device).eval()
    log = (run / "log.jsonl").open("a")
    total_rows = 0
    t_start = time.time()
    deadline = t_start + args.budget_minutes * 60 if args.budget_minutes else None
    horizon = max(1, args.horizon or args.iterations)

    def progress(iteration):
        """Fraction of the schedule (learning rate, shaping, curriculum); held at 1 after the horizon."""
        return min(1., iteration / horizon)

    def launch(iteration):
        """Export the current actor and start collecting with it in the background."""
        frac = progress(iteration)
        shaping = max(0., 1 - frac / args.shaping_until)
        policy_path = run / "policies" / f"policy-{iteration}.json"
        policy_path.write_text(json.dumps(actor.export(rules, args.interval, play_mode(args), observe=observe_mode(args))))
        job = {"iteration": iteration, "path": policy_path, "state": {k: v.detach().clone() for k, v in actor.state_dict().items()},
               "std": actor.log_std.exp().tolist(), "approach": args.approach * shaping}
        # Exploration bonuses hold until --key-bonus-from, then fall linearly to 0 at --key-bonus-until.
        fade = min(1., max(0., 1 - (iteration - args.key_bonus_from) / max(1, args.key_bonus_until - args.key_bonus_from)))
        bonus, slot_bonus = args.key_bonus * fade, args.slot_bonus * fade
        throw_bonus = (args.key_bonus if args.throw_bonus is None else args.throw_bonus) * fade
        jump_bonus = args.jump_bonus * fade
        job["bonus"], job["slot_bonus"], job["throw_bonus"], job["jump_bonus"] = bonus, slot_bonus, throw_bonus, jump_bonus
        rewards = {"approach": max(args.approach * shaping, args.approach_floor), "aim": args.aim * shaping, "onTarget": args.on_target * shaping,
                   "stuck": args.stuck, "spin": args.spin, "loop": args.loop, "wall": args.wall, "idle": args.idle,
                   "kill": args.kill, "death": args.death, "dealt": args.dealt, "taken": args.taken, "weapon": args.weapon,
                   **({"selfHarm": args.self_harm} if args.self_harm is not None else {}), "climb": args.climb,
                   "route": args.route, "openingFork": args.opening_fork, "flank": args.flank_bonus,
                   "pursuit": args.pursuit, "refind": args.refind, "respawnRefind": args.respawn_refind, "keyBonus": bonus, "slotBonus": slot_bonus, "throwBonus": throw_bonus, "jumpBonus": jump_bonus}
        encounter = args.encounter * max(0., 1 - frac / args.encounter_until)
        specs = match_specs(rng, league, args.workers * args.matches, args.seconds, max(encounter, args.encounter_floor), args.smoke,
                            args.loadout, args.ledge, args.lost_contact, args.far_encounter, args.spawn_review)
        if args.spawn_review > 0:
            practice_spawn_pair(specs, iteration, review_league=league, rng=rng)
        elif args.loop > 0:
            practice_spawn_pair(specs, iteration)
        if args.loop > 0:
            # On Blackflag the enemy crossing the deck can hide a missed route out of spawn.
            # Reuse half the ordinary, non-self duels drawn on this map. Keep bit zero for the heading.
            for spec in specs:
                if (spec["map"] == "blackflag" and spec["layout"] == "1v1" and not spec["encounter"]
                        and spec["opponent"]["kind"] != "self" and spec["seed"] & 256
                        and (not args.spawn_review or spec.get("spawnReview"))):
                    spec["stationaryOpening"] = True
                    spec["spawnReview"] = True
        practice_legs = practice_incumbent_pair(specs, iteration, practice_opponent) if practice_opponent else 0
        # Two of eight paired exchanges reach the final whistle, one per opponent source when available.
        exchange_source = practice_live_exchange(
            specs, practice_opponent, iteration, league, play_to_clock=iteration % 8 in (2, 5)
        ) if args.live_exchange else None
        practice_midfight_smoke(specs, args.midfight_smoke, rng)
        job["curriculum"] = {"matches": len(specs), "spawn": sum(not s["encounter"] for s in specs),
                             "incumbentPracticeLegs": practice_legs, "midfightSmokeStarts": sum("midfightSmoke" in s for s in specs),
                             **({"liveExchangeOpponent": exchange_source} if exchange_source else {}),
                             "spawnReview": sum(bool(s.get("spawnReview")) for s in specs),
                             "waitingSpawn": sum(bool(s.get("stationaryOpening")) and not s["encounter"] for s in specs)}
        commands = [{"cmd": "collect", "policy": str(policy_path), "axisStd": job["std"], "matches": specs[w::args.workers],
                     "out": str(run / "rollouts" / f"i{iteration % 2}w{w}"), "rewards": rewards} for w in range(args.workers)]
        job["t0"] = time.time()

        def work():
            try:
                job["replies"] = parallel(workers, commands)
            except Exception as e:  # noqa: BLE001
                job["error"] = e
            job["t_roll"] = time.time() - job["t0"]
        job["thread"] = threading.Thread(target=work)
        job["thread"].start()
        return job

    # Counts cover the rollouts consumed during this session, separately for each spawn side.
    sightline_practice = {}
    iteration = start
    retired = []
    pending = launch(start)
    try:
        for iteration in range(start, args.iterations):
            t0 = time.time()
            pending["thread"].join()
            if "error" in pending:
                raise pending["error"]
            for path in retired:
                Path(path).unlink(missing_ok=True)
            retired = []
            job = pending
            frac = progress(iteration)
            lr_scale = args.lr_floor + (1 - args.lr_floor) * .5 * (1 + math.cos(math.pi * frac))
            for g in opt_actor.param_groups:
                g["lr"] = args.lr * lr_scale
            for g in opt_critic.param_groups:
                g["lr"] = args.critic_lr * lr_scale
            parts = [read_rollout(run / "rollouts" / f"i{iteration % 2}w{w}", features, priv) for w in range(args.workers)]
            results = [r for reply in job["replies"] for r in reply["results"]]
            evaluating = args.eval_every and (iteration + 1) % args.eval_every == 0
            # Out of time: learn from this batch, then save and stop without starting another collection.
            out_of_time = deadline is not None and time.time() >= deadline
            # Keep the workers busy while the learner updates (one update of policy lag).
            if iteration + 1 < args.iterations and not evaluating and not out_of_time:
                pending = launch(iteration + 1)
            for r in results:
                if "stationaryOpeningTicks" not in r and "liveExchange" not in r and not r.get("midfightSmokePlaced"):
                    league.observe(r["opponent"], r["margin"])
            obs = torch.cat([p[0] for p in parts])
            pr = torch.cat([p[1] for p in parts])
            act = torch.cat([p[2] for p in parts])
            rew = torch.cat([p[3] for p in parts])
            flags = torch.cat([p[4] for p in parts])
            n = len(rew)
            total_rows += n
            index = window_index(flags, args.context).to(device)
            padded = torch.cat((obs, torch.zeros(1, features))).to(device)
            obs_d, pr_d, act_d = obs.to(device), pr.to(device), act.to(device)

            def windows(rows):
                return padded[index[rows]]

            behavior.load_state_dict(job["state"])
            with torch.no_grad():
                old_logp = torch.empty(n, device=device)
                values = torch.empty(n, device=device)
                for chunk in torch.arange(n, device=device).split(8192):
                    logits = behavior(windows(chunk))
                    old_logp[chunk] = log_prob(distributions(logits, behavior.log_std, obs_d[chunk], job["bonus"], job["slot_bonus"],
                                                             job["throw_bonus"], job["jump_bonus"]), act_d[chunk])
                    values[chunk] = critic.head.value(critic(obs_d[chunk], pr_d[chunk]))
            adv, ret = gae(rew, values.cpu(), flags, args.gamma, args.lam)
            adv, ret = adv.to(device), ret.to(device)
            stats = {"pi": 0., "v": 0., "ent": 0., "kl": 0., "clip": 0., "updates": 0}
            stop = False
            for epoch in range(args.epochs):
                for mb in torch.randperm(n, device=device).split(args.minibatch):
                    if len(mb) < args.minibatch // 4:
                        continue
                    logits = actor(windows(mb))
                    parts_ = distributions(logits, actor.log_std, obs_d[mb], job["bonus"], job["slot_bonus"], job["throw_bonus"], job["jump_bonus"])
                    logp = log_prob(parts_, act_d[mb])
                    log_ratio = (logp - old_logp[mb]).clamp(-20, 20)
                    ratio = log_ratio.exp()
                    a = adv[mb]
                    a = (a - a.mean()) / (a.std() + 1e-8)
                    pg = -torch.min(ratio * a, ratio.clamp(1 - args.clip, 1 + args.clip) * a).mean()
                    ent_axes, ent_disc = entropy(parts_)
                    loss_pi = pg - args.ent * ent_disc.mean() - args.ent_axes * ent_axes.mean()
                    if iteration - start >= warmup:
                        opt_actor.zero_grad(set_to_none=True)
                        loss_pi.backward()
                        nn.utils.clip_grad_norm_(actor.parameters(), args.max_grad)
                        opt_actor.step()
                    with torch.no_grad():
                        actor.log_std.clamp_(math.log(args.min_std), math.log(1.))
                    v_logits = critic(obs_d[mb], pr_d[mb])
                    loss_v = critic.head.loss(v_logits, ret[mb]).mean()
                    opt_critic.zero_grad(set_to_none=True)
                    loss_v.backward()
                    nn.utils.clip_grad_norm_(critic.parameters(), args.max_grad)
                    opt_critic.step()
                    with torch.no_grad():
                        kl = ((ratio - 1) - log_ratio).mean().item()
                    stats["pi"] += pg.item()
                    stats["v"] += loss_v.item()
                    stats["ent"] += ent_disc.mean().item()
                    stats["kl"] += kl
                    stats["clip"] += ((ratio - 1).abs() > args.clip).float().mean().item()
                    stats["updates"] += 1
                    if kl > args.target_kl:
                        stop = True
                        break
                if stop:
                    break
            u = max(1, stats["updates"])
            mine = {k: sum(r["mine"][k] for r in results) for k in ("kills", "deaths", "shots", "hits", "dealt")}
            versus = [r for r in results if r["opponent"] != "self"]
            moving = sum(r["moving"] for r in results)
            stuck = sum(r["stuck"] for r in results)
            record = {
                "iter": iteration, "rows": n, "total": total_rows, "t_roll": round(job["t_roll"], 1), "t_iter": round(time.time() - t0, 1),
                "hours": round((time.time() - t_start) / 3600, 3),
                "reward": round(rew.sum().item() / max(1, len(results)), 3), "ret": round(ret.mean().item(), 3),
                "v": round(stats["v"] / u, 4), "pi": round(stats["pi"] / u, 4), "ent": round(stats["ent"] / u, 3),
                "kl": round(stats["kl"] / u, 4), "clip": round(stats["clip"] / u, 3), "updates": stats["updates"],
                "std": [round(s, 3) for s in job["std"]], "approach": round(job["approach"], 3),
                "kd": round(mine["kills"] / max(1, mine["deaths"]), 2), "acc": round(mine["hits"] / max(1, mine["shots"]), 3),
                "stuck": round(stuck / max(1, stuck + moving), 3),
                "vsWin": round(sum((r["margin"] > 0) + .5 * (r["margin"] == 0) for r in versus) / max(1, len(versus)), 3),
                "use": per_minute(results), "bonus": [round(job[k], 3) for k in ("bonus", "throw_bonus", "slot_bonus", "jump_bonus")],
                "league": league.summary(),
                "curriculum": {**job["curriculum"], **({"liveExchange": exchange_summary(results)} if args.live_exchange else {}),
                               "midfightSmokePlaced": sum(bool(r.get("midfightSmokePlaced")) for r in results),
                               "forkTrials": sum(r["forkTrials"] for r in results),
                               "forkCredit": round(sum(r["forkCredit"] for r in results), 3),
                               "recallRespawns": sum(r["recallRespawns"] for r in results),
                               "recallOpportunities": sum(r["recallOpportunities"] for r in results),
                               "recallPaid": sum(r["recallPaid"] for r in results),
                               "recallReward": round(sum(r["recallReward"] for r in results), 4)},
            }
            policy_path = run / "policies" / f"policy-{iteration + 1}.json"
            policy_path.write_text(json.dumps(actor.export(rules, args.interval, play_mode(args), observe=observe_mode(args))))
            if evaluating:
                opponents = {"scripted-normal": {"kind": "scripted", "skill": "normal"},
                             "scripted-hard": {"kind": "scripted", "skill": "hard"}}
                for path in args.opponent:
                    opponents[Path(path).stem] = {"kind": "model", "path": str(Path(path).resolve())}
                record["eval"] = evaluate(workers, policy_path, actor.log_std.exp().tolist(), opponents, random.Random(iteration),
                                          args.eval_matches, args.eval_seconds, not args.play_keys)
                if args.eval_greedy:
                    record["evalGreedy"] = evaluate(workers, policy_path, actor.log_std.exp().tolist(),
                                                    {"scripted-normal": opponents["scripted-normal"]}, random.Random(iteration),
                                                    args.eval_matches, args.eval_seconds, False)
            for result in results:
                if "sightlineStart" in result:
                    by_start = sightline_practice.setdefault(result["team"], {})
                    counts = by_start.setdefault(result["sightlineStart"], {"trials": 0, "noticed": 0})
                    counts["trials"] += 1
                    counts["noticed"] += int(result["noticedWhileWaiting"])
            if args.snapshot_every and (iteration + 1) % args.snapshot_every == 0:
                snap = run / "policies" / f"snapshot-{iteration + 1}.json"
                snap.write_text(policy_path.read_text())
                league.add(f"snapshot-{iteration + 1}", {"kind": "model", "path": str(snap), "sample": True})
                snaps = sorted((k for k in league.entries if k.startswith("snapshot-")), key=lambda k: int(k.split("-")[1]))
                # A collection already under way may still load a retired snapshot: delete it once that collection is in.
                retired += [league.entries.pop(old)["spec"]["path"] for old in snaps[:-args.keep_snapshots]]
            print(json.dumps(record), flush=True)
            log.write(json.dumps(record) + "\n")
            log.flush()
            for stale in (run / "policies").glob("policy-*.json"):
                if int(stale.stem.split("-")[1]) < iteration - 1:
                    stale.unlink(missing_ok=True)
            if (iteration + 1) % args.save_every == 0 or iteration + 1 == args.iterations:
                save(run, actor, critic, opt_actor, opt_critic, iteration + 1, league, rng, args)
                (run / "latest.json").write_text(json.dumps(actor.export(rules, args.interval, play_mode(args), observe=observe_mode(args))))
            if (run / "stop").exists() or out_of_time:
                print("stop requested" if not out_of_time else "time budget reached", flush=True)
                break
            if evaluating and iteration + 1 < args.iterations:
                pending = launch(iteration + 1)
    finally:
        if pending and pending["thread"].is_alive():
            pending["thread"].join()
        save(run, actor, critic, opt_actor, opt_critic, iteration + 1, league, rng, args)
        for w in workers:
            w.close()
        for leftover in (run / "rollouts").glob("*"):
            leftover.unlink(missing_ok=True)
        (run / "session.json").write_text(json.dumps({
            "start": start, "end": iteration + 1, "resumed": state is not None, "rows": total_rows,
            "minutes": round((time.time() - t_start) / 60, 1), "league": league.summary(),
            "frostcourtStationaryPractice": sightline_practice}))


def restore_league(league, saved, run):
    """Carry saved win rates into this run. Opponents given again this run keep their new file, snapshots that
    moved with the run directory are found again, and entries whose weights are gone are dropped."""
    for name, entry in saved.items():
        fresh = league.entries.get(name)
        spec = entry["spec"]
        if fresh:
            entry = {**entry, "spec": fresh["spec"], **({"weight": fresh["weight"]} if "weight" in fresh else {})}
        elif spec.get("kind") == "model" and not Path(spec["path"]).exists():
            moved = run / "policies" / Path(spec["path"]).name
            if not moved.exists():
                print(f"league: dropped {name}, {spec['path']} is gone", flush=True)
                continue
            entry = {**entry, "spec": {**spec, "path": str(moved)}}
        league.entries[name] = entry


KEY_NAMES = ("fire", "jump", "dash", "ability", "reload", "crouch", "throw")


def observe_mode(args):
    """Observation options trained with (shared/ai/neuralPolicy.ts ObserveOptions): opening lanes, match-long memory."""
    lanes, memory = getattr(args, "observe_lanes", 0) or 0, getattr(args, "match_memory", False)
    mode = {**({"lanes": lanes} if lanes > 1 else {}), **({"memory": "match"} if memory else {})}
    return mode or None


def play_mode(args):
    """Greedy play, plus the keys in --play-keys (sampled, or pressed past their --play-thresholds cut-off) and a
    weapon slot switched to once its probability passes --play-slot."""
    keys = getattr(args, "play_keys", 0)
    thresholds = getattr(args, "play_thresholds", "") or ""
    slot = getattr(args, "play_slot", 0) or 0
    routes = getattr(args, "play_routes", 0) or 0
    if not keys and not slot and not routes:
        return None
    mode = {"axisStd": 0, "sample": False}
    if keys:
        mode["keys"] = keys
    if thresholds:
        cut = [.5] * 7
        for item in thresholds.split(","):
            name, value = item.split("=")
            cut[KEY_NAMES.index(name.strip())] = float(value)
        mode["thresholds"] = cut
    if slot:
        mode["slot"] = slot
    if routes:
        mode["routes"] = routes
    return mode


def save(run, actor, critic, opt_actor, opt_critic, iteration, league, rng, args):
    def cpu(state):
        return {k: (v.detach().cpu() if torch.is_tensor(v) else v) for k, v in state.items()}
    opt_states = []
    for opt in (opt_actor, opt_critic):
        st = opt.state_dict()
        st["state"] = {k: cpu(v) for k, v in st["state"].items()}
        opt_states.append(st)
    tmp = run / "checkpoint.tmp"
    torch.save({"actor": cpu(actor.state_dict()), "critic": cpu(critic.state_dict()), "opt_actor": opt_states[0],
                "opt_critic": opt_states[1], "iteration": iteration, "league": league.entries, "rng": rng.getstate(),
                "args": vars(args)}, tmp)
    tmp.replace(run / "checkpoint.pt")


def distill(args):
    """Kickstart: imitate a frozen earlier policy from the version 5 observations it decided on.

    In a share of the matches (--noise) the acting policy samples its controls as a training rollout does, and each
    --dagger iteration lets the current student act while the teacher labels what it sees, so the student also learns
    the states that its own exploration and mistakes lead to, not only the teacher's."""
    torch.manual_seed(args.seed)
    rng = random.Random(args.seed)
    workers = [Worker(i) for i in range(args.workers)]
    info = workers[0].call({"cmd": "info"})
    features, priv = info["features"], info["priv"]
    teacher = str(Path(args.teacher).resolve())
    teacher_play = json.loads(Path(teacher).read_text()).get("play")
    out = Path(args.output).resolve()
    out.parent.mkdir(parents=True, exist_ok=True)
    axis_std = [float(v) for v in args.axis_std.split(",")]
    data = []

    def read(prefix):
        obs = torch.frombuffer(bytearray(Path(f"{prefix}.obs").read_bytes()), dtype=torch.float32).reshape(-1, features)
        logits = torch.frombuffer(bytearray(Path(f"{prefix}.logits").read_bytes()), dtype=torch.float32).reshape(-1, OUTPUTS)
        flags = torch.frombuffer(bytearray(Path(f"{prefix}.flags").read_bytes()), dtype=torch.uint8)
        return obs, logits, flags

    def collect(tag, rounds, student=None):
        fresh = []
        for round_ in range(rounds):
            specs = []
            for _ in range(args.workers * 2):
                kind = rng.random()
                opponent = ({"kind": "scripted", "skill": "normal"} if kind < .4 else {"kind": "scripted", "skill": "sparring"}
                            if kind < .7 else {"kind": "model", "path": teacher})
                specs.append({"map": rng.choice(MAPS), "layout": rng.choice(["1v1", "2v2"]), "team": rng.choice(["A", "B"]),
                              "seconds": 60, "clockStart": MATCH_TICKS, "seed": rng.randrange(2**31), "opponent": opponent,
                              "opponentName": "distill", "encounter": rng.random() < .4, "noisy": rng.random() < args.noise})
            commands = [{"cmd": "distill", "teacher": teacher, "interval": args.interval, "matches": specs[w::args.workers],
                         "axisStd": axis_std, **({"student": student} if student else {}),
                         "out": str(out.parent / f"distill-{tag}{round_}-w{w}")} for w in range(args.workers)]
            parallel(workers, commands)
            fresh += [read(out.parent / f"distill-{tag}{round_}-w{w}") for w in range(args.workers)]
        print(f"collected {sum(len(d[0]) for d in fresh)} rows ({tag}{rounds} rounds" +
              (", student acting)" if student else ", teacher acting)"), flush=True)
        return fresh

    device = torch.device("mps" if torch.backends.mps.is_available() else "cpu")
    actor = Actor(features, args.context, args.width, args.heads, args.layers, args.ff).to(device)
    opt = torch.optim.Adam(actor.parameters(), lr=1e-3)

    def tensors(chunks):
        obs = torch.cat([d[0] for d in chunks])
        flags = torch.cat([d[2] for d in chunks])
        # Every worker file starts with a fresh life, so window boundaries never cross files.
        index = window_index(flags, args.context)
        padded = torch.cat((obs, torch.zeros(1, features)))
        return padded.to(device), index.to(device), torch.cat([d[1] for d in chunks]).to(device), len(obs)

    def loss_fn(batch, rows):
        padded, index, target, _ = batch
        logits = actor(padded[index[rows]])
        t = target[rows]
        axes = F.mse_loss(logits[:, :4].tanh(), t[:, :4].tanh())
        if args.soft:
            # Match the teacher's probabilities: a teacher that acts on key and slot cut-offs (play.thresholds,
            # play.slot) keeps its rare throws, jumps and swaps only if the student keeps the same probabilities.
            keys = F.binary_cross_entropy_with_logits(logits[:, 4:11], t[:, 4:11].sigmoid())
            slot = -(t[:, 11:].softmax(-1) * logits[:, 11:].log_softmax(-1)).sum(-1).mean()
        else:
            # The teacher played greedily: imitate the keys it actually pressed and the slot it actually held,
            # so the sampled student is not trigger-happy where the teacher only leaned toward firing.
            keys = F.binary_cross_entropy_with_logits(logits[:, 4:11], (t[:, 4:11] > 0).float())
            slot = F.cross_entropy(logits[:, 11:], t[:, 11:].argmax(-1))
        return axes * args.axes_weight + keys + slot * .5, axes

    def measure(batch, rows):
        with torch.no_grad():
            parts = [loss_fn(batch, mb) for mb in rows.split(8192)]
        weights = [len(mb) for mb in rows.split(8192)]
        return (sum(p[0].item() * w for p, w in zip(parts, weights)) / sum(weights),
                sum(p[1].item() * w for p, w in zip(parts, weights)) / sum(weights))

    def fit(epochs, peak):
        batch = tensors(data)
        n = batch[3]
        holdout = torch.arange(n, device=device)[torch.arange(n) % 10 == 0]
        train_rows = torch.arange(n, device=device)[torch.arange(n) % 10 != 0]
        for epoch in range(epochs):
            for g in opt.param_groups:
                g["lr"] = peak * .5 * (1 + math.cos(math.pi * epoch / epochs))
            for mb in train_rows[torch.randperm(len(train_rows), device=device)].split(2048):
                loss, _ = loss_fn(batch, mb)
                opt.zero_grad(set_to_none=True)
                loss.backward()
                nn.utils.clip_grad_norm_(actor.parameters(), 1.)
                opt.step()
            test, axes = measure(batch, holdout)
            print(f"epoch {epoch + 1}: holdout loss {test:.4f} axes mse {axes:.5f}", flush=True)
        return n

    try:
        if args.reuse:
            for path in sorted(out.parent.glob("distill-*r*-w*.obs")):
                data.append(read(str(path)[:-4]))
        else:
            data += collect("r", args.rounds)
        n = fit(args.epochs, 1e-3)
        for k in range(args.dagger):
            student = out.parent / f"student-d{k + 1}.json"
            student.write_text(json.dumps(actor.export(rules_version(), args.interval, teacher_play)))
            fresh = collect(f"d{k + 1}-r", args.dagger_rounds, str(student))
            test, axes = measure(tensors(fresh), torch.arange(sum(len(d[0]) for d in fresh), device=device))
            # The error on states the student reached itself, before it trains on them.
            print(f"dagger {k + 1}: student-visited loss {test:.4f} axes mse {axes:.5f}", flush=True)
            data += fresh
            n = fit(args.dagger_epochs, args.dagger_lr)
    finally:
        for w in workers:
            w.close()
    actor.cpu()
    critic = Critic(features, priv)
    torch.save({"actor": actor.state_dict(), "critic": critic.state_dict(), "teacher": teacher, "rows": n,
                "args": {"context": args.context, "width": args.width, "heads": args.heads, "layers": args.layers, "ff": args.ff}}, out)
    print(f"saved {out} from {n} rows", flush=True)


def export(args):
    state = torch.load(args.checkpoint, map_location="cpu", weights_only=False)
    a = state["args"]
    actor = Actor(state["actor"]["embed.weight"].shape[1], a["context"], a["width"], a["heads"], a["layers"], a["ff"],
                  head_scale=a.get("head_scale", 1.), rows=scaled_rows(a))
    actor.load_state_dict(state["actor"])
    actor.eval()
    # Keep the play mode the policy was trained for (e.g. sampled ability and throw keys), or the cut-offs given here.
    chosen = {k: v for k, v in (("play_keys", args.play_keys), ("play_thresholds", args.play_thresholds), ("play_slot", args.play_slot)) if v}
    if getattr(args, "play_routes", None) is not None:
        chosen["play_routes"] = args.play_routes
    play = {"axisStd": args.play_std, "sample": True} if args.play_sample else play_mode(argparse.Namespace(**{**a, **chosen}))
    release = args.release
    if args.like:
        # A successor of a published release: it plays the same way and carries the next release number.
        like = json.loads(Path(args.like).read_text())
        play = like.get("play")
        release = like.get("release", 1) + 1
    # The observation options come from training, also for a successor of a release trained without them.
    observe = observe_mode(argparse.Namespace(**a))
    Path(args.output).write_text(json.dumps(actor.export(rules_version(), a["interval"], play, digits=6, release=release,
                                                         observe=observe),
                                            separators=(",", ":")))
    print(f"exported iteration {state['iteration']} -> {args.output}" + (f" (release {release})" if release else ""))


def main():
    p = argparse.ArgumentParser(description=__doc__)
    sub = p.add_subparsers(dest="command", required=True)
    t = sub.add_parser("train")
    t.add_argument("--run", required=True)
    t.add_argument("--resume", action="store_true")
    t.add_argument("--init")
    t.add_argument("--iterations", type=int, default=400)
    t.add_argument("--workers", type=int, default=7)
    t.add_argument("--matches", type=int, default=3, help="matches per worker per iteration")
    t.add_argument("--seconds", type=int, default=90)
    t.add_argument("--threads", type=int, default=4)
    t.add_argument("--context", type=int, default=6)
    t.add_argument("--width", type=int, default=64)
    t.add_argument("--heads", type=int, default=4)
    t.add_argument("--layers", type=int, default=2)
    t.add_argument("--ff", type=int, default=128)
    t.add_argument("--interval", type=int, default=6)
    t.add_argument("--lr", type=float, default=3e-4)
    t.add_argument("--critic-lr", type=float, default=5e-4)
    t.add_argument("--gamma", type=float, default=.995)
    t.add_argument("--lam", type=float, default=.9)
    t.add_argument("--clip", type=float, default=.2)
    t.add_argument("--epochs", type=int, default=4)
    t.add_argument("--minibatch", type=int, default=4096)
    t.add_argument("--ent", type=float, default=.0005)
    t.add_argument("--ent-axes", type=float, default=.0)
    t.add_argument("--min-std", type=float, default=.02)
    t.add_argument("--target-kl", type=float, default=.05)
    t.add_argument("--max-grad", type=float, default=1.)
    t.add_argument("--self-play", type=float, default=.35)
    t.add_argument("--approach", type=float, default=1.)
    t.add_argument("--sparring-weight", type=float, default=3.)
    t.add_argument("--shaping-until", type=float, default=.6)
    t.add_argument("--stuck", type=float, default=.01)
    t.add_argument("--approach-floor", type=float, default=0., help="approach shaping never decays below this")
    t.add_argument("--spin", type=float, default=0., help="cost per radian turned beyond 1.5 rad/s while searching")
    t.add_argument("--loop", type=float, default=0., help="cost per decision after 3 s of travel that went nowhere")
    t.add_argument("--wall", type=float, default=0., help="cost per decision walking forward into a wall")
    t.add_argument("--idle", type=float, default=0., help="cost per decision after 5 s without noticing an enemy")
    t.add_argument("--respawn-refind", type=float, default=0., help="per-seat reward for finding the same rival after a real respawn in 1v1")
    t.add_argument("--refind", type=float, default=0., help="reward for finding a lost enemy again (after 1 s without contact, "
                   "the enemy having moved 2 m; at most twice a life)")
    t.add_argument("--far-encounter", type=float, default=0., help="share of matches that start 30-60 m apart in sight "
                   "of each other (long-range sightings)")
    t.add_argument("--lost-contact", type=float, default=0., help="share of 1v1 matches that start in sight, the rival then "
                   "walking out of view and waiting nearby")
    t.add_argument("--pursuit", type=float, default=0., help="potential shaping toward where the enemy was last seen while "
                   "it is out of sight (route length along the memory input)")
    t.add_argument("--observe-lanes", type=int, default=0, help="opening lanes: a match's first approach follows one of "
                   "this many map routes, drawn at random (exported as observe.lanes)")
    t.add_argument("--spawn-review", type=float, default=0., help="minimum share of rollout matches reserved for ordinary "
                   "spawn starts without opening lanes (training only; the exported observation options are unchanged)")
    t.add_argument("--match-memory", action="store_true", help="remember the last enemy sighting across deaths "
                   "(exported as observe.memory)")
    t.add_argument("--weapon", type=float, default=0., help="potential shaping: cost while an enemy is noticed and the held weapon is wrong for the range")
    t.add_argument("--self-harm", type=float, help="cost per point of damage from one's own frag (defaults to --taken)")
    t.add_argument("--climb", type=float, default=0., help="ledge drill: potential for standing on the ledge's upper level")
    t.add_argument("--play-routes", type=float, default=0., help="chance per life of a flank route at play time (and in training)")
    t.add_argument("--opening-fork", type=float, default=0., help="maximum reward per normal opening for entering the drawn alternative branch; 0 disables")
    t.add_argument("--route", type=float, default=0., help="reward per 80 m of progress along the route plan the route input follows (a flank through its waypoint, or a non-shortest opening lane)")
    t.add_argument("--flank-bonus", type=float, default=0., help="reward for reaching a planned flank waypoint before noticing an enemy")
    t.add_argument("--kill", type=float, default=1.)
    t.add_argument("--death", type=float, default=1.)
    t.add_argument("--dealt", type=float, default=.003)
    t.add_argument("--taken", type=float, default=.002)
    t.add_argument("--midfight-smoke", type=float, default=0., help="share of ordinary unreserved games to try a mid-route smoke intervention")
    t.add_argument("--smoke", type=float, default=0., help="share of matches that start beside a fresh smoke")
    t.add_argument("--loadout", type=float, default=0., help="share of matches that start in a fight with the wrong weapon held")
    t.add_argument("--ledge", type=float, default=0., help="share of matches that start below a ledge a jump would climb, rival above it")
    t.add_argument("--encounter-floor", type=float, default=0.)
    t.add_argument("--aim", type=float, default=.4)
    t.add_argument("--on-target", type=float, default=.02)
    t.add_argument("--encounter", type=float, default=.6, help="initial share of matches that start in sight of the rival")
    t.add_argument("--encounter-until", type=float, default=.5)
    t.add_argument("--aim-std", type=float, default=.15)
    t.add_argument("--move-std", type=float, default=.4)
    t.add_argument("--opponent", action="append", default=[])
    t.add_argument("--live-exchange", action="store_true", help="rehearse natural mid-route encounters against a neural rival sampled at contact")
    t.add_argument("--practice-opponent", help="a frozen policy for one mirrored pair of ordinary training starts per batch")
    t.add_argument("--eval-every", type=int, default=25)
    t.add_argument("--eval-matches", type=int, default=18)
    t.add_argument("--eval-seconds", type=int, default=120)
    t.add_argument("--eval-greedy", action="store_true")
    t.add_argument("--snapshot-every", type=int, default=20)
    t.add_argument("--keep-snapshots", type=int, default=6)
    t.add_argument("--save-every", type=int, default=10)
    t.add_argument("--seed", type=int, default=7)
    t.add_argument("--device", default="auto")
    t.add_argument("--critic-warmup", type=int, default=0, help="iterations that train only the critic (after --init)")
    t.add_argument("--start-iteration", type=int, default=0, help="with --init: iteration the schedules continue from")
    t.add_argument("--horizon", type=int, help="iterations over which the learning rate anneals and shaping and the "
                   "encounter curriculum fade; later iterations hold the final values (default: --iterations)")
    t.add_argument("--lr-floor", type=float, default=.1, help="learning-rate scale at the end of the cosine schedule")
    t.add_argument("--budget-minutes", type=float, default=0, help="save and stop after this much training time")
    t.add_argument("--reset-keys", default="", help="comma-separated logit indices to re-initialize after loading (7 ability, 10 throw)")
    t.add_argument("--reset-bias", type=float, default=-3.5)
    t.add_argument("--play-keys", type=int, default=0, help="BTN mask sampled at play time in exported policies (8 ability, 64 throw)")
    t.add_argument("--play-thresholds", default="", help="cut-offs for --play-keys instead of sampling, e.g. ability=.09,throw=.2")
    t.add_argument("--play-slot", type=float, default=0., help="switch weapon slots at play time once the likeliest other slot passes this")
    t.add_argument("--reset-slots-once", action="store_true", help="retain a previously initialized weapon head when resuming")
    t.add_argument("--reset-slots", type=float, default=0., help="restart the weapon slot outputs as 'keep the held slot' with this margin")
    t.add_argument("--slot-bonus", type=float, default=0., help="annealed logit bonus for a slot that plausibly suits the moment better")
    t.add_argument("--throw-bonus", type=float, help="annealed logit bonus for a fitting throw (defaults to --key-bonus)")
    t.add_argument("--head-scale", type=float, default=1., help="train the throw and weapon-slot outputs this many times faster")
    t.add_argument("--jump-bonus", type=float, default=0., help="annealed logit bonus for jumping at a climbable ledge while not moving forward")
    t.add_argument("--scale-jump", action="store_true", help="train the jump output with --head-scale as well")
    t.add_argument("--key-bonus", type=float, default=0., help="annealed logit bonus for contextual ability/throw tries")
    t.add_argument("--key-bonus-from", type=int, default=0)
    t.add_argument("--key-bonus-until", type=int, default=0)
    d = sub.add_parser("distill")
    d.add_argument("--teacher", required=True)
    d.add_argument("--output", required=True)
    d.add_argument("--rounds", type=int, default=12)
    d.add_argument("--workers", type=int, default=7)
    d.add_argument("--epochs", type=int, default=12)
    d.add_argument("--interval", type=int, default=6)
    d.add_argument("--context", type=int, default=6)
    d.add_argument("--width", type=int, default=64)
    d.add_argument("--heads", type=int, default=4)
    d.add_argument("--layers", type=int, default=2)
    d.add_argument("--ff", type=int, default=128)
    d.add_argument("--seed", type=int, default=11)
    d.add_argument("--reuse", action="store_true", help="refit from the recorded rows in the output directory")
    d.add_argument("--soft", action="store_true", help="match the teacher's key and slot probabilities instead of its greedy choices")
    d.add_argument("--noise", type=float, default=0., help="share of matches where the acting policy samples like a training rollout")
    d.add_argument("--axis-std", default=".05,.05,.3,.3", help="axis noise for --noise matches (aim yaw, aim pitch, move x, move z)")
    d.add_argument("--axes-weight", type=float, default=4., help="weight of the camera and movement error in the loss")
    d.add_argument("--dagger", type=int, default=0, help="iterations in which the student acts and the teacher labels")
    d.add_argument("--dagger-rounds", type=int, default=8)
    d.add_argument("--dagger-epochs", type=int, default=6)
    d.add_argument("--dagger-lr", type=float, default=3e-4)
    e = sub.add_parser("export")
    e.add_argument("checkpoint")
    e.add_argument("output")
    e.add_argument("--play-keys", type=int, default=0, help="override the trained play keys (BTN mask)")
    e.add_argument("--play-thresholds", default="", help="cut-offs for the play keys, e.g. ability=.09,throw=.2")
    e.add_argument("--play-slot", type=float, default=0., help="weapon slot cut-off at play time")
    e.add_argument("--play-routes", type=float, help="override the chance per life of a flank route at play time")
    e.add_argument("--play-sample", action="store_true")
    e.add_argument("--play-std", type=float, default=.1)
    e.add_argument("--release", type=int, help="release number within version 5 (a newer release replaces an older one)")
    e.add_argument("--like", help="published policy to succeed: copy its play mode and number this export one release later")
    g = sub.add_parser("gate", help="release gate: candidate against the live release, then the rule bots")
    g.add_argument("--candidate", required=True)
    g.add_argument("--live", required=True)
    g.add_argument("--report", required=True)
    g.add_argument("--pairs", type=int, default=72, help="mirrored pairs against the live release (two legs each)")
    g.add_argument("--min-legs", type=int, default=72)
    g.add_argument("--alpha", type=float, default=.05, help="one-sided sign-test level for beating the live release")
    g.add_argument("--bot-pairs", type=int, default=36, help="mirrored pairs against each rule bot, for both policies")
    g.add_argument("--ground-tolerance", type=float, default=.05,
                   help="largest allowed drop of the candidate's score against a rule bot, relative to the live release")
    g.add_argument("--audit-matches", type=int, default=36, help="behaviour audit matches per policy (0 skips the audit)")
    g.add_argument("--audit-smoke", type=int, default=120, help="behaviour audit smoke-edge duels per policy")
    g.add_argument("--route-runs", type=int, default=4, help="route audit matches per map and side (0 skips it)")
    g.add_argument("--seconds", type=int, default=120)
    g.add_argument("--workers", type=int, default=4)
    g.add_argument("--seed", type=int, default=424242)
    args = p.parse_args()
    if args.command == "train":
        train(args)
    elif args.command == "gate":
        gate(args)
    elif args.command == "distill":
        distill(args)
    else:
        export(args)


if __name__ == "__main__":
    main()
