"""STT Adapter 추상 클래스 및 공통 데이터 모델."""
from abc import ABC, abstractmethod
from dataclasses import dataclass, field
from typing import AsyncIterator


@dataclass
class TranscriptSegment:
    """STT 변환 결과 단위."""
    text: str
    started_at_ms: int
    ended_at_ms: int
    language: str = "ko"
    confidence: float = 0.0
    speaker_label: str | None = None


class SttAdapter(ABC):
    """모든 STT 엔진이 구현해야 하는 공통 인터페이스.

    환경 변수 STT_ENGINE으로 구현체를 선택한다.
    factory.py의 create_stt_adapter()를 통해 인스턴스를 생성한다.
    """

    def __init__(self):
        self._is_loaded: bool = False

    @property
    def is_loaded(self) -> bool:
        """모델이 로드되었는지 여부."""
        return self._is_loaded

    @property
    def gpu_resident(self) -> bool:
        """GPU 상주 여부. 유휴 오프로드 미지원 어댑터(whisper_cpp 등)는 로드 여부로 대체한다."""
        return self._is_loaded

    @property
    def resident_state(self) -> str:
        """모델 상주 상태: 'gpu' | 'cpu' | 'unloaded'.

        유휴 오프로드를 지원하는 어댑터(Qwen3TransformersAdapter, FasterWhisperAdapter)는
        이 프로퍼티를 오버라이드해 실제 IdleOffloadController 상태를 반환한다.
        """
        return "gpu" if self._is_loaded else "unloaded"

    def _ensure_loaded(self) -> None:
        """모델이 로드되었는지 확인하고, 아니면 RuntimeError를 발생시킨다.

        transcribe()/transcribe_file() 등 모델 사용 전 가드로 호출한다.
        """
        if not self._is_loaded:
            raise RuntimeError(
                "모델이 로드되지 않았습니다. load_model()을 먼저 호출하세요."
            )

    async def maybe_offload(self, idle_unload_sec: float, idle_full_unload_sec: float) -> None:
        """유휴 시간 기반 GPU 오프로드 점검. 기본은 no-op(오프로드 미지원 엔진).

        백그라운드 루프(app.main._idle_offload_loop)가 주기적으로 호출한다.
        """
        return None

    @abstractmethod
    async def load_model(self) -> None:
        """모델 로드 (앱 시작 시 1회 호출).

        구현체는 이 메서드에서 모델 파일을 읽어 메모리에 올리고
        완료 후 self._is_loaded = True 로 설정해야 한다.
        """
        ...

    @abstractmethod
    async def transcribe(
        self, audio_chunk: bytes, languages: list[str] | None = None, mode: str = "single",
        context_hint: str | None = None,
    ) -> list[TranscriptSegment]:
        """오디오 청크(bytes) → 텍스트 세그먼트 변환 (동기 배치).

        Args:
            audio_chunk: PCM 16kHz mono Int16 바이너리 데이터
            languages: 인식 대상 언어 코드 목록(ISO, 예: ["ko", "ja"]).
            mode: "single"이면 languages[0]로 인식 언어를 강제하고,
                  "multi"이면 자동 감지 후 감지언어를 세그먼트에 기록한다.

        Returns:
            TranscriptSegment 리스트 (빈 리스트 가능)
        """
        ...

    async def transcribe_stream(
        self, audio_stream
    ) -> AsyncIterator[TranscriptSegment]:
        """실시간 오디오 스트리밍 변환.

        기본 구현: audio_stream의 각 청크를 transcribe()에 순차 위임한다.
        다른 처리가 필요한 어댑터(시그니처가 다르거나 실제 오디오를 소비하지
        않는 등)는 이 메서드를 override 한다.

        Args:
            audio_stream: 오디오 청크를 yield하는 이터러블

        Yields:
            TranscriptSegment (확정/부분 결과)
        """
        async for chunk in audio_stream:
            segments = await self.transcribe(chunk)
            for seg in segments:
                yield seg

    async def transcribe_file(self, file_path: str) -> list[TranscriptSegment]:
        """파일 전체 변환 (녹음 원본 후처리).

        기본 구현: 파일을 읽어 transcribe()에 위임한다.
        다른 처리가 필요한 어댑터는 이 메서드를 override 한다.

        Args:
            file_path: 오디오 파일 경로 (wav, webm 등)

        Returns:
            TranscriptSegment 리스트 (시간 순 정렬)
        """
        with open(file_path, "rb") as f:
            audio_bytes = f.read()
        return await self.transcribe(audio_bytes)
