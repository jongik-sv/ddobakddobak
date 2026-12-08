"""Qwen3TransformersAdapter(CUDA 경로) — context-biasing seam 테스트.

qwen-asr의 transcribe(context=...)는 context 문자열을 system 메시지로 주입해
인식을 바이어스한다(도메인 용어·참석자명 → 한국어 고유명사 정확도↑).
어댑터가 호출 인자 context_hint를 model.transcribe로 올바로 전달하는지 검증한다.
model을 mock 주입하므로 CUDA/qwen-asr 없이 동작한다.
"""
import asyncio
from unittest.mock import MagicMock

import pytest


@pytest.fixture(autouse=True)
def _fake_soundfile(monkeypatch):
    import sys
    import types
    if "soundfile" not in sys.modules:
        fake = types.ModuleType("soundfile")
        fake.write = lambda *a, **k: None
        monkeypatch.setitem(sys.modules, "soundfile", fake)


def _make_adapter_with_mock_model(text: str = "안녕하세요 회의를 시작하겠습니다"):
    from app.stt.qwen3_transformers_adapter import Qwen3TransformersAdapter
    adapter = Qwen3TransformersAdapter()
    mock_model = MagicMock()
    seg = MagicMock()
    seg.text = text
    seg.language = "ko"
    mock_model.transcribe.return_value = [seg]
    adapter._model = mock_model
    adapter._is_loaded = True
    return adapter


def test_no_per_object_context_state():
    """per-object context 상태/세터는 없다 — 힌트는 호출 인자로만 전달."""
    from app.stt.qwen3_transformers_adapter import Qwen3TransformersAdapter
    a = Qwen3TransformersAdapter()
    assert not hasattr(a, "_context")
    assert not hasattr(a, "set_context")


def test_context_hint_forwarded_to_model_transcribe():
    adapter = _make_adapter_with_mock_model()
    audio = b"\x00" * 96000  # 3초 PCM 16kHz 16bit
    asyncio.get_event_loop().run_until_complete(
        adapter.transcribe(audio, languages=["ko"], mode="single", context_hint="또박또박, 사이드카, 뤼튼")
    )
    kwargs = adapter._model.transcribe.call_args.kwargs
    assert kwargs.get("context") == "또박또박, 사이드카, 뤼튼"


def test_empty_context_forwarded_as_empty_string():
    adapter = _make_adapter_with_mock_model()
    audio = b"\x00" * 96000
    asyncio.get_event_loop().run_until_complete(
        adapter.transcribe(audio, languages=["ko"], mode="single")
    )
    assert adapter._model.transcribe.call_args.kwargs.get("context") == ""


# ── backend 파라미터 (vLLM 서빙 백엔드 배선) ─────────────────────────────

def test_backend_defaults_to_transformers():
    from app.stt.qwen3_transformers_adapter import Qwen3TransformersAdapter
    assert Qwen3TransformersAdapter()._backend == "transformers"


def test_backend_vllm_with_quantization_raises_value_error():
    """bitsandbytes 양자화는 transformers 전용 경로 — vllm 백엔드와 동시 지정은 즉시(__init__) 오류."""
    from app.stt.qwen3_transformers_adapter import Qwen3TransformersAdapter
    with pytest.raises(ValueError):
        Qwen3TransformersAdapter(backend="vllm", quantization="8bit")
