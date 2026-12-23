import { describe, it, expect } from 'vitest'
import { buildPcm, createSpeechDetector, MAX_SAMPLES } from '../useVoiceInput'

const frame = (amp: number) => Int16Array.from({ length: 1600 }, (_, i) => (i % 2 ? -amp : amp))
const pushN = (d: ReturnType<typeof createSpeechDetector>, amp: number, n: number) => {
  let stop = -1
  for (let i = 0; i < n; i++) if (d.push(frame(amp)) && stop < 0) stop = i
  return stop
}

describe('createSpeechDetector', () => {
  it('말이 끝나고 2초 조용하면 멈춘다', () => {
    const d = createSpeechDetector()
    expect(pushN(d, 30, 10)).toBe(-1)
    expect(pushN(d, 4000, 10)).toBe(-1)
    expect(pushN(d, 30, 25)).toBe(19)
    expect(d.heard).toBe(true)
  })

  it('200ms 짜리 소리는 말로 치지 않고, 300ms 부터 친다', () => {
    const d = createSpeechDetector()
    pushN(d, 30, 5)
    pushN(d, 4000, 2)
    pushN(d, 30, 5)
    expect(d.heard).toBe(false)
    pushN(d, 4000, 2)
    expect(d.heard).toBe(true)
  })

  it('누르자마자 말해도 감지한다', () => {
    const d = createSpeechDetector()
    pushN(d, 4000, 5)
    expect(d.heard).toBe(true)
  })

  it('무음·일정한 잡음·한 번의 클릭은 말이 아니며 8초에 멈춘다', () => {
    for (const amp of [0, 100, 650]) {
      const d = createSpeechDetector()
      expect(pushN(d, amp, 90)).toBe(79)
      expect(d.heard).toBe(false)
    }
    const d = createSpeechDetector()
    pushN(d, 30, 5)
    d.push(frame(8000))
    pushN(d, 30, 5)
    expect(d.heard).toBe(false)
  })
})

describe('createSpeechDetector — 켜질 때의 무음', () => {
  it('첫 무음 프레임 뒤의 잡음을 말로 치지 않는다', () => {
    const d = createSpeechDetector()
    pushN(d, 0, 3)
    pushN(d, 650, 90)
    expect(d.heard).toBe(false)
  })

  it('잡음 속에서 말이 끝나면 2초 뒤 멈춘다', () => {
    const d = createSpeechDetector()
    pushN(d, 0, 3)
    pushN(d, 650, 10)
    expect(pushN(d, 4000, 10)).toBe(-1)
    expect(pushN(d, 650, 25)).toBe(19)
  })
})

describe('buildPcm', () => {
  it('짧으면 최소 길이보다 길게 무음을 붙인다', () => {
    const out = buildPcm([frame(100)], 2)
    expect(out.length).toBe(35200)
    expect(out[0]).toBe(100)
    expect(out[out.length - 1]).toBe(0)
  })

  it('60초에서 자른다', () => {
    const chunk = new Int16Array(MAX_SAMPLES - 100)
    expect(buildPcm([chunk, chunk], 2).length).toBe(MAX_SAMPLES)
  })
})
