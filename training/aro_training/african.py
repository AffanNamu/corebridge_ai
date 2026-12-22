"""Training data and benchmark for ARO's next text model: African languages, ARO's own formats, and working with tools.

    python -m aro_training.african --out data/next            # everything (needs the internet, no GPU)
    python -m aro_training.african --out data/next --no-general   # only the African part (a minute; for a quick look)

Writes train.jsonl (+ manifest), bench.jsonl and report.json. What each part teaches:

    read       a message → {"language", "english"}: what every tool of ARO depends on (_shared/message_language.ts)
    localize   ARO's own texts → the user's language, as JSON
    translate  sentences, documents and word lists, both ways
    chat       questions answered in the user's language, by native speakers (Aya)
    tool       a request in an African language → the right tool with the right arguments (InjongoIntent)
    no-tool    tools on offer, but a plain question: just answer
    flow       ARO Code's way of working in several steps (flows.py)
    general    English and other large languages, maths and code, so that they aren't forgotten; who ARO is

Every dataset passes the licence gate first. Sentences of the benchmark never enter the training file, in any language.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import random
import re
import urllib.request
from collections import Counter, defaultdict
from collections.abc import Callable, Iterable
from pathlib import Path
from typing import Any

from aro_data.manifest import write_manifest
from aro_data.registry import assert_trainable, get

from .clean import _fingerprint, claims_other_identity
from .config import CONFIG
from .export import write_jsonl
from .flows import agent_flows
from .models import spec
from .tasks import READ_PROMPT, SLOT_LABELS, SLOT_TOOLS, UNSEEN_TOOLS, answer_in, localize_prompt

MODEL_ID = "aro-1.5"
EVAL_DIR = Path(__file__).resolve().parent.parent / "eval"
HELD_OUT = EVAL_DIR / "smol_heldout.json"

LANGUAGES = {
    "ff": "Fulfulde", "fuc": "Pulaar", "ha": "Hausa", "yo": "Yoruba", "ig": "Igbo", "sw": "Swahili", "pcm": "Nigerian Pidgin", "am": "Amharic",
    "wo": "Wolof", "zu": "Zulu", "xh": "Xhosa", "so": "Somali", "ti": "Tigrinya", "om": "Oromo", "rw": "Kinyarwanda", "ln": "Lingala",
    "bm": "Bambara", "sn": "Shona", "ny": "Chichewa", "mg": "Malagasy", "lg": "Luganda", "ee": "Ewe", "ak": "Twi", "tn": "Tswana",
    "ts": "Tsonga", "st": "Sesotho", "rn": "Kirundi", "kr": "Kanuri", "mos": "Mooré", "dyu": "Dyula",
}
FIRST = ("ff", "fuc")  # nobody else's model knows it: every sentence is used four ways
SECOND = ("ha", "yo", "ig", "sw", "pcm", "am", "wo", "zu", "xh", "so")  # two ways; the rest once
WORD_LISTS = {"ff": 4000, "pcm": 1200, "wo": 1200, "ln": 1200, "om": 1200, "bm": 1200, "ti": 1200}

INJONGO = {"hau": "Hausa", "yor": "Yoruba", "ibo": "Igbo", "swa": "Swahili", "amh": "Amharic", "wol": "Wolof", "zul": "Zulu", "xho": "Xhosa",
           "lin": "Lingala", "kin": "Kinyarwanda", "orm": "Oromo", "eng": "English"}
AYA_CAPS = {"yor": 2500, "hau": 2500, "ibo": 1500, "swh": 400, "amh": 1200, "wol": 1500, "zul": 1500, "som": 1500, "sna": 1200, "nya": 700,
            "xho": 400, "nso": 150, "plt": 1000, "eng": 1500, "fra": 1200, "arb": 1200, "ary": 500, "por": 700, "spa": 500, "hin": 400, "zho": 400}
# Extracts of a novel and of personal memories: the set is CC-BY, but whether that covers the books is not certain, so they stay out.
ARPRIM_SKIP = ("L_Obsession_de_retour", "NGONNOO_MI", "Tekrour_bilingue")

# Longer Aya answers are mostly whole news articles: they would teach ARO to make up news.
MAX_CHAT_CHARS = 1_500

Example = dict[str, Any]


# --------------------------------------------------------------------------------------------------------------- helpers

def norm(text: str) -> str:
    return " ".join(re.findall(r"\w+", text.lower()))


def example(system: str, user: str, answer: str, source: str, kind: str, lang: str = "", tools: list[dict] | None = None) -> Example:
    out: Example = {"messages": [{"role": "system", "content": system}, {"role": "user", "content": user.strip()},
                                 {"role": "assistant", "content": answer.strip()}], "source": source, "kind": kind}
    if lang:
        out["lang"] = lang
    if tools:
        out["tools"] = tools
    return out


def fetch(dataset_id: str, path: str) -> Path:
    """One file of a registered dataset at its pinned version, kept in ARO_RAW_DIR (default data/raw)."""
    d = get(dataset_id)
    here = Path(os.environ.get("ARO_RAW_DIR", f"{CONFIG.data_dir}/raw")) / dataset_id / path
    if not here.exists():
        here.parent.mkdir(parents=True, exist_ok=True)
        url = f"https://huggingface.co/datasets/{d.hf_id}/resolve/{d.version}/{path}"
        part = here.with_suffix(here.suffix + ".part")
        with urllib.request.urlopen(url, timeout=120) as r, part.open("wb") as f:
            while chunk := r.read(1 << 20):
                f.write(chunk)
        part.rename(here)
    return here


def rows(dataset_id: str, path: str) -> list[dict[str, Any]]:
    with fetch(dataset_id, path).open(encoding="utf-8") as f:
        return [json.loads(line) for line in f if line.strip()]


def held_out() -> set[str]:
    return {norm(s) for s in json.loads(HELD_OUT.read_text(encoding="utf-8"))["sentences"]}


def pair(row: dict[str, Any]) -> tuple[str, str]:
    trg = row.get("trg") or (row.get("trgs") or [""])[0]
    return (row.get("src") or "").strip(), str(trg).strip()


# ------------------------------------------------------------------------------------------------- converters (pure code)

_TO = ["Translate into {l}:\n\n{t}", "How do you say this in {l}?\n\n{t}", "{t}\n\nTranslate to {l}.", "Write this in {l}: {t}"]
_FROM = ["Translate into English:\n\n{t}", "What does this mean in English?\n\n{t}", "{t}\n\nTranslate to English.", "Translate this {l} text to English:\n{t}"]


def sentence_examples(pairs: Iterable[dict[str, Any]], lang: str, system: str, skip: set[str], seed: int = 0) -> list[Example]:
    rng = random.Random(f"{seed}:{lang}")
    name = LANGUAGES[lang]
    texts = [(i, s, t) for i, (s, t) in enumerate(pair(r) for r in pairs) if s and t and norm(s) not in skip]
    out = []
    for i, src, trg in texts:
        read = lambda: example(READ_PROMPT, f"The message:\n{trg}", json.dumps({"language": name, "english": src}, ensure_ascii=False), f"smol:sent-{lang}-{i}", "read", lang)
        to = lambda: example(system, rng.choice(_TO).format(l=name, t=src), trg, f"smol:sent-{lang}-{i}", "translate", lang)
        back = lambda: example(system, rng.choice(_FROM).format(l=name, t=trg), src, f"smol:sent-{lang}-{i}", "translate", lang)
        ways: list[Callable[[], Example]] = [read, to, back] if lang in FIRST else [read, to] if lang in SECOND else [rng.choice([read, to, back])]
        out += [w() for w in ways]
    if lang in FIRST or lang in SECOND:  # ARO's own texts come two to four at a time, as JSON
        rng.shuffle(texts)
        n = len(texts) if lang in FIRST else len(texts) // 4
        i = 0
        while i < n:
            group = texts[i:i + rng.randint(2, 4)]
            i += len(group)
            out.append(example(localize_prompt(name), json.dumps({f"t{k}": s for k, (_, s, _) in enumerate(group, 1)}, ensure_ascii=False),
                               json.dumps({f"t{k}": t for k, (_, _, t) in enumerate(group, 1)}, ensure_ascii=False), f"smol:texts-{lang}-{i}", "localize", lang))
    return out


def document_examples(docs: Iterable[dict[str, Any]], lang: str, system: str, seed: int = 0, max_chars: int = 1400) -> list[Example]:
    """Whole short documents: longer, connected text in the language."""
    rng = random.Random(f"{seed}:doc:{lang}")
    name, out = LANGUAGES[lang], []
    for n, d in enumerate(docs):
        src, trg, a, b = d.get("srcs") or [], d.get("trgs") or [], [], []
        for s, t in zip(src, trg):
            if a and len(" ".join(a)) + len(s) > max_chars:
                break
            a.append(s.strip())
            b.append(t.strip())
        if len(src) != len(trg) or len(a) < 2 or not all(b):
            continue
        en, own = " ".join(a), " ".join(b)
        ways = [rng.choice(_TO).format(l=name, t=en), rng.choice(_FROM).format(l=name, t=own)]
        both = [example(system, ways[0], own, f"smol:doc-{lang}-{n}", "translate", lang), example(system, ways[1], en, f"smol:doc-{lang}-{n}", "translate", lang)]
        out += both if lang in FIRST else [rng.choice(both)]
    return out


def word_examples(words: Iterable[dict[str, Any]], lang: str, system: str, limit: int, per: int = 12) -> list[Example]:
    pairs = [p for p in (pair(r) for r in words) if all(p)][:limit]
    name = LANGUAGES[lang]
    return [example(system, f"What are these words in {name}?\n" + "\n".join(f"- {s}" for s, _ in group),
                    "\n".join(f"- {s}: {t}" for s, t in group), f"smol:words-{lang}-{i}", "translate", lang)
            for i in range(0, len(pairs), per) if len(group := pairs[i:i + per]) > 3]


def pulaar_examples(data: Iterable[dict[str, Any]], system: str) -> list[Example]:
    out = []
    for r in data:
        fr, ful = (r.get("f") or "").strip(), (r.get("p") or "").strip()
        if not fr or not ful or len(fr) + len(ful) > 3_000 or str(r.get("s", "")).startswith(ARPRIM_SKIP):
            continue
        out.append(example(system, f"Traduis en pulaar :\n\n{fr}", ful, f"arprim-pulaar:{r['id']}", "translate", "fuc"))
        out.append(example(system, f"Traduis en français :\n\n{ful}", fr, f"arprim-pulaar:{r['id']}", "translate", "fuc"))
    return out


def tool_call(row: dict[str, Any]) -> tuple[str, dict[str, str]] | None:
    """The tool a request asks for, with arguments in the user's own words; None when the labels leave a doubt."""
    intent = row.get("intent", "")
    if intent not in SLOT_TOOLS:
        return None
    raw = row["text"].encode()
    found: dict[str, list[str]] = defaultdict(list)
    for s in row.get("spans") or []:
        found[s["label"]].append(raw[s["start_byte"]:s["limit_byte"]].decode(errors="ignore").strip())
    labels = SLOT_LABELS[intent]
    if any(len(v) != 1 or not v[0] or v[0] not in row["text"] for v in found.values()) or any(label not in labels.values() for label in found):
        return None  # two places, or a word the tool has no argument for: which is which would be a guess
    args = {a: found[label][0] for a, label in labels.items() if label in found}
    fn = SLOT_TOOLS[intent]["function"]
    return (fn["name"], args) if args and all(a in args for a in fn["parameters"]["required"]) else None


def offered(rng: random.Random, right: str | None, pool: list[str]) -> list[dict[str, Any]]:
    names = rng.sample([p for p in pool if p != right], min(len(pool) - 1, rng.randint(2, 6))) + ([right] if right else [])
    rng.shuffle(names)
    return [SLOT_TOOLS[n] for n in names]


def tool_examples(data: Iterable[dict[str, Any]], lang: str, system: str, seed: int = 0) -> list[Example]:
    rng = random.Random(f"{seed}:tool:{lang}")
    pool = [t for t in SLOT_TOOLS if t not in UNSEEN_TOOLS]
    out = []
    for i, r in enumerate(data):
        call = tool_call(r) if r.get("intent") in pool else None
        if call:
            e = example(system, r["text"], "", f"injongo-intent:{lang}-{i}", "tool", lang, offered(rng, r["intent"], pool))
            e["messages"][-1]["tool_calls"] = [{"type": "function", "function": {"name": call[0], "arguments": call[1]}}]
            out.append(e)
    return out


def chat_examples(data: Iterable[dict[str, Any]], system: str, seed: int = 0) -> tuple[list[Example], list[Example]]:
    """(for training, set aside for the benchmark's "no tool needed" questions)."""
    rng = random.Random(seed)
    groups: dict[str, list[tuple[int, dict[str, Any]]]] = defaultdict(list)
    for i, r in enumerate(data):
        code, answer = r.get("language_code"), (r.get("targets") or "").strip()
        if code in AYA_CAPS and (r.get("inputs") or "").strip() and 15 <= len(answer) <= MAX_CHAT_CHARS and not claims_other_identity(answer):
            groups[code].append((i, r))
    pool, train, aside = [t for t in SLOT_TOOLS if t not in UNSEEN_TOOLS], [], []
    for code, items in groups.items():
        rng.shuffle(items)
        name = "Swahili" if code == "swh" else items[0][1]["language"].replace("Plateau ", "").replace("Standard ", "").replace("Simplified ", "").replace("Traditional ", "").replace("Nyanja", "Chichewa")
        for n, (i, r) in enumerate(items[:AYA_CAPS[code] + 8]):
            told = f"{system}\n\n{answer_in(name)}" if name != "English" and rng.random() < 0.5 else system
            tools = offered(rng, None, pool) if n < 8 or rng.random() < 0.12 else None
            e = example(told, r["inputs"], r["targets"], f"aya:{i}", "no-tool" if tools else "chat", code, tools)
            (aside if n < 8 else train).append(e)
    return train, aside


def dedupe(examples: Iterable[Example]) -> list[Example]:
    seen, out = set(), []
    for e in examples:
        key = _fingerprint(e) + json.dumps(e["messages"][-1].get("tool_calls", ""), sort_keys=True) + e["messages"][0]["content"][:60]
        if key not in seen:
            seen.add(key)
            out.append(e)
    return out


# ------------------------------------------------------------------------------------------------------------- benchmark

BENCH_LANGS = ("ff", "fuc", "ha", "yo", "ig", "sw", "pcm", "am", "wo", "zu", "xh", "so")


def bench_sentences(pairs: Iterable[dict[str, Any]], lang: str, held: set[str], count: int = 30) -> list[dict[str, Any]]:
    chosen = [p for p in (pair(r) for r in pairs) if all(p) and norm(p[0]) in held]
    chosen.sort(key=lambda p: hashlib.sha256(norm(p[0]).encode()).hexdigest())
    name, out = LANGUAGES[lang], []
    for i, (src, trg) in enumerate(chosen[:count]):
        out.append({"id": f"read-{lang}-{i}", "kind": "read", "lang": lang, "system": READ_PROMPT, "user": f"The message:\n{trg}", "ref": src, "max_tokens": 300})
        out.append({"id": f"to-{lang}-{i}", "kind": "to", "lang": lang, "system": CONFIG.system_prompt, "ref": trg, "max_tokens": 400,
                    "user": f"Translate this English text to {name}. Reply with the translation only.\n\n{src}"})
    return out


def bench_tools(data: Iterable[dict[str, Any]], lang: str, count: int = 14) -> list[dict[str, Any]]:
    """Requests of the test split; a third of them for tools that were never in the training data."""
    rng = random.Random(f"bench:{lang}")
    found = [(r, c) for r in data if (c := tool_call(r))]
    rng.shuffle(found)
    unseen = [x for x in found if x[0]["intent"] in UNSEEN_TOOLS][: count // 3]
    seen = [x for x in found if x[0]["intent"] not in UNSEEN_TOOLS][: count - len(unseen)]
    return [{"id": f"tool-{lang}-{i}", "kind": "unseen-tool" if r["intent"] in UNSEEN_TOOLS else "tool", "lang": lang, "system": CONFIG.system_prompt,
             "user": r["text"], "tools": offered(rng, r["intent"], list(SLOT_TOOLS)), "expect": {"name": c[0], "arguments": c[1]}, "max_tokens": 200}
            for i, (r, c) in enumerate(unseen + seen)]


def bench_maths(lang: str, count: int = 20) -> list[dict[str, Any]]:
    """AfriMGSM is for evaluation only: it is read here and never by the training part."""
    path = fetch("afrimgsm", f"data/{lang}/test.tsv")
    out = []
    for line in path.read_text(encoding="utf-8").splitlines()[1:]:
        cells = [c.strip() for c in line.split("\t")]
        number = next((c.replace(",", "") for c in cells[1:] if re.fullmatch(r"-?[\d,]+(\.\d+)?", c)), None)
        if number is None:
            continue
        out.append({"id": f"math-{lang}-{len(out)}", "kind": "math", "lang": lang, "system": CONFIG.system_prompt + "\n\nSolve step by step, briefly. End with one line: Answer: <the number>",
                    "user": cells[0].strip('"'), "ref": number, "max_tokens": 900})
        if len(out) == count:
            break
    return out


# ----------------------------------------------------------------------------------------------------------------- build

GENERAL = (("oasst2", 2500), ("gsm8k", 1500), ("code-contests", 700))
TAUGHT_REPEAT = 12


def build(out_dir: Path, general: bool = True, maths: bool = True, seed: int = 0) -> dict[str, Any]:
    model = spec(MODEL_ID)
    for d in ("smol", "aya", "injongo-intent", "arprim-pulaar", "aro-flows"):
        assert_trainable(d, MODEL_ID)
    held, train, bench = held_out(), [], []

    for lang in LANGUAGES:
        sents = rows("smol", f"smolsent/en_{lang}.jsonl")
        train += sentence_examples(sents, lang, model.system_prompt, held, seed)
        if lang in BENCH_LANGS:
            bench += bench_sentences(sents, lang, held)
        if lang != "fuc":
            train += document_examples(rows("smol", f"smoldoc/en_{lang}.jsonl"), lang, model.system_prompt, seed)
        if lang in WORD_LISTS:
            train += word_examples(rows("smol", f"gatitos/en_{lang}.jsonl"), lang, model.system_prompt, WORD_LISTS[lang])
    train += pulaar_examples(rows("arprim-pulaar", "ARPRIM_corpus_phrases_v1.jsonl"), model.system_prompt)

    for code in INJONGO:
        train += tool_examples(rows("injongo-intent", f"{code}/train.jsonl"), code, model.system_prompt, seed)
        bench += bench_tools(rows("injongo-intent", f"{code}/test.jsonl"), code)
    for i, r in enumerate(rows("injongo-intent", "eng/train.jsonl")):  # the original request next to its English
        raw, text = (r.get("raw") or "").strip(), (r.get("text") or "").strip()
        if raw and text and norm(raw) != norm(text):
            train.append(example(model.system_prompt, _FROM[i % 3].format(t=raw), text, f"injongo-intent:raw-{i}", "translate"))

    import pyarrow.parquet as pq

    chats, aside = chat_examples(pq.read_table(fetch("aya", "data/train-00000-of-00001.parquet")).to_pylist(), model.system_prompt, seed)
    train += chats
    bench += [{"id": f"notool-{e['lang']}-{i}", "kind": "no-tool", "lang": e["lang"], "system": CONFIG.system_prompt, "user": e["messages"][1]["content"],
               "tools": e["tools"], "expect": None, "max_tokens": 200} for i, e in enumerate(aside) if i % 2 == 0]
    train += agent_flows(model.system_prompt, seed)

    if general:
        from .sources import load_source

        for dataset_id, count in GENERAL:
            train += load_source(dataset_id, spec("aro-research") if dataset_id == "gsm8k" else spec("aro-code") if dataset_id == "code-contests" else model, count)
    train = dedupe(train)
    # Nothing the benchmark asks may be in the training file, in any wording that carries the whole sentence.
    asked = {norm(b["user"].split("\n\n")[-1].removeprefix("The message:\n")) for b in bench}
    before = len(train)
    train = [e for e in train if norm(e["messages"][1]["content"].split("\n\n")[-1].removeprefix("The message:\n")) not in asked]
    leaked = before - len(train)

    from .sources import identity_for, language_facts_for, web_grounded_for

    train += (identity_for(model) + web_grounded_for(model) + language_facts_for(model)) * TAUGHT_REPEAT
    random.Random(seed).shuffle(train)
    if maths:
        for lang in ("eng", "hau", "yor", "ibo", "swa", "amh"):
            bench += bench_maths(lang)

    out_dir.mkdir(parents=True, exist_ok=True)
    write_jsonl(out_dir / "train.jsonl", train)
    write_jsonl(out_dir / "bench.jsonl", bench)
    from .prepare import source_counts

    write_manifest(out_dir / "train.jsonl", MODEL_ID, "train", source_counts(train))
    report = {"examples": len(train), "removed_because_in_benchmark": leaked, "kinds": dict(Counter(e["kind"].split(":")[0] for e in train)),
              "languages": dict(Counter(e.get("lang", "general") for e in train).most_common()),
              "sources": source_counts(train), "benchmark": dict(Counter(b["kind"] for b in bench))}
    (out_dir / "report.json").write_text(json.dumps(report, indent=2, ensure_ascii=False), encoding="utf-8")
    return report


def main() -> None:
    p = argparse.ArgumentParser(description="Build the data for ARO's next text model")
    p.add_argument("--out", default="data/next")
    p.add_argument("--no-general", action="store_true", help="Leave out the English, maths and code part")
    p.add_argument("--no-maths", action="store_true", help="Leave the maths questions out of the benchmark")
    a = p.parse_args()
    print(json.dumps(build(Path(a.out), general=not a.no_general, maths=not a.no_maths), indent=2, ensure_ascii=False))


if __name__ == "__main__":
    main()
