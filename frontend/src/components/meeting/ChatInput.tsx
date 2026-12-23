import { useLayoutEffect, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { IS_MOBILE } from '../../config'

export const HEIGHT_KEY = 'chatInputHeight'
const LINE = 20
// 위아래 padding 7px + 테두리 1px.
const EXTRA = 16
export const MIN_HEIGHT = LINE + EXTRA
export const DEFAULT_HEIGHT = LINE * (IS_MOBILE ? 2 : 3) + EXTRA

function loadHeight(): number | null {
  try {
    const n = Number(localStorage.getItem(HEIGHT_KEY))
    return Number.isFinite(n) && n >= MIN_HEIGHT ? n : null
  } catch {
    return null
  }
}

function saveHeight(h: number | null) {
  try {
    if (h === null) localStorage.removeItem(HEIGHT_KEY)
    else localStorage.setItem(HEIGHT_KEY, String(h))
  } catch {
    // 저장이 막혀 있어도 이번 화면에서는 바꾼 높이를 그대로 쓴다.
  }
}

/** 챗 입력 영역. 위쪽 경계를 끌거나(위로 = 커짐) 화살표 키로 입력창 높이를 바꾼다. */
export function ChatInput({
  value,
  onChange,
  onSubmit,
  placeholder,
  header,
  actions,
}: {
  value: string
  onChange: (value: string) => void
  onSubmit: () => void
  placeholder: string
  /** 입력창 위의 줄들(보내기 종류·버튼 줄). */
  header?: ReactNode
  /** 입력창 오른쪽 아래의 버튼들. */
  actions: ReactNode
}) {
  const rootRef = useRef<HTMLDivElement>(null)
  const [saved, setSaved] = useState(loadHeight)
  // 패널(부모) 높이. 알 수 없으면 0 — 최대 제한을 두지 않는다.
  const [panelHeight, setPanelHeight] = useState(0)

  useLayoutEffect(() => {
    const panel = rootRef.current?.parentElement
    if (!panel) return
    const measure = () => setPanelHeight(panel.clientHeight)
    measure()
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(measure)
    observer.observe(panel)
    return () => observer.disconnect()
  }, [])

  const max = panelHeight > 0 ? Math.max(MIN_HEIGHT, Math.floor(panelHeight / 2)) : Infinity
  const clamp = (h: number) => Math.round(Math.min(max, Math.max(MIN_HEIGHT, h)))
  const height = clamp(saved ?? DEFAULT_HEIGHT)

  const apply = (h: number | null) => {
    setSaved(h)
    saveHeight(h)
  }

  const startDrag = (e: React.PointerEvent) => {
    if (e.button > 0) return
    e.preventDefault()
    const startY = e.clientY
    const startHeight = height
    let next: number | null = null
    const move = (ev: PointerEvent) => {
      next = clamp(startHeight + startY - ev.clientY)
      setSaved(next)
    }
    const end = () => {
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', end)
      window.removeEventListener('pointercancel', end)
      if (next !== null) saveHeight(next)
    }
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', end)
    window.addEventListener('pointercancel', end)
  }

  return (
    <div ref={rootRef} className="shrink-0 border-t border-border">
      <div
        role="separator"
        aria-orientation="horizontal"
        aria-label="입력창 높이 조절"
        aria-valuemin={MIN_HEIGHT}
        aria-valuemax={Number.isFinite(max) ? max : undefined}
        aria-valuenow={height}
        tabIndex={0}
        title="끌어서 높이 조절 · 두 번 누르면 기본 높이"
        onPointerDown={startDrag}
        onDoubleClick={() => apply(null)}
        onKeyDown={(e) => {
          if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return
          e.preventDefault()
          apply(clamp(height + (e.key === 'ArrowUp' ? LINE : -LINE)))
        }}
        className="group flex h-2.5 cursor-row-resize touch-none items-center justify-center outline-none hover:bg-accent focus-visible:bg-accent"
      >
        <span className="h-0.5 w-8 rounded-full bg-border group-hover:bg-blue-400 group-focus-visible:bg-blue-500" />
      </div>
      <div className="space-y-2 px-2 pb-2">
        {header}
        <div className="flex items-end gap-2">
          <textarea
            style={{ height }}
            className="min-w-0 flex-1 resize-none rounded-md border border-border px-3 py-[7px] text-sm leading-5"
            aria-label="보낼 글"
            placeholder={placeholder}
            value={value}
            onChange={(e) => onChange(e.target.value)}
            onKeyDown={(e) => {
              // 한글 등 IME 조합 중의 Enter는 조합 '확정'용이므로 전송하지 않는다.
              // (조합 중 전송하면 확정된 마지막 글자가 다음 질문으로 다시 날아가는 이중전송 버그 —
              //  예: "…알려줘" 전송 후 잔여 "줘"가 재전송됨.)
              if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault()
                onSubmit()
              }
            }}
          />
          {actions}
        </div>
      </div>
    </div>
  )
}
