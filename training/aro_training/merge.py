"""Puts a trained LoRA into the base model's own files, so that the server loads one ordinary model.

    python -m aro_training.merge --base <folder of the base model> --adapter outputs/next/run-1/adapter --out outputs/next/run-1/model

Works on the weight files directly and keeps every name and every other file as it is, because the base model's config names a
class with a picture part that the file doesn't contain: loading and saving it through a library could rename the weights.
"""

from __future__ import annotations

import argparse
import json
import re
import shutil
from pathlib import Path


def _key(name: str) -> str:
    """layers.3.self_attn.q_proj, whatever comes before it (the base and the adapter use different prefixes)."""
    found = re.search(r"(layers\.\d+\..+?)(?:\.lora_[AB](?:\.default)?)?\.weight$", name)
    return found.group(1) if found else name


def merge(base: Path, adapter: Path, out: Path) -> int:
    """Returns how many weights changed; raises when a part of the adapter has no place in the base model."""
    import torch
    from safetensors import safe_open
    from safetensors.torch import load_file, save_file

    config = json.loads((adapter / "adapter_config.json").read_text())
    if config.get("use_dora") or config.get("rank_pattern") or config.get("alpha_pattern"):
        raise ValueError("Only a plain LoRA can be merged here.")
    scale = config["lora_alpha"] / (config["r"] ** 0.5 if config.get("use_rslora") else config["r"])
    lora = load_file(str(adapter / "adapter_model.safetensors"))
    parts: dict[str, dict[str, torch.Tensor]] = {}
    for name, tensor in lora.items():
        parts.setdefault(_key(name), {})["A" if ".lora_A" in name else "B"] = tensor
    if any(set(p) != {"A", "B"} for p in parts.values()):
        raise ValueError("The adapter is incomplete.")

    out.mkdir(parents=True, exist_ok=True)
    used: set[str] = set()
    for file in sorted(base.glob("*.safetensors")):
        tensors = {}
        with safe_open(str(file), framework="pt") as f:
            meta = f.metadata()
            for name in f.keys():
                t = f.get_tensor(name)
                part = parts.get(_key(name)) if name.endswith(".weight") else None
                if part:
                    delta = (part["B"].float() @ part["A"].float()) * scale
                    if delta.shape != t.shape:
                        raise ValueError(f"{name}: the adapter's shape {tuple(delta.shape)} doesn't fit {tuple(t.shape)}")
                    t = (t.float() + delta).to(t.dtype)
                    used.add(_key(name))
                tensors[name] = t.contiguous()
        save_file(tensors, str(out / file.name), metadata=meta)
    missing = set(parts) - used
    if missing:
        raise ValueError(f"{len(missing)} parts of the adapter have no place in the base model, e.g. {sorted(missing)[0]}")
    for file in base.iterdir():
        if file.is_file() and file.suffix != ".safetensors" and not (out / file.name).exists():
            shutil.copy(file, out / file.name)
    if (adapter / "aro_manifest.json").exists():
        manifest = json.loads((adapter / "aro_manifest.json").read_text())
        shutil.copy(adapter / "aro_manifest.json", out / "aro_manifest.json")
        (out / "ATTRIBUTION.txt").write_text(f"Made by ARO Group from {manifest['attribution']}.\nChanged: further trained (LoRA, merged) on the datasets in training/aro_data/DATASETS.md.\n")
    return len(used)


def main() -> None:
    p = argparse.ArgumentParser(description="Merge a LoRA into its base model")
    p.add_argument("--base", required=True)
    p.add_argument("--adapter", required=True)
    p.add_argument("--out", required=True)
    a = p.parse_args()
    print(f"Merged {merge(Path(a.base), Path(a.adapter), Path(a.out))} weights into {a.out}")


if __name__ == "__main__":
    main()
