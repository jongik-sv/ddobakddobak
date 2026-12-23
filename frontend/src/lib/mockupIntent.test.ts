import { describe, it, expect } from 'vitest'
import { isMockupCommand } from './mockupIntent'

describe('isMockupCommand', () => {
  it.each([
    '시안 만들어줘',
    '화면 시안 만들어 주세요.',
    '지금까지 얘기한 걸로 시안 하나 만들어줘',
    '시안을 좀 그려줘!',
    '시안 다시 뽑아 줄래?',
    '시안 만들어',
    '시안 만들어 줘.',
    '시안, 하나 만들어 줘.',
    '시 안 만들어줘',
    '시안 새로 만들어줘',
    '시안 하나만 만들어줘',
  ])('명령: %s', (t) => expect(isMockupCommand(t)).toBe(true))

  it.each([
    '시안이 뭐야?',
    '시안 관련 내용 표로 만들어줘',
    '시안 만들어달라고 한 사람 누구야?',
    '시안 만들어 달라고 했어?',
    '시안 만들기로 한 날짜 알려줘',
    '지난번 시안 만들어줘라고 누가 말했어?',
    '회의록 만들어줘',
  ])('질문: %s', (t) => expect(isMockupCommand(t)).toBe(false))
})
