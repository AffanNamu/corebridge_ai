import json
from xml.etree import ElementTree

from aro_training import curve


def ex(i):
    return {"messages": [{"role": "user", "content": f"q{i}"}, {"role": "assistant", "content": f"a{i}"}]}


def test_the_held_out_set_is_small_stable_and_never_trained_on():
    data = [ex(i) for i in range(1000)]
    train, held = curve.split_holdout(data, share=0.03, cap=200)
    assert len(held) == 30 and len(train) == 970
    assert not {json.dumps(e) for e in held} & {json.dumps(e) for e in train}
    # the same data in another order holds out the same examples
    _, held2 = curve.split_holdout(list(reversed(data)), share=0.03, cap=200)
    assert sorted(map(json.dumps, held2)) == sorted(map(json.dumps, held))
    # training order is kept
    assert train == [e for e in data if e not in held]


def test_holdout_size_limits():
    assert curve.holdout_size(50, 0.03, 200) == 0, "tiny sets train on everything"
    assert curve.holdout_size(500, 0.03, 200) == 20, "at least 20 so the number means something"
    assert curve.holdout_size(100_000, 0.03, 200) == 200, "capped so evaluation stays quick"
    assert curve.holdout_size(5000, 0, 200) == 0, "ARO_EVAL_SHARE=0 turns it off"


def test_eval_about_eight_times_per_run():
    # aro-1.5: ~7,800 examples, batch 2 × accumulation 4 → 975 steps
    assert curve.eval_steps(7800, 2, 4, 1) == 122
    assert curve.eval_steps(10, 2, 4, 1) == 1


def test_points_are_recorded_and_a_resumed_run_does_not_double_count(tmp_path):
    f = tmp_path / curve.CURVE_FILE
    assert curve.record({"grad_norm": 1.0}, 5, 0.1) is None
    for step, loss in [(10, 2.0), (20, 1.6), (30, 1.4)]:
        curve.append(f, curve.record({"loss": loss, "learning_rate": 2e-4}, step, step / 100))
    curve.append(f, curve.record({"eval_loss": 1.5}, 20, 0.2))
    curve.append(f, curve.record({"loss": 1.55}, 20, 0.2))  # resumed from a checkpoint at step 20
    with f.open("a") as h:
        h.write('{"step": 40, "lo')  # cut off when the pod stopped
    pts = curve.load(f)
    assert [(p["step"], p.get("loss"), p.get("eval_loss")) for p in pts] == [(10, 2.0, None), (20, 1.55, None), (20, None, 1.5), (30, 1.4, None)]
    assert curve.record({"loss": float("nan")}, 1, 0) is None


def test_summary_flags_overfitting():
    pts = [{"step": s, "loss": 2 - s / 100} for s in range(10, 101, 10)]
    pts += [{"step": 25, "eval_loss": 1.8}, {"step": 50, "eval_loss": 1.5}, {"step": 75, "eval_loss": 1.52}, {"step": 100, "eval_loss": 1.7}]
    s = curve.summary(pts)
    assert s["first_loss"] == 1.9 and s["min_loss"] == 1.0 and s["last_loss"] == 1.0
    assert s["eval_loss"] == 1.7 and s["best_eval_loss"] == 1.5 and s["best_eval_step"] == 50
    assert s["overfitting"] is True
    assert curve.summary([{"step": 10, "loss": 1}, {"step": 20, "eval_loss": 1}])["overfitting"] is False


def test_run_svg_and_history(tmp_path):
    run = tmp_path / "outputs" / "aro-1.5" / "run-20261207-0900"
    for step in range(10, 210, 10):
        curve.append(run / curve.CURVE_FILE, {"step": step, "loss": 2 - step / 400})
    curve.append(run / curve.CURVE_FILE, {"step": 100, "eval_loss": 1.8})
    curve.append(run / curve.CURVE_FILE, {"step": 200, "eval_loss": 1.6})
    out = curve.write_svg(run, "ARO 1.5")
    root = ElementTree.fromstring(out.read_text())
    assert "ARO 1.5: training loss 1.98 → 1.5" in out.read_text()
    assert len(root.findall("{http://www.w3.org/2000/svg}circle")) >= 2
    ElementTree.fromstring(curve.svg([], "empty"))  # an empty curve still draws

    for model, stamp, loss, ev in [("aro-1.5", "2026-11-23T05:30:00Z", 1.456, None), ("aro-1.5", "2026-12-07T09:20:00Z", 1.40, 1.52),
                                   ("aro-code", "2026-11-23T05:40:00Z", 1.007, None)]:
        m = tmp_path / "outputs" / model / f"run-{stamp[:10]}" / "adapter" / "aro_manifest.json"
        m.parent.mkdir(parents=True, exist_ok=True)
        m.write_text(json.dumps({"model_id": model, "created_at": stamp, "examples": 100, "train_loss": loss,
                                 "curve": {"eval_loss": ev} if ev else {}}))
    rows = curve.history(tmp_path / "outputs")
    assert [(r["model"], r["train_loss"], r["eval_loss"]) for r in rows] == [("aro-1.5", 1.456, None), ("aro-code", 1.007, None), ("aro-1.5", 1.40, 1.52)]
    t = curve.history_table(rows)
    assert "| 2026-12-07T09:20 | aro-1.5 | run-2026-12-07 | 100 | 1.400 | 1.520 |" in t
    ElementTree.fromstring(curve.history_svg(rows))
