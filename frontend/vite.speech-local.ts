/**
 * 배포 전 시연용: POST /api/v1/speech/transcriptions 를 원격 서버 대신
 * 이 PC 의 sidecar(127.0.0.1:13324)로 보낸다. 로그인 검사는 없다(시연 전용).
 * 음성·글·용어는 저장·로그하지 않는다. 규칙은 Rails SpeechTranscriptionsController 와 같다.
 * 단, 회의의 학습 용어는 서버에만 있으므로 meeting_id 는 무시하고 terms 만 힌트로 쓴다.
 */
import type { IncomingMessage, ServerResponse } from 'node:http'
import type { Plugin } from 'vite'

const PATH = '/api/v1/speech/transcriptions'
const SIDECAR = 'http://127.0.0.1:13324/transcribe'
const MAX_BODY = 2_600_000 // 60초 PCM16 16kHz 의 base64 + 여유

/** Int16 최댓값이 300 미만이면 무음 — STT 가 말을 지어낸다. */
function isSilent(audio: string) {
  const pcm = Buffer.from(audio, 'base64')
  for (let i = 0; i + 1 < pcm.length; i += 2) if (Math.abs(pcm.readInt16LE(i)) >= 300) return false
  return true
}

/** 최대 30개, 각 2~40자. 쉼표는 힌트의 구분자라 공백으로 바꾼다. */
function toHint(terms: unknown) {
  const seen = new Map<string, string>()
  for (const t of Array.isArray(terms) ? terms : []) {
    if (typeof t !== 'string') continue
    const term = t.replace(/[\s,]+/g, ' ').trim()
    const length = [...term].length
    const key = term.toLowerCase().replaceAll(' ', '')
    if (length >= 2 && length <= 40 && !seen.has(key) && seen.size < 30) seen.set(key, term)
  }
  return [...seen.values()].join(', ')
}

function send(res: ServerResponse, status: number, body: object) {
  res.statusCode = status
  res.setHeader('Content-Type', 'application/json')
  res.end(JSON.stringify(body))
}

async function handle(req: IncomingMessage, res: ServerResponse) {
  if (req.method !== 'POST') return send(res, 405, { error: 'POST only' })

  const parts: Buffer[] = []
  let size = 0
  for await (const part of req) {
    size += (part as Buffer).length
    if (size > MAX_BODY) return send(res, 413, { error: '음성은 60초까지입니다' })
    parts.push(part as Buffer)
  }
  let audio: unknown
  let terms: unknown
  try {
    ;({ audio, terms } = JSON.parse(Buffer.concat(parts).toString('utf8')))
  } catch {
    return send(res, 400, { error: 'invalid json' })
  }
  if (typeof audio !== 'string' || !audio) return send(res, 400, { error: 'audio required' })

  if (isSilent(audio)) return send(res, 200, { text: '' })

  // 두 번 부를 수 있어 시간 제한은 합쳐서 하나
  const signal = AbortSignal.timeout(30_000)
  /** 실패하면 null. */
  const transcribe = async (contextHint?: string) => {
    const upstream = await fetch(SIDECAR, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ audio, languages: ['ko'], mode: 'single', context_hint: contextHint }),
      signal,
    })
    if (!upstream.ok) return null
    const { segments = [] } = (await upstream.json()) as { segments?: { text?: string }[] }
    return segments
      .map((s) => (s.text ?? '').trim())
      .filter(Boolean)
      .join(' ')
  }

  const hint = toHint(terms)
  let text = await transcribe(hint || undefined)
  // 용어를 나열한 진짜 명령은 되읽기 필터에 걸려 비므로 힌트 없이 한 번 더
  if (text === '' && hint) text = await transcribe()
  if (text === null) return send(res, 503, { error: '음성 인식 서버 오류' })
  send(res, 200, { text })
}

export function speechLocalPlugin(): Plugin {
  return {
    name: 'speech-local',
    // 반환 함수 없이 바로 등록해야 server.proxy 보다 먼저 처리된다
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        if (req.url?.split('?')[0] !== PATH) return next()
        // 실패해도 next() 하지 않는다 — 음성이 원격 proxy 로 넘어가면 안 된다
        handle(req, res).catch(() => send(res, 503, { error: '이 PC 의 음성 인식 서버(13324)에 연결할 수 없습니다' }))
      })
    },
  }
}
