import { useEffect } from 'react'
import { Loader2, Mic, Square } from 'lucide-react'
import { useVoiceInput } from '../../hooks/useVoiceInput'

export interface VoiceInputButtonProps {
  onText: (text: string) => void
  disabled?: boolean
  meetingId?: number
  terms?: string[]
}

const LABEL = {
  idle: '음성 입력',
  starting: '음성 입력 취소',
  recording: '음성 입력 멈추기',
  transcribing: '글로 바꾸는 중',
} as const

const HINT = {
  idle: null,
  starting: '마이크 켜는 중…',
  recording: '듣는 중… 말을 마치면 자동으로 멈춥니다',
  transcribing: '바꾸는 중…',
} as const

/** 누르고 말하면 글로 바꿔 onText 로 넘긴다. 전송은 하지 않는다. */
export default function VoiceInputButton({ onText, disabled, meetingId, terms }: VoiceInputButtonProps) {
  const { status, error, toggle, clearError } = useVoiceInput(onText, { meetingId, terms })
  const recording = status === 'recording'

  useEffect(() => {
    if (!error) return
    const t = setTimeout(clearError, 6000)
    return () => clearTimeout(t)
  }, [error, clearError])

  return (
    <span className="relative inline-flex shrink-0">
      <button
        type="button"
        onClick={toggle}
        // 진행 중에는 disabled 여도 멈출 수 있어야 한다
        disabled={status === 'transcribing' || (status === 'idle' && disabled)}
        aria-label={LABEL[status]}
        aria-pressed={recording}
        title={LABEL[status]}
        className={`inline-flex h-9 w-9 items-center justify-center rounded-md border transition-colors disabled:opacity-40 ${
          recording
            ? 'border-red-500 bg-red-500 text-white animate-pulse'
            : 'border-gray-300 text-gray-600 hover:bg-gray-100 dark:border-gray-600 dark:text-gray-300 dark:hover:bg-gray-700'
        }`}
      >
        {status === 'transcribing' || status === 'starting' ? (
          <Loader2 className="h-4 w-4 animate-spin" />
        ) : recording ? (
          <Square className="h-4 w-4 fill-current" />
        ) : (
          <Mic className="h-4 w-4" />
        )}
      </button>
      {(HINT[status] || error) && (
        <span
          role={error ? 'alert' : 'status'}
          className={`absolute bottom-full right-0 z-20 mb-1 w-max max-w-64 rounded-md px-2 py-1 text-xs shadow ${
            error ? 'bg-red-600 text-white' : 'bg-gray-900 text-white'
          }`}
        >
          {error ?? HINT[status]}
        </span>
      )}
    </span>
  )
}
