require "net/http"

# STT 서버(Sidecar)와의 통신 클라이언트.
# STT(음성인식), 화자분리, 스피커 관리, HF 설정 전용.
# LLM 요약 기능은 LlmService로 이전됨.
class SidecarClient
  class SidecarError < StandardError; end
  class TimeoutError < SidecarError; end
  class ConnectionError < SidecarError; end

  TIMEOUT = 30
  PROGRESS_TIMEOUT = 3

  def initialize
    @host = ENV.fetch("SIDECAR_HOST", "localhost")
    @port = ENV.fetch("SIDECAR_PORT", "13324").to_i
  end

  def health
    get("/health")
  end

  # ── STT ──

  def stt_engine_info
    get("/settings/stt-engine")
  end

  def update_stt_engine(engine)
    put("/settings/stt-engine", { engine: engine })
  end

  def stt_file_engine_info
    get("/settings/stt-file-engine")
  end

  def update_stt_file_engine(engine)
    put("/settings/stt-file-engine", { file_engine: engine })
  end

  def transcribe(audio_base64, meeting_id: nil, diarization_config: nil, languages: nil, mode: "single", offset_ms: 0, context_hint: nil)
    body = { audio: audio_base64, offset_ms: offset_ms }
    body[:meeting_id] = meeting_id if meeting_id
    body[:diarization_config] = diarization_config if diarization_config
    body[:languages] = languages if languages
    body[:mode] = mode if mode
    body[:context_hint] = context_hint if context_hint.present?
    post("/transcribe", body)
  end

  def transcribe_file(file_path, meeting_id: nil, diarization_config: nil, languages: nil, mode: "single", file_chunk_sec: nil, context_hint: nil)
    body = { file_path: file_path }
    body[:meeting_id] = meeting_id if meeting_id
    body[:diarization_config] = diarization_config if diarization_config
    body[:languages] = languages if languages
    body[:mode] = mode if mode
    body[:file_chunk_sec] = file_chunk_sec if file_chunk_sec
    body[:context_hint] = context_hint if context_hint.present?
    post("/transcribe-file", body, timeout: ENV.fetch("SIDECAR_TRANSCRIBE_FILE_TIMEOUT", "21600").to_i)
  end

  # 파일 전사 진행 상황 폴링 — {"processed_ms", "total_ms"} 또는 미등록 시 {}.
  # 폴링 실패(타임아웃·연결거부·5xx)는 nil 을 돌려 잡 진행을 막지 않는다.
  def get_transcribe_progress(meeting_id)
    with_connection(timeout: PROGRESS_TIMEOUT) do |http|
      req = Net::HTTP::Get.new("/transcribe-file/progress/#{meeting_id}")
      parse_response(http.request(req))
    end
  rescue SidecarError, TimeoutError, ConnectionError => e
    Rails.logger.debug { "[SidecarClient] progress poll failed: #{e.message}" }
    nil
  end

  # 이미 전사된 회의에 대해 STT 없이 화자분리만 재실행한다.
  # segments(입력 순서) 와 동일 순서로 speaker_label 이 채워진 결과를 돌려받는다.
  def diarize_file(file_path, meeting_id:, segments:, diarization_config: nil)
    body = { file_path: file_path, meeting_id: meeting_id, segments: segments }
    body[:diarization_config] = diarization_config if diarization_config
    post("/diarize-file", body, timeout: ENV.fetch("SIDECAR_DIARIZE_FILE_TIMEOUT", "1800").to_i)
  end

  # ── Speakers ──

  def get_speakers(meeting_id)
    get("/speakers?meeting_id=#{meeting_id}")
  end

  def rename_speaker(speaker_id, name, meeting_id)
    encoded_id = URI.encode_uri_component(speaker_id)
    put("/speakers/#{encoded_id}?meeting_id=#{meeting_id}", { name: name })
  end

  def reset_speakers(meeting_id)
    delete("/speakers?meeting_id=#{meeting_id}")
  end

  # 회의의 SpeakerDB 전체(임베딩 포함)를 조회한다. export 용.
  # 미등록 meeting_id 도 404 가 아니라 기본 상태({"next_num"=>1,"speakers"=>{},"names"=>{}})를 반환한다.
  def get_speaker_db(meeting_id)
    get("/speakers/db?meeting_id=#{meeting_id}")
  end

  # 회의의 SpeakerDB 전체를 payload 로 통째로 교체한다(병합 아님). import 용.
  def put_speaker_db(meeting_id, payload)
    put("/speakers/db?meeting_id=#{meeting_id}", payload)
  end

  # ── Embeddings ──

  # 텍스트 배열 → 임베딩 벡터 배열. folder-chat 의미검색용.
  def embed(texts)
    resp = post("/embed", { texts: Array(texts) },
                timeout: ENV.fetch("SIDECAR_EMBED_TIMEOUT", "120").to_i)
    resp["embeddings"]
  end

  # ── HuggingFace ──

  def get_hf_settings
    get("/settings/hf")
  end

  def update_hf_settings(hf_token)
    put("/settings/hf", { hf_token: hf_token })
  end

  private

  def get(path)
    with_connection do |http|
      req = Net::HTTP::Get.new(path)
      parse_response(http.request(req))
    end
  end

  def put(path, body)
    with_connection do |http|
      req = Net::HTTP::Put.new(path, "Content-Type" => "application/json")
      req.body = body.to_json
      parse_response(http.request(req))
    end
  end

  def delete(path)
    with_connection do |http|
      req = Net::HTTP::Delete.new(path)
      parse_response(http.request(req))
    end
  end

  def post(path, body, timeout: TIMEOUT)
    with_connection(timeout: timeout) do |http|
      req = Net::HTTP::Post.new(path, "Content-Type" => "application/json")
      req.body = body.to_json
      parse_response(http.request(req))
    end
  end

  def with_connection(timeout: TIMEOUT)
    http = Net::HTTP.new(@host, @port)
    http.open_timeout = timeout
    http.read_timeout = timeout
    http.keep_alive_timeout = 30
    http.start { |conn| yield conn }
  rescue Net::OpenTimeout, Net::ReadTimeout => e
    raise TimeoutError, "Sidecar request timed out: #{e.message}"
  rescue Errno::ECONNREFUSED, Errno::EHOSTUNREACH, SocketError => e
    raise ConnectionError, "Cannot connect to Sidecar: #{e.message}"
  end

  def parse_response(response)
    case response.code.to_i
    when 200..299
      JSON.parse(response.body)
    else
      body = JSON.parse(response.body) rescue {}
      detail = body["detail"] || body["error"] || response.body
      raise SidecarError, "#{response.code} #{detail}"
    end
  end
end
