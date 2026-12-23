/**
 * 화면 시안 실행기 호출. 진행자 PC 의 127.0.0.1 에만 붙는다.
 * 회의 서버용 ky client 를 쓰지 않는다 — 로그인 토큰·쿠키가 실행기로 가면 안 된다.
 * 규격: dmes-standard `.claude/skills/meeting-mockup/references/runner-api.md`
 */
export const MOCKUP_RUNNER_URL: string =
  (import.meta.env.VITE_MOCKUP_RUNNER_URL as string | undefined) || 'http://127.0.0.1:5186'

export interface MockupStatus {
  ok: boolean
  active: boolean
  meetingId: string
  viewUrl: string
  customerUrl: string
  current: number | null
  published: number | null
  versions: { version: number; parent: number | null; instruction: string; createdAt: string }[]
  requests: { id: string; title: string; status: string; source: string; note: string }[]
  jobId: string | null
  /** 지금 시안 화면의 열·조건·버튼 이름(받아쓰기 힌트). 옛 실행기는 보내지 않는다. */
  terms?: string[]
}

export interface MockupProposal {
  id: string
  freshCount: number
  screens: { value: string; label: string; description?: string; recommended?: boolean }[]
  candidates: {
    key: string
    title: string
    detail?: string
    times?: number[]
    tentative?: boolean
    recommended?: boolean
  }[]
  questions: { id: string; question: string; options: { value: string; label: string }[] }[]
}

export type MockupResult =
  | { type: 'proposal'; proposal: MockupProposal }
  | {
      type: 'built'
      version: number
      changed: string[]
      openQuestions: { title: string; note?: string }[]
      seconds?: number
      /** 다음에 할 수 있는 일 같은 안내 한두 줄. */
      text?: string
    }
  | { type: 'message'; text: string }

export interface MockupJob {
  id: string
  state: 'running' | 'done' | 'error'
  stage?: 'reading' | 'finding' | 'building'
  message?: string
  result: MockupResult | null
  error: string | null
}

export interface MockupBuildBody {
  meetingId: number
  proposalId: string
  screen?: string
  selected: string[]
  answers: Record<string, string>
}

/** status 0 = 연결 실패(실행기가 꺼졌거나 허용되지 않은 주소에서 연 화면). */
export class MockupRunnerError extends Error {
  status: number
  constructor(status: number, message: string) {
    super(message)
    this.name = 'MockupRunnerError'
    this.status = status
  }
}

async function request<T>(path: string, body?: unknown): Promise<T> {
  let res: Response
  try {
    res = await fetch(`${MOCKUP_RUNNER_URL}${path}`, {
      credentials: 'omit',
      ...(body === undefined
        ? {}
        : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }),
    })
  } catch {
    throw new MockupRunnerError(0, '시안 프로그램에 연결하지 못했습니다.')
  }
  const data = (await res.json().catch(() => null)) as (T & { error?: string }) | null
  if (!res.ok || data === null) {
    throw new MockupRunnerError(res.status, data?.error || `시안 프로그램 오류 (${res.status})`)
  }
  return data
}

export const getMockupStatus = (meetingId: number) =>
  request<MockupStatus>(`/status?meetingId=${meetingId}`)
export const postMockupCommand = (body: { meetingId: number; text: string; untilMs?: number }) =>
  request<{ jobId: string }>('/command', body)
export const postMockupBuild = (body: MockupBuildBody) => request<{ jobId: string }>('/build', body)
export const postMockupPublish = (meetingId: number) =>
  request<MockupStatus>('/publish', { meetingId })
export const postMockupRevert = (meetingId: number, version: number) =>
  request<MockupStatus>('/revert', { meetingId, version })
export const getMockupJob = (jobId: string) =>
  request<MockupJob>(`/jobs/${encodeURIComponent(jobId)}`)
