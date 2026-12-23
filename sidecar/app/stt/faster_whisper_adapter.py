"""FasterWhisperAdapter: faster-whisper (CTranslate2) 기반 STT Adapter.

NVIDIA GPU(CUDA) 환경에서 최적 성능을 발휘한다.
CPU에서도 동작하지만, GPU 없는 환경에서는 whisper.cpp가 더 효율적이다.
"""
from __future__ import annotations

import asyncio
import logging
import os

from app.stt import lang_utils
from app.stt.audio_utils import is_hallucination, is_hint_echo, pcm_bytes_to_float32
from app.stt.base import SttAdapter, TranscriptSegment
from app.stt.idle_offload import IdleOffloadController, ResidentState

_MODEL_SIZE = "large-v3-turbo"
_SAMPLE_RATE = 16000

logger = logging.getLogger(__name__)

HINT_MODES = ("off", "hotwords", "initial_prompt")
# whisper 프롬프트 한도(n_text_ctx/2 - 1 = 223 토큰)
_MAX_PROMPT_TOKENS = 223
# tokenizer를 못 얻을 때 쓰는 글자 수 상한(한글 기준 보수적)
_FALLBACK_PROMPT_CHARS = 200


# 기본 initial_prompt — 2026-12-08 오프라인 A/B: 오인식 96→47~49·정답 15→66~98로
# hotwords(오인식 66~70·정답 51~55)보다 우수, 과잉 편향은 비슷.
DEFAULT_HINT_MODE = "initial_prompt"


def _default_hint_mode() -> str:
    mode = os.environ.get("STT_WHISPER_HINT_MODE", DEFAULT_HINT_MODE).strip().lower()
    return mode if mode in HINT_MODES else DEFAULT_HINT_MODE


class FasterWhisperAdapter(SttAdapter):
    """faster-whisper (CTranslate2) 기반 STT Adapter.

    - NVIDIA CUDA GPU 자동 감지 (device="auto")
    - Silero VAD 내장으로 무음 구간 자동 스킵
    - CPU 폴백 지원
    """

    def __init__(self, model_size: str = _MODEL_SIZE, device: str = "auto"):
        super().__init__()
        self._model_size = model_size
        self._device = device
        self._model = None
        # 컨텍스트 힌트 적용 방식: off | hotwords | initial_prompt (런타임 변경 가능)
        self.hint_mode: str = _default_hint_mode()

        # GPU 유휴 오프로드 — CTranslate2는 PyTorch처럼 .to('cpu')로 GPU<->CPU를 오갈 수
        # 없으므로 1단계에서 바로 모델 객체를 완전히 해제한다(2단계 개념 없음, stage2 콜백 없음).
        # device="cpu"(faster_whisper_cpu 엔진)는 애초에 GPU를 쓰지 않으므로 오프로드는 no-op.
        supports_offload = self._device != "cpu"
        self._idle = IdleOffloadController(
            name=f"faster_whisper({self._model_size},device={self._device})",
            stage1_offload=self._offload_full if supports_offload else None,
            stage1_target=ResidentState.UNLOADED,
            reload_from_unloaded=self._reload_full if supports_offload else None,
        )

    def _load_sync(self):
        from faster_whisper import WhisperModel
        return WhisperModel(
            self._model_size,
            device=self._device,
            compute_type="auto" if self._device != "cpu" else "int8",
        )

    async def load_model(self) -> None:
        """faster-whisper 모델을 로드한다."""
        try:
            from faster_whisper import WhisperModel  # noqa: F401
        except ImportError as e:
            raise ImportError(
                "faster-whisper가 설치되어 있지 않습니다. "
                "'uv sync --extra cuda'로 설치 후 재시작하세요."
            ) from e

        loop = asyncio.get_running_loop()
        self._model = await loop.run_in_executor(None, self._load_sync)
        self._is_loaded = True
        self._idle.mark_loaded()

    # ── GPU 유휴 오프로드 콜백 ───────────────────────────────────────────
    # CTranslate2 모델은 CPU 상주 중간 상태 없이 del + 재로드만 지원한다(1단계 = 완전 해제).

    async def _offload_full(self) -> None:
        loop = asyncio.get_running_loop()

        def _unload():
            import gc
            self._model = None
            gc.collect()

        await loop.run_in_executor(None, _unload)

    async def _reload_full(self) -> None:
        loop = asyncio.get_running_loop()
        self._model = await loop.run_in_executor(None, self._load_sync)

    @property
    def gpu_resident(self) -> bool:
        return self._idle.gpu_resident

    @property
    def resident_state(self) -> str:
        return self._idle.state.value

    async def maybe_offload(self, idle_unload_sec: float, idle_full_unload_sec: float) -> None:
        await self._idle.maybe_offload(idle_unload_sec, idle_full_unload_sec)

    def _token_count(self, text: str) -> int | None:
        """모델 tokenizer로 토큰 수를 센다. 못 얻으면 None."""
        try:
            tok = getattr(self._model, "hf_tokenizer", None)
            if tok is None:
                return None
            return len(tok.encode(" " + text.strip(), add_special_tokens=False).ids)
        except Exception:
            try:
                return len(tok.encode(" " + text.strip(), add_special_tokens=False))
            except Exception:
                return None

    def _truncate_prompt(self, hint: str) -> str:
        """토큰 한도(223) 이내로 앞(고우선) 용어부터 ", " 경계로 담는다."""
        terms = hint.split(", ")
        kept: list[str] = []
        for term in terms:
            cand = ", ".join(kept + [term])
            n = self._token_count(cand)
            over = (len(cand) > _FALLBACK_PROMPT_CHARS) if n is None else (n > _MAX_PROMPT_TOKENS)
            if over:
                break
            kept.append(term)
        if kept:
            return ", ".join(kept)
        # 첫 용어 하나도 한도 초과 — 글자 단위 절삭
        return terms[0][:_FALLBACK_PROMPT_CHARS]

    def _hint_kwargs(self, context_hint: str | None) -> dict:
        """hint_mode에 따라 model.transcribe에 넘길 추가 kwargs."""
        if not context_hint or not context_hint.strip():
            return {}
        if self.hint_mode == "hotwords":
            return {"hotwords": context_hint}
        if self.hint_mode == "initial_prompt":
            return {"initial_prompt": self._truncate_prompt(context_hint)}
        return {}

    async def transcribe(
        self, audio_chunk: bytes, languages: list[str] | None = None, mode: str = "single",
        context_hint: str | None = None,
    ) -> list[TranscriptSegment]:
        """PCM 오디오 청크를 텍스트 세그먼트로 변환한다.

        single 모드: languages[0]을 ISO 코드로 인식 언어 강제.
        multi 모드: 자동감지 후 info.language를 세그먼트에 기록(필터는 main에서).
        """
        self._ensure_loaded()

        audio_array = pcm_bytes_to_float32(audio_chunk)
        if len(audio_array) == 0:
            return []

        async with self._idle:
            raw_segments = await self._run_inference(
                audio_array, languages=languages, mode=mode, context_hint=context_hint
            )
        out = []
        for seg in raw_segments:
            if not seg.text.strip() or is_hallucination(seg.text, languages):
                continue
            if is_hint_echo(seg.text, context_hint):
                logger.info("[hint-echo] dropped: %d chars", len(seg.text))
                continue
            out.append(seg)
        return out

    async def _run_inference(self, audio_array, languages, mode, context_hint=None) -> list[TranscriptSegment]:
        """faster-whisper 추론 실행 (blocking → executor 비동기화)."""
        loop = asyncio.get_running_loop()
        return await loop.run_in_executor(None, self._infer, audio_array, languages, mode, context_hint)

    def _infer(self, audio_array, languages, mode, context_hint=None) -> list[TranscriptSegment]:
        """동기 faster-whisper 추론."""
        engine_lang = lang_utils.iso_force_lang(languages, mode)  # ISO or None
        segments_iter, info = self._model.transcribe(
            audio_array,
            language=engine_lang,
            vad_filter=True,
            **self._hint_kwargs(context_hint),
        )
        detected = getattr(info, "language", None)
        results = []
        for seg in segments_iter:
            seg_lang = detected if mode == "multi" else (languages[0] if languages else "ko")
            results.append(TranscriptSegment(
                text=seg.text.strip(),
                started_at_ms=int(seg.start * 1000),
                ended_at_ms=int(seg.end * 1000),
                language=seg_lang or "ko",
                confidence=seg.avg_logprob if seg.avg_logprob else 0.0,
            ))
        return results

    async def transcribe_file(
        self, file_path: str, languages: list[str] | None = None, context_hint: str | None = None
    ) -> list[TranscriptSegment]:
        """오디오 파일 전체를 변환한다.

        faster-whisper는 파일 경로를 직접 받을 수 있어 메모리 효율적이다.
        """
        self._ensure_loaded()

        loop = asyncio.get_running_loop()
        language = languages[0] if languages and len(languages) == 1 else None

        hint_kwargs = self._hint_kwargs(context_hint)

        def _transcribe():
            segments_iter, _info = self._model.transcribe(
                file_path,
                language=language,
                vad_filter=True,
                **hint_kwargs,
            )
            results = []
            for seg in segments_iter:
                text = seg.text.strip()
                if text and not is_hallucination(text, languages):
                    if is_hint_echo(text, context_hint):
                        logger.info("[hint-echo] dropped: %d chars", len(text))
                        continue
                    results.append(TranscriptSegment(
                        text=text,
                        started_at_ms=int(seg.start * 1000),
                        ended_at_ms=int(seg.end * 1000),
                        language=language or "auto",
                        confidence=seg.avg_logprob if seg.avg_logprob else 0.0,
                    ))
            return results

        async with self._idle:
            return await loop.run_in_executor(None, _transcribe)


