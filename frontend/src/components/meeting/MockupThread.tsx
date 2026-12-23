import { isMockupBusy, useMockupStore, type MeetingMockup, type MockupEntry } from '../../stores/mockupStore'
import type { MockupProposal, MockupResult } from '../../api/mockupRunner'
import { formatTime } from '../../lib/audioUtils'

const VIEWER_WINDOW = 'dmes-mockup'
const DEFAULT_VIEW_URL = 'http://127.0.0.1:5185/?view=host'
const RUN_COMMAND = 'node .claude/skills/meeting-mockup/scripts/runner.mjs'

const PRIMARY =
  'px-3 py-1.5 rounded-md text-sm font-medium bg-blue-600 text-white hover:bg-blue-700 transition-colors disabled:opacity-50 disabled:cursor-not-allowed'
const SECONDARY =
  'px-2.5 py-1.5 rounded-md text-xs font-medium border border-border bg-card text-foreground hover:bg-accent transition-colors disabled:opacity-50 disabled:cursor-not-allowed'
const CARD = 'w-full min-w-0 rounded-lg border border-border bg-muted/40 p-3 text-sm text-foreground break-words'

/** 팝업 차단을 피하려면 클릭 처리 안에서 바로(기다리지 않고) 불러야 한다. */
function openViewer(url: string | undefined) {
  window.open(url || DEFAULT_VIEW_URL, VIEWER_WINDOW)?.focus()
}

export function MockupOfflineGuide({ meetingId }: { meetingId: number }) {
  const connect = useMockupStore((s) => s.connect)
  return (
    <div role="alert" className="w-full min-w-0 rounded-lg border border-amber-300 bg-amber-50 p-3 text-xs text-amber-900 dark:border-amber-700 dark:bg-amber-950 dark:text-amber-100">
      <p className="text-sm font-medium">이 PC에서 시안 프로그램이 꺼져 있습니다</p>
      <p className="mt-1">터미널에서 dmes-standard 폴더로 가서 아래를 실행해 주세요.</p>
      <code className="mt-1 block select-all break-all rounded bg-black/5 px-2 py-1 dark:bg-white/10">{RUN_COMMAND}</code>
      <p className="mt-1">이미 켰다면, 이 화면을 localhost:5190 또는 회의 서버 주소에서 열었는지 확인해 주세요.</p>
      <button type="button" className={`${SECONDARY} mt-2`} onClick={() => void connect(meetingId)}>
        다시 확인
      </button>
    </div>
  )
}

const CREATE_TEXT = '지금까지 얘기로 시안 만들어 줘'
const UPDATE_TEXT = '새로 나온 회의 얘기로 시안을 수정해 줘'

/** 「화면 시안」 상태에서 입력창 위에 항상 보이는 버튼 줄. 새로고침해도 status 로 이어 쓴다. */
export function MockupActionBar({
  meetingId,
  mockup,
  untilMs,
  blocked,
}: {
  meetingId: number
  mockup: MeetingMockup
  /** 「재생 위치까지만 읽기」를 켰을 때의 위치(ms). */
  untilMs?: number
  /** 재생 위치가 처음이라 읽을 발화가 없다. */
  blocked: boolean
}) {
  const command = useMockupStore((s) => s.command)
  const { status } = mockup
  const current = status?.current ?? null
  const published = status?.published ?? null
  return (
    <div data-testid="mockup-actions" className="flex flex-wrap items-center gap-1.5">
      <button
        type="button"
        className={PRIMARY}
        disabled={blocked || isMockupBusy(mockup)}
        onClick={() => void command(meetingId, current === null ? CREATE_TEXT : UPDATE_TEXT, untilMs)}
      >
        {current === null ? '시안 만들기' : '새로 나온 얘기로 수정'}
      </button>
      {current !== null && (
        <>
          <button type="button" className={SECONDARY} onClick={() => openViewer(status?.viewUrl)}>
            시안 창
          </button>
          <span className="text-xs text-muted-foreground">
            지금 버전 {current}
            {published !== null && ` · 고객 화면 버전 ${published}`}
          </span>
        </>
      )}
    </div>
  )
}

function ProposalCard({
  meetingId,
  entry,
  proposal,
  busy,
  onSeek,
}: {
  meetingId: number
  entry: MockupEntry
  proposal: MockupProposal
  busy: boolean
  onSeek?: (ms: number) => void
}) {
  const update = useMockupStore((s) => s.updateSelection)
  const build = useMockupStore((s) => s.build)
  const viewUrl = useMockupStore((s) => s.meetings[meetingId]?.status?.viewUrl)
  const sel = entry.selection
  if (!sel) return null
  const change = (p: Parameters<typeof update>[2]) => update(meetingId, entry.id, p)
  const toggle = (key: string) =>
    change({
      selected: sel.selected.includes(key)
        ? sel.selected.filter((k) => k !== key)
        : [...sel.selected, key],
    })
  const option = 'flex items-start gap-2 rounded-md border border-border bg-card p-2 cursor-pointer'

  return (
    <div className={CARD} data-testid="mockup-proposal">
      <p className="font-medium">
        {proposal.candidates.length > 0 ? '어떤 것을 넣을까요?' : '확인해 주세요'}
      </p>
      <p className="text-xs text-muted-foreground">새 발화 {proposal.freshCount}건에서 찾았습니다</p>
      <fieldset disabled={sel.locked} className="min-w-0 disabled:opacity-60">
        {(proposal.screens ?? []).length > 0 && (
          <div className="mt-2 space-y-1">
            <p className="text-xs font-semibold text-muted-foreground">화면</p>
            {proposal.screens.map((s) => (
              <label key={s.value} className={option}>
                <input
                  type="radio"
                  className="mt-1 shrink-0"
                  name={`screen-${entry.id}`}
                  checked={sel.screen === s.value}
                  onChange={() => change({ screen: s.value })}
                />
                <span className="min-w-0">
                  <span className="font-medium">{s.label}</span>
                  {s.description && <span className="block text-xs text-muted-foreground">{s.description}</span>}
                </span>
              </label>
            ))}
          </div>
        )}
        {proposal.candidates.length > 0 && (
          <div className="mt-2 space-y-1">
            <p className="text-xs font-semibold text-muted-foreground">넣을 것</p>
            {proposal.candidates.map((c) => (
              <div key={c.key} className="rounded-md border border-border bg-card p-2">
                <label className="flex items-start gap-2 cursor-pointer">
                  <input
                    type="checkbox"
                    className="mt-1 shrink-0"
                    checked={sel.selected.includes(c.key)}
                    onChange={() => toggle(c.key)}
                  />
                  <span className="min-w-0">
                    <span className="font-medium">{c.title}</span>
                    {c.tentative && (
                      <span className="ml-1 inline-block rounded bg-amber-100 px-1 text-[11px] text-amber-800 dark:bg-amber-900 dark:text-amber-100">
                        아직 미정
                      </span>
                    )}
                    {c.detail && <span className="block text-xs text-muted-foreground">{c.detail}</span>}
                  </span>
                </label>
                {(c.times?.length ?? 0) > 0 && (
                  <div className="mt-1 flex flex-wrap gap-1 pl-6">
                    {c.times!.map((t) =>
                      onSeek ? (
                        <button
                          key={t}
                          type="button"
                          onClick={() => onSeek(t)}
                          className="rounded bg-muted px-1.5 text-xs text-blue-600 hover:underline"
                        >
                          {formatTime(t)}
                        </button>
                      ) : (
                        <span key={t} className="rounded bg-muted px-1.5 text-xs text-muted-foreground">
                          {formatTime(t)}
                        </span>
                      ),
                    )}
                  </div>
                )}
              </div>
            ))}
          </div>
        )}
        {proposal.questions.map((q) => (
          <div key={q.id} className="mt-2 space-y-1">
            <p className="text-xs font-semibold text-muted-foreground">질문</p>
            <p>{q.question}</p>
            {q.options.map((o) => (
              <label key={o.value} className={option}>
                <input
                  type="radio"
                  className="mt-1 shrink-0"
                  name={`q-${entry.id}-${q.id}`}
                  checked={sel.answers[q.id] === o.value}
                  onChange={() => change({ answers: { ...sel.answers, [q.id]: o.value } })}
                />
                <span className="min-w-0">{o.label}</span>
              </label>
            ))}
          </div>
        ))}
      </fieldset>
      <button
        type="button"
        className={`${PRIMARY} mt-3 w-full`}
        disabled={sel.locked || busy || sel.selected.length === 0}
        onClick={() => {
          openViewer(viewUrl)
          void build(meetingId, entry.id)
        }}
      >
        {sel.locked ? '만들기를 눌렀습니다' : '만들기'}
      </button>
    </div>
  )
}

function BuiltCard({
  meetingId,
  result,
  mockup,
}: {
  meetingId: number
  result: Extract<MockupResult, { type: 'built' }>
  mockup: MeetingMockup
}) {
  const publish = useMockupStore((s) => s.publish)
  const revert = useMockupStore((s) => s.revert)
  const { status } = mockup
  const busy = isMockupBusy(mockup)
  // 고객 화면·되돌리기는 "지금 버전"에만 적용된다.
  const isCurrent = status?.current === result.version
  const parent = status?.versions.find((v) => v.version === result.version)?.parent

  return (
    <div className={CARD} data-testid="mockup-built">
      <p className="font-medium">
        시안 버전 {result.version}
        {status?.published === result.version && (
          <span className="ml-1.5 rounded bg-green-100 px-1.5 py-0.5 text-[11px] text-green-800 dark:bg-green-900 dark:text-green-100">
            고객 화면에 나가는 중
          </span>
        )}
      </p>
      {result.changed.length > 0 && (
        <>
          <p className="mt-2 text-xs font-semibold text-muted-foreground">바뀐 곳</p>
          <ul className="list-disc pl-5">
            {result.changed.map((c, i) => (
              <li key={i}>{c}</li>
            ))}
          </ul>
        </>
      )}
      {result.openQuestions.length > 0 && (
        <>
          <p className="mt-2 text-xs font-semibold text-muted-foreground">확인할 것</p>
          <ul className="list-disc pl-5">
            {result.openQuestions.map((q, i) => (
              <li key={i}>
                {q.title}
                {q.note && <span className="block text-xs text-muted-foreground">{q.note}</span>}
              </li>
            ))}
          </ul>
        </>
      )}
      {result.text && <p className="mt-2 whitespace-pre-wrap">{result.text}</p>}
      <div className="mt-3 flex flex-wrap gap-1.5">
        <button type="button" className={SECONDARY} onClick={() => openViewer(status?.viewUrl)}>
          시안 창
        </button>
        {isCurrent && (
          <>
            <button
              type="button"
              className={PRIMARY}
              disabled={busy || status?.published === result.version}
              onClick={() => void publish(meetingId)}
            >
              고객 화면에 띄우기
            </button>
            {!!parent && (
              <button type="button" className={SECONDARY} disabled={busy} onClick={() => void revert(meetingId, parent)}>
                이전 버전
              </button>
            )}
          </>
        )}
      </div>
    </div>
  )
}

export function MockupItem({
  meetingId,
  entry,
  mockup,
  onSeek,
}: {
  meetingId: number
  entry: MockupEntry
  mockup: MeetingMockup
  onSeek?: (ms: number) => void
}) {
  const { result } = entry
  return (
    <div className="flex flex-col items-start gap-1.5" data-testid="mockup-item" data-entry={entry.id}>
      {entry.userText && (
        <div className="self-end max-w-[80%] rounded-lg px-3 py-2 text-sm bg-blue-600 text-white whitespace-pre-wrap break-words">
          {entry.userText}
        </div>
      )}
      <span className="text-xs text-muted-foreground">화면 시안</span>
      {entry.running && (
        <div role="status" className="flex max-w-full items-center gap-2 rounded-lg bg-muted px-3 py-2 text-sm text-muted-foreground">
          <span className="h-3 w-3 shrink-0 animate-spin rounded-full border-2 border-current border-t-transparent" />
          <span className="min-w-0 break-words">{entry.progress || '작업 중입니다'}</span>
        </div>
      )}
      {entry.error && (
        <div className="max-w-full rounded-lg bg-muted px-3 py-2 text-sm text-red-500 break-words">
          {entry.error}
        </div>
      )}
      {result?.type === 'message' && (
        <div className="max-w-full rounded-lg bg-muted px-3 py-2 text-sm text-foreground whitespace-pre-wrap break-words">
          {result.text}
        </div>
      )}
      {result?.type === 'proposal' && (
        <ProposalCard
          meetingId={meetingId}
          entry={entry}
          proposal={result.proposal}
          busy={isMockupBusy(mockup)}
          onSeek={onSeek}
        />
      )}
      {result?.type === 'built' && <BuiltCard meetingId={meetingId} result={result} mockup={mockup} />}
    </div>
  )
}
