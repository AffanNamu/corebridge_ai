"""Loss curves: what a training run learned, step by step, and how it scores on examples it never trained on.

Every run now keeps a small held-out set (``ARO_EVAL_SHARE`` of the data, at most ``ARO_EVAL_MAX`` examples, the
same examples for the same data) and writes, next to its adapter:

    loss_curve.jsonl   one line per log event while training: step, epoch, loss, eval_loss, learning_rate
    loss_curve.svg     the curve as a picture (training loss and held-out loss against step)

``train_loss`` alone is an average over the whole run on the training data, so it can't show whether a run is still
improving or has started memorising; the held-out loss can.

    python -m aro_training.curve outputs/aro-1.5/run-20261207-0900          # redraw one run's SVG
    python -m aro_training.curve --history outputs                          # every run's final losses, oldest first
    python -m aro_training.curve --history outputs --svg trend.svg          # the same as a chart
"""

from __future__ import annotations

import argparse
import hashlib
import json
import math
import os
from collections.abc import Iterable
from html import escape
from pathlib import Path
from typing import Any

CURVE_FILE = "loss_curve.jsonl"
CURVE_SVG = "loss_curve.svg"
FIELDS = ("step", "epoch", "loss", "eval_loss", "learning_rate")


# ------------------------------------------------------------------ held-out split

def _key(example: dict[str, Any]) -> str:
    return hashlib.sha256(json.dumps(example.get("messages", example), sort_keys=True, ensure_ascii=False).encode()).hexdigest()


def holdout_size(n: int, share: float | None = None, cap: int | None = None) -> int:
    """How many of n examples to hold out: none for tiny sets, else share·n, between 20 and cap."""
    share = float(os.environ.get("ARO_EVAL_SHARE", "0.03")) if share is None else share
    cap = int(os.environ.get("ARO_EVAL_MAX", "200")) if cap is None else cap
    if share <= 0 or cap <= 0 or n < 100:
        return 0
    return max(20, min(cap, round(n * share)))


def split_holdout(examples: list[dict[str, Any]], share: float | None = None, cap: int | None = None
                  ) -> tuple[list[dict[str, Any]], list[dict[str, Any]]]:
    """(train, held_out). Chosen by a hash of each example, so the same data always gives the same held-out set and
    curves from different runs on the same data compare fairly. Order of the training examples is kept."""
    k = holdout_size(len(examples), share, cap)
    if not k:
        return list(examples), []
    ranked = sorted(range(len(examples)), key=lambda i: _key(examples[i]))
    held = set(ranked[:k])
    return [e for i, e in enumerate(examples) if i not in held], [examples[i] for i in sorted(held)]


def eval_steps(train_examples: int, batch: int, grad_accum: int, epochs: float, points: int = 8) -> int:
    """Evaluate about `points` times per run, whatever its length."""
    total = max(1, math.ceil(train_examples / max(1, batch * grad_accum)) * max(1, math.ceil(epochs)))
    return max(1, math.ceil(total / points))


# ------------------------------------------------------------------ recording

def record(logs: dict[str, Any], step: int, epoch: float | None) -> dict[str, Any] | None:
    """One curve point from a Trainer log event, or None when it holds neither loss."""
    point: dict[str, Any] = {"step": step}
    if epoch is not None:
        point["epoch"] = round(float(epoch), 4)
    for f in ("loss", "eval_loss", "learning_rate"):
        v = logs.get(f)
        if isinstance(v, (int, float)) and math.isfinite(v):
            point[f] = float(v)
    return point if "loss" in point or "eval_loss" in point else None


def append(path: Path, point: dict[str, Any]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.open("a", encoding="utf-8") as f:
        f.write(json.dumps(point) + "\n")


def load(path: Path) -> list[dict[str, Any]]:
    """The points of a curve file. After a resumed run, a step logged twice keeps its last value."""
    if not path.exists():
        return []
    by_key: dict[tuple[int, int], dict[str, Any]] = {}
    for line in path.read_text(encoding="utf-8").splitlines():
        if not line.strip():
            continue
        try:
            p = json.loads(line)
        except json.JSONDecodeError:
            continue  # a line cut short when the pod stopped
        kind = 1 if "eval_loss" in p else 0  # at the same step: the training loss, then the held-out loss
        by_key[(int(p.get("step", 0)), kind)] = p
    return [by_key[k] for k in sorted(by_key)]


def callback(path: Path):
    """A transformers TrainerCallback that appends every logged loss to `path` as training goes."""
    from transformers import TrainerCallback

    class LossCurve(TrainerCallback):
        def on_log(self, args, state, control, logs=None, **kwargs):
            if state.is_world_process_zero and logs:
                p = record(logs, state.global_step, state.epoch)
                if p:
                    append(path, p)

    return LossCurve()


def summary(points: list[dict[str, Any]]) -> dict[str, Any]:
    """First, last and best losses, for the run's manifest."""
    train = [p["loss"] for p in points if "loss" in p]
    ev = [p for p in points if "eval_loss" in p]
    out: dict[str, Any] = {"points": len(points)}
    if train:
        tail = train[-max(1, len(train) // 10):]  # the end of the run, smoothed: the last tenth of the logged losses
        out.update(first_loss=round(train[0], 4), last_loss=round(sum(tail) / len(tail), 4), min_loss=round(min(train), 4))
    if ev:
        best = min(ev, key=lambda p: p["eval_loss"])
        out.update(first_eval_loss=round(ev[0]["eval_loss"], 4), eval_loss=round(ev[-1]["eval_loss"], 4),
                   best_eval_loss=round(best["eval_loss"], 4), best_eval_step=best["step"])
        out["overfitting"] = len(ev) >= 3 and ev[-1]["eval_loss"] > best["eval_loss"] * 1.05
    return out


# ------------------------------------------------------------------ drawing (no plotting library needed)

def _ticks(top: float, n: int = 4) -> list[float]:
    """Round tick values from 0 to at least `top` (0, 0.5, 1.0 … not 0, 0.62, 1.25)."""
    if top <= 0:
        return [0.0, 1.0]
    step = _nice_max(top / n)
    return [round(step * i, 10) for i in range(math.ceil(top / step - 1e-9) + 1)]


def _fmt(v: float) -> str:
    return f"{v:.2f}".rstrip("0").rstrip(".") if v < 10 else f"{v:,.0f}"


def _nice_max(v: float) -> float:
    if v <= 0:
        return 1.0
    mag = 10 ** math.floor(math.log10(v))
    for m in (1, 1.2, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10):
        if m * mag >= v:
            return m * mag
    return 10 * mag


def _smooth(values: list[float], window: int) -> list[float]:
    if window <= 1:
        return values
    out, run = [], 0.0
    for i, v in enumerate(values):
        run += v
        if i >= window:
            run -= values[i - window]
        out.append(run / min(i + 1, window))
    return out


def svg(points: list[dict[str, Any]], title: str, subtitle: str = "") -> str:
    """Training loss (thin, raw; thick, smoothed) and held-out loss (dots) against step."""
    w, h, left, right, top, bottom = 760, 380, 64, 24, 78, 52
    train = [(p["step"], p["loss"]) for p in points if "loss" in p]
    ev = [(p["step"], p["eval_loss"]) for p in points if "eval_loss" in p]
    allp = train + ev
    head = (f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {w} {h}" font-family="system-ui,sans-serif" '
            f'font-size="12" role="img" aria-label="{escape(title)}"><rect width="{w}" height="{h}" fill="#fff"/>'
            f'<text x="20" y="30" font-size="17" font-weight="600" fill="#1a1a1a">{escape(title)}</text>'
            f'<text x="20" y="52" fill="#5c5c5c">{escape(subtitle)}</text>')
    if not allp:
        return head + f'<text x="{w / 2}" y="{h / 2}" text-anchor="middle" fill="#5c5c5c">No losses logged yet</text></svg>'
    max_step = max(s for s, _ in allp) or 1
    yt = _ticks(max(v for _, v in allp) * 1.05)
    xt = _ticks(max_step, 5)
    ymax, max_step = yt[-1], xt[-1]
    pw, ph = w - left - right, h - top - bottom
    x = lambda s: left + s / max_step * pw
    y = lambda v: top + ph - v / ymax * ph
    parts = [head]
    for v in yt:
        parts.append(f'<line x1="{left}" x2="{w - right}" y1="{y(v):.1f}" y2="{y(v):.1f}" stroke="#e6e6e6"/>'
                     f'<text x="{left - 8}" y="{y(v) + 4:.1f}" text-anchor="end" fill="#5c5c5c">{_fmt(v)}</text>')
    for s in xt:
        parts.append(f'<text x="{x(s):.1f}" y="{h - bottom + 18}" text-anchor="middle" fill="#5c5c5c">{_fmt(s)}</text>')
    parts.append(f'<text x="{left + pw / 2}" y="{h - 10}" text-anchor="middle" fill="#5c5c5c">training step</text>')
    if train:
        raw = " ".join(f"{x(s):.1f},{y(v):.1f}" for s, v in train)
        parts.append(f'<polyline points="{raw}" fill="none" stroke="#9db9e8" stroke-width="1"/>')
        sm = _smooth([v for _, v in train], max(1, len(train) // 15))
        line = " ".join(f"{x(s):.1f},{y(v):.1f}" for (s, _), v in zip(train, sm))
        parts.append(f'<polyline points="{line}" fill="none" stroke="#2a6fd6" stroke-width="2.5"/>')
    if ev:
        if len(ev) > 1:
            parts.append('<polyline points="' + " ".join(f"{x(s):.1f},{y(v):.1f}" for s, v in ev)
                         + '" fill="none" stroke="#d9730d" stroke-width="1.5" stroke-dasharray="4 3"/>')
        for s, v in ev:
            parts.append(f'<circle cx="{x(s):.1f}" cy="{y(v):.1f}" r="4" fill="#d9730d"><title>step {s}: held-out loss {v:.3f}</title></circle>')
    lx = w - right - 300
    parts.append(f'<line x1="{lx}" x2="{lx + 22}" y1="66" y2="66" stroke="#2a6fd6" stroke-width="2.5"/>'
                 f'<text x="{lx + 28}" y="70" fill="#1a1a1a">training loss (smoothed)</text>')
    if ev:
        parts.append(f'<circle cx="{lx + 180}" cy="66" r="4" fill="#d9730d"/><text x="{lx + 190}" y="70" fill="#1a1a1a">held-out loss</text>')
    return "".join(parts) + "</svg>"


def write_svg(run_dir: Path, model: str = "") -> Path:
    run_dir = Path(run_dir)
    points = load(run_dir / CURVE_FILE)
    s = summary(points)
    bits = []
    if "last_loss" in s:
        bits.append(f"training loss {s['first_loss']:.2f} → {s['last_loss']:.2f}")
    if "eval_loss" in s:
        bits.append(f"held-out {s['first_eval_loss']:.2f} → {s['eval_loss']:.2f}")
    title = f"{model or run_dir.parent.name}: {', '.join(bits) or 'loss curve'}"
    out = run_dir / CURVE_SVG
    out.write_text(svg(points, title, f"{run_dir.name} · loss per training step; lower is better"), encoding="utf-8")
    return out


# ------------------------------------------------------------------ across runs

def history(outputs: Path) -> list[dict[str, Any]]:
    """Every finished run under outputs/<model>/<run>/adapter/aro_manifest.json, oldest first."""
    rows = []
    for m in sorted(Path(outputs).glob("*/*/adapter/aro_manifest.json")):
        try:
            d = json.loads(m.read_text(encoding="utf-8"))
        except (OSError, json.JSONDecodeError):
            continue
        rows.append({"model": d.get("model_id", m.parts[-4]), "run": m.parts[-3], "at": d.get("created_at", ""),
                     "examples": d.get("examples"), "train_loss": d.get("train_loss"),
                     "eval_loss": (d.get("curve") or {}).get("eval_loss")})
    return sorted(rows, key=lambda r: (r["at"], r["model"]))


def history_table(rows: Iterable[dict[str, Any]]) -> str:
    rows = list(rows)
    if not rows:
        return "No finished runs."
    f = lambda v: "—" if v is None else f"{v:.3f}"
    lines = ["| When (UTC) | Model | Run | Examples | Training loss | Held-out loss |", "|---|---|---|---|---|---|"]
    lines += [f"| {r['at'][:16]} | {r['model']} | {r['run']} | {r['examples'] or '—'} | {f(r['train_loss'])} | {f(r['eval_loss'])} |"
              for r in rows]
    return "\n".join(lines)


def history_svg(rows: list[dict[str, Any]]) -> str:
    """Each model's training loss (solid) and held-out loss (dashed) per run, oldest run on the left."""
    rows = [r for r in rows if r.get("train_loss") is not None or r.get("eval_loss") is not None]
    runs = sorted({r["at"] for r in rows})
    palette = ["#2a6fd6", "#d9730d", "#2e9e6a", "#8a4fd6", "#c0392b", "#5c5c5c"]
    models = sorted({r["model"] for r in rows})
    pts = [(r["at"], r["model"], k, r[k]) for r in rows for k in ("train_loss", "eval_loss") if r.get(k) is not None]
    w, h, left, right, top, bottom = 760, 400, 64, 24, 96, 56
    head = (f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {w} {h}" font-family="system-ui,sans-serif" '
            'font-size="12" role="img" aria-label="ARO training loss per run"><rect width="760" height="400" fill="#fff"/>'
            '<text x="20" y="30" font-size="17" font-weight="600" fill="#1a1a1a">ARO training loss per run</text>'
            '<text x="20" y="52" fill="#5c5c5c">Solid: training loss. Dashed: held-out loss. Compare runs of the same model only.</text>')
    if not pts:
        return head + '<text x="380" y="220" text-anchor="middle" fill="#5c5c5c">No finished runs</text></svg>'
    yt = _ticks(max(v for *_, v in pts) * 1.1)
    ymax = yt[-1]
    pw, ph = w - left - right, h - top - bottom
    x = lambda at: left + (runs.index(at) + 0.5) / len(runs) * pw
    y = lambda v: top + ph - v / ymax * ph
    parts = [head]
    for v in yt:
        parts.append(f'<line x1="{left}" x2="{w - right}" y1="{y(v):.1f}" y2="{y(v):.1f}" stroke="#e6e6e6"/>'
                     f'<text x="{left - 8}" y="{y(v) + 4:.1f}" text-anchor="end" fill="#5c5c5c">{_fmt(v)}</text>')
    for at in runs:
        parts.append(f'<text x="{x(at):.1f}" y="{h - bottom + 18}" text-anchor="middle" fill="#5c5c5c">{escape(at[5:16].replace("T", " "))}</text>')
    for mi, m in enumerate(models):
        c = palette[mi % len(palette)]
        for k, dash in (("train_loss", ""), ("eval_loss", ' stroke-dasharray="5 4"')):
            series = [(r["at"], r[k]) for r in rows if r["model"] == m and r.get(k) is not None]
            if len(series) > 1:
                parts.append(f'<polyline points="{" ".join(f"{x(a):.1f},{y(v):.1f}" for a, v in series)}" fill="none" stroke="{c}" stroke-width="2"{dash}/>')
            for a, v in series:
                parts.append(f'<circle cx="{x(a):.1f}" cy="{y(v):.1f}" r="4" fill="{c}"><title>{escape(m)}, {escape(a[:16])}: '
                             f'{"training" if k == "train_loss" else "held-out"} loss {v:.3f}</title></circle>')
        lx = 20 + (mi % 4) * 180
        ly = 72 + (mi // 4) * 16
        parts.append(f'<circle cx="{lx + 5}" cy="{ly - 4}" r="5" fill="{c}"/><text x="{lx + 15}" y="{ly}" fill="#1a1a1a">{escape(m)}</text>')
    return "".join(parts) + "</svg>"


def main() -> None:
    ap = argparse.ArgumentParser(description="ARO loss curves")
    ap.add_argument("run", nargs="?", help="A run directory (outputs/<model>/<run>): redraw its loss_curve.svg")
    ap.add_argument("--history", metavar="OUTPUTS", help="List every finished run's losses under this directory")
    ap.add_argument("--svg", metavar="FILE", help="With --history: also draw the trend to this SVG file")
    a = ap.parse_args()
    if a.history:
        rows = history(Path(a.history))
        print(history_table(rows))
        if a.svg:
            Path(a.svg).write_text(history_svg(rows), encoding="utf-8")
            print(f"Wrote {a.svg}")
    elif a.run:
        print(f"Wrote {write_svg(Path(a.run))}")
    else:
        ap.error("give a run directory or --history")


if __name__ == "__main__":
    main()
