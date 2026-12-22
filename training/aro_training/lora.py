"""Trains a LoRA in full 16-bit precision with plain transformers + PEFT, for base models that shouldn't be trained in 4-bit.

    ARO_FOUNDATION=afrique-4b python -m aro_training.lora --data data/next/train.jsonl --out outputs/next/run-1

What differs from train.py (Unsloth, 4-bit, Qwen3-4B):
  * every example is written by the model's own chat template exactly as the server writes it, tools included, and only the
    last answer is learned;
  * the run times its own first steps, works out the total time and price, and stops when that is over the limit
    (--max-hours, and ARO_GPU_PRICE in dollars an hour for the price);
  * the same code runs on a computer without a GPU with a tiny model, so tests/test_next.py checks it before any GPU is rented.
"""

from __future__ import annotations

import argparse
import json
import math
import os
import random
import time
from pathlib import Path
from typing import Any

from . import curve
from .foundations import Foundation, foundation
from .train import _filter_kwargs, latest_checkpoint, load_jsonl

TARGETS = ["q_proj", "k_proj", "v_proj", "o_proj", "gate_proj", "up_proj", "down_proj"]
EXIT_OVER_LIMIT = 3
IGNORE = -100


def encode(tokenizer: Any, example: dict[str, Any], max_tokens: int) -> dict[str, list[int]] | None:
    """Token ids and labels; None when the example is too long (cut answers would teach the model to stop halfway)."""
    messages, tools = example["messages"], example.get("tools") or None
    shared = {"tools": tools, "tokenize": False, "enable_thinking": False}
    prompt = tokenizer.apply_chat_template(messages[:-1], add_generation_prompt=True, **shared)
    whole = tokenizer.apply_chat_template(messages, add_generation_prompt=False, **shared).rstrip("\n")
    if not whole.startswith(prompt):
        raise ValueError(f"The chat template writes this example differently when it is answered: {example.get('source')}")
    ask = tokenizer(prompt, add_special_tokens=False)["input_ids"]
    answer = tokenizer(whole[len(prompt):], add_special_tokens=False)["input_ids"]
    if not answer or len(ask) + len(answer) > max_tokens:
        return None
    return {"input_ids": ask + answer, "labels": [IGNORE] * len(ask) + answer}


def encode_all(tokenizer: Any, examples: list[dict[str, Any]], max_tokens: int) -> tuple[list[dict[str, list[int]]], int]:
    rows = [r for e in examples if (r := encode(tokenizer, e, max_tokens))]
    return rows, len(examples) - len(rows)


def batches(rows: list[dict[str, list[int]]], max_batch_tokens: int, max_rows: int, seed: int) -> list[list[int]]:
    """Rows of similar length together, up to a number of tokens: short sentences go through many at a time."""
    rng = random.Random(seed)
    order = sorted(range(len(rows)), key=lambda i: (len(rows[i]["input_ids"]) + rng.randint(0, 24)))
    out: list[list[int]] = []
    now: list[int] = []
    longest = 0
    for i in order:
        n = max(longest, len(rows[i]["input_ids"]))
        if now and (n * (len(now) + 1) > max_batch_tokens or len(now) >= max_rows):
            out.append(now)
            now, n = [], len(rows[i]["input_ids"])
        now.append(i)
        longest = n
    if now:
        out.append(now)
    rng.shuffle(out)
    return out


def collate(rows: list[dict[str, list[int]]], pad: int) -> dict[str, Any]:
    import torch

    width = max(len(r["input_ids"]) for r in rows)
    fill = lambda key, value: torch.tensor([r[key] + [value] * (width - len(r["input_ids"])) for r in rows])
    return {"input_ids": fill("input_ids", pad), "labels": fill("labels", IGNORE),
            "attention_mask": torch.tensor([[1] * len(r["input_ids"]) + [0] * (width - len(r["input_ids"])) for r in rows])}


def projected_hours(step_times: list[float], steps_left: int, overhead: float = 1.08) -> float:
    """Hours still to go, from the middle step time (the first steps compile and are slow) and 8% for checks and saving."""
    middle = sorted(step_times)[len(step_times) // 2]
    return middle * steps_left * overhead / 3600


def time_guard(max_hours: float, price: float | None, sample: int = 25, skip: int = 5):
    """Measures `sample` steps, says how long the run will take and what it costs, and stops it when it is over the limit."""
    from transformers import TrainerCallback

    class TimeGuard(TrainerCallback):
        over_limit = False
        projection: dict[str, float] = {}

        def __init__(self) -> None:
            self.times: list[float] = []
            self.start = 0.0
            self.seen = 0

        def on_step_begin(self, args, state, control, **kwargs):
            self.start = time.perf_counter()

        def on_step_end(self, args, state, control, **kwargs):
            self.seen += 1
            if self.seen <= skip or self.projection:
                return
            self.times.append(time.perf_counter() - self.start)
            if len(self.times) < sample:
                return
            hours = projected_hours(self.times, state.max_steps - state.global_step)
            self.projection = {"hours": round(hours, 2), **({"dollars": round(hours * price, 2)} if price else {})}
            print(f"This run will take about {hours:.1f} hours" + (f", about ${hours * price:.2f} at ${price}/hour." if price else "."), flush=True)
            if hours > max_hours:
                print(f"That is over the limit of {max_hours} hours, so it stops here. Nothing was changed.", flush=True)
                self.over_limit = True
                control.should_training_stop = True
                control.should_save = False
                control.should_evaluate = False

    return TimeGuard()


def answer_loss(model: Any, inputs: dict[str, Any]) -> Any:
    """The mean loss over the answers' tokens.

    Only those tokens go through the output layer. It has about 248,000 entries, so scoring every token of a batch, question
    included, needs several times the memory of everything else: that alone can fill a 24 GB GPU.
    """
    from torch.nn.functional import cross_entropy

    inner = model.get_base_model() if hasattr(model, "get_base_model") else model
    hidden = inner.model(input_ids=inputs["input_ids"], attention_mask=inputs["attention_mask"], use_cache=False).last_hidden_state
    target = inputs["labels"][:, 1:]
    learn = target != IGNORE
    return cross_entropy(inner.lm_head(hidden[:, :-1][learn]).float(), target[learn])


def train(data: str, out: str, base: Foundation, model_path: str | None = None, max_hours: float = 8.0, epochs: float = 1.0, max_tokens: int = 1536,
          batch_tokens: int = 8192, max_steps: int = -1) -> Path | None:
    """Returns the adapter's folder, or None when the run would take longer than allowed."""
    import torch
    from peft import LoraConfig, get_peft_model
    from transformers import AutoModelForCausalLM, AutoTokenizer, Trainer, TrainingArguments

    where = model_path or base.base_model
    revision = None if model_path else base.revision
    tokenizer = AutoTokenizer.from_pretrained(where, revision=revision)
    examples = load_jsonl(data)
    kept, held = curve.split_holdout(examples)
    rows, long_ones = encode_all(tokenizer, kept, max_tokens)
    held_rows, _ = encode_all(tokenizer, held, max_tokens)
    print(f"{len(rows)} examples ({long_ones} too long, left out), {sum(len(r['input_ids']) for r in rows) / 1e6:.1f}M tokens, {len(held_rows)} held out")

    gpu = torch.cuda.is_available()
    dtype = torch.bfloat16 if gpu else torch.float32
    model = AutoModelForCausalLM.from_pretrained(where, revision=revision, dtype=dtype, device_map={"": 0} if gpu else None)
    model.config.use_cache = False
    model = get_peft_model(model, LoraConfig(r=base.lora_rank, lora_alpha=base.lora_rank, lora_dropout=0.0, bias="none", target_modules=TARGETS, task_type="CAUSAL_LM"))
    model.enable_input_require_grads()
    model.print_trainable_parameters()

    pad = tokenizer.pad_token_id if tokenizer.pad_token_id is not None else 0
    groups = batches(rows, batch_tokens, 64, seed=3407)
    whole_epochs = max(1, math.ceil(epochs))
    order = [g for e in range(whole_epochs) for g in random.Random(e).sample(groups, len(groups))][: max(1, round(len(groups) * epochs))]
    held_groups = batches(held_rows, batch_tokens, 64, seed=1)

    class Ready(torch.utils.data.Dataset):
        """Ready-made batches: the loader takes one at a time."""

        def __init__(self, source: list[dict[str, list[int]]], index: list[list[int]]) -> None:
            self.source, self.index = source, index

        def __len__(self) -> int:
            return len(self.index)

        def __getitem__(self, i: int) -> list[dict[str, list[int]]]:
            return [self.source[k] for k in self.index[i]]

    class AnswerTrainer(Trainer):
        def compute_loss(self, model, inputs, return_outputs=False, **kwargs):
            loss = answer_loss(self.accelerator.unwrap_model(model), inputs)
            return (loss, {}) if return_outputs else loss

        def prediction_step(self, model, inputs, prediction_loss_only, ignore_keys=None):
            inputs = self._prepare_inputs(inputs)
            with torch.no_grad(), self.compute_loss_context_manager():
                return self.compute_loss(model, inputs).detach(), None, None

    steps = max_steps if max_steps > 0 else len(order)
    every = max(1, math.ceil(steps / 8))
    price = float(os.environ["ARO_GPU_PRICE"]) if os.environ.get("ARO_GPU_PRICE") else None
    guard = time_guard(max_hours, price)
    curve_path = Path(out) / curve.CURVE_FILE
    args = TrainingArguments(**_filter_kwargs(TrainingArguments, {
        "output_dir": str(Path(out) / "checkpoints"), "per_device_train_batch_size": 1, "per_device_eval_batch_size": 1, "max_steps": steps,
        "learning_rate": base.learning_rate, "lr_scheduler_type": "cosine", "warmup_steps": max(1, round(steps * 0.03)), "weight_decay": 0.01, "max_grad_norm": 1.0,
        "bf16": gpu, "gradient_checkpointing": gpu, "gradient_checkpointing_kwargs": {"use_reentrant": False}, "optim": "adamw_torch_fused" if gpu else "adamw_torch",
        "logging_steps": 10 if steps > 50 else 1, "eval_strategy": "steps" if held_groups else "no", "eval_steps": every, "prediction_loss_only": True,
        "save_strategy": "steps", "save_steps": max(50, every // 2) if steps > 50 else steps + 1, "save_total_limit": 1, "seed": 3407, "data_seed": 3407,
        "report_to": "none", "use_cpu": not gpu, "remove_unused_columns": False, "dataloader_num_workers": 0,
    }))
    trainer = AnswerTrainer(model=model, args=args, train_dataset=Ready(rows, order), eval_dataset=Ready(held_rows, held_groups) if held_groups else None,
                      data_collator=lambda items: collate(items[0], pad), callbacks=[curve.callback(curve_path), guard])
    started = time.time()
    resume = latest_checkpoint(Path(out) / "checkpoints")
    if resume:
        print(f"Resuming from {resume}")
    elif curve_path.exists():
        curve_path.unlink()
    result = trainer.train(resume_from_checkpoint=str(resume) if resume else None)
    if guard.over_limit:
        return None

    folder = Path(out) / "adapter"
    model.save_pretrained(str(folder))
    tokenizer.save_pretrained(str(folder))
    curve.write_svg(Path(out), "ARO next")
    (folder / "aro_manifest.json").write_text(json.dumps({
        "foundation": base.id, "base_model": base.base_model, "base_revision": base.revision, "base_license": base.license, "attribution": base.attribution,
        "examples": len(rows), "held_out": len(held_rows), "steps": steps, "epochs": epochs, "lora_rank": base.lora_rank, "learning_rate": base.learning_rate,
        "train_loss": getattr(result, "training_loss", None), "curve": curve.summary(curve.load(curve_path)), "minutes": round((time.time() - started) / 60, 1),
        "projection": guard.projection, "gpu": torch.cuda.get_device_name(0) if gpu else "none", "created_at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
    }, indent=2))
    print(f"Saved adapter to {folder}")
    return folder


def plan(data: str, base: Foundation, model_path: str | None, max_tokens: int, batch_tokens: int, epochs: float) -> dict[str, Any]:
    """Counts what a run would do, without a GPU and without the weights: only the tokenizer is loaded."""
    from transformers import AutoTokenizer

    tokenizer = AutoTokenizer.from_pretrained(model_path or base.base_model, revision=None if model_path else base.revision)
    kept, held = curve.split_holdout(load_jsonl(data))
    rows, long_ones = encode_all(tokenizer, kept, max_tokens)
    groups = batches(rows, batch_tokens, 64, seed=3407)
    padded = sum(len(g) * max(len(rows[i]["input_ids"]) for i in g) for g in groups)
    return {"examples": len(rows), "too_long": long_ones, "held_out": len(held), "steps": round(len(groups) * epochs),
            "tokens": round(sum(len(r["input_ids"]) for r in rows) * epochs), "tokens_with_padding": round(padded * epochs),
            "answer_tokens": round(sum(sum(x != IGNORE for x in r["labels"]) for r in rows) * epochs),
            "hours_at_tokens_per_second": {str(s): round(padded * epochs / s / 3600, 1) for s in (1500, 3000, 6000)}}


def main() -> None:
    p = argparse.ArgumentParser(description="Train ARO's next text model (LoRA, 16-bit)")
    p.add_argument("--data", default="data/next/train.jsonl")
    p.add_argument("--out", default=f"outputs/next/run-{time.strftime('%Y%m%d-%H%M')}")
    p.add_argument("--model-path", default=None, help="A local copy of the base model (default: download the pinned version)")
    p.add_argument("--max-hours", type=float, default=float(os.environ.get("ARO_MAX_HOURS", "8")))
    p.add_argument("--epochs", type=float, default=1.0)
    p.add_argument("--max-tokens", type=int, default=1536, help="Longer examples are left out")
    p.add_argument("--batch-tokens", type=int, default=int(os.environ.get("ARO_BATCH_TOKENS", "8192")))
    p.add_argument("--max-steps", type=int, default=-1)
    p.add_argument("--plan", action="store_true", help="Only count examples, tokens and steps")
    a = p.parse_args()
    base = foundation()
    if base.trainer != "lora-bf16":
        raise SystemExit(f"{base.id} is trained with aro_training.train. Set ARO_FOUNDATION to a base with trainer lora-bf16.")
    if a.plan:
        print(json.dumps(plan(a.data, base, a.model_path, a.max_tokens, a.batch_tokens, a.epochs), indent=2))
        return
    if train(a.data, a.out, base, a.model_path, a.max_hours, a.epochs, a.max_tokens, a.batch_tokens, a.max_steps) is None:
        raise SystemExit(EXIT_OVER_LIMIT)


if __name__ == "__main__":
    main()
