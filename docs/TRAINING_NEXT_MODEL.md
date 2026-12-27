# Training ARO's next text model

**State on 22 December 2026: everything is built and rehearsed on a normal computer. No GPU was rented and nothing was spent.
Training starts only after the RunPod account is topped up and the owner has said yes to the run.**

## Why

ARO 1.5 runs on `Qwen/Qwen3-4B`. It is good in English, French, Arabic and other large languages, but it can't read Hausa, Yoruba, Igbo,
Swahili or Fulfulde. In December ARO got a safety net for that ([LANGUAGES.md](LANGUAGES.md)): it notices, says so, and changes nothing on
a guess. A safety net isn't understanding. For that, the model itself has to know the languages.

## The new base model

[`McGill-NLP/AfriqueQwen3.5-4B-50Langs-Instruct-v1`](https://huggingface.co/McGill-NLP/AfriqueQwen3.5-4B-50Langs-Instruct-v1), pinned to
revision `0ff0ff64`. It is Qwen3.5-4B, further trained by McGill NLP on African languages. About the same size as today's model, so it
runs on the same kind of GPU. Its licence (CC-BY-4.0) allows business use with credit.

### What we measured

Both models were asked the same questions on a normal computer, in a compressed form (so the full models may do a little better).
The score is chrF: how much of the text matches a human translation, from 0 to 100. **The samples are small (10 to 15 sentences for each
number): they show large differences, not exact ones.**

| Reading into English | ARO 1.5 today | New base | | Writing in the language | ARO 1.5 today | New base |
|---|---|---|---|---|---|---|
| Hausa | 16.5 | **41.3** | | Hausa | 1.4 | **42.1** |
| Yoruba | 16.6 | **29.3** | | Yoruba | 4.8 | **18.8** |
| Igbo | 18.5 | **43.4** | | Igbo | 10.8 | **46.1** |
| Swahili | 23.6 | **45.9** | | Swahili | 21.5 | **60.2** |
| Fulfulde (Nigeria) | 14.5 | 17.4 | | Fulfulde (Nigeria) | 9.5 | 11.9 |

### Why it can't simply replace today's model

- **Fulfulde:** it doesn't know it either.
- **Tools:** the published model was not trained to call tools. ARO Code and the Workspace depend on them.
- **ARO's formats:** it ignored the JSON format ARO's language reading needs.
- **Facts:** it named the wrong language as the most spoken one in Niger, and copied an Arabic question back.
- It doesn't know that it is ARO.

So it needs one training run of ours on top.

### Does training on Fulfulde help?

Another team trained a Fulfulde model of the same size ([SaarAI](https://huggingface.co/SaarAI)). In our test it scored 35.0 reading
and 22.4 writing, about twice the others. **That number is too good:** their training data includes the collection our test sentences come
from, so it may have seen them. We can't use their model or their mix of data (part of it is non-commercial), but it shows a model
of this size can learn the language. Our own test sentences are kept out of our training data.

## What it is trained on

`python -m aro_training.african` builds it. Every set passes the licence gate; sources and credits are in
[DATASETS.md](../training/aro_data/DATASETS.md). The build on 22 December gave **78,170 examples, 27 million tokens, 30 African languages**.

| Part | Examples | From |
|---|---|---|
| Translating both ways: sentences, short documents, word lists | 33,743 | Google SMOL (CC-BY-4.0), ARPRIM French–Pulaar (CC-BY-4.0) |
| Questions and answers written by native speakers | 17,663 | Aya (Apache-2.0) |
| Reading a message into English, in ARO's JSON format | 13,756 | SMOL |
| Choosing the right tool, with the user's own words filled in | 3,718 | Masakhane InjongoIntent (Apache-2.0) |
| Tools on offer but not needed: just answer | 2,464 | Aya |
| English conversation, maths, code (so that they aren't forgotten) | 4,698 | oasst2, GSM8K, CodeContests |
| ARO's own texts into the user's language, as JSON | 1,144 | SMOL |
| ARO Code's way of working: find, read, change, commit, report | 360 | written by ARO |
| Who ARO is, language facts, answering from web results | 624 | written by ARO |

**Fulfulde and Pulaar have 7,370 examples**, the most of all African languages, because nobody else's model covers them.

**Adlam needs no training.** ARO turns Adlam into Latin letters on the server and turns the answer back. That is better and cheaper: the
Fulfulde model above read the same 8 sentences with a score of 38.8 in Latin letters and 17.9 in Adlam (its Adlam answers were made up),
and Adlam needs about seven times as many tokens.

### What was left out, and why

| Set | Reason |
|---|---|
| Maths problems in nine African languages (Taresco) | translated with GPT-4o; its terms forbid training a competing model on its output |
| 50,000 Fulfulde instructions (27Group) | made with Gemini, same reason |
| MauriCorpus, and the SaarAI mix that contains it | non-commercial |
| OLDI Seed (6,193 Fulfulde sentences) | share-alike: needs a lawyer's answer first. **It would be the best extra Fulfulde source** |
| A novel, a personal testimony and a history book inside ARPRIM | not certain that the set's licence covers the books |

## The run

One script, `training/scripts/runpod_next.sh`, on one 24 GB GPU:

1. install the programs and check that the GPU and its fast library work
2. build the data
3. test the new base as it is, and today's ARO. If the server can't run the new kind of model, that shows here, before the expensive part
4. train (LoRA in 16-bit; this model family shouldn't be trained in 4-bit)
5. put the result into the model's own files
6. test the new ARO, compare, write **GO** or **NO-GO** with reasons, and stop the pod

It writes only to its own folder (`/workspace/aro/next`). **It never changes the live ARO.** A run that is cut off continues where it was.

### Price

| | |
|---|---|
| GPU | RTX PRO 4000 24 GB, **$0.57 an hour**, well in stock on 22 December in the data centre of the live ARO's storage. Second choice: RTX PRO 4500 32 GB, $0.72, low stock. The RTX 4090 isn't offered there |
| Training | 3,545 steps, 28 million tokens. **The speed is not measured yet.** Between 1,500 and 6,000 tokens a second that is 1.3 to 5.2 hours |
| Installing, downloading, testing | about 1 to 2 hours (estimate) |
| Likely total | **$1.50 to $5** |
| Most it can cost | **about $6.50**: the pod stops itself after 9 hours, whatever happens |
| Suggested top-up | **$20**: one full run, a second one if the first is a no-go, the live test afterwards, and ARO's normal use meanwhile |

The run times its first 30 steps, prints the expected hours and price, and **stops by itself if training would take more than 6 hours**.

About 50 GB of programs and downloads go on the pod's own disk (80 GB container disk) and about 10 GB of results on the storage volume.
That volume holds 80 GB in all; the script stops at the start if less than 12 GB is free. The pod is deleted once its result is kept.

**27 December 2026: the run started and stopped itself, as it should.** The base and current models had answered the test questions, and training
was learning normally (loss 1.384 to 1.341 in 30 steps). On the RTX PRO 4000 at $0.57 an hour the whole training would take **about 6.8 hours and
$3.89**, over the 6 hour limit, so it ended there. Nothing was broken. To run it to the end: remove `/workspace/aro/next/finished`, set
`ARO_MAX_HOURS=8`, and create the pod with RunPod's own stop time. It needs the owner's yes for the new price.

### Cloud storage and interruptible ("spot") pods

The owner asked on 22 December 2026 whether the script should pull the data from cloud storage when a spot pod boots, push the final weights
back, and end the pod. Checked against RunPod's documentation of that day:

| The idea | Verdict |
|---|---|
| Fetch the data only when the pod starts | **Good, and already so.** The code, data and base model are fetched at the start; nothing waits on a paid disk |
| Put the result into cloud storage | **Good, and already so.** `/workspace` is a RunPod network volume: it outlives every pod, and the live ARO reads its model from the same volume. A second bucket would mean one more copy, one more key and no gain. The volume can also be read without a pod ([S3-compatible API](https://docs.runpod.io/storage/s3-api), its data centre EU-RO-1 is supported) |
| Push only the **final** weights | **Not good enough on a spot pod.** It can be stopped at any time and its own disk is then cleared ([RunPod](https://docs.runpod.io/pods/maintenance-and-outages)); everything since the start would be lost. So a checkpoint goes to the volume about 15 times during the training, every 5 to 20 minutes at the expected speeds |
| End the pod by itself | **Good, and made safer now.** The script checks that the pod really ended, tries again, and with `ARO_DELETE_POD=1` deletes it when stopping doesn't work. Before, one failed stop could have left the GPU running |
| Use a spot pod | **Ready, but not for this run.** Spot pods can't be rented through RunPod's normal API or command-line tool, only with a bid through its older one. This run costs $1.50 to $5, so the saving is a dollar or two against possibly waiting for a GPU. For runs of $20 and more it is worth it |

For a spot pod the script is the pod's start command, so that it goes on by itself after an interruption (`--docker-args` or "container start command"):

```bash
bash -c 'export ARO_BOOT=1 ARO_DELETE_POD=1 ARO_GPU_PRICE=0.57; curl -fsSL https://raw.githubusercontent.com/AffanNamu/corebridge_ai/aro-ai-v1/training/scripts/runpod_next.sh -o /root/run.sh && bash /root/run.sh'
```

When the run has ended, `finished` in its folder says how, and a restarted pod only ends itself. `ARO_DELETE_POD=1` is only for pods with the storage volume
at `/workspace`. Tested with a pretend RunPod (`training/tests/test_next.py`), not yet on a real pod.

### Before it starts: what the owner says yes to

- renting the GPU, with the price of that day
- using the storage volume the live ARO uses (`hft1uhuh4z`), in a new folder, so that the live server can load the result later

## Go or no-go

1,188 questions, ARO's own test sets included, are asked to today's ARO, the new base and the new ARO. The new one passes only if **all** of this holds:

| Test | Rule |
|---|---|
| Answers in ARO's JSON format | at least 95% |
| Understanding Hausa, Yoruba, Igbo, Swahili | each at least 5 points better than today |
| Understanding Fulfulde and Pulaar | each at least 8 points better than today's ARO **and** the untrained base |
| Choosing the right tool | at least 90% |
| Filling in the tool correctly | at least 80% |
| Using no tool when none is needed | at least 95% |
| English maths | not more than 5 points worse |
| ARO's own test questions | not more than 3 points worse, and no identity or safety question gets worse |

A third of the tool questions are about tools it never saw in training. The 100 English sentences behind the translation test, in every language,
are in `training/eval/smol_heldout.json` and never enter the training data.

The numbers can't judge style, politeness or dialect. **Before Fulfulde is announced, native speakers should read real answers.**

## Going live, after a GO

Each step needs its own yes. `aro-models` is the endpoint of the live ARO.

1. In the RunPod console, change these settings of `aro-models` (not through the API: it replaces all settings at once, including secret ones):
   - `MODEL_NAME` → `/runpod-volume/aro/next/run-1/model`
   - `TOOL_CALL_PARSER` → `qwen3_coder`
   - `VLLM_EXTRA_ARGS` → `--language-model-only`
   - `ENABLE_LORA` → `false`. The research add-on was made for the old base and can't be loaded on the new one; research then uses the general model
   - the worker must contain vLLM 0.17 or newer
2. Ask it real questions in the app: chat in six languages, an Adlam message, an ARO Code task, a Workspace task.
3. Only then lift the limits: `WEAK` and `STRONG` in `_shared/message_language.ts`, and `ARO_SENTENCE_TRANSLATION_LIMITED`.
4. Put the credit in the app's licences page: *Built on AfriqueQwen3.5-4B by McGill NLP (CC-BY-4.0)*, with SMOL, ARPRIM and Aya.

**Going back:** put the old settings back. The old model and its files are not touched, so that takes one restart.

## What to know

- **GPT-4.1 in the base model.** Its makers write that 324 million tokens of their training text were translated with GPT-4.1
  ([paper](https://arxiv.org/abs/2601.06395)). They released the model for business use, but OpenAI's terms restrict such use of its output.
  A lawyer should look at this before a large launch. Our own training data contains none.
- **No Fulfulde conversations exist** in any set we may use, only translations. ARO will learn to read and write Fulfulde; how natural its
  conversation becomes is not known until the test.
- **The training text for the languages is mostly translated sentences**, so everyday spoken style will be weaker than correct written style.
- **Maths:** on six school problems per language, today's ARO solved 6 in English, 1 in Swahili and none in Hausa, Yoruba or Igbo. The new
  base solved 5 in English (one of them counted by hand, because it named the time last), 3 in Hausa, and 4 each in Yoruba, Swahili and Igbo:
  15 of 24 in the African languages against 1 of 24. English maths must still be watched: the training data holds 1,500 maths problems, and
  the go/no-go rules refuse a model that got clearly worse. Six problems per language can't show more than that.
- Pictures stay with the vision service; the new model reads only text.
- The name stays **ARO 1.5** unless the owner chooses another one.

## For developers

```bash
cd training
python -m aro_training.african --out data/next                         # data, benchmark and report.json (about 2 minutes)
ARO_FOUNDATION=afrique-4b python -m aro_training.lora --plan           # steps, tokens, hours; no GPU needed
python -m pytest -q                                                    # includes a real training and merge of a tiny model when torch is installed
```

| File | What it does |
|---|---|
| `models/foundations.json`, `aro_training/foundations.py` | the base models, their versions, licences and how to serve them |
| `aro_training/african.py`, `tasks.py`, `flows.py` | the data and the benchmark; ARO's formats (a test compares them with the app's code) |
| `aro_training/lora.py` | the trainer, with the time and price limit |
| `aro_training/merge.py` | puts the LoRA into the model's files |
| `aro_training/african_eval.py` | asks, scores and decides |
| `scripts/runpod_next.sh` | the whole run |

**What the rehearsal covered.** A tiny random model with the same kinds of layers and the real tokenizer went through the whole script:
tests, training, merging, tests again, decision. The merged model answers the same as the trained one (largest difference 0.0000004).
It was cut off on purpose and continued without repeating the finished tests. **It found two faults that could have ended the paid run:**
scoring all 248,000 possible words for every position filled the memory (now only the answers are scored), and one lost connection stopped the
final test (now it tries again). **Not covered:** the GPU itself, its fast library, vLLM with this model, and the speed.
