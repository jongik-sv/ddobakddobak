# STT 문맥 힌트 오프라인 A/B 평가

설계: `docs/superpowers/specs/2026-12-08-stt-context-hint-design.md` §4.4. 실 DB/sidecar는 변경하지 않는다.

## 1. 평가셋 추출 (backend, 읽기 전용)

```bash
cd backend
RAILS_ENV=production bin/rails runner script/stt_hint_eval_export.rb /tmp/eval_set.json --n=20
```

- 연결 직후 `PRAGMA query_only = ON` (실패 시 중단). 녹음 중 회의가 있으면 중단(`--force`로 무시, JSON에 기록).
- 대상: 오디오 파일이 존재하고 literal 용어집 쌍이 있는 최근 회의 N개. 구간은 from/to가 나온 세그먼트 ±60초(최대 5), 없으면 120초 무작위 3개.

## 2. 평가 실행 (sidecar, 별도 프로세스)

```bash
cd sidecar
uv run python scripts/eval_context_hint.py --eval-set /tmp/eval_set.json --out-dir /tmp/eval_out \
  --engines qwen,whisper [--chunk-sec 8] [--refs-dir refs/] \
  [--qwen-model Qwen/Qwen3-ASR-1.7B] [--whisper-model large-v3-turbo]
uv run python scripts/eval_context_hint.py --eval-set /tmp/eval_set.json --out-dir /tmp/o --dry-run  # 모델 로드 없음
```

산출: `results.json`(원시 구간별 출력 포함), `report.md`(엔진별 표).

## 안전 점검

- `nvidia-smi` 여유 VRAM >= 8192 MiB 아니면 중단 (`--dry-run` 제외). 운영 sidecar가 모델을 올려둔 상태에서 실행하므로 필수.
- 평가셋의 `recording_meetings_at_export > 0` 이면 중단(`--force`로 무시).
- 엔진은 한 번에 하나만 로드, 끝나면 해제 + `torch.cuda.empty_cache()`.

## 지표 해석

- from↓(오인식 출현), to↑(정답 출현): 용어집 쌍 기반 근사. 공백 제거·소문자 비교.
- over-bias: 힌트 용어 중 같은 구간 none 출력과 사람 요약 어디에도 없는데 새로 나타난 용어 수(distinct).
- echo dropped: 어댑터 내부에서 `is_hint_echo`가 True를 반환해 폐기된 세그먼트 수. 어댑터가 폐기하므로 원시 세그먼트는 보이지 않아 `is_hint_echo`를 래핑해 센다. echo in output: 반환된 출력에 남은 에코 의심 수.
- 지연: 청크 1회 `transcribe` 호출 시간 p50/p95. CER: `refs/<meeting_id>_<window_idx>.txt`가 있을 때만.
- Qwen 청크 기본 8초(config.yaml `audio.max_chunk_sec`), whisper는 30초(file_chunk_sec). 실제 실시간은 VAD 가변 분할이라 고정 분할로 근사.
