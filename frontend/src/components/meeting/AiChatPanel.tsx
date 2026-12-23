import { Fragment, useEffect, useRef } from 'react'
import { Maximize2, Download } from 'lucide-react'
import { useChatStore, scopeKey } from '../../stores/chatStore'
import { subscribeChat } from '../../channels/chat'
import { ChatMarkdown } from './ChatMarkdown'
import { ChatExpandDialog } from './ChatExpandDialog'
import { ChatInput } from './ChatInput'
import { downloadChatAnswer } from '../../lib/chatExport'
import type { ChatMessage, ChatScopeType } from '../../api/chat'
import { EMPTY_MOCKUP, isMockupBusy, useMockupStore, type MockupEntry, type MockupMode } from '../../stores/mockupStore'
import { MockupActionBar, MockupItem, MockupOfflineGuide } from './MockupThread'
import VoiceInputButton from './VoiceInputButton'
import { isMockupCommand } from '../../lib/mockupIntent'
import { formatTime } from '../../lib/audioUtils'

// 스트리밍 자동 추종을 유지할 하단 근접 임계값(px).
const NEAR_BOTTOM_PX = 80

function ModelBadge() {
  return (
    <span
      aria-hidden
      className="inline-flex h-5 w-5 items-center justify-center rounded-full bg-muted text-muted-foreground text-[11px]"
    >
      🤖
    </span>
  )
}

export function AiChatPanel({
  scopeType = 'meeting',
  scopeId,
  onSeek,
  onSeekMeeting,
  emptyHint,
  mockup,
}: {
  scopeType?: ChatScopeType
  scopeId: number
  onSeek?: (ms: number) => void
  onSeekMeeting?: (meetingId: number, ms: number) => void
  emptyHint?: string
  /** 화면 시안 명령을 쓸 수 있는 곳(데스크톱 화면의 회의 범위)에서만 넘긴다. */
  mockup?: {
    meetingId: number
    /** 끝난 회의의 오디오 재생 위치(ms). 있으면 「재생 위치까지만 읽기」를 보인다. */
    playbackMs?: number
  }
}) {
  const key = scopeKey(scopeType, scopeId)
  const load = useChatStore((s) => s.load)
  const send = useChatStore((s) => s.send)
  const refresh = useChatStore((s) => s.refresh)
  const setDraft = useChatStore((s) => s.setDraft)
  const setScrollTop = useChatStore((s) => s.setScrollTop)
  const setExpandedMessage = useChatStore((s) => s.setExpandedMessage)
  const setSavingMessageId = useChatStore((s) => s.setSavingMessageId)
  const setSaveError = useChatStore((s) => s.setSaveError)
  const messages = useChatStore((s) => s.scopes[key]?.messages ?? [])
  const draft = useChatStore((s) => s.scopes[key]?.draft ?? '')
  const expandedMessage = useChatStore((s) => s.scopes[key]?.expandedMessage ?? null)
  const savingMessageId = useChatStore((s) => s.scopes[key]?.savingMessageId ?? null)
  const saveError = useChatStore((s) => s.scopes[key]?.saveError ?? null)
  const hasPending = messages.some((m) => m.status === 'pending')
  // 웹소켓 실시간 반영이 간헐적으로 실패하는 문제의 폴백: pending/streaming인 assistant
  // 메시지가 남아있는 동안 주기적으로 재조회한다. error가 되면(또는 완료되면) 자동 중단.
  const isPolling = messages.some(
    (m) => m.role === 'assistant' && (m.status === 'pending' || m.status === 'streaming'),
  )
  const meetingMockup = useMockupStore((s) => (mockup ? s.meetings[mockup.meetingId] : undefined)) ?? EMPTY_MOCKUP
  const setMode = useMockupStore((s) => s.setMode)
  const setLimitToPlayback = useMockupStore((s) => s.setLimitToPlayback)
  const mode: MockupMode = mockup ? meetingMockup.mode : 'ask'
  const entries = meetingMockup.entries
  const itemCount = messages.length + entries.length
  // 시안 대화의 보이는 내용이 바뀌었는지 — 후보를 고르는 것만으로는 스크롤하지 않는다.
  const entryStamp = entries
    .map((e) => `${e.id}:${e.running}:${e.progress}:${e.result?.type}:${e.error}`)
    .join('|')
  const showOffline = mode === 'mockup' && meetingMockup.offline
  // 이미 맨 위를 보여 준 후보 카드.
  const shownProposalsRef = useRef(new Set<number>())
  const scrollRef = useRef<HTMLDivElement>(null)
  const bottomRef = useRef<HTMLDivElement>(null)
  // 이전 messages 길이 — 신규 메시지 추가 시에만 하단 스크롤하기 위함.
  const prevLenRef = useRef(0)
  // 초기 스크롤 처리(캐시 복원 vs 첫 하단 이동)를 한 번만 수행하는 가드.
  const didInitScrollRef = useRef(false)
  // 사용자가 하단 근처(NEAR_BOTTOM_PX 이내)에 있는지. onScroll에서 갱신한다.
  // 본문이 늘어난 뒤에 계산하면 scrollHeight가 이미 커져 "위에 있음"으로 오판하므로,
  // 갱신이 그려지기 전 위치를 기억해 두었다가 effect에서 사용한다.
  const nearBottomRef = useRef(true)
  // ResizeObserver 가 마지막으로 본 대화 영역 높이. 0 = 아직 모름.
  const viewHeightRef = useRef(0)

  useEffect(() => {
    load(scopeType, scopeId)
    const unsub = subscribeChat(scopeType, scopeId)
    return unsub
  }, [scopeType, scopeId, load])

  useEffect(() => {
    if (!isPolling) return
    const POLL_INTERVAL_MS = 3000
    const MAX_POLL_DURATION_MS = 5 * 60 * 1000 // 안전 타임아웃 — pending이 영원히 남는 케이스 대비
    const startedAt = Date.now()
    const interval = setInterval(() => {
      if (Date.now() - startedAt >= MAX_POLL_DURATION_MS) {
        clearInterval(interval)
        return
      }
      void refresh(scopeType, scopeId)
    }, POLL_INTERVAL_MS)
    return () => clearInterval(interval)
  }, [isPolling, scopeType, scopeId, refresh])

  // messages 변경 시: 첫 번째 실행은 캐시(저장된 scrollTop + 기존 대화)가 있으면 복원,
  // 이후는 "신규 메시지 추가된 경우만" 맨 아래로 스크롤.
  // 과거엔 messages 변경마다 무조건 맨 아래로 갔는데, 리마운트 시 캐시로 복원한 scrollTop과
  // 충돌해 사용자가 보던 위치가 날아갔다. (idea.md #35)
  // 캐시 판정은 messages 길이로 — 빈 스코프(load가 막 만든 loading 갱신 등)는 복원 무의미.
  useEffect(() => {
    const el = scrollRef.current
    if (!el) return
    if (!didInitScrollRef.current) {
      didInitScrollRef.current = true
      for (const e of entries) if (e.result?.type === 'proposal') shownProposalsRef.current.add(e.id)
      const cached = useChatStore.getState().scopes[key]
      const cachedEntries = entries.length
      if (cached && cached.messages.length + cachedEntries > 0) {
        // 캐시 hit — 저장해둔 스크롤 위치 복원. 하단 자동 스크롤은 하지 않는다.
        el.scrollTop = cached.scrollTop
        nearBottomRef.current = el.scrollHeight - el.scrollTop - el.clientHeight <= NEAR_BOTTOM_PX
        prevLenRef.current = cached.messages.length + cachedEntries
        return
      }
      // 캐시 없음 — 최초 도착하는 메시지는 후속 effect에서 하단으로.
      prevLenRef.current = 0
      return
    }
    const proposal = entries.find((e) => e.result?.type === 'proposal' && !shownProposalsRef.current.has(e.id))
    if (proposal) {
      // 후보 카드는 길어서 맨 아래로 가면 화면 선택이 가려진다 — 카드 머리부터 보인다.
      shownProposalsRef.current.add(proposal.id)
      const item = el.querySelector(`[data-entry="${proposal.id}"]`)
      if (item) el.scrollTop += item.getBoundingClientRect().top - el.getBoundingClientRect().top
      nearBottomRef.current = false
    } else if (itemCount > prevLenRef.current) {
      // 새 질문/답변 슬롯 추가 — 항상 맨 아래로.
      bottomRef.current?.scrollIntoView?.({ behavior: 'smooth', block: 'end' })
    } else if (nearBottomRef.current) {
      // 스트리밍으로 본문만 길어진 경우 — 하단 근처에 있던 사용자만 따라간다.
      // 매 갱신마다 smooth를 걸면 애니메이션이 겹쳐 떨리므로 즉시 이동.
      el.scrollTop = el.scrollHeight
    }
    prevLenRef.current = itemCount
    // entries 는 entryStamp 가 바뀔 때만 다시 본다.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [messages, entryStamp, itemCount, key])

  // 버튼 줄·입력창 때문에 대화 영역 높이가 바뀌어도, 맨 아래를 보던 사용자는 계속 맨 아래를 본다.
  useEffect(() => {
    const el = scrollRef.current
    if (!el || typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(() => {
      viewHeightRef.current = el.clientHeight
      if (nearBottomRef.current) el.scrollTop = el.scrollHeight
    })
    observer.observe(el)
    return () => observer.disconnect()
  }, [])

  // 「꺼져 있습니다」 안내는 맨 아래에 붙으므로 보이게 내린다.
  useEffect(() => {
    if (showOffline) bottomRef.current?.scrollIntoView?.({ block: 'end' })
  }, [showOffline])

  // 시안 상태로 들어올 때만 시안 프로그램을 부른다(질문만 하는 사용자의 화면은 부르지 않는다).
  const mockupMeetingId = mockup?.meetingId
  useEffect(() => {
    if (mockupMeetingId !== undefined && mode === 'mockup') {
      void useMockupStore.getState().connect(mockupMeetingId)
    }
  }, [mockupMeetingId, mode])

  const playbackMs = mockup?.playbackMs
  const limitOn = playbackMs !== undefined && meetingMockup.limitToPlayback
  const noPlayback = limitOn && Math.round(playbackMs) <= 0

  const sendMockup = async (meetingId: number, text: string) => {
    if (isMockupBusy(useMockupStore.getState().meetings[meetingId] ?? EMPTY_MOCKUP) || noPlayback) {
      setMode(meetingId, 'mockup')
      return
    }
    setDraft(scopeType, scopeId, '')
    // 먼저 보내고 전환한다 — 전환이 상태 확인을 부르는데, 보내는 중이면 같은 작업을 두 번 잡지 않는다.
    const sent = useMockupStore
      .getState()
      .command(meetingId, text, limitOn ? Math.round(playbackMs) : undefined)
    setMode(meetingId, 'mockup')
    // 시작하지 못한 명령은 입력창에 되살린다(그 사이 새로 쓴 글이 있으면 그대로 둔다).
    if (!(await sent) && !useChatStore.getState().scopes[key]?.draft) {
      setDraft(scopeType, scopeId, text)
    }
  }

  const submit = () => {
    const q = draft.trim()
    if (!q) return
    if (mockup && (mode === 'mockup' || isMockupCommand(q))) {
      void sendMockup(mockup.meetingId, q)
      return
    }
    setDraft(scopeType, scopeId, '')
    void send(scopeType, scopeId, q)
  }

  const handleSaveAnswer = async (m: ChatMessage) => {
    setSavingMessageId(scopeType, scopeId, m.id)
    setSaveError(scopeType, scopeId, null)
    try {
      await downloadChatAnswer(m.content)
    } catch {
      setSaveError(scopeType, scopeId, { id: m.id, message: '저장에 실패했습니다. 다시 시도해 주세요.' })
    } finally {
      setSavingMessageId(scopeType, scopeId, null)
    }
  }

  const appendVoice = (text: string) => {
    const current = useChatStore.getState().scopes[key]?.draft ?? ''
    const spoken = text.trim()
    if (!spoken) return
    // 끝이 줄바꿈이면 새 줄에, 아니면 한 칸 띄워 붙인다.
    const head = current.endsWith('\n') ? current : `${current.trimEnd()} `
    setDraft(scopeType, scopeId, current.trim() ? `${head}${spoken}` : spoken)
  }

  // 서버 메시지 순서는 그대로 두고, 시안 대화를 시각에 맞춰 사이에 끼운다.
  const before = new Map<number, MockupEntry[]>()
  const tail: MockupEntry[] = []
  if (mockup) {
    for (const e of entries) {
      const next = messages.find((m) => Date.parse(m.created_at) > e.at)
      if (next) before.set(next.id, [...(before.get(next.id) ?? []), e])
      else tail.push(e)
    }
  }
  const mockupItem = (e: MockupEntry) => (
    <MockupItem key={`mockup-${e.id}`} meetingId={mockup!.meetingId} entry={e} mockup={meetingMockup} onSeek={onSeek} />
  )

  const modeBtn = (value: MockupMode, label: string) => (
    <button
      type="button"
      aria-pressed={mode === value}
      onClick={() => setMode(mockup!.meetingId, value)}
      className={`px-2 py-1 text-xs rounded ${mode === value ? 'bg-blue-600 text-white' : 'text-muted-foreground'}`}
    >
      {label}
    </button>
  )

  return (
    <div className="flex flex-col h-full bg-card">
      {/* 시안 버튼 줄 — 대화가 길어져도 늘 보이게 스크롤 영역 밖(위)에 둔다. */}
      {mockup && mode === 'mockup' && !showOffline && (
        <div className="shrink-0 border-b border-border px-3 py-2">
          <MockupActionBar
            meetingId={mockup.meetingId}
            mockup={meetingMockup}
            untilMs={limitOn ? Math.round(playbackMs) : undefined}
            blocked={noPlayback}
          />
        </div>
      )}
      <div
        ref={scrollRef}
        onScroll={(e) => {
          const el = e.target as HTMLDivElement
          setScrollTop(scopeType, scopeId, el.scrollTop)
          const near = el.scrollHeight - el.scrollTop - el.clientHeight <= NEAR_BOTTOM_PX
          // 높이가 막 바뀐 사이에 온 이벤트로는 고정을 풀지 않는다(사용자가 올린 것이 아니다).
          if (near || !viewHeightRef.current || el.clientHeight === viewHeightRef.current) {
            nearBottomRef.current = near
          }
        }}
        className="flex-1 overflow-y-auto px-4 py-3 space-y-3"
      >
        {itemCount === 0 && (
          <p className="text-sm text-muted-foreground">{mode === 'mockup'
              ? '회의에서 나온 얘기로 화면 시안을 만듭니다. 버튼을 누르거나 아래에 말해 주세요.'
              : (emptyHint ?? '이 회의 내용에 대해 무엇이든 물어보세요.')}</p>
        )}
        {messages.map((m) => {
          const isCompleteAssistant = m.role === 'assistant' && m.status === 'complete'
          const suggestions = isCompleteAssistant ? (m.suggestions ?? []) : []
          return (
            <Fragment key={m.id}>
            {before.get(m.id)?.map(mockupItem)}
            <div
              className={
                m.role === 'user'
                  ? 'flex flex-col items-end'
                  : 'flex flex-col items-start'
              }
            >
              {m.role === 'assistant' && (
                <div className="mb-1 flex items-center gap-1.5 text-xs text-muted-foreground">
                  <ModelBadge />
                  <span>{m.model_name ?? 'AI'}</span>
                </div>
              )}
              <div
                className={
                  m.role === 'user'
                    ? 'max-w-[80%] rounded-lg px-3 py-2 text-sm bg-blue-600 text-white whitespace-pre-wrap'
                    : 'max-w-[80%] rounded-lg px-3 py-2 text-sm bg-muted text-foreground'
                }
              >
                {m.status === 'pending' && m.role === 'assistant' ? (
                  <span data-testid="chat-typing" className="text-muted-foreground">
                    …답변 작성 중
                  </span>
                ) : m.status === 'streaming' && m.role === 'assistant' ? (
                  <span className="whitespace-pre-wrap">{m.content}</span>
                ) : m.status === 'error' ? (
                  <span className="text-red-500">답변 실패: {m.error_message}</span>
                ) : m.role === 'assistant' && m.status === 'complete' ? (
                  <ChatMarkdown content={m.content} onSeek={onSeek} onSeekMeeting={onSeekMeeting} />
                ) : (
                  m.content
                )}
              </div>
              {isCompleteAssistant && (
                <div className="mt-1 flex items-center gap-0.5">
                  <button
                    type="button"
                    onClick={() => setExpandedMessage(scopeType, scopeId, m)}
                    aria-label="확대 보기"
                    title="확대 보기"
                    className="p-1 rounded text-muted-foreground hover:text-foreground hover:bg-accent transition-colors"
                  >
                    <Maximize2 className="w-3.5 h-3.5" />
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleSaveAnswer(m)}
                    disabled={savingMessageId === m.id}
                    aria-label={savingMessageId === m.id ? 'MD 저장 중...' : 'MD 저장'}
                    title="MD 저장"
                    className="p-1 rounded text-muted-foreground hover:text-foreground hover:bg-accent transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
                  >
                    <Download className="w-3.5 h-3.5" />
                  </button>
                </div>
              )}
              {saveError?.id === m.id && (
                <p className="mt-0.5 text-xs text-red-500">{saveError.message}</p>
              )}
              {suggestions.length > 0 && (
                <div data-testid="chat-suggestions" className="mt-1.5 flex flex-wrap gap-1.5">
                  {suggestions.slice(0, 3).map((q, i) => (
                    <button
                      key={i}
                      type="button"
                      disabled={hasPending}
                      onClick={() => {
                        if (hasPending) return
                        void send(scopeType, scopeId, q)
                      }}
                      className="rounded-full border border-blue-200 bg-blue-50 px-3 py-1.5 text-xs text-blue-700 hover:bg-blue-100 dark:border-slate-600 dark:bg-slate-700 dark:font-bold dark:text-yellow-300 dark:hover:bg-slate-600 transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
                    >
                      {q}
                    </button>
                  ))}
                </div>
              )}
            </div>
            </Fragment>
          )
        })}
        {tail.map(mockupItem)}
        {mockup && showOffline && <MockupOfflineGuide meetingId={mockup.meetingId} />}
        <div ref={bottomRef} />
      </div>
      <ChatInput
        value={draft}
        onChange={(value) => setDraft(scopeType, scopeId, value)}
        onSubmit={submit}
        placeholder={`${mode === 'mockup' ? '만들 화면을 말해 주세요…' : '회의에 질문하기…'} (Shift+Enter 줄바꿈)`}
        header={
          <>
            {mockup && (
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                <div role="group" aria-label="보내기 종류" className="flex items-center gap-1">
                  {modeBtn('ask', '질문')}
                  {modeBtn('mockup', '화면 시안')}
                </div>
                {mode === 'mockup' && playbackMs !== undefined && (
                  <label className="flex items-center gap-1 text-xs text-muted-foreground">
                    <input
                      type="checkbox"
                      checked={meetingMockup.limitToPlayback}
                      onChange={(e) => setLimitToPlayback(mockup.meetingId, e.target.checked)}
                    />
                    재생 위치까지만 읽기 ({formatTime(playbackMs)})
                  </label>
                )}
                {mode === 'mockup' && noPlayback && (
                  <p className="w-full text-xs text-amber-600">재생 위치가 처음입니다. 오디오를 옮긴 뒤 보내 주세요.</p>
                )}
              </div>
            )}
          </>
        }
        actions={
          <>
            {mockup && <VoiceInputButton onText={appendVoice} meetingId={mockup.meetingId} terms={meetingMockup.status?.terms} />}
            <button
              onClick={submit}
              disabled={mode === 'mockup' && (isMockupBusy(meetingMockup) || noPlayback)}
              className="h-9 shrink-0 px-4 rounded-md text-sm font-medium bg-blue-600 text-white hover:bg-blue-700 transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
            >
              전송
            </button>
          </>
        }
      />
      {expandedMessage && (
        <ChatExpandDialog
          content={expandedMessage.content}
          onSeek={onSeek}
          onSeekMeeting={onSeekMeeting}
          onClose={() => setExpandedMessage(scopeType, scopeId, null)}
        />
      )}
    </div>
  )
}
