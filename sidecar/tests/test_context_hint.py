"""STT context_hint 관통·어댑터 처리·환각(echo) 필터 테스트 (모델 mock)."""
import asyncio
import base64
import time

import numpy as np
import pytest
from fastapi.testclient import TestClient
from unittest.mock import MagicMock

from app.routers.stt import _chunked_transcribe
from app.stt.audio_utils import is_hint_echo
from app.stt.base import TranscriptSegment
from app.stt.faster_whisper_adapter import FasterWhisperAdapter
from app.stt.qwen3_transformers_adapter import Qwen3TransformersAdapter


def _pcm(sec=1):
    return np.zeros(16000 * sec, dtype=np.int16).tobytes()


@pytest.fixture(autouse=True)
def _fake_soundfile(monkeypatch):
    """soundfile 미설치 환경에서도 qwen 어댑터의 임시 wav 쓰기를 통과시킨다."""
    import sys
    import types
    if "soundfile" not in sys.modules:
        fake = types.ModuleType("soundfile")
        fake.write = lambda *a, **k: None
        monkeypatch.setitem(sys.modules, "soundfile", fake)


# ── 라우터 관통 ──────────────────────────────────────────────

class _RecAdapter:
    def __init__(self):
        self.calls = []

    async def transcribe(self, audio, languages=None, mode="single", context_hint=None):
        self.calls.append(context_hint)
        return [TranscriptSegment(text="안녕하세요 반갑습니다", started_at_ms=0, ended_at_ms=1000)]


def test_realtime_router_forwards_context_hint():
    from app.main import app
    rec = _RecAdapter()
    old = getattr(app.state, "stt_adapter", None)
    app.state.stt_adapter = rec
    app.state.gpu_lock = asyncio.Lock()
    try:
        client = TestClient(app)
        audio = base64.b64encode(_pcm(2)).decode()
        r = client.post("/transcribe", json={"audio": audio, "context_hint": "또박또박, 사이드카"})
        assert r.status_code == 200, r.text
        assert rec.calls == ["또박또박, 사이드카"]
        r = client.post("/transcribe", json={"audio": audio})
        assert rec.calls[-1] is None
    finally:
        app.state.stt_adapter = old


def test_context_hint_max_length():
    from app.schemas import TranscribeFileRequest, TranscribeRequest
    with pytest.raises(Exception):
        TranscribeRequest(audio="AAAA", context_hint="a" * 4001)
    with pytest.raises(Exception):
        TranscribeFileRequest(file_path="x", context_hint="a" * 4001)
    assert TranscribeFileRequest(file_path="x", context_hint="a" * 4000).context_hint


@pytest.mark.asyncio
async def test_chunked_transcribe_forwards_context_hint():
    rec = _RecAdapter()
    await _chunked_transcribe(rec, _pcm(40), chunk_sec=15, overlap_sec=2, context_hint="용어A, 용어B")
    assert len(rec.calls) >= 2
    assert set(rec.calls) == {"용어A, 용어B"}


@pytest.mark.asyncio
async def test_run_file_stt_forwards_hint_both_paths():
    from app.routers.stt import _run_file_stt
    from app.schemas import TranscribeFileRequest
    for chunk_sec in (15, 0):
        rec = _RecAdapter()
        req = TranscribeFileRequest(file_path="x", file_chunk_sec=chunk_sec, context_hint="힌트1, 힌트2")
        await _run_file_stt(rec, _pcm(20), req, 20000, asyncio.Lock(), False)
        assert rec.calls and set(rec.calls) == {"힌트1, 힌트2"}


# ── qwen3_transformers ───────────────────────────────────────

def test_qwen_concurrent_calls_do_not_mix_hints():
    adapter = Qwen3TransformersAdapter()
    adapter._is_loaded = True
    seen = []

    def fake_transcribe(audio, context="", language=None):
        time.sleep(0.05)
        seen.append(context)
        r = MagicMock()
        r.text = "안녕하세요 반갑습니다"
        r.language = "Korean"
        return [r]

    adapter._model = MagicMock()
    adapter._model.transcribe.side_effect = fake_transcribe

    async def run():
        return await asyncio.gather(
            adapter.transcribe(_pcm(2), languages=["ko"], context_hint="힌트A"),
            adapter.transcribe(_pcm(2), languages=["ko"], context_hint="힌트B"),
        )

    asyncio.new_event_loop().run_until_complete(run())
    assert sorted(seen) == ["힌트A", "힌트B"]


def test_qwen_drops_hint_echo():
    adapter = Qwen3TransformersAdapter()
    adapter._is_loaded = True
    r = MagicMock()
    r.text = "또박또박 사이드카 뤼튼"
    r.language = "Korean"
    adapter._model = MagicMock()
    adapter._model.transcribe.return_value = [r]
    segs = asyncio.new_event_loop().run_until_complete(
        adapter.transcribe(_pcm(2), languages=["ko"], context_hint="또박또박, 사이드카, 뤼튼, 화자분리")
    )
    assert segs == []
    segs = asyncio.new_event_loop().run_until_complete(
        adapter.transcribe(_pcm(2), languages=["ko"])
    )
    assert len(segs) == 1


# ── faster_whisper ───────────────────────────────────────────

class _Seg:
    def __init__(self, text):
        self.text, self.start, self.end, self.avg_logprob = text, 0.0, 1.0, -0.1


class _Info:
    language = "ko"


class _Tok:
    """공백 단위 1토큰으로 세는 가짜 tokenizer."""
    def encode(self, text, add_special_tokens=False):
        m = MagicMock()
        m.ids = text.split()
        return m


class _FakeModel:
    def __init__(self, text="안녕하세요 반갑습니다"):
        self.kwargs = None
        self.text = text
        self.hf_tokenizer = _Tok()

    def transcribe(self, audio, **kwargs):
        self.kwargs = kwargs
        return iter([_Seg(self.text)]), _Info()


def _fw(mode, text="안녕하세요 반갑습니다"):
    a = FasterWhisperAdapter()
    a._model = _FakeModel(text)
    a._is_loaded = True
    a.hint_mode = mode
    return a


@pytest.mark.asyncio
async def test_whisper_hint_modes():
    a = _fw("hotwords")
    await a.transcribe(_pcm(), languages=["ko"], context_hint="또박또박, 사이드카")
    assert a._model.kwargs["hotwords"] == "또박또박, 사이드카"
    assert "initial_prompt" not in a._model.kwargs

    a = _fw("initial_prompt")
    await a.transcribe(_pcm(), languages=["ko"], context_hint="또박또박, 사이드카")
    assert a._model.kwargs["initial_prompt"] == "또박또박, 사이드카"
    assert "hotwords" not in a._model.kwargs

    a = _fw("off")
    await a.transcribe(_pcm(), languages=["ko"], context_hint="또박또박, 사이드카")
    assert "hotwords" not in a._model.kwargs and "initial_prompt" not in a._model.kwargs

    a = _fw("hotwords")
    await a.transcribe(_pcm(), languages=["ko"])
    assert "hotwords" not in a._model.kwargs


def test_whisper_hint_mode_env(monkeypatch):
    monkeypatch.setenv("STT_WHISPER_HINT_MODE", "hotwords")
    assert FasterWhisperAdapter().hint_mode == "hotwords"
    monkeypatch.setenv("STT_WHISPER_HINT_MODE", "bogus")
    assert FasterWhisperAdapter().hint_mode == "initial_prompt"
    monkeypatch.delenv("STT_WHISPER_HINT_MODE")
    assert FasterWhisperAdapter().hint_mode == "initial_prompt"


def test_initial_prompt_truncation_keeps_front_terms():
    a = _fw("initial_prompt")
    terms = [f"term{i:03d}" for i in range(400)]
    out = a._hint_kwargs(", ".join(terms))["initial_prompt"]
    kept = out.split(", ")
    assert kept == terms[: len(kept)]          # 앞부분 보존, ", " 경계 절단
    assert a._token_count(out) <= 223
    assert a._token_count(", ".join(terms[: len(kept) + 1])) > 223  # 가능한 최대
    assert len(kept) < 400


def test_initial_prompt_char_fallback_without_tokenizer():
    a = _fw("initial_prompt")
    a._model.hf_tokenizer = None
    terms = [f"용어{i:03d}" for i in range(100)]
    out = a._hint_kwargs(", ".join(terms))["initial_prompt"]
    assert len(out) <= 200
    kept = out.split(", ")
    assert kept == terms[: len(kept)]


@pytest.mark.asyncio
async def test_whisper_drops_hint_echo():
    hint = "또박또박, 사이드카, 뤼튼, 화자분리"
    a = _fw("hotwords", text="또박또박 사이드카 뤼튼")
    assert await a.transcribe(_pcm(), languages=["ko"], context_hint=hint) == []
    assert len(await a.transcribe(_pcm(), languages=["ko"])) == 1


@pytest.mark.asyncio
async def test_whisper_transcribe_file_hint_and_echo():
    a = _fw("hotwords", text="또박또박 사이드카 뤼튼")
    hint = "또박또박, 사이드카, 뤼튼, 화자분리"
    assert await a.transcribe_file("x.wav", languages=["ko"], context_hint=hint) == []
    assert a._model.kwargs["hotwords"] == hint


# ── is_hint_echo ─────────────────────────────────────────────

HINT = "또박또박, 사이드카, 뤼튼, 화자분리, 김철수"


def test_echo_no_hint():
    assert is_hint_echo("또박또박 사이드카", None) is False
    assert is_hint_echo("또박또박 사이드카", "") is False


def test_echo_substring_rule():
    assert is_hint_echo("사이드카, 뤼튼", HINT) is True      # (a)
    assert is_hint_echo("뤼튼", HINT) is False               # 4자 미만
    assert is_hint_echo("오늘 사이드카 배포 일정", HINT) is False
    assert is_hint_echo("사이드카", HINT) is False          # 용어 하나만 말한 실제 발화


def test_echo_term_listing_rule():
    assert is_hint_echo("또박또박 김철수 뤼튼 이야기", HINT) is True  # (b) 3용어, 10/11자 >= 70%
    long_text = "또박또박 이야기를 하면서 사이드카 와 뤼튼 도 같이 논의했습니다 오늘 회의에서"
    assert is_hint_echo(long_text, HINT) is False            # 용어 비율 낮음
    assert is_hint_echo("또박또박 뤼튼 이야기를 한참 길게 해 봅시다", HINT) is False  # 2용어


@pytest.mark.asyncio
async def test_hint_echo_log_has_no_text(caplog):
    hint = "또박또박, 사이드카, 뤼튼, 화자분리"
    text = "또박또박 사이드카 뤼튼"
    caplog.set_level("DEBUG")
    fw = _fw("hotwords", text=text)
    await fw.transcribe(_pcm(), languages=["ko"], context_hint=hint)
    await fw.transcribe_file("x.wav", languages=["ko"], context_hint=hint)
    qwen = Qwen3TransformersAdapter()
    qwen._is_loaded = True
    qwen._model = MagicMock()
    qwen._model.transcribe.return_value = [MagicMock(text=text, language="Korean")]
    await qwen.transcribe(_pcm(2), languages=["ko"], context_hint=hint)
    assert caplog.text.count(f"[hint-echo] dropped: {len(text)} chars") == 3
    assert "사이드카" not in caplog.text
