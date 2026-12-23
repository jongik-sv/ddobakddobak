import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, fireEvent, act } from '@testing-library/react'
import { AiChatPanel } from './AiChatPanel'
import { RightTabsPanel } from './RightTabsPanel'
import { useChatStore, emptyScope, scopeKey } from '../../stores/chatStore'
import { useMockupStore, POLL_MS } from '../../stores/mockupStore'
import { useUiStore } from '../../stores/uiStore'
import * as chatApi from '../../api/chat'

vi.mock('../../api/chat')
vi.mock('../../channels/chat', () => ({ subscribeChat: () => () => {} }))
vi.mock('./VoiceInputButton', () => ({
  default: ({ onText }: { onText: (t: string) => void }) => (
    <button type="button" onClick={() => onText('상품번호도 넣어줘')}>음성 입력</button>
  ),
}))

const KEY = scopeKey('meeting', 60)
const STATUS = {
  ok: true, active: true, meetingId: '60',
  viewUrl: 'http://127.0.0.1:5185/?view=host', customerUrl: 'http://127.0.0.1:5185/?view=customer',
  current: 2 as number | null, published: null as number | null,
  versions: [
    { version: 1, parent: 0, instruction: '', createdAt: '' },
    { version: 2, parent: 1, instruction: '', createdAt: '' },
  ],
  requests: [], jobId: null as string | null,
}
const PROPOSAL = {
  type: 'proposal',
  proposal: {
    id: 'p1', freshCount: 12,
    screens: [
      { value: 'new', label: '새 화면', recommended: false },
      { value: 'dispatch', label: '주문 고치기', recommended: true },
    ],
    candidates: [
      { key: 'c1', title: '주문수량 열', times: [61000], recommended: true },
      { key: 'c2', title: '주문구분', tentative: true, recommended: false },
    ],
    questions: [{ id: 'q1', question: '단위는?', options: [{ value: 'kg', label: 'kg' }] }],
  },
}
const BUILT = { type: 'built', version: 2, changed: ['주문수량 열'], openQuestions: [{ title: '단위 확인', note: 'kg' }] }

let calls: { path: string; body?: any }[]
let jobs: Record<string, any>
let status: typeof STATUS
let offline: boolean
let openSpy: ReturnType<typeof vi.fn>

const done = (result: unknown) => ({ id: 'j', state: 'done', result, error: null })

beforeEach(() => {
  vi.useFakeTimers()
  window.HTMLElement.prototype.scrollIntoView = vi.fn()
  useChatStore.setState({ scopes: {} })
  useMockupStore.getState().reset()
  useUiStore.getState().setMeetingChatScope('meeting')
  calls = []
  jobs = {}
  status = { ...STATUS }
  offline = false
  openSpy = vi.fn(() => ({ focus: vi.fn() }))
  vi.stubGlobal('open', openSpy)
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    const path = url.replace('http://127.0.0.1:5186', '')
    calls.push({ path, body: init?.body ? JSON.parse(init.body as string) : undefined })
    if (offline) throw new TypeError('Failed to fetch')
    const json = (data: unknown, code = 200) => new Response(JSON.stringify(data), { status: code })
    if (path.startsWith('/status') || path === '/publish' || path === '/revert') return json(status)
    if (path === '/command') return json({ jobId: 'j1' }, 202)
    if (path === '/build') return json({ jobId: 'j2' }, 202)
    const job = jobs[path.replace('/jobs/', '')]
    return job ? json(job) : json({ error: '없는 작업입니다' }, 404)
  }))
  vi.mocked(chatApi.getScopedChatMessages).mockReturnValue(new Promise(() => {}))
  vi.mocked(chatApi.sendScopedChatMessage).mockClear()
  vi.mocked(chatApi.sendScopedChatMessage).mockReturnValue(new Promise(() => {}))
})

afterEach(() => {
  useMockupStore.getState().reset()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

const flush = async (ms = 0) => {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms)
  })
}
const input = () => screen.getByRole('textbox') as HTMLTextAreaElement
const type = (text: string) => fireEvent.change(input(), { target: { value: text } })
const press = () => fireEvent.click(screen.getByRole('button', { name: '전송' }))
const panel = (playbackMs?: number) => <AiChatPanel scopeId={60} mockup={{ meetingId: 60, playbackMs }} />
const commands = () => calls.filter((c) => c.path === '/command')

async function sendMockup(text = '시안 만들어줘') {
  type(text)
  press()
  await flush()
}

describe('AiChatPanel 화면 시안', () => {
  it('질문만 쓰는 동안에는 시안 프로그램을 부르지 않는다', async () => {
    render(panel())
    type('결정된 게 뭐야?')
    press()
    await flush()
    expect(chatApi.sendScopedChatMessage).toHaveBeenCalledWith('meeting', 60, '결정된 게 뭐야?')
    expect(calls).toHaveLength(0)
  })

  it('mockup prop 이 없으면 전환 버튼도 마이크도 없고 시안 글도 질문으로 간다', async () => {
    render(<AiChatPanel scopeId={60} />)
    expect(screen.queryByRole('button', { name: '화면 시안' })).toBeNull()
    expect(screen.queryByRole('button', { name: '음성 입력' })).toBeNull()
    await sendMockup()
    expect(chatApi.sendScopedChatMessage).toHaveBeenCalled()
    expect(calls).toHaveLength(0)
  })

  it('분명한 시안 글은 질문 상태에서도 시안 명령으로 보내고 전환한다', async () => {
    jobs.j1 = { id: 'j1', state: 'running', stage: 'finding', message: '새 발화 12건에서 요구를 찾는 중입니다', result: null, error: null }
    render(panel())
    await sendMockup()
    expect(commands()[0].body).toEqual({ meetingId: 60, text: '시안 만들어줘' })
    expect(chatApi.sendScopedChatMessage).not.toHaveBeenCalled()
    expect(screen.getByRole('button', { name: '화면 시안' })).toHaveAttribute('aria-pressed', 'true')
    await flush(POLL_MS)
    expect(screen.getByRole('status')).toHaveTextContent('새 발화 12건')
    expect(screen.getByRole('button', { name: '전송' })).toBeDisabled()
  })

  it('후보를 고르고 만들기 → 창을 열고 /build → 결과 카드', async () => {
    jobs.j1 = done(PROPOSAL)
    jobs.j2 = done(BUILT)
    const onSeek = vi.fn()
    const { unmount } = render(<AiChatPanel scopeId={60} onSeek={onSeek} mockup={{ meetingId: 60 }} />)
    await sendMockup()
    await flush(POLL_MS)
    fireEvent.click(screen.getByRole('button', { name: '01:01' }))
    expect(onSeek).toHaveBeenCalledWith(61000)
    expect(screen.getByRole('radio', { name: '주문 고치기' })).toBeChecked()
    expect(screen.getByRole('checkbox', { name: /주문수량/ })).toBeChecked()
    fireEvent.click(screen.getByRole('checkbox', { name: /주문구분/ }))

    // 탭을 옮겼다 돌아와도 고른 것이 남는다
    unmount()
    render(panel())
    await flush()
    expect(screen.getByRole('checkbox', { name: /주문구분/ })).toBeChecked()

    fireEvent.click(screen.getByRole('button', { name: '만들기' }))
    expect(openSpy).toHaveBeenCalledWith(STATUS.viewUrl, 'dmes-mockup')
    await flush()
    expect(calls.find((c) => c.path === '/build')!.body).toEqual({
      meetingId: 60, proposalId: 'p1', screen: 'dispatch', selected: ['c1', 'c2'], answers: {},
    })
    await flush(POLL_MS)
    expect(screen.getByText('시안 버전 2')).toBeInTheDocument()
    expect(screen.getByText('단위 확인')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '만들기를 눌렀습니다' })).toBeDisabled()

    status = { ...STATUS, published: 2 }
    fireEvent.click(screen.getByRole('button', { name: '고객 화면에 띄우기' }))
    await flush()
    expect(calls.find((c) => c.path === '/publish')!.body).toEqual({ meetingId: 60 })
    expect(screen.getByText('고객 화면에 나가는 중')).toBeInTheDocument()

    status = { ...STATUS, current: 1 }
    fireEvent.click(screen.getByRole('button', { name: '이전 버전' }))
    await flush()
    expect(calls.find((c) => c.path === '/revert')!.body).toEqual({ meetingId: 60, version: 1 })
    // 지금 버전이 아닌 카드에는 띄우기 버튼이 없다
    expect(screen.queryByRole('button', { name: '고객 화면에 띄우기' })).toBeNull()
  })

  it('만든 결과의 안내 글을 줄바꿈째 보인다. 없으면 그리지 않는다', async () => {
    jobs.j1 = done({ ...BUILT, text: '터치 화면도 만들려면\n말해 주세요.' })
    render(panel())
    await sendMockup()
    await flush(POLL_MS)
    const card = screen.getByTestId('mockup-built')
    const guide = card.querySelector('p.whitespace-pre-wrap')!
    expect(guide.textContent).toBe('터치 화면도 만들려면\n말해 주세요.')
    jobs.j1 = done(BUILT)
    await sendMockup()
    await flush(POLL_MS)
    expect(screen.getAllByTestId('mockup-built')[1].querySelector('p.whitespace-pre-wrap')).toBeNull()
  })

  it('만들기가 실패하면 후보 카드를 다시 쓸 수 있다', async () => {
    jobs.j1 = done(PROPOSAL)
    jobs.j2 = { id: 'j2', state: 'error', result: null, error: 'Claude 로그인이 끝났습니다' }
    render(panel())
    await sendMockup()
    await flush(POLL_MS)
    fireEvent.click(screen.getByRole('button', { name: '만들기' }))
    await flush(POLL_MS)
    expect(screen.getByText('Claude 로그인이 끝났습니다')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '만들기' })).toBeEnabled()
  })

  it('시안 프로그램이 꺼져 있으면 켜는 방법을 보이고 글을 남긴다(회의 서버로 안 보냄)', async () => {
    offline = true
    render(panel())
    await sendMockup()
    expect(screen.getByRole('alert')).toHaveTextContent('runner.mjs')
    expect(input().value).toBe('시안 만들어줘')
    expect(chatApi.sendScopedChatMessage).not.toHaveBeenCalled()

    offline = false
    fireEvent.click(screen.getByRole('button', { name: '다시 확인' }))
    await flush()
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('다시 켜져 작업을 모르면(404) 폴링을 멈춘다', async () => {
    render(panel())
    await sendMockup()
    await flush(POLL_MS)
    expect(screen.getByText(/다시 켜져/)).toBeInTheDocument()
    const count = calls.length
    await flush(POLL_MS * 3)
    expect(calls).toHaveLength(count)
  })

  it('진행 중인 작업이 있으면 시안 상태로 들어올 때 이어 받는다', async () => {
    status = { ...STATUS, jobId: 'j9' }
    jobs.j9 = done({ type: 'message', text: '새로 나온 화면 요구가 없습니다' })
    render(panel())
    fireEvent.click(screen.getByRole('button', { name: '화면 시안' }))
    await flush()
    await flush(POLL_MS)
    expect(screen.getByText('새로 나온 화면 요구가 없습니다')).toBeInTheDocument()
  })

  it('끝난 회의: 체크하면 untilMs 를 정수로 보낸다. 안 하면 뺀다', async () => {
    jobs.j1 = done({ type: 'message', text: '끝' })
    const view = render(panel(125000.6))
    fireEvent.click(screen.getByRole('button', { name: '화면 시안' }))
    await flush()
    await sendMockup('주문구분은 빼줘')
    expect(commands()[0].body).not.toHaveProperty('untilMs')
    await flush(POLL_MS)
    fireEvent.click(screen.getByRole('checkbox', { name: /재생 위치까지만 읽기 \(02:05\)/ }))
    await sendMockup('주문구분은 빼줘')
    expect(commands()[1].body.untilMs).toBe(125001)
    await flush(POLL_MS)
    view.rerender(panel(0))
    type('주문구분은 빼줘')
    expect(screen.getByRole('button', { name: '전송' })).toBeDisabled()
  })

  it('음성 결과는 입력창 글 뒤에 붙이고 보내지 않는다', async () => {
    render(panel())
    type('표에')
    fireEvent.click(screen.getByRole('button', { name: '음성 입력' }))
    expect(input().value).toBe('표에 상품번호도 넣어줘')
    await flush()
    expect(calls).toHaveLength(0)
    expect(chatApi.sendScopedChatMessage).not.toHaveBeenCalled()
  })

  it('음성 글은 줄바꿈 뒤에도 붙고, 여러 줄 시안 글을 그대로 보낸다', async () => {
    render(panel())
    type('시안 만들어 줘\n')
    fireEvent.click(screen.getByRole('button', { name: '음성 입력' }))
    expect(input().value).toBe('시안 만들어 줘\n상품번호도 넣어줘')
    fireEvent.click(screen.getByRole('button', { name: '화면 시안' }))
    await flush()
    fireEvent.keyDown(input(), { key: 'Enter' })
    await flush()
    expect(commands()[0].body.text).toBe('시안 만들어 줘\n상품번호도 넣어줘')
  })

  it('서버 메시지 순서는 두고 시안 대화를 시각에 맞춰 끼운다', async () => {
    vi.setSystemTime(new Date('2026-12-23T10:00:00Z'))
    useChatStore.setState({ scopes: { [KEY]: { ...emptyScope(), messages: [
      { id: 1, role: 'user', content: '앞 질문', status: 'complete', created_at: '2026-12-23T09:00:00Z' },
      { id: 2, role: 'user', content: '뒤 질문', status: 'complete', created_at: '2026-12-23T11:00:00Z' },
    ] } } })
    jobs.j1 = done({ type: 'message', text: '시안 답' })
    const { container } = render(panel())
    await sendMockup()
    await flush(POLL_MS)
    const text = container.textContent!
    expect(text.indexOf('앞 질문')).toBeLessThan(text.indexOf('시안 답'))
    expect(text.indexOf('시안 답')).toBeLessThan(text.indexOf('뒤 질문'))
  })

  describe('버튼 줄', () => {
    const enter = async (playbackMs?: number) => {
      const view = render(panel(playbackMs))
      fireEvent.click(screen.getByRole('button', { name: '화면 시안' }))
      await flush()
      return view
    }

    it('대화 영역 밖 맨 위에 있고 입력 영역에는 없다', async () => {
      const { container } = await enter()
      const root = container.firstElementChild!
      const bar = screen.getByTestId('mockup-actions')
      expect(root.firstElementChild).toContainElement(bar)
      expect(root.querySelector('.overflow-y-auto')).not.toContainElement(bar)
      const input = screen.getByRole('separator').parentElement!
      expect(input).not.toContainElement(bar)
      expect(input).toContainElement(screen.getByRole('button', { name: '화면 시안' }))
    })

    it('대화 영역 높이가 바뀌면 맨 아래를 보던 때만 따라 내려간다', () => {
      const observers: { cb: () => void; target?: Element }[] = []
      vi.stubGlobal('ResizeObserver', class {
        entry: { cb: () => void; target?: Element }
        constructor(cb: () => void) {
          this.entry = { cb }
          observers.push(this.entry)
        }
        observe(target: Element) { this.entry.target = target }
        disconnect() {}
      })
      const { container } = render(panel())
      const list = container.querySelector('.overflow-y-auto') as HTMLDivElement
      const notify = () => observers.find((o) => o.target === list)!.cb()
      Object.defineProperty(list, 'scrollHeight', { value: 1000, configurable: true })
      Object.defineProperty(list, 'clientHeight', { value: 400, configurable: true })
      list.scrollTop = 600
      fireEvent.scroll(list)
      list.scrollTop = 560
      notify()
      expect(list.scrollTop).toBe(1000)
      list.scrollTop = 100
      fireEvent.scroll(list)
      notify()
      expect(list.scrollTop).toBe(100)
    })

    it('질문 상태에는 없다', () => {
      render(panel())
      expect(screen.queryByTestId('mockup-actions')).toBeNull()
    })

    it('시안이 없으면 「시안 만들기」가 시안 명령을 보낸다(쓰던 글은 둔다)', async () => {
      status = { ...STATUS, current: null, versions: [] }
      await enter()
      expect(screen.getByText(/버튼을 누르거나 아래에 말해 주세요/)).toBeInTheDocument()
      type('쓰던 글')
      fireEvent.click(screen.getByRole('button', { name: '시안 만들기' }))
      await flush()
      expect(commands()[0].body).toEqual({ meetingId: 60, text: '지금까지 얘기로 시안 만들어 줘' })
      expect(input().value).toBe('쓰던 글')
      expect(chatApi.sendScopedChatMessage).not.toHaveBeenCalled()
      expect(screen.queryByRole('button', { name: '시안 창' })).toBeNull()
    })

    it('시안이 있으면 수정 버튼·시안 창·버전을 보인다', async () => {
      status = { ...STATUS, published: 1 }
      await enter(5000)
      const row = screen.getByTestId('mockup-actions')
      expect(row).toHaveTextContent('지금 버전 2 · 고객 화면 버전 1')
      fireEvent.click(screen.getByRole('button', { name: '시안 창' }))
      expect(openSpy).toHaveBeenCalledWith(STATUS.viewUrl, 'dmes-mockup')
      fireEvent.click(screen.getByRole('checkbox', { name: /재생 위치까지만/ }))
      fireEvent.click(screen.getByRole('button', { name: '새로 나온 얘기로 수정' }))
      await flush()
      expect(commands()[0].body).toEqual({ meetingId: 60, text: '새로 나온 회의 얘기로 시안을 수정해 줘', untilMs: 5000 })
    })

    it('작업 중이거나 재생 위치가 0 이면 비활성', async () => {
      jobs.j1 = { id: 'j1', state: 'running', message: '찾는 중', result: null, error: null }
      const view = await enter(0)
      const button = () => screen.getByRole('button', { name: '새로 나온 얘기로 수정' })
      fireEvent.click(screen.getByRole('checkbox', { name: /재생 위치까지만/ }))
      expect(button()).toBeDisabled()
      view.rerender(panel(5000))
      expect(button()).toBeEnabled()
      fireEvent.click(button())
      await flush()
      expect(button()).toBeDisabled()
    })

    it('시안 프로그램이 꺼져 있으면 버튼 줄 대신 안내만', async () => {
      offline = true
      await enter()
      expect(screen.getByRole('alert')).toBeInTheDocument()
      expect(screen.queryByTestId('mockup-actions')).toBeNull()
    })
  })

  it('폴더 범위에는 전환 버튼이 없다', async () => {
    render(<RightTabsPanel meetingId={60} folderId={3} memo={<div />} />)
    expect(screen.getByRole('button', { name: '화면 시안' })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: '폴더' }))
    expect(screen.queryByRole('button', { name: '화면 시안' })).toBeNull()
  })
})
