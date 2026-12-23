import { useState } from 'react'
import type { ReactNode } from 'react'
import { PanelRightClose } from 'lucide-react'
import { AiChatPanel } from './AiChatPanel'
import { useUiStore } from '../../stores/uiStore'
import { Tooltip } from '../ui/Tooltip'
import { IS_MOBILE, IS_TAURI } from '../../config'

type Tab = 'memo' | 'corrections' | 'chat'
type ChatScope = 'meeting' | 'folder' | 'project'

export function RightTabsPanel({
  meetingId,
  memo,
  corrections,
  onSeek,
  folderId,
  projectId,
  onSeekMeeting,
  onCollapse,
  playbackMs,
}: {
  meetingId: number
  memo: ReactNode
  /** 오타수정 탭 콘텐츠. 제공 시 메모와 AI 챗 사이에 3번째 탭으로 노출. 미제공 시 2탭(AI 챗/메모). */
  corrections?: ReactNode
  onSeek?: (ms: number) => void
  folderId?: number | null
  projectId?: number | null
  onSeekMeeting?: (meetingId: number, ms: number) => void
  /** 이 패널을 접는 콜백(사이드바 PanelLeftClose와 대칭인 PanelRightClose 버튼). 미지정 시 버튼 미노출. */
  onCollapse?: () => void
  /** 끝난 회의의 오디오 재생 위치(ms). 화면 시안의 「재생 위치까지만 읽기」에 쓴다. */
  playbackMs?: number
}) {
  const [tab, setTab] = useState<Tab>('chat')
  // 회의 전환(다른 회의 navigate) 시에도 보던 스코프 유지 — 로컬 state 대신 uiStore로 전역화.
  const chatScope = useUiStore((s) => s.meetingChatScope)
  const setChatScope = useUiStore((s) => s.setMeetingChatScope)
  const btn = (t: Tab) =>
    `px-3 py-1.5 text-sm font-medium ${
      tab === t ? 'text-blue-600 border-b-2 border-blue-600' : 'text-gray-500'
    }`

  // 선택 스코프의 id가 없으면 meeting으로 폴백(안전망 — 빈 패널 방지).
  const effectiveScope: ChatScope =
    chatScope === 'folder' && folderId ? 'folder'
      : chatScope === 'project' && projectId ? 'project'
        : 'meeting'
  const scopeId =
    effectiveScope === 'folder' ? folderId!
      : effectiveScope === 'project' ? projectId!
        : meetingId

  // 스코프 세그먼트 버튼 — FolderChatDrawer의 tabBtn 스타일을 그대로 재사용.
  const scopeBtn = (val: ChatScope, label: string, disabled?: boolean) => (
    <button
      type="button"
      disabled={disabled}
      onClick={() => setChatScope(val)}
      className={`px-2 py-1 text-xs rounded ${effectiveScope === val ? 'bg-blue-600 text-white' : 'text-muted-foreground'} ${disabled ? 'opacity-40 cursor-not-allowed' : ''}`}
    >
      {label}
    </button>
  )

  return (
    <div className="flex flex-col h-full">
      <div className="flex items-center border-b border-border shrink-0">
        <button className={btn('chat')} onClick={() => setTab('chat')}>
          AI 챗
        </button>
        {corrections != null && (
          <button className={btn('corrections')} onClick={() => setTab('corrections')}>
            오타수정
          </button>
        )}
        <button className={btn('memo')} onClick={() => setTab('memo')}>
          메모
        </button>
        {onCollapse && (
          <span className="ml-auto shrink-0">
            <Tooltip text="패널 접기" position="left">
              <button
                onClick={onCollapse}
                aria-label="패널 접기"
                className="mr-1.5 p-1.5 rounded-md text-muted-foreground hover:bg-accent hover:text-accent-foreground transition-colors"
              >
                <PanelRightClose className="w-4 h-4" />
              </button>
            </Tooltip>
          </span>
        )}
      </div>
      {tab === 'chat' && (
        <div className="flex items-center gap-1 border-b border-border px-3 py-2 shrink-0">
          {scopeBtn('meeting', '이 회의')}
          {scopeBtn('folder', '폴더', !folderId)}
          {scopeBtn('project', '프로젝트 전체', !projectId)}
        </div>
      )}
      <div className="flex-1 min-h-0">
        {tab === 'memo'
          ? memo
          : tab === 'corrections'
            ? corrections
            : (
              <AiChatPanel
                key={`${effectiveScope}:${scopeId}`}
                scopeType={effectiveScope}
                scopeId={scopeId}
                // 화면 시안: 회의 범위의 데스크톱 웹에서만(시안 프로그램은 앱 주소를 받지 않는다).
                mockup={effectiveScope === 'meeting' && !IS_MOBILE && !IS_TAURI ? { meetingId, playbackMs } : undefined}
                onSeek={effectiveScope === 'meeting' ? onSeek : undefined}
                onSeekMeeting={effectiveScope === 'meeting' ? undefined : onSeekMeeting}
                emptyHint={
                  effectiveScope === 'folder'
                    ? '이 폴더의 회의들에 대해 물어보세요.'
                    : effectiveScope === 'project'
                      ? '이 프로젝트의 회의들에 대해 물어보세요.'
                      : undefined
                }
              />
            )}
      </div>
    </div>
  )
}
