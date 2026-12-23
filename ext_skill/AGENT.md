# 또박또박(ddobak) 회의 API — 에이전트용 레퍼런스

이 문서는 Claude Code뿐 아니라 다른 LLM 에이전트(범용 도구 호출 에이전트, 코드
어시스턴트 등)가 또박또박 회의 API를 사용하기 위한 벤더 중립 레퍼런스다. 같은
디렉토리의 `scripts/ddobak_api.py`(파이썬 표준 라이브러리만 사용)를 실행해도 되고,
아래 계약을 참고해 직접 HTTP 요청을 구성해도 된다.

## 인증

Base URL: `DDOBAK_API_URL` (예: `https://10.110.2.175`)

모든 요청에 `Authorization: Bearer <DDOBAK_API_TOKEN>` 헤더를 붙인다. 토큰 형식은
`ddbk_...`이며 또박또박 웹앱의 "설정 → API 토큰"에서 발급한다.

`scripts/ddobak_api.py`를 쓴다면 `DDOBAK_API_URL`/`DDOBAK_API_TOKEN`/
`DDOBAK_API_INSECURE`를 값으로 채워 넣는 방법이 두 가지다(우선순위 순):

1. **실제 환경변수** — 항상 최우선.
2. **`.env.ddobak` 파일**(dotenv 형식, `KEY=VALUE`) — 스킬 폴더 루트(패키지 루트) 또는
   현재 작업 디렉토리(cwd)에 두면 스크립트가 자동으로 읽는다(패키지 루트가 cwd보다
   우선). 토큰 발급 화면에서 이 파일을 통째로 내려받을 수 있다. 비밀 파일이므로
   공유·커밋 금지, POSIX에서는 `chmod 600` 권장.

직접 HTTP 요청을 구성하는 에이전트(셸 실행 불가 환경)라면 이 파일 읽기 로직 없이
값을 그대로 헤더에 채우면 된다.

## API 계약

| 메서드·경로 | 스코프 | 설명 |
|---|---|---|
| `GET /api/ext/v1/me` | — | 토큰·사용자·스코프·만료 확인 |
| `GET /api/ext/v1/projects` | `meetings:read` | 프로젝트 목록 |
| `GET /api/ext/v1/projects/:id/folders` | `meetings:read` | 폴더 트리 |
| `GET /api/ext/v1/meetings?project_id=&folder_id=&from=&to=&status=&page=&per_page=` | `meetings:read` | 회의 목록(페이지네이션 `meta` 포함) |
| `GET /api/ext/v1/meetings/:id` | `meetings:read` | 회의 상세 |
| `GET /api/ext/v1/meetings/:id/transcripts` | `transcripts:read` | 전사 전체(화자·ms) |
| `GET /api/ext/v1/meetings/:id/summary` | `summaries:read` | final 요약(`key_points`/`decisions`/`notes_markdown`). final이 없으면(진행중 회의) summary_type "realtime"으로 폴백하며, 응답의 `summary_type`으로 어느 쪽인지 구분한다. 둘 다 없으면 404 `summary_not_found` |
| `GET /api/ext/v1/search?q=&project_id=&folder_id=&limit=` | `search:read` | 하이브리드 검색(발췌 + 회의 참조) |
| `POST /api/ext/v1/meetings` | `meetings:write` | 텍스트 전사 임포트 회의 생성(오디오 업로드 경로의 첫 단계이기도 하다 — 아래 "오디오 업로드 워크플로" 참고) |
| `POST /api/ext/v1/meetings/:id/audio` | `meetings:write` | 오디오 업로드(multipart `file`) → STT 큐. 아래 제약 참고 |
| `POST /api/ext/v1/meetings/:id/notes` | `meetings:write` | 에이전트 노트 append |
| `GET /api/ext/v1/meetings/:id/notes` | `meetings:read` | API로 남긴 노트 조회 |
| `POST /api/ext/v1/meetings/:id/summarize` | `meetings:write` | 요약 재생성 트리거(실행 중이면 409) |
| `POST /api/ext/v1/meetings/:id/attachments` | `meetings:write` | 회의 「참고자료」에 파일 첨부(multipart). 아래 참고 |

### `POST /api/ext/v1/meetings` 요청 바디

```json
{
  "title": "주간 스탠드업",
  "project_id": 12,
  "folder_id": 34,
  "transcripts": [
    {
      "speaker_name": "김철수",
      "content": "지난 스프린트 진행 상황 공유드립니다.",
      "started_at_ms": 0,
      "ended_at_ms": 4200
    }
  ]
}
```

`folder_id`, `started_at_ms`, `ended_at_ms`는 선택 필드다.

### `POST /api/ext/v1/meetings/:id/notes` 요청 바디

```json
{ "content": "다음 회의 전까지 견적서 확정 필요" }
```

### `POST /api/ext/v1/meetings/:id/attachments` 요청·응답

multipart/form-data:

| 필드 | 필수 | 설명 |
|---|---|---|
| `file` | O | 50MB 이하. PDF·오피스 문서·txt/csv/md/html·png/jpg/gif/webp·zip·hwp |
| `display_name` | | 화면에 보일 이름(255자 이하). 생략하면 파일명 |
| `category` | | `reference`만 지원(기본값) |

파트의 `Content-Type`이 `application/octet-stream`이면 서버가 확장자로 형식을 정한다.

`201` 응답:

```json
{ "attachment": { "id": 1, "display_name": "주문 화면 시안", "category": "reference",
  "content_type": "image/png", "file_size": 12345, "created_at": "2026-12-23T10:00:00+09:00" } }
```

잠긴 회의(`meeting_locked`)와 기밀 절단된 회의(`meeting_redacted`)는 `409`다. 이 API로 올린
첨부는 회의에 기밀 절단을 하면 함께 삭제된다. 같은 파일을 다시 올리면 첨부가 하나 더 생긴다.

## 오디오 업로드 워크플로

이 API에 "녹음하며 실시간으로 붙이는" 오디오 경로는 없다 — **회의를 먼저 만들고
그 회의에 오디오 파일을 붙이는 두 단계**가 유일한 경로다.

1. `POST /api/ext/v1/meetings`를 `transcripts: []`(빈 배열)로 호출해 전사 없는 회의를
   만든다. `scripts/ddobak_api.py`를 쓴다면 `create` 서브커맨드에서 `--transcript-file`을
   생략하면 자동으로 빈 배열이 전송된다.
2. 응답으로 받은 `meeting.id`로 `POST /api/ext/v1/meetings/:id/audio`(multipart `file`)를
   호출한다.

`audio` 액션은 다음 두 조건에서 `422`로 거부한다(재시도가 아니라 요청 자체를
바꿔야 하는 상태 오류 — 아래 "오류 응답" 참고):

- 회의가 이미 녹음·전사 진행 중(`recording`/`transcribing` 상태)일 때 — 오디오
  채널이 이미 점유돼 있다.
- 회의에 이미 전사(transcript)가 있을 때 — 텍스트 임포트로 만든 회의 등 전사가
  하나라도 있으면 오디오를 추가로 붙일 수 없다(재전사는 이 API 범위 밖).

즉 오디오를 붙이려는 회의는 1단계에서 `transcripts: []`로 만든, 아직 전사가 없는
회의여야 한다.

### 오류 응답

모든 오류는 `{"error": {"code": "...", "message": "..."}}` 형식이며, HTTP 상태 코드는
`401`(미인증) / `403`(스코프 부족) / `404`(대상 없음) / `409`(충돌, 예: 요약 재생성
중복 실행) / `422`(요청 내용 자체가 잘못됨 — 아래 참고) / `429`(rate limit —
`Retry-After` 헤더 참고) 중 하나다.

**`422`는 재시도로 낫지 않는다** — 서버 상태가 바뀌길 기다리지 말고 `error.code`를
보고 요청 파라미터·바디를 고쳐서 다시 보내야 한다. 현재 정의된 코드:

| code | 발생 액션 | 의미 |
|---|---|---|
| `query_required` | `search` | 검색어(`q`)가 비어 있다 |
| `invalid_title` | `create` | `title`이 비어 있다 |
| `invalid_folder` | `create` | `folder_id`가 존재하지 않거나 다른 프로젝트 소속이다 |
| `invalid_transcripts` | `create` | `transcripts`가 배열이 아니거나 항목이 올바르지 않다 |
| `file_required` | `audio`·`attachments` | multipart `file` 파트가 없다 |
| `invalid_category` | `attachments` | `category`가 `reference`가 아니다 |
| `file_type_not_allowed` | `attachments` | 허용하지 않는 파일 형식이다 |
| `file_too_large` | `attachments` | 파일이 50MB를 넘는다 |
| `invalid_attachment` | `attachments` | 그 밖의 검증 실패(예: `display_name` 255자 초과) |
| `invalid_state` | `audio` | 회의가 녹음·전사 진행 중이거나, 이미 전사가 있다(위 워크플로 참고) |
| `not_started` | `summarize` | 회의가 아직 시작되지 않았다(`pending` 상태) |

## curl 예시

```bash
# 토큰 확인
curl -sS "$DDOBAK_API_URL/api/ext/v1/me" \
  -H "Authorization: Bearer $DDOBAK_API_TOKEN"

# 회의 목록 (기간 필터)
curl -sS "$DDOBAK_API_URL/api/ext/v1/meetings?project_id=12&from=2026-08-01&to=2026-08-30" \
  -H "Authorization: Bearer $DDOBAK_API_TOKEN"

# 검색
curl -sS "$DDOBAK_API_URL/api/ext/v1/search?q=예산&project_id=12&limit=5" \
  -H "Authorization: Bearer $DDOBAK_API_TOKEN"

# 텍스트 전사로 회의 생성
curl -sS -X POST "$DDOBAK_API_URL/api/ext/v1/meetings" \
  -H "Authorization: Bearer $DDOBAK_API_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"title":"주간 스탠드업","project_id":12,"transcripts":[{"speaker_name":"김철수","content":"..."}]}'

# 오디오 업로드
curl -sS -X POST "$DDOBAK_API_URL/api/ext/v1/meetings/456/audio" \
  -H "Authorization: Bearer $DDOBAK_API_TOKEN" \
  -F "file=@recording.m4a"

# 참고자료 첨부
curl -sS -X POST "$DDOBAK_API_URL/api/ext/v1/meetings/456/attachments" \
  -H "Authorization: Bearer $DDOBAK_API_TOKEN" \
  -F "file=@mockup.png" -F "display_name=주문 화면 시안"

# 노트 추가
curl -sS -X POST "$DDOBAK_API_URL/api/ext/v1/meetings/456/notes" \
  -H "Authorization: Bearer $DDOBAK_API_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"content":"다음 회의 전까지 견적서 확정 필요"}'

# 요약 재생성
curl -sS -X POST "$DDOBAK_API_URL/api/ext/v1/meetings/456/summarize" \
  -H "Authorization: Bearer $DDOBAK_API_TOKEN"
```

## CLI 예시(`scripts/ddobak_api.py`)

설정은 환경변수 대신 `.env.ddobak` 파일(스킬 폴더 루트 또는 cwd)로 대신할 수
있다 — 위 "인증" 절 참고. 아래는 환경변수로 설정하는 경우의 예시다.

macOS / Linux:

```bash
export DDOBAK_API_URL="https://10.110.2.175"
export DDOBAK_API_TOKEN="ddbk_xxxxxxxxxxxx"

python3 scripts/ddobak_api.py me
python3 scripts/ddobak_api.py projects
python3 scripts/ddobak_api.py folders 12
python3 scripts/ddobak_api.py meetings --project 12 --from 2026-08-01 --to 2026-08-30
python3 scripts/ddobak_api.py meeting 456
python3 scripts/ddobak_api.py transcript 456
python3 scripts/ddobak_api.py summary 456
python3 scripts/ddobak_api.py search "예산" --project 12 --limit 5
python3 scripts/ddobak_api.py create --title "주간 스탠드업" --project 12 --transcript-file ./transcript.json
python3 scripts/ddobak_api.py note 456 --content "다음 회의 전까지 견적서 확정 필요"
python3 scripts/ddobak_api.py summarize 456
python3 scripts/ddobak_api.py upload-audio 456 ./recording.m4a
python3 scripts/ddobak_api.py attach 456 ./mockup.png --name "주문 화면 시안"
python3 scripts/ddobak_api.py dump 456 --out ./notes
```

Windows (PowerShell — `python3`이 없으면 `python` 또는 `py`):

```powershell
$env:DDOBAK_API_URL = "https://10.110.2.175"
$env:DDOBAK_API_TOKEN = "ddbk_xxxxxxxxxxxx"

python scripts\ddobak_api.py me
python scripts\ddobak_api.py meetings --project 12 --from 2026-08-01 --to 2026-08-30
python scripts\ddobak_api.py search "예산" --project 12 --limit 5
python scripts\ddobak_api.py dump 456 --out .\notes
```

모든 서브커맨드는 `--json`을 붙이면 가공 없는 원본 JSON을 출력한다. 서버 오류는
`오류: <message>` 형태로 stderr에 출력되고 exit code 1로 끝난다.

## 페이지네이션·rate limit 처리 지침

- `meetings`, `search`는 결과가 많을 수 있다. 먼저 `--limit`/`--per_page`를 작게
  잡아 관련성을 확인한 뒤 필요할 때만 다음 페이지를 요청한다.
- `meetings` 응답의 `meta`에 페이지 정보가 담긴다. `meta.total_pages`가 현재
  `meta.page`보다 크면 다음 페이지가 남은 것이다.
- `429`를 받으면 응답의 `Retry-After` 헤더(초)만큼 대기한 뒤 재시도한다.
  `scripts/ddobak_api.py`는 이 동작을 이미 구현하고 있다(최대 3회).

## 회의 ID 표기 해석 지침

- 사용자 요청의 `#171`, `#171 회의`, `171번 회의`, `meeting 171`은 회의 ID 171을
  뜻한다. 검색·목록 조회 없이 `GET /api/ext/v1/meetings/171`(및 하위 리소스)을
  바로 호출한다.
- "폴더 #15", "프로젝트 9"처럼 대상이 명시된 숫자는 각각 폴더·프로젝트 ID다.
  수식어 없는 `#N`은 회의 ID로 해석한다.
- `404`이면 존재하지 않거나 토큰 권한 밖의 회의다. 다른 숫자를 추측해 재시도하지
  말고 사용자에게 알린다.
