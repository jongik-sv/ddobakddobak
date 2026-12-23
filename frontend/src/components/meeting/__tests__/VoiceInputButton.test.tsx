import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, fireEvent, act, cleanup } from '@testing-library/react'
import VoiceInputButton from '../VoiceInputButton'
import { transcribeSpeech } from '../../../api/speech'

vi.mock('../../../api/speech', () => ({ transcribeSpeech: vi.fn() }))

let node: { port: { onmessage: ((e: unknown) => void) | null; postMessage: () => void } }
const stopTrack = vi.fn()
const getUserMedia = vi.fn()

class FakeContext {
  sampleRate = 16000
  state = 'running'
  destination = {}
  audioWorklet = { addModule: vi.fn().mockResolvedValue(undefined) }
  createMediaStreamSource = () => ({ connect: vi.fn() })
  createGain = () => ({ gain: { value: 1 }, connect: vi.fn() })
  close = vi.fn().mockResolvedValue(undefined)
}
class FakeNode {
  port = { onmessage: null, postMessage: vi.fn() }
  connect = vi.fn()
  disconnect = vi.fn()
  constructor() {
    node = this as unknown as typeof node
  }
}

const feed = (amp: number, batches: number) =>
  act(async () => {
    for (let i = 0; i < batches; i++) {
      node.port.onmessage?.({ data: { type: 'raw-pcm', pcm: new Int16Array(4800).fill(amp) } })
    }
  })
const click = (name: string) => act(async () => { fireEvent.click(screen.getByRole('button', { name })) })
const wait = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms) })

beforeEach(() => {
  vi.useFakeTimers()
  vi.stubGlobal('AudioContext', FakeContext)
  vi.stubGlobal('AudioWorkletNode', FakeNode)
  getUserMedia.mockReset().mockResolvedValue({ getTracks: () => [{ stop: stopTrack }] })
  Object.defineProperty(navigator, 'mediaDevices', { value: { getUserMedia }, configurable: true })
  stopTrack.mockClear()
  vi.mocked(transcribeSpeech).mockReset().mockResolvedValue('시안 만들어 줘.')
})
afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('VoiceInputButton', () => {
  it('녹음 중에 바뀐 화면 용어까지 함께 보낸다', async () => {
    const onText = vi.fn()
    const { rerender } = render(<VoiceInputButton onText={onText} meetingId={7} />)
    await click('음성 입력')
    rerender(<VoiceInputButton onText={onText} meetingId={7} terms={['주문 구분']} />)
    await feed(8000, 2)
    await feed(30, 8)
    await wait(200)
    expect(transcribeSpeech).toHaveBeenCalledWith(expect.any(String), { meetingId: 7, terms: ['주문 구분'] })
  })

  it('말한 뒤 조용하면 스스로 멈추고 글을 넘긴다', async () => {
    const onText = vi.fn()
    render(<VoiceInputButton onText={onText} />)
    await click('음성 입력')
    expect(screen.getByRole('status').textContent).toContain('듣는 중')
    await feed(30, 2)
    await feed(4000, 3)
    await feed(30, 8)
    await wait(200)
    expect(transcribeSpeech).toHaveBeenCalledTimes(1)
    expect(onText).toHaveBeenCalledWith('시안 만들어 줘.')
    expect(stopTrack).toHaveBeenCalled()
  })

  it('다시 누르면 멈춘다', async () => {
    const onText = vi.fn()
    render(<VoiceInputButton onText={onText} />)
    await click('음성 입력')
    await feed(4000, 2)
    await click('음성 입력 멈추기')
    await wait(200)
    expect(onText).toHaveBeenCalledWith('시안 만들어 줘.')
  })

  it('말이 없었으면 서버로 보내지 않는다', async () => {
    const onText = vi.fn()
    render(<VoiceInputButton onText={onText} />)
    await click('음성 입력')
    await feed(0, 30)
    await wait(200)
    expect(transcribeSpeech).not.toHaveBeenCalled()
    expect(onText).not.toHaveBeenCalled()
    expect(screen.getByRole('alert').textContent).toContain('말소리가 들리지 않았습니다')
  })

  it('말했는데 결과가 비면 알아듣지 못했다고 알린다', async () => {
    vi.mocked(transcribeSpeech).mockResolvedValue('')
    render(<VoiceInputButton onText={vi.fn()} />)
    await click('음성 입력')
    await feed(4000, 2)
    await click('음성 입력 멈추기')
    await wait(200)
    expect(screen.getByRole('alert').textContent).toContain('알아듣지 못했습니다')
  })

  it('권한 거부를 안내한다', async () => {
    getUserMedia.mockRejectedValue(Object.assign(new Error('x'), { name: 'NotAllowedError' }))
    render(<VoiceInputButton onText={vi.fn()} />)
    await click('음성 입력')
    expect(screen.getByRole('alert').textContent).toContain('권한이 거부')
  })

  it('변환 실패를 안내한다', async () => {
    vi.mocked(transcribeSpeech).mockRejectedValue(new Error('503'))
    render(<VoiceInputButton onText={vi.fn()} />)
    await click('음성 입력')
    await feed(4000, 2)
    await click('음성 입력 멈추기')
    await wait(200)
    expect(screen.getByRole('alert').textContent).toContain('바꾸지 못했습니다')
  })

  it('권한 대기 중 화면을 벗어나면 늦게 온 스트림을 닫는다', async () => {
    let resolve!: (s: unknown) => void
    getUserMedia.mockReturnValue(new Promise((r) => { resolve = r }))
    const view = render(<VoiceInputButton onText={vi.fn()} />)
    await click('음성 입력')
    view.unmount()
    await act(async () => resolve({ getTracks: () => [{ stop: stopTrack }] }))
    expect(stopTrack).toHaveBeenCalled()
  })

  it('disabled 면 시작할 수 없다', () => {
    render(<VoiceInputButton onText={vi.fn()} disabled />)
    expect((screen.getByRole('button') as HTMLButtonElement).disabled).toBe(true)
  })
})
