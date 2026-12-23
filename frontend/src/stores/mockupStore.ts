import { create } from 'zustand'
import {
  getMockupJob,
  getMockupStatus,
  postMockupBuild,
  postMockupCommand,
  postMockupPublish,
  postMockupRevert,
  MockupRunnerError,
  type MockupProposal,
  type MockupResult,
  type MockupStatus,
} from '../api/mockupRunner'

export type MockupMode = 'ask' | 'mockup'

export interface ProposalSelection {
  screen: string | null
  selected: string[]
  answers: Record<string, string>
  /** 「만들기」를 누른 뒤에는 카드를 잠근다. 만들기가 실패하면 다시 푼다. */
  locked: boolean
}

export interface MockupEntry {
  id: number
  /** 대화에 끼워 넣을 시각(ms). */
  at: number
  /** 진행자가 보낸 말. 다시 이어 받은 작업처럼 없을 수 있다. */
  userText: string
  running: boolean
  progress?: string
  jobId?: string
  result?: MockupResult
  error?: string
  selection?: ProposalSelection
}

export interface MeetingMockup {
  mode: MockupMode
  entries: MockupEntry[]
  status: MockupStatus | null
  offline: boolean
  /** 끝난 회의: 재생 위치까지만 읽기. */
  limitToPlayback: boolean
  /** 요청을 보내는 중(중복 전송 방지). */
  sending: boolean
}

export const EMPTY_MOCKUP: MeetingMockup = Object.freeze({
  mode: 'ask',
  entries: [],
  status: null,
  offline: false,
  limitToPlayback: false,
  sending: false,
}) as MeetingMockup

export const POLL_MS = 1000
const MAX_POLL_MS = 10 * 60 * 1000
const MAX_POLL_FAILURES = 5

let seq = 0
// reset() 뒤에 남은 타이머가 상태를 건드리지 않게 하는 세대 번호.
let generation = 0

export function isMockupBusy(m: MeetingMockup): boolean {
  return m.sending || m.entries.some((e) => e.running)
}

function initialSelection(p: MockupProposal): ProposalSelection {
  const screens = p.screens ?? []
  return {
    screen: (screens.find((s) => s.recommended) ?? screens[0])?.value ?? null,
    selected: p.candidates.filter((c) => c.recommended).map((c) => c.key),
    answers: {},
    locked: false,
  }
}

interface MockupState {
  meetings: Record<number, MeetingMockup>
  setMode: (meetingId: number, mode: MockupMode) => void
  setLimitToPlayback: (meetingId: number, on: boolean) => void
  updateSelection: (meetingId: number, entryId: number, patch: Partial<ProposalSelection>) => void
  /** 상태를 읽고, 진행 중인 작업이 있으면 이어 받는다. */
  connect: (meetingId: number) => Promise<void>
  /** 시작하지 못하면 false — 호출자는 입력한 글을 되살린다. */
  command: (meetingId: number, text: string, untilMs?: number) => Promise<boolean>
  build: (meetingId: number, entryId: number) => Promise<void>
  publish: (meetingId: number) => Promise<void>
  revert: (meetingId: number, version: number) => Promise<void>
  reset: () => void
}

export const useMockupStore = create<MockupState>((set, get) => {
  const read = (id: number) => get().meetings[id] ?? EMPTY_MOCKUP
  const patch = (id: number, fn: (m: MeetingMockup) => Partial<MeetingMockup>) =>
    set((s) => {
      const prev = s.meetings[id] ?? EMPTY_MOCKUP
      return { meetings: { ...s.meetings, [id]: { ...prev, ...fn(prev) } } }
    })
  const patchEntry = (id: number, entryId: number, change: Partial<MockupEntry>) =>
    patch(id, (m) => ({
      entries: m.entries.map((e) => (e.id === entryId ? { ...e, ...change } : e)),
    }))
  const addEntry = (id: number, entry: Omit<MockupEntry, 'id' | 'at'>) => {
    const entryId = ++seq
    patch(id, (m) => ({ entries: [...m.entries, { ...entry, id: entryId, at: Date.now() }] }))
    return entryId
  }

  const refreshStatus = async (id: number) => {
    const gen = generation
    try {
      const status = await getMockupStatus(id)
      if (gen === generation) patch(id, () => ({ status, offline: false }))
      return status
    } catch (e) {
      if (gen === generation && e instanceof MockupRunnerError && e.status === 0) {
        patch(id, () => ({ offline: true }))
      }
      return null
    }
  }

  // 작업마다 하나씩. 탭을 옮겨 컴포넌트가 사라져도 계속 돈다.
  const poll = (id: number, entryId: number, jobId: string, onFail?: () => void) => {
    const gen = generation
    const startedAt = Date.now()
    let failures = 0
    const fail = (error: string) => {
      patchEntry(id, entryId, { running: false, error })
      onFail?.()
    }
    const tick = async () => {
      if (gen !== generation) return
      try {
        const job = await getMockupJob(jobId)
        if (gen !== generation) return
        failures = 0
        if (job.state === 'error') {
          fail(job.error || '시안을 만들지 못했습니다.')
          await refreshStatus(id)
          return
        }
        if (job.state === 'done') {
          const result = job.result ?? { type: 'message' as const, text: '끝났습니다.' }
          // 버튼 상태(현재 버전)를 먼저 맞춘 뒤 카드를 보인다. "띄워" 같은 글 명령도 상태를 바꾼다.
          await refreshStatus(id)
          if (gen !== generation) return
          patchEntry(id, entryId, {
            running: false,
            result,
            selection: result.type === 'proposal' ? initialSelection(result.proposal) : undefined,
          })
          return
        }
        patchEntry(id, entryId, { progress: job.message })
      } catch (e) {
        if (gen !== generation) return
        const status = e instanceof MockupRunnerError ? e.status : 0
        if (status === 404) {
          fail('시안 프로그램이 다시 켜져 이 작업을 이어 볼 수 없습니다. 다시 보내 주세요.')
          return
        }
        failures += 1
        if (failures >= MAX_POLL_FAILURES) {
          fail('시안 프로그램과 연결이 끊겼습니다.')
          if (status === 0) patch(id, () => ({ offline: true }))
          return
        }
      }
      if (Date.now() - startedAt >= MAX_POLL_MS) {
        fail('너무 오래 걸려 기다리기를 멈췄습니다.')
        return
      }
      setTimeout(() => void tick(), POLL_MS)
    }
    setTimeout(() => void tick(), POLL_MS)
  }

  const messageOf = (e: unknown) =>
    e instanceof Error ? e.message : '시안 프로그램 오류가 났습니다.'
  const isOffline = (e: unknown) => e instanceof MockupRunnerError && e.status === 0

  // publish·revert 는 작업 없이 바로 상태를 돌려준다.
  const instant = async (id: number, call: () => Promise<MockupStatus>, done: string) => {
    if (isMockupBusy(read(id))) return
    patch(id, () => ({ sending: true }))
    try {
      const status = await call()
      patch(id, () => ({ status, offline: false }))
      addEntry(id, { userText: '', running: false, result: { type: 'message', text: done } })
    } catch (e) {
      if (isOffline(e)) patch(id, () => ({ offline: true }))
      else addEntry(id, { userText: '', running: false, error: messageOf(e) })
    } finally {
      patch(id, () => ({ sending: false }))
    }
  }

  return {
    meetings: {},

    setMode: (id, mode) => patch(id, () => ({ mode })),
    setLimitToPlayback: (id, limitToPlayback) => patch(id, () => ({ limitToPlayback })),
    updateSelection: (id, entryId, change) =>
      patch(id, (m) => ({
        entries: m.entries.map((e) =>
          e.id === entryId && e.selection ? { ...e, selection: { ...e.selection, ...change } } : e,
        ),
      })),

    connect: async (id) => {
      const status = await refreshStatus(id)
      const jobId = status?.jobId
      if (!jobId) return
      const m = read(id)
      if (m.sending || m.entries.some((e) => e.jobId === jobId && (e.running || e.result))) return
      const entryId = addEntry(id, { userText: '', running: true, jobId, progress: '진행 중인 작업을 이어 받았습니다' })
      poll(id, entryId, jobId)
    },

    command: async (id, text, untilMs) => {
      if (isMockupBusy(read(id))) return false
      patch(id, () => ({ sending: true }))
      const entryId = addEntry(id, { userText: text, running: true, progress: '보내는 중입니다' })
      try {
        // 「만들기」 때 열 창 주소를 미리 알아 둔다(클릭 순간에는 기다릴 수 없다).
        if (!read(id).status) await refreshStatus(id)
        const { jobId } = await postMockupCommand({
          meetingId: id,
          text,
          ...(untilMs === undefined ? {} : { untilMs }),
        })
        patch(id, () => ({ offline: false }))
        patchEntry(id, entryId, { jobId })
        poll(id, entryId, jobId)
        return true
      } catch (e) {
        if (isOffline(e)) {
          patch(id, (m) => ({ offline: true, entries: m.entries.filter((x) => x.id !== entryId) }))
        } else {
          patchEntry(id, entryId, { running: false, error: messageOf(e) })
        }
        return false
      } finally {
        patch(id, () => ({ sending: false }))
      }
    },

    build: async (id, proposalEntryId) => {
      const m = read(id)
      const source = m.entries.find((e) => e.id === proposalEntryId)
      const selection = source?.selection
      if (!selection || selection.locked || isMockupBusy(m)) return
      if (source.result?.type !== 'proposal' || selection.selected.length === 0) return
      const { proposal } = source.result
      patch(id, () => ({ sending: true }))
      get().updateSelection(id, proposalEntryId, { locked: true })
      const unlock = () => get().updateSelection(id, proposalEntryId, { locked: false })
      const entryId = addEntry(id, {
        userText: `고른 ${selection.selected.length}개로 만들기`,
        running: true,
        progress: '보내는 중입니다',
      })
      try {
        const { jobId } = await postMockupBuild({
          meetingId: id,
          proposalId: proposal.id,
          ...(selection.screen ? { screen: selection.screen } : {}),
          selected: selection.selected,
          answers: selection.answers,
        })
        patchEntry(id, entryId, { jobId })
        poll(id, entryId, jobId, unlock)
      } catch (e) {
        unlock()
        if (isOffline(e)) patch(id, () => ({ offline: true }))
        patchEntry(id, entryId, { running: false, error: messageOf(e) })
      } finally {
        patch(id, () => ({ sending: false }))
      }
    },

    publish: (id) => instant(id, () => postMockupPublish(id), '지금 시안을 고객 화면에 띄웠습니다.'),
    revert: (id, version) =>
      instant(id, () => postMockupRevert(id, version), `버전 ${version} 로 되돌렸습니다.`),

    reset: () => {
      generation += 1
      set({ meetings: {} })
    },
  }
})
