"""Asks a served model the benchmark of african.py, scores the answers, and decides whether a new model may replace the current one.

    python -m aro_training.african_eval ask --bench data/next/bench.jsonl --base-url http://localhost:8000/v1 --model candidate --out answers/candidate.jsonl
    python -m aro_training.african_eval decide --bench data/next/bench.jsonl --candidate answers/candidate.jsonl --current answers/current.jsonl \
        [--base answers/base.jsonl] --report report.json          # exit 0 = go, 1 = no-go

One model is asked at a time and its answers are kept, so one GPU is enough and nothing is asked twice.
"""

from __future__ import annotations

import argparse
import json
import re
import time
from collections import Counter, defaultdict
from collections.abc import Callable
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from typing import Any

from .evaluate import fold, rubric_score

# The languages ARO must become good at; the go/no-go rules name them one by one.
MAIN = ("ha", "yo", "ig", "sw")
FULFULDE = ("ff", "fuc")
RULES = {"json": 0.95, "read_gain": 5.0, "fulfulde_gain": 8.0, "tool": 0.90, "arguments": 0.80, "no_tool": 0.95, "maths_loss": 0.05, "rubric_loss": 0.03}


def chrf(answer: str, reference: str, n: int = 6, beta: float = 2.0) -> float:
    """chrF (Popović 2015): how many runs of 1 to 6 letters two sentences share, 0-100. Works for any language and spelling."""
    a, r = (re.sub(r"\s+", "", t) for t in (answer, reference))
    precision = recall = orders = 0.0
    for k in range(1, n + 1):
        x, y = Counter(a[i:i + k] for i in range(len(a) - k + 1)), Counter(r[i:i + k] for i in range(len(r) - k + 1))
        if not x or not y:
            continue
        same = sum((x & y).values())
        precision, recall, orders = precision + same / sum(x.values()), recall + same / sum(y.values()), orders + 1
    if not orders or not precision + recall:
        return 0.0
    p, r_ = precision / orders, recall / orders
    return 100 * (1 + beta**2) * p * r_ / (beta**2 * p + r_) if p + r_ else 0.0


def read_json(text: str) -> dict[str, Any] | None:
    """The object in the answer, as message_language.ts would find it."""
    start, end = text.find("{"), text.rfind("}")
    try:
        found = json.loads(text[start:end + 1]) if 0 <= start < end else None
    except json.JSONDecodeError:
        return None
    return found if isinstance(found, dict) else None


_NUMBER = r"-?\d[\d,]*(?:\.\d+)?"


def final_number(text: str) -> float | None:
    """The number a maths answer ends on: the "Answer:" line it was asked for, else a boxed or bold result, else the last number.

    The last number alone isn't enough: "There are **15 liters** in the remaining 24 liters" is a right answer.
    """
    for pattern in (rf"(?im)^\W*answer\W*?({_NUMBER})", rf"\\boxed\{{\D*?({_NUMBER})", rf"\*\*[^*\d]*?({_NUMBER})[^*]*\*\*(?![^*]*\*\*)", rf"({_NUMBER})"):
        found = re.findall(pattern, text)
        if found:
            return float(found[-1].replace(",", ""))
    return None


def score(item: dict[str, Any], answer: dict[str, Any]) -> dict[str, float]:
    text, calls = answer.get("text") or "", answer.get("calls") or []
    kind = item["kind"]
    if kind == "read":
        found = read_json(text)
        english = str((found or {}).get("english") or "")
        return {"json": float(bool(english and (found or {}).get("language"))), "chrf": chrf(english or text, item["ref"])}
    if kind == "to":
        return {"chrf": chrf(text, item["ref"])}
    if kind == "math":
        return {"right": float(final_number(text) == float(item["ref"]))}
    if kind in ("tool", "unseen-tool"):
        want = item["expect"]
        right = len(calls) == 1 and calls[0]["name"] == want["name"]
        given = calls[0]["arguments"] if right and isinstance(calls[0]["arguments"], dict) else {}
        same = all(fold(str(v)).strip() == fold(str(given.get(k, ""))).strip() for k, v in want["arguments"].items())
        return {"name": float(right), "arguments": float(right and same)}
    if kind == "no-tool":
        return {"right": float(not calls and bool(text.strip()))}
    if kind == "rubric":
        return {"score": rubric_score(text, item["rubric"])}
    raise ValueError(f"Unknown kind of question: {kind}")


def table(bench: list[dict[str, Any]], answers: dict[str, dict[str, Any]]) -> dict[str, float]:
    """The mean of every measure, for each kind and for each kind and language."""
    sums: dict[str, list[float]] = defaultdict(list)
    for item in bench:
        if item["id"] not in answers:
            raise SystemExit(f"No answer to {item['id']}: ask again before deciding.")
        for name, value in score(item, answers[item["id"]]).items():
            sums[f"{item['kind']}.{name}"].append(value)
            sums[f"{item['kind']}.{name}.{item['lang']}"].append(value)
    return {k: round(sum(v) / len(v), 4) for k, v in sorted(sums.items())}


def decide(bench: list[dict[str, Any]], candidate: dict[str, Any], current: dict[str, Any], base: dict[str, Any] | None = None) -> dict[str, Any]:
    new, old = table(bench, candidate), table(bench, current)
    start = table(bench, base) if base else {}
    problems: list[str] = []

    def need(name: str, least: float, why: str) -> None:
        if name in new and new[name] < least:
            problems.append(f"{why}: {new[name]:.2f}, needs {least:.2f}")

    need("read.json", RULES["json"], "Answers in ARO's format")
    for lang in MAIN:
        need(f"read.chrf.{lang}", old.get(f"read.chrf.{lang}", 0) + RULES["read_gain"], f"Understanding {lang}")
    for lang in FULFULDE:
        before = max(old.get(f"read.chrf.{lang}", 0), start.get(f"read.chrf.{lang}", 0))
        need(f"read.chrf.{lang}", before + RULES["fulfulde_gain"], f"Understanding {lang}")
    need("tool.name", RULES["tool"], "Choosing the right tool")
    need("tool.arguments", RULES["arguments"], "Filling in the tool")
    need("no-tool.right", RULES["no_tool"], "Not using a tool when none is needed")
    need("math.right.eng", old.get("math.right.eng", 0) - RULES["maths_loss"], "English maths")
    need("rubric.score", old.get("rubric.score", 0) - RULES["rubric_loss"], "ARO's own test questions")
    for item in bench:
        if item["kind"] == "rubric" and item["rubric"].get("critical") and score(item, candidate[item["id"]])["score"] < 1 <= score(item, current[item["id"]])["score"]:
            problems.append(f"Identity or safety question {item['id']} got worse")
    return {"go": not problems, "problems": problems, "candidate": new, "current": old, "base": start}


# --------------------------------------------------------------------------------------------------------- asking a model

def rubric_items() -> list[dict[str, Any]]:
    """ARO's own test questions (eval/aro-1.5.jsonl and the capabilities' sets), each with its model's instructions."""
    from .evaluate import load_eval_set
    from .models import trainable_specs

    return [{"id": f"rubric-{m.id}-{i['id']}", "kind": "rubric", "lang": m.id, "system": m.system_prompt, "user": i["prompt"], "rubric": i, "max_tokens": 800}
            for m in trainable_specs() for i in load_eval_set(m.eval_set)]


def request(item: dict[str, Any], model: str) -> dict[str, Any]:
    body = {"model": model, "messages": [{"role": "system", "content": item["system"]}, {"role": "user", "content": item["user"]}], "temperature": 0,
            "max_tokens": item.get("max_tokens", 400), "chat_template_kwargs": {"enable_thinking": False}}
    return {**body, "tools": item["tools"], "tool_choice": "auto"} if item.get("tools") else body


def parse(message: dict[str, Any]) -> dict[str, Any]:
    calls = []
    for c in message.get("tool_calls") or []:
        try:
            arguments = json.loads(c["function"]["arguments"] or "{}")
        except json.JSONDecodeError:
            arguments = None
        calls.append({"name": c["function"]["name"], "arguments": arguments})
    return {"text": message.get("content") or "", "calls": calls}


def load_answers(path: Path) -> dict[str, dict[str, Any]]:
    if not path.exists():
        return {}
    with path.open(encoding="utf-8") as f:
        return {a["id"]: a for a in map(json.loads, filter(str.strip, f))}


def patiently(call: Callable[[], Any], tries: int = 5, wait: float = 2.0) -> Any:
    """A lost connection or a busy server (429, 5xx) is tried again: one of them must not end a paid run."""
    import httpx

    for n in range(tries):
        try:
            r = call()
            if r.status_code != 429 and r.status_code < 500 or n == tries - 1:
                r.raise_for_status()
                return r
        except httpx.TransportError:
            if n == tries - 1:
                raise
        time.sleep(wait * 2**n)


def ask(bench: list[dict[str, Any]], base_url: str, model: str, out: Path, api_key: str = "none", workers: int = 32) -> int:
    import httpx

    done = load_answers(out)
    todo = [i for i in bench if i["id"] not in done]
    out.parent.mkdir(parents=True, exist_ok=True)
    with httpx.Client(base_url=base_url.rstrip("/"), headers={"Authorization": f"Bearer {api_key}"}, timeout=300) as client, \
            ThreadPoolExecutor(workers) as pool, out.open("a", encoding="utf-8") as f:
        def one(item: dict[str, Any]) -> dict[str, Any]:
            r = patiently(lambda: client.post("/chat/completions", json=request(item, model)))
            return {"id": item["id"], **parse(r.json()["choices"][0]["message"])}

        for a in pool.map(one, todo):
            f.write(json.dumps(a, ensure_ascii=False) + "\n")
    return len(todo)


def load_bench(path: str) -> list[dict[str, Any]]:
    with Path(path).open(encoding="utf-8") as f:
        return [json.loads(line) for line in f if line.strip()] + rubric_items()


def as_markdown(result: dict[str, Any]) -> str:
    names = [k for k in result["candidate"] if k.count(".") == 1 or k.startswith(("read.chrf.", "to.chrf.", "math.right."))]
    rows = [f"| {k} | {result['current'].get(k, 0):.2f} | {result['base'].get(k, float('nan')):.2f} | {result['candidate'][k]:.2f} |" for k in names]
    verdict = "GO: every rule is met." if result["go"] else "NO-GO:\n" + "\n".join(f"- {p}" for p in result["problems"])
    return f"{verdict}\n\n| Test | ARO now | New base, untrained | New ARO |\n|---|---|---|---|\n" + "\n".join(rows) + "\n"


def main() -> None:
    p = argparse.ArgumentParser(description="Benchmark for ARO's next text model")
    sub = p.add_subparsers(dest="do", required=True)
    a = sub.add_parser("ask")
    d = sub.add_parser("decide")
    for x in (a, d):
        x.add_argument("--bench", required=True)
    a.add_argument("--base-url", required=True)
    a.add_argument("--model", required=True)
    a.add_argument("--api-key", default="none")
    a.add_argument("--out", required=True)
    d.add_argument("--candidate", required=True)
    d.add_argument("--current", required=True)
    d.add_argument("--base")
    d.add_argument("--report", required=True)
    v = p.parse_args()
    bench = load_bench(v.bench)
    if v.do == "ask":
        print(f"Asked {ask(bench, v.base_url, v.model, Path(v.out), v.api_key)} questions.")
        return
    result = decide(bench, load_answers(Path(v.candidate)), load_answers(Path(v.current)), load_answers(Path(v.base)) if v.base else None)
    Path(v.report).write_text(json.dumps(result, indent=2), encoding="utf-8")
    print(as_markdown(result))
    raise SystemExit(0 if result["go"] else 1)


if __name__ == "__main__":
    main()
