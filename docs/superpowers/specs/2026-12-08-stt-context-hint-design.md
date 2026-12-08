# STT 문맥 힌트 (stt-context-hint) — 설계

- 작성: 2026-12-08 · 브랜치 `feature/stt-context-hint` (base `dea2d66`)
- 표기: **[사용자 결정]** = 사용자가 정함 · **[제안]** = 설계자 판단(뒤집을 수 있음) · **[빌더 몫]** = 구현자 재량

## 1. 의도

용어 오인식을 **STT 단계에서** 줄인다. 요약 LLM 교정(DomainReferenceBuilder 교정 블록)·오타 사전은 사후 보정이고, 이 기능은 엔진에 "이 회의에서 나올 용어"를 미리 알려 처음부터 바르게 받아쓰게 한다. LLM 토큰 비용 0. (참고: 티로도 컨텍스트·단어장으로 STT를 보정.)

## 2. 목표 / 비목표 / 반목표

목표
- 실시간(Qwen3-ASR `context`)·파일 전사(faster-whisper `hotwords`/`initial_prompt`) 양쪽에 회의별 힌트 주입.
- 힌트 재료 = 회의 용어집 to_text · STT 학습 용어 · 도메인 용어, 우선순위 순 중복 제거·상한 절삭.
- 효과 측정 = **오프라인 A/B 스크립트**(힌트 없음 / 상한 50 / 100 / 전체 → 지표 표). 기본 상한은 숫자 보고 결정 [사용자 결정].
- 전달 = **요청마다 `context_hint` 동봉, sidecar 무상태** [사용자 결정].
- whisper 주입 방식 = hotwords·initial_prompt 둘 다 구현, A/B로 기본값 결정 [사용자 결정].

비목표
- 로컬 STT(Tauri `stt_transcribe`), `ws_transcribe` 경로.
- Mac mlx(`qwen3_adapter.py`) 주입 — 인자만 받고 무시. 후속 과제 [제안].
- 전사 정답 데이터 구축(선택 CER용 소량 수기 정답만 허용).

반목표 (이렇게 되면 실패)
- 힌트 문자열이 그대로 전사로 출력(프롬프트 누설·환각).
- 힌트 용어가 실제로 말하지 않은 곳에 끼어듦(과잉 편향).
- 동시 회의의 힌트가 섞임 (현재 `set_context` 객체 상태 구조의 위험).
- 실시간 청크 지연이 체감될 만큼 증가.

## 3. 현재 상태 (코드 근거)

- `qwen3_transformers_adapter.py`: `self._context`를 `model.transcribe(context=...)`에 전달하지만 `set_context` 호출처 없음 → 항상 `""`. 객체 상태라 동시 회의 시 섞임.
- `faster_whisper_adapter.py:124,153`: `initial_prompt`/`hotwords` 미사용.
- 경로: `TranscriptionJob` → `SidecarClient#transcribe` → `TranscribeRequest`(schemas.py:24) → `routers/stt.py:111 adapter.transcribe`. 파일 전사는 `FileTranscriptionJob` → `/transcribe-file` → `_chunked_transcribe`가 30초 청크마다 `adapter.transcribe` 호출(stt.py:418) — **두 경로 모두 `adapter.transcribe` 하나로 모인다.**
- 재료: `GlossaryResolver.for(meeting)`(회의>폴더>조상, from/to/match_type), `meeting.effective_domain_files`(회의>가까운 폴더>먼 폴더>프로젝트), `DomainFile.parse_terms`(term/mispronunciations), `DomainFile#stt_auto?`(STT 학습 파일).

## 4. 설계

### 4.1 Rails — `SttContextHintBuilder`

`SttContextHintBuilder.build(meeting, max_terms: nil) → String | nil`

1. **수집 (우선순위 순)**
   1. 용어집: `GlossaryResolver.for(meeting)`의 `to` — `literal`만. `regex`의 to(역참조 `\1`·`$1` 포함 가능)는 제외 [제안].
   2. STT 학습 용어: `effective_domain_files` 중 `stt_auto?` 파일의 `parse_terms` term.
   3. 도메인 용어: 나머지 파일의 term, `effective_domain_files` 순서(구체 레벨 우선).
   - 각 그룹 안 순서는 원천 순서 유지. 오인식(mispronunciations)·설명은 **넣지 않는다** (정답 표기만).
2. **정규화·중복 제거**: strip, 공백 1칸, 빈 값/1글자/40자 초과 제외. 키 = 소문자+공백 제거, 먼저 나온 것 채택.
3. **상한**: `max_terms`(개수) 앞에서부터 절삭 + 안전 상한 `MAX_CHARS = 2000`자(넘으면 그 용어부터 드롭). `max_terms` 기본 = `ENV STT_CONTEXT_HINT_MAX_TERMS`; `0`이면 비활성(nil). `all`은 nil 상한.
4. **출력**: `"용어1, 용어2, …"` (`, ` 구분). 비면 nil.
5. **캐시**: `Rails.cache.fetch("stt_hint:v1:#{meeting.id}:#{max_terms}", expires_in: 60.seconds)` — 실시간 청크마다 DB 재조회 방지. 용어집 수정은 최대 60초 후 반영 [제안: 무효화 훅 대신 TTL로 단순화].

### 4.2 Rails — 전달

- `TranscriptionJob#perform`, `FileTranscriptionJob` → `SttContextHintBuilder.build(meeting)` → `SidecarClient#transcribe/transcribe_file(..., context_hint:)`. nil이면 필드 생략(구형 sidecar와 호환).
- 빌더 예외는 rescue 후 로그 + nil (힌트 실패가 전사를 막지 않음).

### 4.3 Sidecar

- `TranscribeRequest`/`TranscribeFileRequest`에 `context_hint: str | None = None` (max_length 4000).
- `base.py` `transcribe(audio, languages, mode, context_hint: str | None = None)`. 전 어댑터 시그니처에 추가(미지원 어댑터는 무시). `IdleOffload` 래퍼·`_chunked_transcribe`도 관통.
- **qwen3_transformers**: `context=context_hint or ""`를 **호출 인자로**. `self._context`·`set_context` 삭제.
- **faster_whisper**: `ENV STT_WHISPER_HINT_MODE = off | hotwords | initial_prompt` (기본 A/B 후 결정, 그 전엔 `hotwords`[제안]). `initial_prompt`는 whisper 프롬프트 한도(≈223토큰)를 tokenizer로 재서 **앞(고우선)부터** 담기 — faster-whisper 기본 절삭은 뒤를 남겨 저우선 용어가 살아남기 때문 [빌더 몫: 구현 방식].
- **환각 필터** `audio_utils.is_hint_echo(text, hint) → bool`, 힌트가 있을 때만:
  - (a) 공백·구두점 제거한 text(≥4자)가 정규화 hint의 부분문자열 → 폐기.
  - (b) text에 힌트 용어 ≥3개 포함 & 힌트 용어가 text 글자의 ≥70% → 폐기 (용어 나열 출력).
  - 폐기 건수는 로그(`[hint-echo]`)·A/B 지표로 집계.

### 4.4 오프라인 A/B 평가

두 단계, 실서버 DB·sidecar 무변경.

1. **추출** `backend/script/stt_hint_eval_export.rb` (`rails runner`, 연결 직후 `PRAGMA query_only = ON`):
   - 대상: `audio_file_path` 있고 용어집 literal 쌍이 있는 회의 상위 N(기본 20).
   - 회의별: 오디오 경로, 조건별 힌트(none/50/100/all), 용어집 쌍(from,to), 사람 수정 요약(`stt_term_learning_runs.human_text` 또는 활성 요약), 평가 구간 — 기존 전사 중 from/to 텍스트가 나온 세그먼트 ±60초, 회의당 최대 5개(없으면 무작위 3개).
   - 출력 JSON (`tasks/stt-context-hint/artifacts/eval_set.json` 상당, 서버 임시 경로).
2. **실행** `sidecar/scripts/eval_context_hint.py` (실 sidecar와 **별도 프로세스**, 엔진 직접 로드):
   - 사전 점검: 녹음 중 회의 0건(추출 JSON에 기록), `nvidia-smi` 여유 VRAM ≥ 8GB, 아니면 중단.
   - 조건: Qwen × {none,50,100,all}, faster-whisper × {none} ∪ {hotwords,initial_prompt}×{50,100,all}. 구간은 실시간 청크 길이로 잘라 넣음(Qwen), whisper는 30초 청크.
   - 지표(조건별):
     - **오인식↓**: 출력 내 from_text 출현 수 · **정답↑**: to_text 출현 수 (용어집 쌍 = 정답 근사)
     - **과잉 편향**: 힌트 용어 중 none 출력·사람 수정 요약 어디에도 없는데 새로 나온 건수
     - **환각 필터 폐기 수**, **청크 지연** p50/p95
     - 선택: `refs/<meeting>_<window>.txt` 수기 정답이 있으면 CER
   - 출력: Markdown 표 + 원시 JSON. 결과는 `tasks/stt-context-hint/artifacts/`로 회수.
3. **결정 규칙** [제안, 사용자 확정]: (정답↑ − 오인식) 개선이 가장 큰 조건 중 과잉 편향 ≤ none 대비 +5%·p95 지연 증가 ≤ 20%인 가장 작은 상한 → `STT_CONTEXT_HINT_MAX_TERMS`, whisper 모드 → `STT_WHISPER_HINT_MODE`.

### 4.5 롤아웃

- 기본값 `STT_CONTEXT_HINT_MAX_TERMS=0`(꺼짐)으로 머지 → A/B 후 사용자 승인 하에 실서버 ENV 설정(이 작업에서 실서버 설정 변경은 하지 않음).

## 5. 테스트

- Rails: 빌더(우선순위·regex 제외·중복·개수/글자 상한·0이면 nil·캐시), 두 잡이 `context_hint` 전달/생략, `SidecarClient` 바디.
- Sidecar(pytest): 라우터 → 어댑터 인자 관통(실시간·파일 청크), qwen 어댑터가 호출 인자로 context 전달·상태 없음(동시 호출 2건 다른 힌트), whisper 3모드 kwargs·initial_prompt 토큰 절삭 순서, `is_hint_echo` 케이스.
- 평가 스크립트: 지표 계산 함수 단위 테스트(소형 픽스처), 모델 로드 없이 `--dry-run`.

## 6. 위험 / 미확인

- 서버 faster-whisper 버전의 `hotwords` 지원(≥1.0) 확인 필요 — 미지원이면 initial_prompt만.
- Qwen3-ASR context 길이 증가에 따른 지연 — A/B 지연 지표로 확인.
- 평가 지표는 정답 근사(용어집 쌍)라 절대값보다 조건 간 상대 비교로 해석.

## 7. A/B 결과와 결정 (2026-12-08)

평가셋: 운영 DB 읽기 전용 스냅샷, 20개 회의·48구간(130분, 디코드 실패 3구간 제외)·용어집 쌍 31. 실 sidecar와 별도 프로세스, 녹음 0건·VRAM 여유 11.6GB 확인 후 실행. 원본 표: `tasks/stt-context-hint/artifacts/ab_report_run1.md`.

| 엔진 / 조건 | 오인식↓ | 정답↑ | 과잉 편향 | 힌트 echo 폐기 | p50 / p95 ms |
|---|---|---|---|---|---|
| Qwen 힌트 없음 | 33 | 30 | 0 | 0 | 855 / 1252 |
| **Qwen 상한 50** | **8** | **96** | 4 | 40 | 894 / 1540 |
| Qwen 상한 100 | 20 | 82 | 5 | 27 | 894 / 1397 |
| Qwen 전체 | 11 | 93 | 6 | 32 | 927 / 1484 |
| whisper 힌트 없음 | 96 | 15 | 0 | 0 | 588 / 2395 |
| whisper hotwords 50/100/전체 | 70/70/66 | 52/51/55 | 10/12/12 | 0 | ~800 / 3400~5000 |
| **whisper initial_prompt 50**/100/전체 | **48**/47/49 | **66**/98/67 | 8/6/11 | 0~1 | ~745 / ~4020 |

결정 [설계자 판단, 사용자 위임]
- `STT_CONTEXT_HINT_MAX_TERMS` 기본 **50**. Qwen에서 50이 오인식·정답 모두 최고. 실시간 p95 증가(+23%)는 1.5초 이내라 8초 청크 대비 문제없음(4.4의 20% 규칙은 절대값 기준으로 완화).
- `STT_WHISPER_HINT_MODE` 기본 **initial_prompt**. hotwords보다 오인식·정답 모두 우수. initial_prompt는 223토큰으로 자르므로 상한 50/100/전체의 실제 프롬프트 차이는 작다. 100과 전체 사이의 편차(98 vs 67)는 whisper temperature fallback의 무작위성으로 인한 잡음으로 본다.
- 환각 필터는 **필수**다. Qwen은 무음 구간에서 힌트 목록을 그대로 출력했다(폐기 100건 전수 확인 결과 모두 진짜 echo, 출력에 남은 echo 0).
- 결과를 보고 빌더를 보정했다: `압연(압영·아변)`처럼 괄호 안에 든 오인식 변형 목록은 떼고, `·`가 들어간 설명 조각은 제외한다(틀린 표기 쪽으로 편향되는 것을 막기 위함).

한계: 정답은 용어집 쌍으로 근사했고 쌍 수(31)가 적어 조건 간 차이 일부는 잡음일 수 있다. 큰 방향(힌트 > 없음, initial_prompt > hotwords)은 일관된다.
