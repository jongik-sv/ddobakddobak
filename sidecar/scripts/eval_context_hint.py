"""STT 문맥 힌트 오프라인 A/B 평가 (실 sidecar와 별도 프로세스, 엔진 직접 로드).

사용: uv run python scripts/eval_context_hint.py --eval-set eval_set.json --out-dir out
자세한 내용은 scripts/README_eval_context_hint.md.
"""
from __future__ import annotations

import argparse
import asyncio
import json
import math
import re
import subprocess
import sys
import time
from pathlib import Path

SIDECAR_ROOT = Path(__file__).resolve().parent.parent
if str(SIDECAR_ROOT) not in sys.path:
    sys.path.insert(0, str(SIDECAR_ROOT))

SAMPLE_RATE = 16000
BYTES_PER_SEC = SAMPLE_RATE * 2
MIN_FREE_VRAM_MIB = 8192
# 실시간 청크: config.yaml audio.max_chunk_sec = 8 (VAD 가변 분할의 최대 길이, min 2s).
DEFAULT_QWEN_CHUNK_SEC = 8.0
WHISPER_CHUNK_SEC = 30.0
HINT_LEVELS = ["50", "100", "all"]


# ───────────────────────── 순수 지표 함수 ─────────────────────────

def norm_text(s: str) -> str:
    """소문자 + 모든 공백 제거 (한국어 띄어쓰기 변동 흡수)."""
    return re.sub(r"\s+", "", s or "").lower()


def count_occurrences(text: str, needle: str) -> int:
    """정규화된 text 안의 needle 비중첩 출현 수. needle이 비면 0."""
    n = norm_text(needle)
    if not n:
        return 0
    return norm_text(text).count(n)


def split_hint_terms(hint: str | None) -> list[str]:
    """힌트 문자열("a, b, c")을 용어 리스트로 (중복 제거, 순서 유지)."""
    if not hint:
        return []
    seen, out = set(), []
    for t in hint.split(","):
        t = t.strip()
        k = norm_text(t)
        if len(k) >= 2 and k not in seen:
            seen.add(k)
            out.append(t)
    return out


def over_bias_terms(hint_terms: list[str], output: str, none_output: str, human_summary: str) -> list[str]:
    """힌트 용어 중 output에는 나오지만 같은 구간 none-출력과 사람 요약 어디에도 없는 것."""
    res = []
    for t in hint_terms:
        if count_occurrences(output, t) > 0 \
                and count_occurrences(none_output, t) == 0 \
                and count_occurrences(human_summary, t) == 0:
            res.append(t)
    return res


def percentile(values: list[float], p: float) -> float | None:
    """선형보간 백분위수(0~100). 빈 리스트면 None."""
    if not values:
        return None
    s = sorted(values)
    if len(s) == 1:
        return float(s[0])
    k = (len(s) - 1) * p / 100.0
    lo, hi = math.floor(k), math.ceil(k)
    return float(s[lo] + (s[hi] - s[lo]) * (k - lo))


def edit_distance(a: str, b: str) -> int:
    prev = list(range(len(b) + 1))
    for i, ca in enumerate(a, 1):
        cur = [i]
        for j, cb in enumerate(b, 1):
            cur.append(min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (ca != cb)))
        prev = cur
    return prev[-1]


def cer(hyp: str, ref: str) -> float | None:
    """글자 오류율 (공백 제거 기준). ref가 비면 None."""
    r = norm_text(ref)
    if not r:
        return None
    return edit_distance(norm_text(hyp), r) / len(r)


def split_pcm(pcm: bytes, chunk_sec: float) -> list[bytes]:
    """s16le 16k mono PCM을 chunk_sec 단위로 분할 (샘플 경계 정렬, 마지막 조각 포함)."""
    size = max(2, int(chunk_sec * BYTES_PER_SEC) // 2 * 2)
    return [pcm[i:i + size] for i in range(0, len(pcm), size) if pcm[i:i + size]]


def summarize_condition(window_results: list[dict], none_outputs: dict, human_summary_by_meeting: dict,
                        pairs_by_meeting: dict, hint_by_meeting: dict, refs: dict) -> dict:
    """한 조건의 윈도우 결과들을 집계한다.

    window_results 항목: {meeting_id, window_idx, text, latencies_ms, echo_dropped, echo_in_output}
    none_outputs: {(meeting_id, window_idx): none 조건 출력 텍스트}
    """
    from_c = to_c = over = echo_drop = echo_out = 0
    lat: list[float] = []
    cers: list[float] = []
    for r in window_results:
        mid, wi = r["meeting_id"], r["window_idx"]
        for p in pairs_by_meeting.get(mid, []):
            from_c += count_occurrences(r["text"], p["from"])
            to_c += count_occurrences(r["text"], p["to"])
        terms = split_hint_terms(hint_by_meeting.get((mid, r.get("hint_key"))))
        over += len(over_bias_terms(terms, r["text"], none_outputs.get((mid, wi), ""),
                                    human_summary_by_meeting.get(mid, "")))
        echo_drop += r.get("echo_dropped", 0)
        echo_out += r.get("echo_in_output", 0)
        lat.extend(r.get("latencies_ms", []))
        ref = refs.get((mid, wi))
        if ref is not None:
            c = cer(r["text"], ref)
            if c is not None:
                cers.append(c)
    return {
        "windows": len(window_results),
        "from_text_count": from_c,
        "to_text_count": to_c,
        "over_bias": over,
        "hint_echo_dropped": echo_drop,
        "hint_echo_in_output": echo_out,
        "latency_p50_ms": percentile(lat, 50),
        "latency_p95_ms": percentile(lat, 95),
        "cer_mean": (sum(cers) / len(cers)) if cers else None,
        "cer_n": len(cers),
    }


def _fmt(v) -> str:
    if v is None:
        return "-"
    if isinstance(v, float):
        return f"{v:.3f}" if abs(v) < 10 else f"{v:.0f}"
    return str(v)


def render_report(results: dict) -> str:
    cols = [("condition", None), ("from↓", "from_text_count"), ("to↑", "to_text_count"),
            ("over-bias", "over_bias"), ("echo dropped", "hint_echo_dropped"),
            ("echo in output", "hint_echo_in_output"), ("p50 ms", "latency_p50_ms"),
            ("p95 ms", "latency_p95_ms"), ("CER", "cer_mean"), ("CER n", "cer_n")]
    lines = ["# STT context hint A/B report", ""]
    for engine, conds in results.get("metrics", {}).items():
        lines += [f"## {engine}", "", "| " + " | ".join(c[0] for c in cols) + " |",
                  "|" + "---|" * len(cols)]
        for name, m in conds.items():
            row = [name] + [_fmt(m.get(k)) for _, k in cols[1:]]
            lines.append("| " + " | ".join(row) + " |")
        lines.append("")
    lines += ["Notes: from/to = glossary pair occurrences (approximate ground truth). "
              "over-bias = distinct hint terms newly appearing vs none output and human summary. "
              "echo dropped = segments is_hint_echo flagged inside the adapter (counted via wrapper); "
              "echo in output = segments still flagged in returned output.", ""]
    return "\n".join(lines)


# ───────────────────────── 환경/오디오 ─────────────────────────

def free_vram_mib() -> int:
    out = subprocess.check_output(
        ["nvidia-smi", "--query-gpu=memory.free", "--format=csv,noheader,nounits"], text=True, timeout=30)
    return max(int(x.strip()) for x in out.strip().splitlines() if x.strip())


def decode_window(audio_path: str, start_ms: int, end_ms: int) -> bytes:
    """ffmpeg로 [start,end] 구간을 16k mono s16le raw PCM으로 디코드."""
    cmd = ["ffmpeg", "-v", "error", "-ss", f"{start_ms / 1000:.3f}", "-t", f"{(end_ms - start_ms) / 1000:.3f}",
           "-i", audio_path, "-f", "s16le", "-ac", "1", "-ar", str(SAMPLE_RATE), "-"]
    return subprocess.run(cmd, check=True, capture_output=True).stdout


# ───────────────────────── 엔진 ─────────────────────────

class FakeEngine:
    """--dry-run: 모델 없이 힌트를 그대로 에코하는 가짜 엔진."""
    hint_mode = "off"

    async def transcribe(self, pcm, languages=None, mode="single", context_hint=None):
        from app.stt.base import TranscriptSegment
        text = "dry-run" + (f" {context_hint[:40]}" if context_hint else "")
        return [TranscriptSegment(text=text, started_at_ms=0, ended_at_ms=1000)]


class EchoCounter:
    """어댑터 내부에서 is_hint_echo가 True를 반환한 횟수를 센다(어댑터가 폐기하므로 원시 세그먼트 접근 불가).

    audio_utils.is_hint_echo 및 그것을 이름으로 import한 어댑터 모듈 속성을 래핑한다.
    """
    def __init__(self):
        self.count = 0
        self._patched: list[tuple[object, object]] = []

    def install(self, modules) -> None:
        for mod in modules:
            orig = getattr(mod, "is_hint_echo", None)
            if orig is None:
                continue

            def wrapper(text, hint, _orig=orig):
                r = _orig(text, hint)
                if r:
                    self.count += 1
                return r
            setattr(mod, "is_hint_echo", wrapper)
            self._patched.append((mod, orig))

    def uninstall(self) -> None:
        for mod, orig in self._patched:
            setattr(mod, "is_hint_echo", orig)
        self._patched.clear()


def _get_is_hint_echo():
    try:
        from app.stt.audio_utils import is_hint_echo
        return is_hint_echo
    except ImportError:
        return lambda text, hint: False


async def load_engine(name: str, args):
    if name == "qwen":
        from app.stt.qwen3_transformers_adapter import Qwen3TransformersAdapter
        eng = Qwen3TransformersAdapter(model_id=args.qwen_model)
    elif name == "whisper":
        from app.stt.faster_whisper_adapter import FasterWhisperAdapter
        eng = FasterWhisperAdapter(model_size=args.whisper_model)
    else:
        raise ValueError(name)
    await eng.load_model()
    return eng


def free_engine(eng) -> None:
    import gc
    del eng
    gc.collect()
    try:
        import torch
        if torch.cuda.is_available():
            torch.cuda.empty_cache()
    except ImportError:
        pass


def conditions_for(engine: str) -> list[tuple[str, str | None, str]]:
    """(condition name, hint_mode, hint_key). hint_key는 eval set hints의 키(none/50/100/all)."""
    if engine == "qwen":
        return [("none", None, "none")] + [(h, None, h) for h in ["50", "100", "all"]]
    out = [("none", "off", "none")]
    for mode in ("hotwords", "initial_prompt"):
        out += [(f"{mode}/{h}", mode, h) for h in HINT_LEVELS]
    return out


async def run_engine(engine_name: str, eng, eval_set: dict, args, pcm_cache: dict, counter: EchoCounter):
    chunk_sec = args.chunk_sec if engine_name == "qwen" else WHISPER_CHUNK_SEC
    is_echo = _get_is_hint_echo()
    raw: list[dict] = []
    for cond, mode, hint_key in conditions_for(engine_name):
        for m in eval_set["meetings"]:
            hint = (m.get("hints") or {}).get(hint_key)
            if hint_key != "none" and not hint:
                continue
            for wi, w in enumerate(m["windows"]):
                pcm = pcm_cache.get((m["meeting_id"], wi))
                if pcm is None:  # 디코드 실패 구간
                    continue
                if mode is not None and hasattr(eng, "hint_mode"):
                    eng.hint_mode = mode
                counter.count = 0
                lats, texts, echo_out = [], [], 0
                for piece in split_pcm(pcm, chunk_sec):
                    t0 = time.perf_counter()
                    segs = await eng.transcribe(piece, ["ko"], "single", context_hint=hint)
                    lats.append((time.perf_counter() - t0) * 1000)
                    for s in segs:
                        texts.append(s.text)
                        if hint and is_echo(s.text, hint):
                            echo_out += 1
                raw.append({"condition": cond, "hint_key": hint_key, "meeting_id": m["meeting_id"],
                            "window_idx": wi, "text": " ".join(texts), "segments": texts,
                            "latencies_ms": lats, "echo_dropped": counter.count, "echo_in_output": echo_out})
    return raw


def aggregate(engine_name: str, raw: list[dict], eval_set: dict, refs: dict) -> dict:
    pairs = {m["meeting_id"]: m.get("glossary_pairs", []) for m in eval_set["meetings"]}
    human = {m["meeting_id"]: m.get("human_summary") or "" for m in eval_set["meetings"]}
    hints = {(m["meeting_id"], k): v for m in eval_set["meetings"] for k, v in (m.get("hints") or {}).items()}
    none_out = {(r["meeting_id"], r["window_idx"]): r["text"] for r in raw if r["condition"] == "none"}
    by_cond: dict[str, list[dict]] = {}
    for r in raw:
        by_cond.setdefault(r["condition"], []).append(r)
    return {c: summarize_condition(rs, none_out, human, pairs, hints, refs) for c, rs in by_cond.items()}


def load_refs(refs_dir: str | None) -> dict:
    refs = {}
    if refs_dir:
        for p in Path(refs_dir).glob("*.txt"):
            mm = re.fullmatch(r"(\d+)_(\d+)", p.stem)
            if mm:
                refs[(int(mm.group(1)), int(mm.group(2)))] = p.read_text(encoding="utf-8")
    return refs


async def main_async(args) -> int:
    eval_set = json.loads(Path(args.eval_set).read_text(encoding="utf-8"))
    if eval_set.get("recording_meetings_at_export", 0) > 0 and not args.force:
        print("평가셋 추출 시 녹음 중 회의가 있었음 — 중단 (--force 로 무시)", file=sys.stderr)
        return 2
    if not args.dry_run:
        try:
            free = free_vram_mib()
        except Exception as e:  # noqa: BLE001
            print(f"nvidia-smi 실패 — 중단: {e}", file=sys.stderr)
            return 2
        if free < MIN_FREE_VRAM_MIB:
            print(f"여유 VRAM {free} MiB < {MIN_FREE_VRAM_MIB} MiB — 중단", file=sys.stderr)
            return 2

    pcm_cache = {}
    skipped = []
    for m in eval_set["meetings"]:
        for wi, w in enumerate(m["windows"]):
            try:
                pcm_cache[(m["meeting_id"], wi)] = decode_window(m["audio_path"], w["start_ms"], w["end_ms"])
            except Exception as e:  # noqa: BLE001 — 손상·녹음중 파일은 구간 단위로 건너뛴다
                print(f"decode 실패 — 건너뜀 meeting={m['meeting_id']} window={wi}: {e}", file=sys.stderr)
                skipped.append({"meeting_id": m["meeting_id"], "window_idx": wi, "error": str(e)[:200]})

    refs = load_refs(args.refs_dir)
    results = {"args": {k: v for k, v in vars(args).items()}, "metrics": {}, "raw": {}, "skipped_windows": skipped}
    counter = EchoCounter()
    for name in [e.strip() for e in args.engines.split(",") if e.strip()]:
        if args.dry_run:
            eng = FakeEngine()
        else:
            eng = await load_engine(name, args)
            import app.stt.audio_utils as au
            mods = [au]
            mod_name = {"qwen": "app.stt.qwen3_transformers_adapter",
                        "whisper": "app.stt.faster_whisper_adapter"}[name]
            mods.append(sys.modules[mod_name])
            counter.install(mods)
        try:
            raw = await run_engine(name, eng, eval_set, args, pcm_cache, counter)
        finally:
            counter.uninstall()
            free_engine(eng)
            eng = None
        results["raw"][name] = raw
        results["metrics"][name] = aggregate(name, raw, eval_set, refs)

    out = Path(args.out_dir)
    out.mkdir(parents=True, exist_ok=True)
    (out / "results.json").write_text(json.dumps(results, ensure_ascii=False, indent=2, default=str), encoding="utf-8")
    (out / "report.md").write_text(render_report(results), encoding="utf-8")
    print(f"wrote {out / 'results.json'} and {out / 'report.md'}")
    return 0


def parse_args(argv=None):
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("--eval-set", required=True)
    p.add_argument("--out-dir", required=True)
    p.add_argument("--engines", default="qwen,whisper")
    p.add_argument("--chunk-sec", type=float, default=DEFAULT_QWEN_CHUNK_SEC,
                   help="Qwen 입력 청크 길이(초). 기본 8 = config.yaml audio.max_chunk_sec")
    p.add_argument("--refs-dir")
    p.add_argument("--qwen-model", default="Qwen/Qwen3-ASR-1.7B")
    p.add_argument("--whisper-model", default="large-v3-turbo")
    p.add_argument("--dry-run", action="store_true")
    p.add_argument("--force", action="store_true")
    return p.parse_args(argv)


def main(argv=None) -> int:
    return asyncio.run(main_async(parse_args(argv)))


if __name__ == "__main__":
    sys.exit(main())
