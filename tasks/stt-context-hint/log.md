[2026-12-08 00:00] [APPROVAL] 사용자 설계 승인 및 "구현" 지시 — 서브에이전트 3개(rails/sidecar/eval, sonnet) worktree 쓰기 승인
[2026-12-08 21:20] [WORKER] rails/sidecar/eval 3개 서브에이전트(sonnet) 병렬 실행 완료
[2026-12-08 21:40] [FIX] eval 테스트가 asyncio.run 후 이벤트 루프를 비워 다른 테스트 32건 오염 → 루프 복구로 수정
[2026-12-08 21:42] [FIX] is_hint_echo (a)규칙: 용어 1개 단독 발화 오탐 방지 위해 힌트 용어 2개 이상 조건 추가
[2026-12-08 21:45] [VERIFICATION] sidecar pytest: 10 failed/4 errors 모두 main 기준선에 존재(기준선 12 failed) — 신규 실패 0. backend rspec 전체: 7 failures, main 기준선 동일 파일 8 failures — 신규 실패 0. 대상 스펙 75/75 통과
[2026-12-08 21:47] [EVAL] 서버: 운영 DB ro 스냅샷(~/stt-hint-eval/db) + 코드 사본으로 평가셋 추출(20회의·48구간·130분·용어집 쌍 31). 녹음 0건, VRAM 여유 11.6GB 확인 후 별도 프로세스(nice)로 A/B 실행. webm 디코드 실패 3구간 스킵
[2026-12-08 23:43] [EVAL] A/B 완료 — Qwen 상한50: 오인식 33→8·정답 30→96 / whisper initial_prompt: 오인식 96→47~49. 결과 artifacts/ab_report_run1.md
[2026-12-08 23:50] [VERIFICATION] hint-echo 폐기 100건 전수 확인 — 모두 힌트 목록 그대로 출력(진짜 환각). 출력 잔존 echo 0
[2026-12-08 23:55] [DECISION] 기본값 STT_CONTEXT_HINT_MAX_TERMS=50, STT_WHISPER_HINT_MODE=initial_prompt (사용자 "묻지 말고 최적 결정" 위임). 빌더에 괄호 변형 목록·'·' 설명 조각 제거 추가
[2026-12-08 23:58] [VERIFICATION] rspec 대상 76/76, sidecar pytest 신규 실패 0. 서버 DB 스냅샷 삭제(~/stt-hint-eval/out 만 남김, 35MB)
