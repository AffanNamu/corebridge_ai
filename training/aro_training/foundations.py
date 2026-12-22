"""The base models ARO can be trained from (models/foundations.json).

Production uses `current`. A run on another base picks it by name, and nothing about the live model changes:

    ARO_FOUNDATION=afrique-4b python -m aro_training.lora ...
"""

from __future__ import annotations

import json
import os
from dataclasses import dataclass
from functools import lru_cache
from pathlib import Path

FOUNDATIONS_PATH = Path(__file__).resolve().parents[2] / "models" / "foundations.json"
# Licences that allow selling what is built on the model.
COMMERCIAL_LICENSES = {"apache-2.0", "mit", "cc-by-4.0"}


@dataclass(frozen=True)
class Foundation:
    id: str
    base_model: str
    revision: str | None
    license: str
    attribution: str
    trainer: str  # "qlora" (train.py, Unsloth) or "lora-bf16" (lora.py)
    tool_call_parser: str
    reasoning_parser: str
    serve_args: tuple[str, ...] = ()
    learning_rate: float = 2e-4
    lora_rank: int = 16
    min_vram_gb: int = 16


@lru_cache(maxsize=1)
def _file() -> dict:
    return json.loads(FOUNDATIONS_PATH.read_text(encoding="utf-8"))


def foundation(name: str | None = None) -> Foundation:
    data = _file()
    name = name or os.environ.get("ARO_FOUNDATION") or data["current"]
    raw = data["foundations"].get(name)
    if raw is None:
        raise SystemExit(f"Unknown base model {name!r}. Choose one of: {', '.join(data['foundations'])}")
    if raw["license"] not in COMMERCIAL_LICENSES:
        raise SystemExit(f"{raw['base_model']} is {raw['license']}: not cleared for a commercial product.")
    known = {k: v for k, v in raw.items() if k in Foundation.__dataclass_fields__}
    return Foundation(id=name, **{**known, "serve_args": tuple(raw.get("serve_args", ()))})


def serve_command(base: Foundation, model: str, name: str, port: int = 8000, max_len: int = 8192, memory: float = 0.9) -> list[str]:
    """The vLLM command that serves one whole model (merged, no adapters) the way this base needs it."""
    return ["vllm", "serve", model, "--served-model-name", name, "--host", "127.0.0.1", "--port", str(port), "--max-model-len", str(max_len),
            "--gpu-memory-utilization", str(memory), "--dtype", "bfloat16", "--enable-auto-tool-choice", "--tool-call-parser", base.tool_call_parser,
            "--reasoning-parser", base.reasoning_parser, *base.serve_args]


def main() -> None:
    import argparse
    import shlex

    p = argparse.ArgumentParser(description="ARO's base models")
    p.add_argument("--foundation", default=None)
    p.add_argument("--serve", metavar="MODEL", help="Print the vLLM command for this model or folder (default: the base model itself)", nargs="?", const="")
    p.add_argument("--name", default="aro")
    p.add_argument("--get", help="Print one field, e.g. base_model")
    a = p.parse_args()
    base = foundation(a.foundation)
    if a.get:
        print(getattr(base, a.get) or "")
    elif a.serve is not None:
        print(shlex.join(serve_command(base, a.serve or base.base_model, a.name)))
    else:
        print(base)


if __name__ == "__main__":
    main()
