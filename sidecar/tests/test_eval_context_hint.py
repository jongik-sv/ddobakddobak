import asyncio
import importlib.util
import json
import shutil
import wave
from pathlib import Path

import numpy as np
import pytest

_spec = importlib.util.spec_from_file_location(
    "eval_context_hint", Path(__file__).resolve().parent.parent / "scripts" / "eval_context_hint.py")
ech = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(ech)


def test_count_occurrences_ignores_space_and_case():
    assert ech.count_occurrences("Foo Bar foobar", "foo bar") == 2
    assert ech.count_occurrences("abc", "") == 0


def test_split_hint_terms_dedup():
    assert ech.split_hint_terms("A사, 가나다, a사 ,x") == ["A사", "가나다"]
    assert ech.split_hint_terms(None) == []


def test_over_bias_terms():
    terms = ["또박", "서버", "쿠버네티스"]
    out = ech.over_bias_terms(terms, "또박 서버 쿠버네티스", "또박 이야기", "서버 요약")
    assert out == ["쿠버네티스"]


def test_percentile():
    assert ech.percentile([], 50) is None
    assert ech.percentile([10], 95) == 10
    assert ech.percentile([0, 100], 50) == 50


def test_cer():
    assert ech.cer("abc", "abc") == 0
    assert ech.cer("abd", "abc") == pytest.approx(1 / 3)
    assert ech.cer("x", "") is None


def test_split_pcm():
    pcm = b"\x00\x00" * ech.SAMPLE_RATE * 5  # 5s
    parts = ech.split_pcm(pcm, 2)
    assert [len(p) for p in parts] == [64000, 64000, 32000]


def test_summarize_condition():
    rows = [{"meeting_id": 1, "window_idx": 0, "hint_key": "50", "text": "정답 오답 신규",
             "latencies_ms": [10, 30], "echo_dropped": 2, "echo_in_output": 0}]
    m = ech.summarize_condition(
        rows, {(1, 0): "오답"}, {1: ""}, {1: [{"from": "오답", "to": "정답"}]},
        {(1, "50"): "정답, 신규"}, {(1, 0): "정답 오답 신규"})
    assert m["from_text_count"] == 1 and m["to_text_count"] == 1
    assert m["over_bias"] == 2  # 정답, 신규 모두 none 출력/요약에 없음
    assert m["hint_echo_dropped"] == 2 and m["cer_mean"] == 0


def test_dry_run_end_to_end(tmp_path, monkeypatch):
    if shutil.which("ffmpeg") is None:  # ffmpeg 없으면 디코드만 대체(나머지 경로는 그대로)
        monkeypatch.setattr(ech, "decode_window", lambda p, s, e: b"\x00\x00" * 16000 * 10)
    wav = tmp_path / "a.wav"
    with wave.open(str(wav), "wb") as w:
        w.setnchannels(1); w.setsampwidth(2); w.setframerate(16000)
        w.writeframes(np.zeros(16000 * 12, dtype=np.int16).tobytes())
    es = {"recording_meetings_at_export": 0, "meetings": [{
        "meeting_id": 1, "audio_path": str(wav),
        "hints": {"none": None, "50": "또박, 서버", "100": "또박, 서버", "all": "또박, 서버"},
        "terms": ["또박", "서버"], "glossary_pairs": [{"from": "똑박", "to": "또박"}],
        "human_summary": "", "windows": [{"start_ms": 0, "end_ms": 10000}]}]}
    es_path = tmp_path / "es.json"
    es_path.write_text(json.dumps(es, ensure_ascii=False), encoding="utf-8")
    out = tmp_path / "out"
    try:
        rc = ech.main(["--eval-set", str(es_path), "--out-dir", str(out), "--dry-run"])
    finally:
        # asyncio.run()이 현재 이벤트 루프를 None으로 비워 이후 get_event_loop() 테스트를 깨뜨리므로 복구
        asyncio.set_event_loop(asyncio.new_event_loop())
    assert rc == 0
    res = json.loads((out / "results.json").read_text(encoding="utf-8"))
    assert "qwen/none" not in res["metrics"]["qwen"] and "none" in res["metrics"]["qwen"]
    assert "initial_prompt/all" in res["metrics"]["whisper"]
    assert "## qwen" in (out / "report.md").read_text(encoding="utf-8")
