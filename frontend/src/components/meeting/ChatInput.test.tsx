import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { useState } from 'react'
import { render, screen, fireEvent } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { ChatInput, DEFAULT_HEIGHT, HEIGHT_KEY, MIN_HEIGHT } from './ChatInput'

const onSubmit = vi.fn()

function Harness() {
  const [value, setValue] = useState('')
  return (
    <div>
      <ChatInput value={value} onChange={setValue} onSubmit={onSubmit} placeholder="입력" actions={null} />
    </div>
  )
}

const box = () => screen.getByRole('textbox') as HTMLTextAreaElement
const handle = () => screen.getByRole('separator', { name: '입력창 높이 조절' })
const height = () => parseInt(box().style.height, 10)
const drag = (from: number, to: number) => {
  fireEvent.pointerDown(handle(), { clientY: from, button: 0 })
  fireEvent.pointerMove(window, { clientY: to })
  fireEvent.pointerUp(window)
}

beforeEach(() => {
  localStorage.clear()
  onSubmit.mockClear()
})
afterEach(() => vi.restoreAllMocks())

describe('ChatInput', () => {
  it('Enter 는 전송, Shift+Enter 는 줄바꿈', async () => {
    const user = userEvent.setup()
    render(<Harness />)
    await user.type(box(), '첫 줄{Shift>}{Enter}{/Shift}둘째 줄')
    expect(box().value).toBe('첫 줄\n둘째 줄')
    expect(onSubmit).not.toHaveBeenCalled()
    await user.type(box(), '{Enter}')
    expect(onSubmit).toHaveBeenCalledTimes(1)
    expect(box().value).toBe('첫 줄\n둘째 줄')
  })

  it('한글 조합 중 Enter 는 전송하지 않는다', () => {
    render(<Harness />)
    fireEvent.keyDown(box(), { key: 'Enter', isComposing: true })
    expect(onSubmit).not.toHaveBeenCalled()
  })

  it('위로 끌면 커지고, 기억하며, 최소 1줄, 두 번 누르면 기본', () => {
    const view = render(<Harness />)
    expect(height()).toBe(DEFAULT_HEIGHT)
    drag(500, 440)
    expect(height()).toBe(DEFAULT_HEIGHT + 60)
    expect(localStorage.getItem(HEIGHT_KEY)).toBe(String(DEFAULT_HEIGHT + 60))
    view.unmount()
    render(<Harness />)
    expect(height()).toBe(DEFAULT_HEIGHT + 60)
    drag(100, 900)
    expect(height()).toBe(MIN_HEIGHT)
    fireEvent.doubleClick(handle())
    expect(height()).toBe(DEFAULT_HEIGHT)
    expect(localStorage.getItem(HEIGHT_KEY)).toBeNull()
  })

  it('화살표 키로 한 줄씩, 최대는 패널 높이의 절반', () => {
    vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(240)
    render(<Harness />)
    fireEvent.keyDown(handle(), { key: 'ArrowUp' })
    expect(height()).toBe(DEFAULT_HEIGHT + 20)
    fireEvent.keyDown(handle(), { key: 'ArrowDown' })
    expect(height()).toBe(DEFAULT_HEIGHT)
    for (let i = 0; i < 10; i++) fireEvent.keyDown(handle(), { key: 'ArrowUp' })
    expect(height()).toBe(120)
    expect(handle()).toHaveAttribute('aria-valuemax', '120')
  })

  it('저장이 막혀 있어도 동작한다', () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('blocked')
    })
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('blocked')
    })
    render(<Harness />)
    fireEvent.keyDown(handle(), { key: 'ArrowUp' })
    expect(height()).toBe(DEFAULT_HEIGHT + 20)
  })
})
