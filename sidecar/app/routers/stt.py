"""실시간/배치 STT 및 파일 변환 라우터."""
import asyncio
import base64
import dataclasses
import logging
import os
import threading
import time

from fastapi import APIRouter, HTTPException, Request, WebSocket, WebSocketDisconnect

from app.audio_constants import BYTES_PER_SAMPLE as _BYTES_PER_SAMPLE, SAMPLE_RATE as _SAMPLE_RATE
from app.config import settings
from app.schemas import (
    DiarizeFileRequest,
    DiarizeFileResponse,
    SegmentResponse,
    TranscribeFileRequest,
    TranscribeFileResponse,
    TranscribeRequest,
    TranscribeResponse,
)
from app.stt import lang_utils

logger = logging.getLogger(__name__)

# 오디오 최소 청크 길이 — settings.MIN_CHUNK_SEC(settings.yaml/config.yaml)에서 로드됨
MIN_CHUNK_SEC = settings.MIN_CHUNK_SEC
MIN_CHUNK_BYTES = int(MIN_CHUNK_SEC * _SAMPLE_RATE * _BYTES_PER_SAMPLE)

router = APIRouter()

# 파일 전사 진행 레지스트리 (프로세스-로컬, 단일 uvicorn worker 전제).
# {meeting_id: {"processed_ms", "total_ms", "phase"}} — Rails 폴러가 GET 으로 조회.
# phase: "stt"(청크 전사 중) | "post"(STT 끝, 화자분리·후처리 중) — post 구간 진행바 정지 방지.
_FILE_PROGRESS: dict[int, dict] = {}
_FILE_PROGRESS_LOCK = threading.Lock()


def _set_file_progress(meeting_id, processed_ms: int, total_ms: int, phase: str = "stt") -> None:
    if meeting_id is None:
        return
    with _FILE_PROGRESS_LOCK:
        _FILE_PROGRESS[int(meeting_id)] = {
            "processed_ms": int(processed_ms),
            "total_ms": int(total_ms),
            "phase": phase,
        }


def _clear_file_progress(meeting_id) -> None:
    if meeting_id is None:
        return
    with _FILE_PROGRESS_LOCK:
        _FILE_PROGRESS.pop(int(meeting_id), None)


def _get_file_progress(meeting_id) -> dict | None:
    with _FILE_PROGRESS_LOCK:
        entry = _FILE_PROGRESS.get(int(meeting_id))
        return dict(entry) if entry else None


@router.get("/transcribe-file/progress/{meeting_id}")
async def transcribe_file_progress(meeting_id: int) -> dict:
    """파일 전사 진행 상황 조회 — 등록돼 있으면 {processed_ms, total_ms}, 없으면 {}."""
    return _get_file_progress(meeting_id) or {}


def _segments_to_response(segments) -> list[SegmentResponse]:
    return [SegmentResponse(**dataclasses.asdict(seg)) for seg in segments]


def _resolve_diar_engine() -> str:
    """배치 화자분리 엔진 결정. speakrs(CoreML) 바이너리가 있으면 speakrs, 없으면 비활성("")."""
    from app.diarization.speakrs_runner import is_available
    return "speakrs" if is_available() else ""


@router.post("/transcribe", response_model=TranscribeResponse)
async def transcribe(request: TranscribeRequest, http_request: Request) -> TranscribeResponse:
    """배치 STT 엔드포인트.

    base64 인코딩된 PCM 16kHz mono Int16 오디오를 받아 텍스트로 변환한다.

    Args:
        request: { audio: base64_string, meeting_id: int | None }

    Returns:
        { segments: [TranscriptSegment, ...] }
    """
    t0 = time.monotonic()
    adapter = http_request.app.state.stt_adapter
    if adapter is None:
        raise HTTPException(status_code=503, detail="STT 모델 변경 중입니다. 잠시 후 다시 시도하세요.")
    audio_bytes = base64.b64decode(request.audio)
    chunk_sec = len(audio_bytes) / _BYTES_PER_SAMPLE / _SAMPLE_RATE
    logger.info("[STT] /transcribe 요청 (engine=%s, meeting_id=%s, audio=%d bytes, %.1f초)",
                settings.STT_ENGINE, request.meeting_id, len(audio_bytes), chunk_sec)

    # 최소 길이 미만의 오디오는 환각 방지를 위해 스킵
    if len(audio_bytes) < MIN_CHUNK_BYTES:
        logger.info("[STT] /transcribe 스킵 (%.1f초 < 최소 %.1f초)", chunk_sec, MIN_CHUNK_SEC)
        return TranscribeResponse(segments=[])

    # 실시간(청크) 경로는 화자분리를 하지 않는다 — 화자 라벨 없이 세그먼트만 반환.
    # 화자분리는 배치(/transcribe-file)에서 speakrs로만 수행된다.
    langs = request.languages
    mode = request.mode
    async with http_request.app.state.gpu_lock:
        segments = await adapter.transcribe(
            audio_bytes, languages=langs, mode=mode, context_hint=request.context_hint
        )
        if mode == "multi":
            segments = lang_utils.filter_segments(segments, langs)

    logger.info("[STT] /transcribe 완료 (%.1f초, %d 세그먼트)", time.monotonic() - t0, len(segments))
    return TranscribeResponse(
        segments=_segments_to_response(segments)
    )


def _init_file_progress(audio_bytes: bytes, meeting_id) -> int:
    """총 길이(ms) 계산 + 진행 레지스트리를 0/total 로 초기화(폴러가 즉시 total을 받도록).

    Returns:
        total_duration_ms
    """
    total_duration_ms = int(len(audio_bytes) / (_SAMPLE_RATE * _BYTES_PER_SAMPLE) * 1000)
    logger.info(f"[transcribe-file] 파일 크기={len(audio_bytes)} bytes, 길이={total_duration_ms}ms")
    _set_file_progress(meeting_id, 0, total_duration_ms)
    return total_duration_ms


async def _select_file_adapter(adapter):
    """배치 STT 엔진 결정, 실시간 엔진과 다르면 별도 어댑터 로드.

    Returns:
        (file_adapter, file_engine, loaded_here, load_elapsed_sec)
    """
    from app.stt.factory import (
        auto_select_engine,
        create_stt_adapter,
        resolve_file_engine,
    )
    file_engine = resolve_file_engine(settings.STT_FILE_ENGINE)
    realtime_engine = settings.STT_ENGINE
    if realtime_engine == "auto":
        realtime_engine = auto_select_engine()

    file_adapter = adapter
    loaded_here = False
    t_load = time.monotonic()
    if file_engine != realtime_engine:
        logger.info("[transcribe-file] 배치 STT 엔진 로드: %s (실시간=%s)", file_engine, realtime_engine)
        file_adapter = create_stt_adapter(file_engine)
        await file_adapter.load_model()
        loaded_here = True
    return file_adapter, file_engine, loaded_here, time.monotonic() - t_load


async def _run_file_stt(file_adapter, audio_bytes: bytes, request, total_duration_ms: int, gpu_lock, loaded_here: bool):
    """STT 청크 분기(청크 분할 모드 vs 단일 호출) 실행 + 진행률/자원 정리.

    Returns:
        segments
    """
    chunk_sec = request.file_chunk_sec
    try:
        if chunk_sec > 0:
            # 청크 분할 모드: 지정된 시간 단위로 분할하여 처리 (다국어 감지에 유리)
            logger.info(f"[transcribe-file] 청크 분할 모드 ({chunk_sec}초)")
            segments = await _chunked_transcribe(
                file_adapter, audio_bytes,
                chunk_sec=chunk_sec, overlap_sec=2,
                languages=request.languages,
                mode=request.mode,
                context_hint=request.context_hint,
                meeting_id=request.meeting_id,
                gpu_lock=gpu_lock,
            )
        else:
            # 분할 없이 Whisper 내부 윈도우(~30초)로 처리.
            # 이 경로는 gpu_lock을 잡지 않는다 — Rails는 file_chunk_sec=30을 항상 전달하므로
            # 여기는 직접 호출 전용(비프로덕션 경로)이고, 파일 전체 추론 동안 락을 쥐면
            # 실시간 /transcribe가 그만큼(수십 초~수 분) 굶는 역효과가 난다.
            segments = await file_adapter.transcribe(
                audio_bytes, languages=request.languages, mode=request.mode,
                context_hint=request.context_hint,
            )
    finally:
        if loaded_here:
            del file_adapter
            import gc; gc.collect()
        # STT 단계 종료 → phase="post"(90% 고정)로 유지. 화자분리·후처리 동안 폴러가
        # "화자 분리·후처리 중…"을 표시해 진행바 정지를 막는다. 정리는 엔드포인트 끝에서.
        _set_file_progress(request.meeting_id, total_duration_ms, total_duration_ms, phase="post")
    return segments


async def _apply_diarization(segments, audio_bytes: bytes, request):
    """화자 분리(speakrs) 적용. 비활성/미설치/실패 시 세그먼트를 그대로 반환(예외 무시)."""
    diar_cfg = request.diarization_config or {}
    enable_diarization = diar_cfg.get("enable", False)
    ahc_threshold = diar_cfg.get("ahc_threshold")
    if enable_diarization and segments:
        diar_engine = _resolve_diar_engine()
        try:
            if diar_engine == "speakrs":
                # speakrs는 별도 프로세스라 STT와 프로세스는 분리돼 있지만, 이 배포는
                # systemd SPEAKRS_MODE=cuda로 떠 있어 STT와 같은 GPU를 두고 경쟁한다
                # (CoreML 전제로 "경쟁 없음"이라 적혀 있던 과거 주석은 부정확 — 이번 범위는
                # STT 추론 호출 락뿐이라 여기에 게이트를 추가하지는 않는다. 필요성 실측 후 검토).
                from app.diarization.batch_processor import batch_diarize_speakrs
                segments = await batch_diarize_speakrs(
                    audio_bytes, segments, meeting_id=request.meeting_id,
                    ahc_threshold=ahc_threshold,
                )
                logger.info("[transcribe-file] 배치 화자 분리 완료 (speakrs)")
            else:
                logger.info("[transcribe-file] 화자 분리 엔진 사용 불가(speakrs 미설치) — 라벨 없이 진행")
        except Exception as e:
            logger.exception(f"[transcribe-file] 화자 분리 실패 (무시): {e}")
    else:
        logger.info(f"[transcribe-file] 화자 분리 스킵")
    return segments


def _split_file_sentences(segments):
    """한국어 문장 분리 후처리."""
    from app.stt.sentence_segmenter import segment_korean_sentences
    segments = segment_korean_sentences(segments)
    logger.info(f"[transcribe-file] 문장 분리 후 {len(segments)}개 세그먼트")
    return segments


@router.post("/transcribe-file", response_model=TranscribeFileResponse)
async def transcribe_file(request: TranscribeFileRequest, http_request: Request) -> TranscribeFileResponse:
    """오디오 파일 전체 STT + 화자분리 + 한국어 문장 분리 엔드포인트.

    Backend가 ffmpeg로 변환한 raw PCM 16kHz mono Int16 파일 경로를 받아
    전체 파일을 정교하게 변환한다.
    """
    t0 = time.monotonic()
    logger.info("[STT] /transcribe-file 요청 (engine=%s, file=%s)", settings.STT_ENGINE, request.file_path)

    adapter = http_request.app.state.stt_adapter
    if adapter is None:
        raise HTTPException(status_code=503, detail="STT 모델 변경 중입니다.")

    if not os.path.isfile(request.file_path):
        raise HTTPException(status_code=400, detail=f"파일을 찾을 수 없습니다: {request.file_path}")

    # 1. 파일 읽기
    with open(request.file_path, "rb") as f:
        audio_bytes = f.read()

    if len(audio_bytes) < 3200:  # 최소 0.1초
        raise HTTPException(status_code=400, detail="오디오 파일이 너무 짧습니다.")

    total_duration_ms = _init_file_progress(audio_bytes, request.meeting_id)

    # 2. STT 실행 — 배치 엔진은 settings.STT_FILE_ENGINE로 선택 (실시간 엔진과 분리)
    timings: dict[str, float] = {}
    file_adapter, file_engine, loaded_here, timings["model_load"] = await _select_file_adapter(adapter)

    _t_stt = time.monotonic()
    segments = await _run_file_stt(
        file_adapter, audio_bytes, request, total_duration_ms,
        http_request.app.state.gpu_lock, loaded_here,
    )
    timings["stt"] = time.monotonic() - _t_stt

    logger.info(f"[transcribe-file] STT 세그먼트 {len(segments)}개")

    # multi 모드: 감지언어가 허용 목록 밖인 세그먼트 제거
    if request.mode == "multi":
        segments = lang_utils.filter_segments(segments, request.languages)
        logger.info(f"[transcribe-file] 언어 필터 후 {len(segments)}개")

    # 3. 화자 분리 — speakrs(CoreML, 별도 프로세스) 단일 엔진
    _t_diar = time.monotonic()
    segments = await _apply_diarization(segments, audio_bytes, request)
    timings["diarization"] = time.monotonic() - _t_diar

    # 4. 한국어 문장 분리 후처리
    _t_seg = time.monotonic()
    segments = _split_file_sentences(segments)
    timings["sentence_split"] = time.monotonic() - _t_seg

    _total = time.monotonic() - t0
    audio_sec = total_duration_ms / 1000.0
    logger.info(
        "[transcribe-file][timing] model_load=%.1fs stt=%.1fs diar=%.1fs "
        "sentence_split=%.1fs total=%.1fs | audio=%.1fs speed=%.2fx",
        timings["model_load"], timings["stt"], timings["diarization"],
        timings["sentence_split"], _total, audio_sec,
        (audio_sec / _total) if _total > 0 else 0.0,
    )
    logger.info("[STT] /transcribe-file 완료 (%.1f초, %d 세그먼트)", _total, len(segments))
    _clear_file_progress(request.meeting_id)  # 전 과정 종료 — 레지스트리 정리
    return TranscribeFileResponse(
        segments=_segments_to_response(segments),
        total_duration_ms=total_duration_ms,
        engine=file_engine,
    )


@router.post("/diarize-file", response_model=DiarizeFileResponse)
async def diarize_file(request: DiarizeFileRequest) -> DiarizeFileResponse:
    """기존 세그먼트에 화자분리만 재실행하는 엔드포인트 (STT/whisper 없음).

    이미 전사된 세그먼트 타이밍 + PCM 파일 + diarization_config를 받아
    설정된 ahc_threshold로 speakrs를 재실행하고, 각 세그먼트에 재할당된
    speaker_label을 입력과 같은 순서로 반환한다. 재전사 없이 새 임계값으로
    저렴하게(~1-2분) 화자를 다시 나눌 수 있게 한다.
    """
    t0 = time.monotonic()
    logger.info("[diarize] /diarize-file 요청 (meeting_id=%s, file=%s, 세그먼트=%d)",
                request.meeting_id, request.file_path, len(request.segments))

    if not os.path.isfile(request.file_path):
        raise HTTPException(status_code=400, detail=f"파일을 찾을 수 없습니다: {request.file_path}")

    # 1. PCM 파일 읽기 (/transcribe-file과 동일한 방식 — 전체를 bytes로)
    with open(request.file_path, "rb") as f:
        audio_bytes = f.read()

    # 2. 입력 세그먼트 타이밍 → TranscriptSegment (text/lang은 비움, 라벨만 재할당)
    from app.stt.base import TranscriptSegment
    transcript_segments = [
        TranscriptSegment(
            text="",
            started_at_ms=int(s["started_at_ms"]),
            ended_at_ms=int(s["ended_at_ms"]),
            language="",
            confidence=0.0,
            speaker_label="",
        )
        for s in request.segments
    ]

    diar_cfg = request.diarization_config or {}
    ahc_threshold = diar_cfg.get("ahc_threshold")

    # 3. 화자분리만 재실행 — speakrs(별도 프로세스). 이 배포는 SPEAKRS_MODE=cuda라
    # STT와 GPU를 공유·경쟁한다(과거 "Metal 경쟁 없음" 주석은 부정확). 이번 범위는
    # STT 추론 호출 락뿐이라 여기에 gpu_lock을 추가하지는 않는다.
    segs = transcript_segments
    try:
        from app.diarization.batch_processor import batch_diarize_speakrs
        segs = await batch_diarize_speakrs(
            audio_bytes, transcript_segments, meeting_id=request.meeting_id,
            ahc_threshold=ahc_threshold,
        )
        logger.info("[diarize] /diarize-file 화자 분리 완료 (speakrs, %.1f초)", time.monotonic() - t0)
    except Exception as e:
        # 실패 시 500 대신 입력 세그먼트를 그대로 반환 (재전사 비용 회피가 목적)
        logger.exception("[diarize] /diarize-file 화자 분리 실패 (입력 그대로 반환): %s", e)
        segs = transcript_segments

    return DiarizeFileResponse(
        segments=[
            {
                "started_at_ms": s.started_at_ms,
                "ended_at_ms": s.ended_at_ms,
                "speaker_label": s.speaker_label,
            }
            for s in segs
        ]
    )


async def _chunked_transcribe(
    adapter,
    audio_bytes: bytes,
    chunk_sec: int = 15,
    overlap_sec: int = 2,
    languages: list[str] | None = None,
    mode: str = "single",
    context_hint: str | None = None,
    meeting_id: int | None = None,
    gpu_lock: asyncio.Lock | None = None,
) -> list:
    """Qwen3 등 내부 분할이 없는 엔진을 위해 오디오를 청크로 나눠 처리한다.

    각 청크의 타임스탬프를 전체 파일 기준 절대값으로 보정한다.

    gpu_lock: 청크마다 GPU 추론 호출(adapter.transcribe)만 감싸는 락. Rails가 항상
    file_chunk_sec=30을 전달하므로 배치는 이 경로를 청크 루프로 돈다 — 청크마다
    락을 잡았다 놓으면(asyncio.Lock은 FIFO) 대기 중인 실시간 /transcribe 요청이
    다음 청크보다 먼저 락을 획득해, 실시간 최대 대기가 청크 1개 GPU 시간으로
    제한된다. 파일 슬라이싱·세그먼트 후처리·진행률 갱신은 락 밖에서 수행한다.
    미전달(None) 시 매 호출마다 새 락을 만들어 사용 — 항상 비경합이라 기존
    호출부(단독 테스트 등)의 동작은 바뀌지 않는다.
    """
    from app.stt.base import TranscriptSegment

    bytes_per_sec = _SAMPLE_RATE * _BYTES_PER_SAMPLE
    chunk_bytes = chunk_sec * bytes_per_sec
    overlap_bytes = overlap_sec * bytes_per_sec
    step_bytes = chunk_bytes - overlap_bytes

    total_len = len(audio_bytes)
    total_ms = int(total_len / bytes_per_sec * 1000)
    all_segments: list[TranscriptSegment] = []
    offset = 0
    chunk_idx = 0

    while offset < total_len:
        end = min(offset + chunk_bytes, total_len)
        chunk = audio_bytes[offset:end]

        if len(chunk) < bytes_per_sec:  # 1초 미만이면 스킵
            break

        offset_ms = int(offset / bytes_per_sec * 1000)
        try:
            # 청크마다 새로 acquire — 대기자(실시간 요청)가 있으면 asyncio.Lock의
            # FIFO 특성상 이 태스크가 재획득보다 뒤로 밀려 실시간이 먼저 나간다.
            lock = gpu_lock if gpu_lock is not None else asyncio.Lock()
            async with lock:
                segments = await adapter.transcribe(
                    chunk, languages=languages, mode=mode, context_hint=context_hint
                )
        except Exception as e:
            # 한 청크 실패(예: beam 디코더 빈 시퀀스 엣지케이스)가 전체 파일 전사를
            # 죽이지 않도록 해당 청크만 스킵한다. 30s 공백은 전체 실패보다 낫다.
            logger.warning(
                "[transcribe-file] 청크 스킵 (offset=%dms): %s: %s",
                offset_ms, type(e).__name__, e,
            )
            offset += step_bytes
            continue

        for seg in segments:
            seg.started_at_ms += offset_ms
            seg.ended_at_ms += offset_ms
            all_segments.append(seg)

        chunk_idx += 1
        # 진행 갱신 — 이 청크 끝 위치(end)를 처리 완료 지점으로 기록
        _set_file_progress(meeting_id, int(end / bytes_per_sec * 1000), total_ms)
        if chunk_idx % 10 == 0:
            logger.info(f"[transcribe-file] 청크 {chunk_idx} 처리 완료 ({offset_ms}ms / {total_ms}ms)")

        offset += step_bytes

    logger.info(f"[transcribe-file] 총 {chunk_idx}개 청크 처리 완료")
    return all_segments


@router.websocket("/ws/transcribe")
async def ws_transcribe(websocket: WebSocket):
    """실시간 STT WebSocket 엔드포인트.

    클라이언트는 binary 프레임으로 PCM 16kHz mono Int16 청크를 전송한다.
    서버는 STT 변환 결과를 JSON으로 응답한다.

    Output JSON:
        {
          "type": "partial" | "final",
          "text": str,
          "speaker": str | null,
          "started_at_ms": int,
          "ended_at_ms": int,
          "seq": int
        }
    """
    await websocket.accept()
    adapter = websocket.app.state.stt_adapter
    gpu_lock = websocket.app.state.gpu_lock
    seq = 0

    try:
        while True:
            audio_bytes = await websocket.receive_bytes()
            # frontend가 쓰지 않는 경로지만, /transcribe와 동일하게 GPU 추론 호출을
            # gpu_lock으로 감싼다(누락돼 있었음 — 배치 청크 락과 인터리빙되도록).
            async with gpu_lock:
                segments = await adapter.transcribe(audio_bytes)

            for seg in segments:
                seq += 1
                await websocket.send_json({
                    "type": "final",
                    "text": seg.text,
                    "speaker": seg.speaker_label,
                    "started_at_ms": seg.started_at_ms,
                    "ended_at_ms": seg.ended_at_ms,
                    "seq": seq,
                })
    except WebSocketDisconnect:
        pass
