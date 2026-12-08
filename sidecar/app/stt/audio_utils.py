"""STT 어댑터 공통 유틸리티.

환각 판별, PCM 변환 등 모든 STT 어댑터가 공유하는 로직을 모은다.
"""
from __future__ import annotations

import re

import numpy as np

# 의미 있는 최소 글자 수 — 이보다 짧으면 환각으로 간주
MIN_MEANINGFUL_CHARS = 3
_PUNCT_RE = re.compile(r'[\s\.,!?~\-\'"()]')

# 언어별 문자 범위 (환각 판별용)
_LANG_CHAR_RANGES: dict[str, tuple[int, int]] = {
    "ko": (0xAC00, 0xD7A3),  # 한글 음절
    "ja": (0x3040, 0x30FF),  # 히라가나 + 카타카나
    "zh": (0x4E00, 0x9FFF),  # CJK 통합 한자
    "en": (0x0041, 0x007A),  # ASCII 영문자
}


def is_hallucination(text: str, languages: list[str] | None = None) -> bool:
    """짧은 환각성 텍스트 여부 판별.

    대상 언어의 문자가 최소 개수 미만이거나 공백/구두점만 남으면 환각으로 간주한다.
    """
    stripped = _PUNCT_RE.sub("", text.strip())
    if not stripped:
        return True
    target_langs = languages or ["ko"]
    lang_chars = 0
    for lang in target_langs:
        char_range = _LANG_CHAR_RANGES.get(lang)
        if char_range:
            lo, hi = char_range
            lang_chars += sum(1 for c in stripped if lo <= ord(c) <= hi)
    if 0 < lang_chars < MIN_MEANINGFUL_CHARS:
        return True
    return False


def pcm_bytes_to_float32(audio_bytes: bytes) -> np.ndarray:
    """PCM Int16 bytes를 float32 numpy 배열로 변환한다 (범위: -1.0 ~ 1.0)."""
    return np.frombuffer(audio_bytes, dtype=np.int16).astype(np.float32) / 32768.0


_NORM_RE = re.compile(r"[\s\W_]+", re.UNICODE)
_ECHO_MIN_CHARS = 4
_ECHO_MIN_TERMS = 3
_ECHO_TERM_RATIO = 0.7


def _normalize(s: str) -> str:
    """공백·구두점 제거 + 소문자화."""
    return _NORM_RE.sub("", s).lower()


def is_hint_echo(text: str, hint: str | None) -> bool:
    """STT 출력이 컨텍스트 힌트를 그대로 되읽은 환각인지 판별한다. 힌트가 없으면 항상 False.

    (a) 정규화 text(>=4자)가 정규화 hint의 부분문자열이고 hint 용어를 2개 이상 담으면 True.
        (용어 하나만 말한 짧은 발화 — 예: "쿠버네티스" — 는 실제 발화일 수 있어 살린다.)
    (b) hint 용어(", " 구분)가 text에 >=3개 포함되고 매칭 용어 글자수 합이
        정규화 text 길이의 70% 이상이면 True (용어 나열 출력).
    """
    if not hint or not text:
        return False
    norm_text = _normalize(text)
    norm_hint = _normalize(hint)
    if not norm_text:
        return False
    matched = 0
    matched_chars = 0
    seen: set[str] = set()
    for term in hint.split(", "):
        nt = _normalize(term)
        if not nt or nt in seen:
            continue
        seen.add(nt)
        if nt in norm_text:
            matched += 1
            matched_chars += len(nt)
    if len(norm_text) >= _ECHO_MIN_CHARS and norm_text in norm_hint and matched >= 2:
        return True
    return matched >= _ECHO_MIN_TERMS and matched_chars >= _ECHO_TERM_RATIO * len(norm_text)
