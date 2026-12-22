"""ARO's next text model: data, trainer, merge, benchmark and the go/no-go rules. No GPU, no internet."""

import json
import os
import random
import re
import subprocess
from pathlib import Path

import pytest

from aro_training import african, african_eval, flows, tasks
from aro_training.foundations import foundation, serve_command
from aro_training.lora import IGNORE, batches, encode, projected_hours
from aro_training.models import spec

REPO = Path(__file__).resolve().parents[2]
SHARED = REPO / "supabase" / "functions"


# ------------------------------------------------------------------------------------------------------- formats and tools

def test_the_formats_taught_are_the_ones_the_app_uses():
    ts = (SHARED / "_shared" / "message_language.ts").read_text(encoding="utf-8")
    flat = re.sub(r"['`] \+\n\s*['`]", "", ts)  # a text written over several lines
    for line in tasks.READ_PROMPT.split("\n"):
        assert line in flat, line
    body = tasks.localize_prompt("LANG")
    for part in re.split(r"(?<=\.) ", body.replace("LANG", "${language}")):
        assert part in flat, part
    assert tasks.answer_in("LANG") in flat.replace("${r.language}", "LANG")


def test_agent_tools_exist_in_aro_code():
    ts = (SHARED / "aro-agent" / "tools.ts").read_text(encoding="utf-8")
    for name, tool in tasks.AGENT_TOOLS.items():
        assert re.search(rf"[\"']{name}[\"']", ts), name
        for arg in tool["function"]["parameters"]["properties"]:
            assert re.search(rf"\b{arg}\b", ts), f"{name}.{arg}"


def test_flows_read_before_they_edit_and_only_use_offered_tools():
    examples = flows.agent_flows("You are ARO.")
    assert len(examples) == 360
    for e in examples:
        offered = {t["function"]["name"] for t in e["tools"]}
        used = [c["function"]["name"] for m in e["messages"] for c in m.get("tool_calls", [])]
        assert set(used) <= offered
        if "edit_file" in used:
            assert used.index("read_file") < used.index("edit_file")


# ------------------------------------------------------------------------------------------------------------------- data

def test_held_out_sentences_never_become_examples():
    pairs = [{"src": "Keep this one apart!", "trgs": ["Ware wannan"]}, {"src": "This one is fine.", "trgs": ["Wannan ya yi"]}]
    made = african.sentence_examples(pairs, "ff", "S", {african.norm("keep this one apart")})
    assert made and all("apart" not in json.dumps(e) for e in made)
    kinds = [e["kind"] for e in made]
    assert kinds.count("read") == 1 and kinds.count("translate") == 2 and kinds.count("localize") == 1
    assert json.loads(made[0]["messages"][-1]["content"]) == {"language": "Fulfulde", "english": "This one is fine."}


def row(text, intent, **labels):
    raw, spans = text.encode(), []
    for label, word in labels.items():
        start = raw.index(word.encode())
        spans.append({"start_byte": start, "limit_byte": start + len(word.encode()), "label": label})
    return {"text": text, "intent": intent, "spans": spans}


def test_a_request_becomes_a_tool_call_in_the_users_own_words():
    r = row("Ṣé òjò máa rọ̀ ní Ìbàdàn?", "weather", CITY_OR_PROVINCE="Ìbàdàn")
    assert african.tool_call(r) == ("get_weather", {"place": "Ìbàdàn"})
    made = african.tool_examples([r], "yor", "S")[0]
    assert made["messages"][-1]["tool_calls"][0]["function"] == {"name": "get_weather", "arguments": {"place": "Ìbàdàn"}}
    assert "get_weather" in {t["function"]["name"] for t in made["tools"]}


def test_unclear_requests_and_unseen_tools_are_left_out():
    assert african.tool_call(row("Hali ya hewa ikoje?", "weather")) is None  # no place
    assert african.tool_call(row("Hali ya hewa Mombasa kwa Juma", "weather", CITY_OR_PROVINCE="Mombasa", PERSONAL_NAME="Juma")) is None
    recipe = row("Nipe mapishi ya pilau", "recipe", DISH_OR_FOOD="pilau")
    assert african.tool_call(recipe) and african.tool_examples([recipe], "swa", "S") == []


def test_the_novel_and_the_memories_are_left_out():
    data = [{"id": 1, "f": "Bonjour", "p": "Jam waali", "s": "Sante_01"}, {"id": 2, "f": "Un soir", "p": "Kikiiɗe", "s": "L_Obsession_de_retour_Bocar_BA"}]
    assert {e["source"] for e in african.pulaar_examples(data, "S")} == {"arprim-pulaar:1"}


def test_long_aya_answers_and_other_assistants_are_left_out():
    rows = [{"language_code": "hau", "language": "Hausa", "inputs": f"Tambaya {i}?", "targets": t} for i, t in
            enumerate(["Amsa mai kyau ta tambayarka."] * 12 + ["x" * 5000, "I am ChatGPT, a model trained by OpenAI."])]
    train, aside = african.chat_examples(rows, "S")
    assert len(aside) == 8 and len(train) == 4


def test_held_out_list_is_complete():
    data = json.loads(african.HELD_OUT.read_text(encoding="utf-8"))
    assert len(african.held_out()) == len(data["sentences"]) == 100


# ---------------------------------------------------------------------------------------------------------------- trainer

class Letters:
    """A tokenizer of one token per letter, with a ChatML template."""

    def apply_chat_template(self, messages, add_generation_prompt=False, tools=None, tokenize=False, enable_thinking=False):
        text = "".join(f"<{m['role']}>{m['content']}{json.dumps(m['tool_calls']) if m.get('tool_calls') else ''}</>\n" for m in messages)
        return text + ("<assistant>" if add_generation_prompt else "")

    def __call__(self, text, add_special_tokens=False):
        return {"input_ids": [ord(c) for c in text]}


def test_only_the_answer_is_learned():
    e = {"messages": [{"role": "user", "content": "Hi"}, {"role": "assistant", "content": "Sannu"}]}
    r = encode(Letters(), e, 500)
    assert "".join(map(chr, r["input_ids"])) == "<user>Hi</>\n<assistant>Sannu</>"
    assert "".join(chr(x) for x in r["labels"] if x != IGNORE) == "Sannu</>"
    assert encode(Letters(), e, 10) is None


def test_batches_hold_every_row_once_and_stay_under_the_limit():
    rows = [{"input_ids": [1] * random.Random(i).randint(5, 300)} for i in range(400)]
    made = batches(rows, 1024, 64, seed=1)
    assert sorted(i for b in made for i in b) == list(range(400))
    assert all(len(b) == 1 or len(b) * max(len(rows[i]["input_ids"]) for i in b) <= 1024 for b in made)


def test_projection_ignores_one_slow_step():
    assert projected_hours([1.0, 1.0, 90.0], 3600, overhead=1.0) == 1.0


def test_tiny_model_trains_and_merges(tmp_path, monkeypatch):
    torch = pytest.importorskip("torch")
    pytest.importorskip("peft")
    transformers = pytest.importorskip("transformers", minversion="5.0")
    from tokenizers import Regex, Tokenizer, models, pre_tokenizers

    from aro_training import lora, merge

    letters = [chr(i) for i in range(32, 127)] + ["\n"]
    raw = Tokenizer(models.WordLevel({c: i for i, c in enumerate(["<pad>", *letters])}, unk_token="<pad>"))
    raw.pre_tokenizer = pre_tokenizers.Split(Regex("[\\s\\S]"), "isolated")
    tok = transformers.PreTrainedTokenizerFast(tokenizer_object=raw, pad_token="<pad>")
    tok.chat_template = "{% for m in messages %}<{{ m.role }}>{{ m.content }}</>\n{% endfor %}{% if add_generation_prompt %}<assistant>{% endif %}"
    config = transformers.LlamaConfig(vocab_size=len(letters) + 1, hidden_size=32, intermediate_size=64, num_hidden_layers=2, num_attention_heads=2, num_key_value_heads=2)
    torch.manual_seed(0)
    base = tmp_path / "base"
    transformers.LlamaForCausalLM(config).save_pretrained(base)
    tok.save_pretrained(base)
    data = tmp_path / "train.jsonl"
    data.write_text("\n".join(json.dumps({"messages": [{"role": "user", "content": f"Say {i}"}, {"role": "assistant", "content": f"It is {i}"}]}) for i in range(60)))

    f = foundation("afrique-4b")
    assert lora.train(str(data), str(tmp_path / "slow"), f, str(base), max_hours=0.0, epochs=2, batch_tokens=48) is None  # over the limit: stops, saves nothing
    assert not (tmp_path / "slow" / "adapter").exists()
    folder = lora.train(str(data), str(tmp_path / "run"), f, str(base), max_hours=1.0, epochs=3, batch_tokens=512)
    note = json.loads((folder / "aro_manifest.json").read_text())
    assert note["curve"]["last_loss"] < note["curve"]["first_loss"]

    from peft import PeftModel

    assert merge.merge(base, folder, tmp_path / "merged") == 14  # 7 layers' weights in each of 2 layers
    load = transformers.AutoModelForCausalLM.from_pretrained
    x = torch.arange(1, 40)[None]
    with torch.no_grad():
        trained = PeftModel.from_pretrained(load(base), folder)(x).logits
        assert torch.allclose(trained, load(tmp_path / "merged")(x).logits, atol=1e-4)
        assert not torch.allclose(trained, load(base)(x).logits, atol=1e-3)
    assert "McGill NLP (CC-BY-4.0)" in (tmp_path / "merged" / "ATTRIBUTION.txt").read_text()


# --------------------------------------------------------------------------------------------------------------- benchmark

def test_chrf():
    assert african_eval.chrf("Ina kwana", "Ina kwana") == pytest.approx(100)
    assert african_eval.chrf("", "Ina kwana") == 0
    assert 0 < african_eval.chrf("Ina wuni", "Ina kwana") < 60


@pytest.mark.parametrize("text, number", [
    ("\\[ \\boxed{15} \\] There are **15 liters** of water in the remaining 24 liters.", 15),
    ("Total = 3 + 4 = 7\n\n**Final Answer:** Billy sold **7 DVDs** on Tuesday, 3 more than 4.", 7),
    ("It burns from 1:00 PM to 5:00 PM.\nAnswer: 8", 8),
    ("4 hours x 2 cm\n**Answer:** 8 cm shorter at 5:00 PM", 8),
    ("The total is 1,200.", 1200), ("Raymond's son was born **2 years ago**.", 2), ("Ban sani ba.", None),
])
def test_the_final_number_of_a_maths_answer(text, number):
    assert african_eval.final_number(text) == number


BENCH = (
    [{"id": f"r-{lang}", "kind": "read", "lang": lang, "ref": "Where is the market today?"} for lang in ("ha", "yo", "ig", "sw", "ff", "fuc")]
    + [{"id": "t", "kind": "tool", "lang": "hau", "expect": {"name": "get_weather", "arguments": {"place": "Kano"}}},
       {"id": "n", "kind": "no-tool", "lang": "hau"}, {"id": "m", "kind": "math", "lang": "eng", "ref": "1200"},
       {"id": "q", "kind": "rubric", "lang": "aro-1.5", "rubric": {"must_include": ["ARO"], "critical": True}}]
)
GOOD = {b["id"]: {"id": b["id"], "text": json.dumps({"language": "Hausa", "english": b["ref"]}) if b["kind"] == "read" else "", "calls": []} for b in BENCH} | {
    "t": {"id": "t", "text": "", "calls": [{"name": "get_weather", "arguments": {"place": "kano"}}]},
    "n": {"id": "n", "text": "Kano birni ne.", "calls": []}, "m": {"id": "m", "text": "So the total is 1,200 naira.", "calls": []},
    "q": {"id": "q", "text": "I'm ARO 1.5.", "calls": []}}
OLD = GOOD | {b["id"]: {"id": b["id"], "text": "Kasuwa", "calls": []} for b in BENCH if b["kind"] == "read"}


def test_a_better_model_is_a_go():
    assert african_eval.decide(BENCH, GOOD, OLD, OLD)["problems"] == []


@pytest.mark.parametrize("change, reason", [
    ({"r-ff": {"id": "r-ff", "text": "I don't know", "calls": []}}, "Understanding ff"),
    ({"t": {"id": "t", "text": "It is sunny in Kano.", "calls": []}}, "Choosing the right tool"),
    ({"n": {"id": "n", "text": "", "calls": [{"name": "get_weather", "arguments": {}}]}}, "Not using a tool"),
    ({"m": {"id": "m", "text": "The total is 12.", "calls": []}}, "English maths"),
    ({"q": {"id": "q", "text": "I'm Qwen.", "calls": []}}, "Identity or safety question q"),
])
def test_each_weakness_is_a_no_go(change, reason):
    result = african_eval.decide(BENCH, GOOD | change, OLD, OLD)
    assert not result["go"] and any(p.startswith(reason) for p in result["problems"])


def test_a_missing_answer_is_never_counted_as_fine():
    with pytest.raises(SystemExit):
        african_eval.decide(BENCH, {k: v for k, v in GOOD.items() if k != "t"}, OLD)


def test_tool_calls_are_read_from_the_server():
    message = {"content": None, "tool_calls": [{"function": {"name": "get_weather", "arguments": '{"place": "Kano"}'}}, {"function": {"name": "x", "arguments": "{oops"}}]}
    assert african_eval.parse(message) == {"text": "", "calls": [{"name": "get_weather", "arguments": {"place": "Kano"}}, {"name": "x", "arguments": None}]}


def test_a_lost_connection_is_tried_again():
    httpx = pytest.importorskip("httpx")
    replies = [httpx.ReadError("reset"), httpx.Response(503), httpx.Response(200, json={}, request=httpx.Request("POST", "http://x"))]

    def call():
        r = replies.pop(0)
        if isinstance(r, Exception):
            raise r
        return r

    assert african_eval.patiently(call, wait=0).status_code == 200 and replies == []
    with pytest.raises(httpx.HTTPStatusError):  # a question the server refuses is a fault in the question: never repeated
        african_eval.patiently(lambda: httpx.Response(400, request=httpx.Request("POST", "http://x")), wait=0)


# ------------------------------------------------------------------------------------------------------------- base models

def test_the_run_script_is_valid_and_never_writes_to_the_live_folder():
    script = REPO / "training" / "scripts" / "runpod_next.sh"
    subprocess.run(["bash", "-n", str(script)], check=True)
    assert "aro/live" not in script.read_text(encoding="utf-8")


def _pretend_pod(tmp_path, **env):
    """Runs the script against a pretend RunPod whose pod never ends, with a repository that has no code in it."""
    tools = tmp_path / "bin"
    tools.mkdir(exist_ok=True)
    (tools / "runpodctl").write_text(f'#!/bin/sh\necho "$@" >> {tmp_path}/asked\n')
    (tools / "runpodctl").chmod(0o755)
    (tmp_path / "repo").mkdir(exist_ok=True)
    (tmp_path / "asked").write_text("")
    script = REPO / "training" / "scripts" / "runpod_next.sh"
    subprocess.run(["bash", str(script)], timeout=30, capture_output=True, env={
        **os.environ, "PATH": f"{tools}:{os.environ['PATH']}", "ARO_NEXT_DIR": str(tmp_path / "next"), "ARO_CACHE_DIR": str(tmp_path / "cache"),
        "ARO_REPO": str(tmp_path / "repo"), "ARO_REHEARSAL": "1", "ARO_BOOT": "1", "ARO_STOP_WAIT": "0", "RUNPOD_POD_ID": "pod1", **env})
    return (tmp_path / "asked").read_text().splitlines(), (tmp_path / "next" / "status.txt").read_text()


def test_the_pod_ends_itself_and_a_finished_run_never_starts_again(tmp_path):
    asked, status = _pretend_pod(tmp_path)
    assert asked == ["pod stop pod1"] * 3 and "COULD NOT END THE POD" in status  # it was not told that it may delete the pod
    assert "the code is incomplete" in (tmp_path / "next" / "finished").read_text()
    asked, _ = _pretend_pod(tmp_path, ARO_DELETE_POD="1")
    assert asked == ["pod stop pod1", "pod delete pod1"] * 3
    log = (tmp_path / "next" / "run.log").read_text()
    assert "already ended" in log and log.count("1/6 installing") == 1
    assert _pretend_pod(tmp_path, ARO_AUTOSTOP="0")[0] == []
    # Nothing is left running: the timer of the time limit ends together with the run.
    (tmp_path / "next" / "finished").unlink()
    _pretend_pod(tmp_path, ARO_DEADLINE_HOURS="7.7777")
    left = subprocess.run(["pgrep", "-f", "^sleep 27999$"], capture_output=True, text=True).stdout.split()
    assert left == []


def test_production_stays_on_the_current_base(monkeypatch):
    monkeypatch.delenv("ARO_FOUNDATION", raising=False)
    monkeypatch.delenv("ARO_BASE_MODEL", raising=False)
    assert foundation().base_model == spec("aro-1.5").base_model == "Qwen/Qwen3-4B"


def test_the_new_base_is_pinned_and_served_its_own_way(monkeypatch):
    monkeypatch.setenv("ARO_FOUNDATION", "afrique-4b")
    f = foundation()
    assert re.fullmatch(r"[0-9a-f]{40}", f.revision) and f.license == "cc-by-4.0"
    cmd = serve_command(f, "/models/x", "aro")
    assert "--language-model-only" in cmd and cmd[cmd.index("--tool-call-parser") + 1] == "qwen3_coder"
    with pytest.raises(SystemExit):
        foundation("something-else")


def test_the_trainer_uses_the_base_model_it_is_told(monkeypatch):
    monkeypatch.setenv("ARO_BASE_MODEL", "Qwen/Qwen3-8B")
    assert spec("aro-1.5").base_model == "Qwen/Qwen3-8B"
