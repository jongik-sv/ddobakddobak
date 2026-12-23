import { useCallback, useEffect, useRef, useState } from 'react'
import { transcribeSpeech, type SpeechContext } from '../api/speech'
import { AUDIO, IS_MOBILE } from '../config'
import { uint8ArrayToBase64 } from '../lib/audioUtils'
import { resampleTo16k, shouldResample } from '../stt/resample'

const RATE = 16000
/** 말 감지 프레임 = 100ms */
const FRAME = RATE / 10
export const MAX_SAMPLES = 60 * RATE
/** 말이 끝나고 이만큼 조용하면 자동 정지(프레임 수 = 2초) */
const SILENCE_FRAMES = 20
/** 한 마디도 없으면 이만큼 뒤에 정지(8초) */
const NO_SPEECH_FRAMES = 80
/** 연속 200ms 이상 큰 구간만 센다(클릭·타건 제외) */
const SPEECH_FRAMES = 2
/** 센 구간을 합쳐 300ms 이상이어야 말로 친다. 그보다 짧으면 서버에 보내지 않는다 */
const MIN_VOICED_FRAMES = 3

export type VoiceInputStatus = 'idle' | 'starting' | 'recording' | 'transcribing'

/**
 * RMS 기반 말 감지. 문턱 = 잡음 바닥의 3배를 [0.012, 0.04] 로 제한한 값.
 * 상한이 있어야 누르자마자 말해 바닥이 높게 잡혀도 말을 놓치지 않는다.
 */
export function createSpeechDetector() {
  // 최근 3초의 RMS. 전체 최솟값을 쓰면 켜질 때의 조용한 프레임 하나에 바닥이 고정된다.
  const recent: number[] = []
  let loud = 0
  let voiced = 0
  let quiet = 0
  let total = 0
  let heard = false
  return {
    get heard() {
      return heard
    },
    /** @returns 녹음을 멈춰야 하면 true */
    push(frame: Int16Array): boolean {
      let sum = 0
      for (let i = 0; i < frame.length; i++) sum += (frame[i] / 32768) ** 2
      const rms = Math.sqrt(sum / (frame.length || 1))
      // 거의 0 인 프레임(장치가 켜지는 중)은 바닥으로 치지 않는다
      if (rms >= 0.0005) recent.push(rms)
      if (recent.length > 30) recent.shift()
      const floor = recent.length ? Math.min(...recent) : 0
      total++
      if (rms > Math.min(0.04, Math.max(0.012, floor * 3))) {
        loud++
        quiet = 0
        if (loud === SPEECH_FRAMES) voiced += loud
        else if (loud > SPEECH_FRAMES) voiced++
        if (voiced >= MIN_VOICED_FRAMES) heard = true
      } else {
        loud = 0
        quiet++
      }
      return heard ? quiet >= SILENCE_FRAMES : total >= NO_SPEECH_FRAMES
    },
  }
}

/**
 * 조각들을 이어 붙인다. 60초에서 자르고, 서버 STT 의 최소 길이(min_chunk_sec)보다
 * 짧으면 뒤를 무음으로 채운다 — 안 채우면 짧은 명령이 빈 결과가 된다.
 */
export function buildPcm(chunks: Int16Array[], minSec: number): Int16Array {
  const length = Math.min(MAX_SAMPLES, chunks.reduce((n, c) => n + c.length, 0))
  const out = new Int16Array(Math.max(length, Math.min(MAX_SAMPLES, Math.ceil((minSec + 0.2) * RATE))))
  let at = 0
  for (const c of chunks) {
    if (at >= length) break
    const part = c.subarray(0, length - at)
    out.set(part, at)
    at += part.length
  }
  return out
}

function resampleInt16(pcm: Int16Array, rate: number): Int16Array {
  if (!shouldResample(rate)) return pcm
  const out = resampleTo16k(Float32Array.from(pcm, (s) => s / 32768), rate)
  return Int16Array.from(out, (s) => Math.max(-32768, Math.min(32767, Math.round(s * 32768))))
}

function micErrorMessage(err: unknown): string {
  const name = (err as { name?: string } | null)?.name
  if (name === 'NotAllowedError' || name === 'SecurityError') {
    return '마이크 권한이 거부되었습니다. 브라우저 설정에서 허용해 주세요.'
  }
  if (name === 'NotFoundError') return '마이크를 찾을 수 없습니다.'
  return '마이크를 켜지 못했습니다.'
}

interface Session {
  stream?: MediaStream
  ctx?: AudioContext
  node?: AudioWorkletNode
  timer?: ReturnType<typeof setTimeout>
  chunks: Int16Array[]
  samples: number
  detector: ReturnType<typeof createSpeechDetector>
  stopping: boolean
}

/** 이 세션이 연 것만 닫는다 — 회의 녹음의 마이크·AudioContext 는 건드리지 않는다. */
function release(s: Session) {
  clearTimeout(s.timer)
  if (s.node) s.node.port.onmessage = null
  s.node?.disconnect()
  s.stream?.getTracks().forEach((t) => t.stop())
  if (s.ctx && s.ctx.state !== 'closed') void s.ctx.close()
}

/**
 * 챗 입력용 음성 받아쓰기. useMicCapture 를 재사용하지 않는다(회의 녹음 파일·
 * 안드로이드 녹음 서비스에 영향을 주므로).
 */
export function useVoiceInput(onText: (text: string) => void, context?: SpeechContext) {
  const [status, setStatus] = useState<VoiceInputStatus>('idle')
  const [error, setError] = useState<string | null>(null)
  // 현재 세션. null 이거나 다른 객체면 그 세션의 늦은 결과는 버린다.
  const sessionRef = useRef<Session | null>(null)
  const onTextRef = useRef(onText)
  const contextRef = useRef(context)
  useEffect(() => {
    onTextRef.current = onText
    contextRef.current = context
  }, [onText, context])

  const finish = useCallback(async (s: Session) => {
    if (sessionRef.current !== s || s.stopping) return
    s.stopping = true
    setStatus('transcribing')
    // 워크릿에 남은 300ms 미만 조각을 받는다
    s.node?.port.postMessage({ type: 'flush' })
    await new Promise((r) => setTimeout(r, 150))
    release(s)
    if (sessionRef.current !== s) return

    let text = ''
    let failure: string | null = null
    if (s.detector.heard) {
      try {
        const pcm = buildPcm(s.chunks, AUDIO.min_chunk_sec ?? 2)
        text = await transcribeSpeech(uint8ArrayToBase64(new Uint8Array(pcm.buffer)), contextRef.current)
      } catch {
        failure = '음성을 글로 바꾸지 못했습니다. 잠시 후 다시 시도해 주세요.'
      }
    }
    if (sessionRef.current !== s) return
    sessionRef.current = null
    setStatus('idle')
    if (text) onTextRef.current(text)
    else setError(failure ?? (s.detector.heard ? '말소리를 알아듣지 못했습니다.' : '말소리가 들리지 않았습니다.'))
  }, [])

  const start = useCallback(async () => {
    const s: Session = { chunks: [], samples: 0, detector: createSpeechDetector(), stopping: false }
    sessionRef.current = s
    setError(null)
    setStatus('starting')
    try {
      if (!navigator.mediaDevices?.getUserMedia) {
        sessionRef.current = null
        setStatus('idle')
        setError('이 접속 주소에서는 마이크를 쓸 수 없습니다(HTTPS 필요).')
        return
      }
      s.stream = await navigator.mediaDevices.getUserMedia({
        // 회의 녹음(useMicCapture)과 같은 제약 — 같은 장치의 처리 방식을 바꾸지 않는다
        audio: { echoCancellation: !IS_MOBILE, noiseSuppression: false, autoGainControl: true },
      })
      if (sessionRef.current !== s) return release(s)
      s.ctx = new AudioContext({ sampleRate: RATE })
      await s.ctx.audioWorklet.addModule('/audio-processor.js')
      if (sessionRef.current !== s) return release(s)
      const source = s.ctx.createMediaStreamSource(s.stream)
      s.node = new AudioWorkletNode(s.ctx, 'audio-processor')
      const rate = s.ctx.sampleRate
      s.node.port.onmessage = (e: MessageEvent<{ type?: string; pcm: Int16Array }>) => {
        if (e.data.type !== 'raw-pcm') return
        const pcm = resampleInt16(e.data.pcm, rate)
        s.chunks.push(pcm)
        s.samples += pcm.length
        let done = s.samples >= MAX_SAMPLES
        for (let i = 0; i < pcm.length && !done; i += FRAME) {
          done = s.detector.push(pcm.subarray(i, i + FRAME))
        }
        if (done) void finish(s)
      }
      source.connect(s.node)
      const mute = s.ctx.createGain()
      mute.gain.value = 0
      s.node.connect(mute)
      mute.connect(s.ctx.destination)
      if (s.ctx.state === 'suspended') await s.ctx.resume()
      if (sessionRef.current !== s) return release(s)
      // 오디오 조각이 끊겨도 60초에는 반드시 끝낸다
      s.timer = setTimeout(() => void finish(s), 60_000)
      setStatus('recording')
    } catch (err) {
      release(s)
      if (sessionRef.current !== s) return
      sessionRef.current = null
      setStatus('idle')
      setError(micErrorMessage(err))
    }
  }, [finish])

  const cancel = useCallback(() => {
    const s = sessionRef.current
    sessionRef.current = null
    if (s) release(s)
    setStatus('idle')
  }, [])

  const toggle = useCallback(() => {
    const s = sessionRef.current
    if (!s) void start()
    else if (status === 'starting') cancel()
    else void finish(s)
  }, [status, start, cancel, finish])

  useEffect(() => () => {
    const s = sessionRef.current
    sessionRef.current = null
    if (s) release(s)
  }, [])

  return { status, error, toggle, clearError: useCallback(() => setError(null), []) }
}
