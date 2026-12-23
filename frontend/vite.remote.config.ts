/**
 * 실제 회의 서버의 회의를 이 PC 화면(http://localhost:5190)에서 연다.
 *   npx vite --config vite.remote.config.ts
 *
 * DDOBAK_REMOTE      회의 서버 주소 (기본 https://10.110.2.175)
 * DDOBAK_REMOTE_CA   서버 인증서(PEM) 파일. 없으면 맥 키체인에서 서버 주소 이름의 인증서를 읽는다.
 * DDOBAK_SPEECH      remote 면 음성 인식도 회의 서버로 보낸다(기본은 이 PC 의 sidecar).
 *
 * 서버가 자체 서명 인증서를 쓰므로 그 인증서 하나만 신뢰한다. 검증은 끄지 않는다.
 */
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { Agent } from 'node:https'
import type { ProxyOptions, UserConfig } from 'vite'
import base from './vite.config.ts'
import { speechLocalPlugin } from './vite.speech-local.ts'

const remote = new URL(process.env.DDOBAK_REMOTE || 'https://10.110.2.175')

function pinnedCertificate(): string | Buffer {
  const file = process.env.DDOBAK_REMOTE_CA
  if (file) return readFileSync(file)
  try {
    return execFileSync('security', ['find-certificate', '-c', remote.hostname, '-p'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    })
  } catch {
    throw new Error(
      `${remote.hostname} 인증서를 맥 키체인에서 찾지 못했습니다. ` +
        '브라우저로 접속해 지문을 확인한 인증서를 PEM 파일로 저장한 뒤 DDOBAK_REMOTE_CA 에 지정해 주세요.',
    )
  }
}

// ca 를 주면 기본 루트 대신 이 인증서만 신뢰한다.
const agent = remote.protocol === 'https:' ? new Agent({ ca: pinnedCertificate() }) : undefined
const common: ProxyOptions = { target: remote.origin, changeOrigin: true, secure: true, agent }

const config: UserConfig = {
  ...base,
  plugins: [...(process.env.DDOBAK_SPEECH === 'remote' ? [] : [speechLocalPlugin()]), ...(base.plugins ?? [])],
  // 기본 설정의 server(LAN 노출·모든 Host 허용)는 물려받지 않는다.
  server: {
    host: '127.0.0.1',
    port: 5190,
    strictPort: true,
    allowedHosts: ['localhost', '127.0.0.1'],
    proxy: {
      '^/api/': common,
      '^/auth/': common,
      // ActionCable 은 Origin 을 검사한다 — changeOrigin 은 Host 만 바꾼다.
      '^/cable': { ...common, ws: true, headers: { Origin: remote.origin } },
    },
  },
}

export default config
