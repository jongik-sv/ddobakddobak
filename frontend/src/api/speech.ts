import apiClient from './client'

/** 받아쓰기가 용어를 맞히도록 함께 보내는 것. */
export interface SpeechContext {
  /** 회의의 학습 용어를 쓴다. */
  meetingId?: number
  /** 지금 화면의 열·조건·버튼 이름. */
  terms?: string[]
}

/** PCM16 16kHz mono(base64) 음성을 글로 바꾼다. 서버는 음성·글을 저장하지 않는다. */
export async function transcribeSpeech(audioBase64: string, context: SpeechContext = {}): Promise<string> {
  const { meetingId, terms } = context
  // undefined 인 항목은 JSON 에서 빠진다
  const json = { audio: audioBase64, meeting_id: meetingId, terms: terms?.length ? terms : undefined }
  const res = await apiClient
    .post('speech/transcriptions', { json, timeout: 45_000, retry: 0 })
    .json<{ text?: string }>()
  return (res.text ?? '').trim()
}
