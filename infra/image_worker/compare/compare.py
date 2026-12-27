"""Draws the same scenes with today's ARO Image model and with a candidate, on one GPU, and measures time and memory.

  python compare.py klein  <out>    FLUX.2 [klein] 4B: "today" (what ARO does now) and "best" (longer text, larger, 8 steps)
  python compare.py hidream <out>   HiDream-O1-Image-Dev-2604 (MIT, 8B): 16-bit (fits a 24 GB GPU) and 32-bit
  python compare.py sheet  <out>    one sheet per scene, for looking at them side by side

Every model gets the same text and the same seeds, and nothing is picked out: all pictures are kept. See run.sh.
"""
import gc
import json
import pathlib
import sys
import time

HERE = pathlib.Path(__file__).resolve().parent
SCENES = json.loads((HERE / "scenes.json").read_text())["scenes"]
TODAY = {"landscape": (1152, 864), "portrait": (864, 1152)}
BEST = {"landscape": (1536, 1024), "portrait": (1024, 1536)}
LARGE = {"landscape": (2496, 1664), "portrait": (1664, 2496)}
SEED = 20261227


def keep(out, scene, name, seed, img, seconds, memory):
    path = out / f"{scene}-{name}-{seed}.jpg"
    img.convert("RGB").save(path, quality=93, subsampling=0)
    row = {"scene": scene, "name": name, "seed": seed, "width": img.width, "height": img.height,
           "seconds": round(seconds, 1), "gpu_gb": round(memory, 1), "bytes": path.stat().st_size}
    with open(out / "results.jsonl", "a") as f:
        f.write(json.dumps(row) + "\n")
    print("DONE", json.dumps(row), flush=True)


def timed(torch, draw):
    torch.cuda.reset_peak_memory_stats()
    torch.cuda.synchronize()
    t = time.time()
    img = draw()
    torch.cuda.synchronize()
    return img, time.time() - t, torch.cuda.max_memory_allocated() / 1e9


def klein(out, path):
    import torch
    from diffusers import Flux2KleinPipeline

    pipe = Flux2KleinPipeline.from_pretrained(path, torch_dtype=torch.bfloat16).to("cuda")
    for name, text, sizes, steps in (("1-today", "short", TODAY, 4), ("2-klein-best", "full", BEST, 8)):
        for s in SCENES:
            w, h = sizes[s["shape"]]
            for i in range(s["seeds"]):
                gen = torch.Generator("cuda").manual_seed(SEED + i)
                keep(out, s["id"], name, i, *timed(torch, lambda: pipe(
                    prompt=s[text], width=w, height=h, num_inference_steps=steps, guidance_scale=1.0, generator=gen).images[0]))


def hidream(out, path):
    import torch
    from transformers import AutoProcessor
    from inference import DEFAULT_TIMESTEPS, add_special_tokens, get_tokenizer
    from models.pipeline import generate_image
    from models.qwen3_vl_transformers import Qwen3VLForConditionalGeneration

    processor = AutoProcessor.from_pretrained(path)
    add_special_tokens(get_tokenizer(processor))
    total = torch.cuda.get_device_properties(0).total_memory / 2**30
    for name, dtype in (("3-hidream-16bit", torch.bfloat16), ("4-hidream-32bit", torch.float32)):
        if dtype is torch.float32 and total < 44:
            print("SKIP 32-bit: this GPU has", round(total), "GB", flush=True)
            continue
        model = Qwen3VLForConditionalGeneration.from_pretrained(path, torch_dtype=dtype, device_map="cuda").eval()
        for s in SCENES:
            w, h = LARGE[s["shape"]]
            for i in range(s["seeds"]):
                with torch.no_grad():
                    keep(out, s["id"], name, i, *timed(torch, lambda: generate_image(
                        model=model, processor=processor, prompt=s["full"], ref_image_paths=[], height=h, width=w,
                        num_inference_steps=28, guidance_scale=0.0, shift=1.0, timesteps_list=DEFAULT_TIMESTEPS,
                        scheduler_name="flash", seed=SEED + i, noise_scale_start=8.0, noise_scale_end=8.0, noise_clip_std=8.0)))
        del model
        gc.collect()
        torch.cuda.empty_cache()


def sheet(out):
    from PIL import Image, ImageDraw

    rows = [json.loads(line) for line in (out / "results.jsonl").read_text().splitlines()]
    for s in SCENES:
        mine = [r for r in rows if r["scene"] == s["id"] and r["seed"] == 0]
        if not mine:
            continue
        height = 620
        pics = []
        for r in sorted(mine, key=lambda r: r["name"]):
            img = Image.open(out / f"{r['scene']}-{r['name']}-0.jpg")
            pics.append((r, img.resize((round(img.width * height / img.height), height), Image.LANCZOS)))
        page = Image.new("RGB", (sum(p.width for _, p in pics) + 12 * (len(pics) - 1), height + 34), "white")
        draw, x = ImageDraw.Draw(page), 0
        for r, p in pics:
            page.paste(p, (x, 34))
            draw.text((x + 6, 10), f"{r['name']}  {r['width']}x{r['height']}  {r['seconds']} s", fill="black")
            x += p.width + 12
        page.save(out / f"sheet-{s['id']}.jpg", quality=90)


if __name__ == "__main__":
    what, folder = sys.argv[1], pathlib.Path(sys.argv[2])
    folder.mkdir(parents=True, exist_ok=True)
    if what == "sheet":
        sheet(folder)
    else:
        {"klein": klein, "hidream": hidream}[what](folder, sys.argv[3])
