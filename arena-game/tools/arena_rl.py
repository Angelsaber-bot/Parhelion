"""Self-play PPO for the version 5 Arena policy ("learned-input-v2").

Rollouts run in Node workers on the real shared simulation (scripts/arena-rl/worker.ts), so the
actor sees exactly the observations the game computes. The learner trains:

* the actor: the small causal transformer the game runs (shared/neuralPolicy.ts), exported as JSON;
* a privileged critic used only in training: the actor observation plus true enemy state,
  with a categorical HL-Gauss value head (Farebrother et al., ICML 2024);
* against a prioritized league (PFSP, as in AlphaStar): itself, frozen snapshots, the rule-based
  bots and earlier released policies.
"""
import argparse
import json
import math
import os
import random
import subprocess
import sys
import threading
import time
from pathlib import Path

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
    """Mirror of shared/neuralPolicy.ts. Keep every operation in step with the JavaScript runtime."""

    def __init__(self, features, context, width, heads, layers, ff, aim_std=.15, move_std=.4):
        super().__init__()
        self.shape = dict(features=features, context=context, width=width, heads=heads, layers=layers, ff=ff)
        self.embed = nn.Linear(features, width)
        self.position = nn.Parameter(torch.randn(context, width) * .02)
        self.layers = nn.ModuleList(Block(width, heads, ff) for _ in range(layers))
        self.norm = nn.LayerNorm(width, eps=1e-5)
        self.out = nn.Linear(width, OUTPUTS)
        # Wide and deep: a linear path from the newest observation, so reflexes such as turning
        # toward a seen target are easy to represent. The runtime adds it after the transformer.
        self.skip = nn.Linear(features, OUTPUTS, bias=False)
        nn.init.zeros_(self.skip.weight)
        # Exploration noise of the four camera/movement axes, in pre-tanh units.
        # Aim needs fine noise (a target at 10 m spans about 0.03 rad); movement can explore widely.
        self.log_std = nn.Parameter(torch.tensor([aim_std, aim_std, move_std, move_std]).log())
        with torch.no_grad():
            self.out.weight.mul_(.1)
            self.out.bias.zero_()
            self.out.bias[4:11] = -4.    # jump, dash, ability, reload, crouch and throw start rare
            self.out.bias[4] = -.5       # the trigger starts at about 40%
            self.out.bias[11] = 5.       # start on the first weapon instead of swapping every decision

    def forward(self, windows):
        x = self.embed(windows) + self.position
        for layer in self.layers:
            x = layer(x)
        return self.out(self.norm(x[:, -1])) + self.skip(windows[:, -1])

    def export(self, rules, interval, play=None, digits=None):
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

        model = {
            "version": 5, "controller": "learned-input-v2", "rulesVersion": rules, "interval": interval,
            "context": self.shape["context"], "width": self.shape["width"], "heads": self.shape["heads"],
            "embed": lin(self.embed), "position": values(self.position),
            "layers": [{"norm1": nrm(l.norm1), "qkv": lin(l.qkv), "attn": lin(l.attn), "norm2": nrm(l.norm2),
                        "up": lin(l.up), "down": lin(l.down)} for l in self.layers],
            "norm": nrm(self.norm), "out": lin(self.out), "skip": {"weight": values(self.skip.weight)},
        }
        if play:
            model["play"] = play
        return model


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
ABILITY_READY_OBS, UTILITY_READY_OBS = 76, 79  # V5_FEATURES 'ability.ready', 'utility.ready'


def exploration_logits(logits, obs, bonus=0.):
    """Mirror of explorationLogits in scripts/arena-rl/env.ts: an additive, annealed bonus for trying the
    ability (ready, enemy noticed) and a throw (ready, enemy 8 m or more away). Gradients reach the logits."""
    if not bonus:
        return logits
    contact = obs[:, 0] > 0
    ability = (contact & (obs[:, ABILITY_READY_OBS] > 0)).to(logits.dtype) * bonus
    throw = (contact & (obs[:, UTILITY_READY_OBS] > 0) & (obs[:, 3] * 45 >= 8)).to(logits.dtype) * bonus
    extra = torch.zeros_like(logits)
    extra[:, ABILITY_KEY] = ability
    extra[:, THROW_KEY] = throw
    return logits + extra


def reset_keys(actor, keys, bias):
    """Give keys the policy has learned never to press a small, state-independent probability again, so
    self-play can find where they pay off. Clamped floors cannot do this: they pass no gradient below them."""
    with torch.no_grad():
        for k in keys:
            actor.out.weight[k].zero_()
            actor.out.bias[k] = bias
            actor.skip.weight[k].zero_()


def distributions(logits, log_std, obs, bonus=0.):
    logits = exploration_logits(logits, obs, bonus)
    return (Normal(logits[:, :4], log_std.exp().expand_as(logits[:, :4])), Bernoulli(logits=logits[:, 4:11]),
            Categorical(logits=logits[:, 11:14]))


def log_prob(parts, act):
    axes, keys, slot = parts
    return axes.log_prob(act[:, :4]).sum(-1) + keys.log_prob(act[:, 4:11]).sum(-1) + slot.log_prob(act[:, 11].long())


def entropy(parts):
    axes, keys, slot = parts
    return axes.entropy().sum(-1), keys.entropy().sum(-1) + slot.entropy()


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
        names = list(self.entries)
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


def match_specs(rng, league, count, seconds, encounter=0., smoke=0.):
    specs = []
    for _ in range(count):
        name, opponent = league.pick(rng)
        layout = rng.choices(["1v1", "2v2", "1v2"], [.45, .45, .1])[0]
        team = rng.choice(["A", "B"])
        full = rng.random() < .25
        clock = MATCH_TICKS if full else rng.randint(seconds * 60, MATCH_TICKS)
        smoked = rng.random() < smoke
        close = smoked or rng.random() < encounter
        # Encounter starts are short: the first engagement is what they are for.
        specs.append({"map": rng.choice(MAPS), "layout": layout, "team": team, "seconds": max(20, seconds // 3) if close else seconds,
                      "clockStart": clock, "seed": rng.randrange(2**31), "opponent": opponent, "opponentName": name,
                      "encounter": close, **({"smoke": rng.choice(["edge", "edge", "between"])} if smoked else {})})
    return specs


def evaluate(workers, policy_path, axis_std, opponents, rng, per_opponent, seconds, sample):
    """Mirrored seats on every map: both sides, 1v1 and 2v2."""
    report = {}
    for name, spec in opponents.items():
        specs = []
        for i in range(per_opponent):
            m = MAPS[i % len(MAPS)]
            layout = "1v1" if (i // len(MAPS)) % 2 == 0 else "2v2"
            seed = rng.randrange(2**31)
            for team in ("A", "B"):
                specs.append({"map": m, "layout": layout, "team": team, "seconds": seconds, "clockStart": MATCH_TICKS,
                              "seed": seed, "opponent": spec, "opponentName": name})
        chunks = [specs[i::len(workers)] for i in range(len(workers))]
        commands = [{"cmd": "eval", "policy": str(policy_path), "axisStd": axis_std, "matches": c, "sample": sample}
                    for c in chunks if c]
        results = [r for reply in parallel(workers, commands) for r in reply["results"]]
        wins = sum(r["margin"] > 0 for r in results)
        losses = sum(r["margin"] < 0 for r in results)
        mine = {k: sum(r["mine"][k] for r in results) for k in results[0]["mine"]}
        theirs = {k: sum(r["theirs"][k] for r in results) for k in results[0]["theirs"]}
        moving = sum(r["moving"] for r in results)
        stuck = sum(r["stuck"] for r in results)
        report[name] = {
            "games": len(results), "wins": wins, "draws": len(results) - wins - losses, "losses": losses,
            "score": round((wins + .5 * (len(results) - wins - losses)) / len(results), 3),
            "margin": round(sum(r["margin"] for r in results) / len(results), 2),
            "kd": round(mine["kills"] / max(1, mine["deaths"]), 2),
            "acc": round(mine["hits"] / max(1, mine["shots"]), 3), "oppAcc": round(theirs["hits"] / max(1, theirs["shots"]), 3),
            "stuck": round(stuck / max(1, stuck + moving), 3),
            "perMin": {k: round(sum(r.get(k, 0) for r in results) / max(1, sum(r["ticks"] for r in results) / 3600), 2)
                       for k in ("abilities", "throws", "swaps")},
            "1v1": round(sum((r["margin"] > 0) + .5 * (r["margin"] == 0) for r in results if r["layout"] == "1v1")
                         / max(1, sum(r["layout"] == "1v1" for r in results)), 3),
            "2v2": round(sum((r["margin"] > 0) + .5 * (r["margin"] == 0) for r in results if r["layout"] == "2v2")
                         / max(1, sum(r["layout"] == "2v2" for r in results)), 3),
        }
    return report


# ---------------------------------------------------------------- training
def train(args):
    torch.manual_seed(args.seed)
    rng = random.Random(args.seed)
    torch.set_num_threads(args.threads)
    run = Path(args.run).resolve()
    run.mkdir(parents=True, exist_ok=True)
    (run / "policies").mkdir(exist_ok=True)
    (run / "rollouts").mkdir(exist_ok=True)
    rules = rules_version()
    workers = [Worker(i) for i in range(args.workers)]
    info = workers[0].call({"cmd": "info"})
    features, priv = info["features"], info["priv"]
    actor = Actor(features, args.context, args.width, args.heads, args.layers, args.ff, args.aim_std, args.move_std)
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
    checkpoint = run / "checkpoint.pt"
    if args.resume and checkpoint.exists():
        state = torch.load(checkpoint, map_location="cpu", weights_only=False)
        actor.load_state_dict(state["actor"])
        critic.load_state_dict(state["critic"])
        opt_actor.load_state_dict(state["opt_actor"])
        opt_critic.load_state_dict(state["opt_critic"])
        start = state["iteration"]
        league.entries.update(state["league"])
        rng.setstate(state["rng"])
        print(f"resumed at iteration {start}", flush=True)
    elif args.init:
        state = torch.load(args.init, map_location="cpu", weights_only=False)
        actor.load_state_dict(state["actor"])
        critic.load_state_dict(state["critic"])
        with torch.no_grad():
            actor.log_std.copy_(torch.tensor([args.aim_std, args.aim_std, args.move_std, args.move_std]).log())
        print(f"initialized from {args.init}", flush=True)
    if args.reset_keys:
        reset_keys(actor, [int(k) for k in args.reset_keys.split(",")], args.reset_bias)
        for opt_state in opt_actor.state.values():
            for value in opt_state.values():
                if torch.is_tensor(value) and value.dim() >= 1 and value.shape[0] == OUTPUTS:
                    value[[int(k) for k in args.reset_keys.split(",")]] = 0
        print(f"re-initialized key outputs {args.reset_keys} to bias {args.reset_bias}", flush=True)
    device = torch.device(args.device if args.device != "auto" else ("mps" if torch.backends.mps.is_available() else "cpu"))
    actor.to(device)
    critic.to(device)
    for opt in (opt_actor, opt_critic):
        for st in opt.state.values():
            for k, v in st.items():
                if torch.is_tensor(v):
                    st[k] = v.to(device)
    behavior = Actor(features, args.context, args.width, args.heads, args.layers, args.ff).to(device).eval()
    log = (run / "log.jsonl").open("a")
    total_rows = 0
    t_start = time.time()

    def launch(iteration):
        """Export the current actor and start collecting with it in the background."""
        frac = iteration / max(1, args.iterations)
        shaping = max(0., 1 - frac / args.shaping_until)
        policy_path = run / "policies" / f"policy-{iteration}.json"
        policy_path.write_text(json.dumps(actor.export(rules, args.interval, play_mode(args))))
        job = {"iteration": iteration, "path": policy_path, "state": {k: v.detach().clone() for k, v in actor.state_dict().items()},
               "std": actor.log_std.exp().tolist(), "approach": args.approach * shaping}
        bonus = args.key_bonus * max(0., 1 - (iteration - args.key_bonus_from) / max(1, args.key_bonus_until - args.key_bonus_from)) \
            if args.key_bonus and iteration < args.key_bonus_until else 0.
        job["bonus"] = bonus
        rewards = {"approach": max(args.approach * shaping, args.approach_floor), "aim": args.aim * shaping, "onTarget": args.on_target * shaping,
                   "stuck": args.stuck, "spin": args.spin, "loop": args.loop, "wall": args.wall, "idle": args.idle,
                   "kill": args.kill, "death": args.death, "dealt": args.dealt, "taken": args.taken,
                   "keyBonus": bonus}
        encounter = args.encounter * max(0., 1 - frac / args.encounter_until)
        specs = match_specs(rng, league, args.workers * args.matches, args.seconds, max(encounter, args.encounter_floor), args.smoke)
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

    iteration = start
    pending = launch(start)
    try:
        for iteration in range(start, args.iterations):
            t0 = time.time()
            pending["thread"].join()
            if "error" in pending:
                raise pending["error"]
            job = pending
            frac = iteration / max(1, args.iterations)
            lr_scale = .1 + .9 * .5 * (1 + math.cos(math.pi * frac))
            for g in opt_actor.param_groups:
                g["lr"] = args.lr * lr_scale
            for g in opt_critic.param_groups:
                g["lr"] = args.critic_lr * lr_scale
            parts = [read_rollout(run / "rollouts" / f"i{iteration % 2}w{w}", features, priv) for w in range(args.workers)]
            results = [r for reply in job["replies"] for r in reply["results"]]
            evaluating = args.eval_every and (iteration + 1) % args.eval_every == 0
            # Keep the workers busy while the learner updates (one update of policy lag).
            if iteration + 1 < args.iterations and not evaluating:
                pending = launch(iteration + 1)
            for r in results:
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
                    old_logp[chunk] = log_prob(distributions(logits, behavior.log_std, obs_d[chunk], job["bonus"]), act_d[chunk])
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
                    parts_ = distributions(logits, actor.log_std, obs_d[mb], job["bonus"])
                    logp = log_prob(parts_, act_d[mb])
                    log_ratio = (logp - old_logp[mb]).clamp(-20, 20)
                    ratio = log_ratio.exp()
                    a = adv[mb]
                    a = (a - a.mean()) / (a.std() + 1e-8)
                    pg = -torch.min(ratio * a, ratio.clamp(1 - args.clip, 1 + args.clip) * a).mean()
                    ent_axes, ent_disc = entropy(parts_)
                    loss_pi = pg - args.ent * ent_disc.mean() - args.ent_axes * ent_axes.mean()
                    if iteration - start >= args.critic_warmup:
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
                "league": league.summary(),
            }
            policy_path = run / "policies" / f"policy-{iteration + 1}.json"
            policy_path.write_text(json.dumps(actor.export(rules, args.interval, play_mode(args))))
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
            if args.snapshot_every and (iteration + 1) % args.snapshot_every == 0:
                snap = run / "policies" / f"snapshot-{iteration + 1}.json"
                snap.write_text(policy_path.read_text())
                league.add(f"snapshot-{iteration + 1}", {"kind": "model", "path": str(snap), "sample": True})
                snaps = sorted((k for k in league.entries if k.startswith("snapshot-")), key=lambda k: int(k.split("-")[1]))
                for old in snaps[:-args.keep_snapshots]:
                    del league.entries[old]
            print(json.dumps(record), flush=True)
            log.write(json.dumps(record) + "\n")
            log.flush()
            for stale in (run / "policies").glob("policy-*.json"):
                if int(stale.stem.split("-")[1]) < iteration - 1:
                    stale.unlink(missing_ok=True)
            if (iteration + 1) % args.save_every == 0 or iteration + 1 == args.iterations:
                save(run, actor, critic, opt_actor, opt_critic, iteration + 1, league, rng, args)
                (run / "latest.json").write_text(json.dumps(actor.export(rules, args.interval, play_mode(args))))
            if (run / "stop").exists():
                print("stop requested", flush=True)
                break
            if evaluating and iteration + 1 < args.iterations:
                pending = launch(iteration + 1)
    finally:
        if pending and pending["thread"].is_alive():
            pending["thread"].join()
        save(run, actor, critic, opt_actor, opt_critic, iteration + 1, league, rng, args)
        for w in workers:
            w.close()


def play_mode(args):
    keys = getattr(args, "play_keys", 0)
    return {"axisStd": 0, "sample": False, "keys": keys} if keys else None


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
    """Kickstart: imitate a frozen earlier policy from the version 5 observations it was seen with."""
    torch.manual_seed(args.seed)
    rng = random.Random(args.seed)
    workers = [Worker(i) for i in range(args.workers)]
    features = workers[0].call({"cmd": "info"})["features"]
    teacher = str(Path(args.teacher).resolve())
    out = Path(args.output).resolve()
    out.parent.mkdir(parents=True, exist_ok=True)
    data = []

    def load_files():
        for w in range(args.workers):
            prefix = out.parent / f"distill-w{w}"
            if not Path(f"{prefix}.obs").exists():
                continue
            obs = torch.frombuffer(bytearray(Path(f"{prefix}.obs").read_bytes()), dtype=torch.float32).reshape(-1, features)
            logits = torch.frombuffer(bytearray(Path(f"{prefix}.logits").read_bytes()), dtype=torch.float32).reshape(-1, OUTPUTS)
            flags = torch.frombuffer(bytearray(Path(f"{prefix}.flags").read_bytes()), dtype=torch.uint8)
            data.append((obs, logits, flags))

    if args.reuse:
        for w in workers:
            w.close()
        for path in sorted(out.parent.glob("distill-r*-w*.obs")):
            prefix = str(path)[:-4]
            obs = torch.frombuffer(bytearray(Path(f"{prefix}.obs").read_bytes()), dtype=torch.float32).reshape(-1, features)
            logits = torch.frombuffer(bytearray(Path(f"{prefix}.logits").read_bytes()), dtype=torch.float32).reshape(-1, OUTPUTS)
            flags = torch.frombuffer(bytearray(Path(f"{prefix}.flags").read_bytes()), dtype=torch.uint8)
            data.append((obs, logits, flags))
        load_files() if not data else None
    else:
        try:
            for round_ in range(args.rounds):
                specs = []
                for _ in range(args.workers * 2):
                    kind = rng.random()
                    opponent = ({"kind": "scripted", "skill": "normal"} if kind < .4 else {"kind": "scripted", "skill": "sparring"}
                                if kind < .7 else {"kind": "model", "path": teacher})
                    specs.append({"map": rng.choice(MAPS), "layout": rng.choice(["1v1", "2v2"]), "team": rng.choice(["A", "B"]),
                                  "seconds": 60, "clockStart": MATCH_TICKS, "seed": rng.randrange(2**31), "opponent": opponent,
                                  "opponentName": "distill", "encounter": rng.random() < .4})
                commands = [{"cmd": "distill", "teacher": teacher, "interval": args.interval, "matches": specs[w::args.workers],
                             "out": str(out.parent / f"distill-r{round_}-w{w}")} for w in range(args.workers)]
                parallel(workers, commands)
                for w in range(args.workers):
                    prefix = out.parent / f"distill-r{round_}-w{w}"
                    obs = torch.frombuffer(bytearray(Path(f"{prefix}.obs").read_bytes()), dtype=torch.float32).reshape(-1, features)
                    logits = torch.frombuffer(bytearray(Path(f"{prefix}.logits").read_bytes()), dtype=torch.float32).reshape(-1, OUTPUTS)
                    flags = torch.frombuffer(bytearray(Path(f"{prefix}.flags").read_bytes()), dtype=torch.uint8)
                    data.append((obs, logits, flags))
                print(f"round {round_ + 1}/{args.rounds}: {sum(len(d[0]) for d in data)} rows", flush=True)
        finally:
            for w in workers:
                w.close()
    obs = torch.cat([d[0] for d in data])
    target = torch.cat([d[1] for d in data])
    flags = torch.cat([d[2] for d in data])
    # Every worker file starts with a fresh life, so window boundaries never cross files.
    index = window_index(flags, args.context)
    padded = torch.cat((obs, torch.zeros(1, features)))
    device = torch.device("mps" if torch.backends.mps.is_available() else "cpu")
    actor = Actor(features, args.context, args.width, args.heads, args.layers, args.ff).to(device)
    padded, index, target = padded.to(device), index.to(device), target.to(device)
    opt = torch.optim.Adam(actor.parameters(), lr=1e-3)
    n = len(obs)
    holdout = torch.arange(n, device=device)[torch.arange(n) % 10 == 0]
    train_rows = torch.arange(n, device=device)[torch.arange(n) % 10 != 0]

    def loss_fn(rows):
        logits = actor(padded[index[rows]])
        t = target[rows]
        axes = F.mse_loss(logits[:, :4].tanh(), t[:, :4].tanh())
        # The teacher played greedily: imitate the keys it actually pressed and the slot it actually held,
        # so the sampled student is not trigger-happy where the teacher only leaned toward firing.
        keys = F.binary_cross_entropy_with_logits(logits[:, 4:11], (t[:, 4:11] > 0).float())
        slot = F.cross_entropy(logits[:, 11:], t[:, 11:].argmax(-1))
        return axes * 4 + keys + slot * .5, axes

    for epoch in range(args.epochs):
        for g in opt.param_groups:
            g["lr"] = 1e-3 * .5 * (1 + math.cos(math.pi * epoch / args.epochs))
        for mb in train_rows[torch.randperm(len(train_rows), device=device)].split(2048):
            loss, _ = loss_fn(mb)
            opt.zero_grad(set_to_none=True)
            loss.backward()
            nn.utils.clip_grad_norm_(actor.parameters(), 1.)
            opt.step()
        with torch.no_grad():
            test, axes = loss_fn(holdout)
        print(f"epoch {epoch + 1}: holdout loss {test.item():.4f} axes mse {axes.item():.4f}", flush=True)
    actor.cpu()
    critic = Critic(features, 46)
    torch.save({"actor": actor.state_dict(), "critic": critic.state_dict(), "teacher": teacher, "rows": n}, out)
    print(f"saved {out} from {n} rows", flush=True)


def export(args):
    state = torch.load(args.checkpoint, map_location="cpu", weights_only=False)
    a = state["args"]
    actor = Actor(args.features, a["context"], a["width"], a["heads"], a["layers"], a["ff"])
    actor.load_state_dict(state["actor"])
    actor.eval()
    play = {"axisStd": args.play_std, "sample": True} if args.play_sample else None
    Path(args.output).write_text(json.dumps(actor.export(rules_version(), a["interval"], play, digits=6), separators=(",", ":")))
    print(f"exported iteration {state['iteration']} -> {args.output}")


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
    t.add_argument("--kill", type=float, default=1.)
    t.add_argument("--death", type=float, default=1.)
    t.add_argument("--dealt", type=float, default=.003)
    t.add_argument("--taken", type=float, default=.002)
    t.add_argument("--smoke", type=float, default=0., help="share of matches that start beside a fresh smoke")
    t.add_argument("--encounter-floor", type=float, default=0.)
    t.add_argument("--aim", type=float, default=.4)
    t.add_argument("--on-target", type=float, default=.02)
    t.add_argument("--encounter", type=float, default=.6, help="initial share of matches that start in sight of the rival")
    t.add_argument("--encounter-until", type=float, default=.5)
    t.add_argument("--aim-std", type=float, default=.15)
    t.add_argument("--move-std", type=float, default=.4)
    t.add_argument("--opponent", action="append", default=[])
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
    t.add_argument("--reset-keys", default="", help="comma-separated logit indices to re-initialize after loading (7 ability, 10 throw)")
    t.add_argument("--reset-bias", type=float, default=-3.5)
    t.add_argument("--play-keys", type=int, default=0, help="BTN mask sampled at play time in exported policies (8 ability, 64 throw)")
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
    e = sub.add_parser("export")
    e.add_argument("checkpoint")
    e.add_argument("output")
    e.add_argument("--features", type=int, default=103)
    e.add_argument("--play-sample", action="store_true")
    e.add_argument("--play-std", type=float, default=.1)
    args = p.parse_args()
    if args.command == "train":
        train(args)
    elif args.command == "distill":
        distill(args)
    else:
        export(args)


if __name__ == "__main__":
    main()
