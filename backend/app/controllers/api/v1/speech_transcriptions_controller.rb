module Api
  module V1
    # 챗 입력용 음성 받아쓰기. 음성과 결과 글·용어는 저장하지도 로그에 남기지도 않는다.
    class SpeechTranscriptionsController < ApplicationController
      include MeetingLookup

      before_action :authenticate_user!
      before_action :set_hint_meeting

      BYTES_PER_SECOND = 16_000 * 2 # PCM16 16kHz mono
      MAX_BYTES = 60 * BYTES_PER_SECOND
      MAX_BASE64 = (MAX_BYTES + 2) / 3 * 4
      SILENCE_PEAK = 300 # Int16 최댓값이 이보다 작으면 무음 — STT 가 말을 지어낸다. 글 내용으로는 거르지 않는다
      MAX_TERMS = 30 # 화면에서 보내는 용어(열·조건·버튼 이름) 개수
      MAX_HINT_CHARS = 4000 # sidecar context_hint 상한
      RETRY_WITHIN_SECONDS = 10 # 첫 번째가 이보다 오래 걸리면 다시 부르지 않는다(화면 제한 45초)

      def create
        encoded = params[:audio]
        return bad_request("audio required") unless encoded.is_a?(String) && encoded.present?
        return too_long if encoded.bytesize > MAX_BASE64

        pcm = decode(encoded)
        return bad_request("audio must be base64 PCM16") if pcm.nil? || pcm.bytesize.odd?
        return too_long if pcm.bytesize > MAX_BYTES
        return render(json: { text: "" }) if silent?(pcm)

        render json: { text: transcribe(Base64.strict_encode64(pad(pcm)), context_hint) }
      rescue SidecarClient::TimeoutError
        render json: { error: "음성 인식 시간이 초과되었습니다" }, status: :gateway_timeout
      rescue SidecarClient::SidecarError => e
        # 메시지에는 요청 본문이 섞일 수 있어 종류만 남긴다
        Rails.logger.warn("[SpeechTranscriptions] sidecar 오류: #{e.class}")
        render json: { error: "음성 인식 서버를 사용할 수 없습니다" }, status: :service_unavailable
      end

      private

      # meeting_id 는 선택. 있으면 읽기 권한을 확인한다(없음 404, 권한 없음 403).
      def set_hint_meeting
        id = params[:meeting_id]
        return if id.blank?
        return bad_request("meeting_id must be an integer") unless id.to_s.match?(/\A\d+\z/)

        set_meeting
      end

      # 힌트 때문에 결과가 비면 힌트 없이 한 번 더 — sidecar 의 되읽기 필터(is_hint_echo)는
      # "상품유형, 주문수량, 반품수량 빼 줘"처럼 용어를 나열한 진짜 명령도 버린다.
      def transcribe(encoded, hint)
        client = SidecarClient.new
        options = { languages: [ "ko" ], mode: "single" }
        if hint
          started = Process.clock_gettime(Process::CLOCK_MONOTONIC)
          text = join_text(client.transcribe(encoded, **options, context_hint: hint)["segments"])
          return text if text.present? || Process.clock_gettime(Process::CLOCK_MONOTONIC) - started > RETRY_WITHIN_SECONDS
        end
        join_text(client.transcribe(encoded, **options)["segments"])
      end

      # 화면 용어를 앞에, 회의의 학습 용어를 뒤에. 용어가 하나도 없으면 nil.
      def context_hint
        seen = {}
        hint = +""
        (screen_terms + learned_terms).each do |term|
          key = term.downcase.delete(" ")
          next if seen[key]

          part = hint.empty? ? term : SttContextHintBuilder::SEPARATOR + term
          break if hint.length + part.length > MAX_HINT_CHARS

          seen[key] = true
          hint << part
        end
        hint.presence
      end

      # 형식이 틀린 항목은 버린다(받아쓰기는 계속). 쉼표는 힌트의 구분자라 공백으로 바꾼다.
      def screen_terms
        raw = params[:terms]
        return [] unless raw.is_a?(Array)

        raw.grep(String)
           .map { |t| t.scrub("").tr(",", " ").split.join(" ") }
           .select { |t| t.length.between?(SttContextHintBuilder::MIN_LEN, SttContextHintBuilder::MAX_LEN) }
           .uniq { |t| t.downcase.delete(" ") }
           .first(MAX_TERMS)
      end

      def learned_terms
        return [] unless @meeting

        SttContextHintBuilder.build(@meeting).to_s.split(SttContextHintBuilder::SEPARATOR)
      rescue StandardError => e
        Rails.logger.warn("[SpeechTranscriptions] 용어 힌트 생성 실패: #{e.class}")
        []
      end

      def decode(encoded)
        Base64.strict_decode64(encoded)
      rescue ArgumentError
        nil
      end

      # sidecar 는 min_chunk_sec 보다 짧은 음성을 빈 결과로 버린다. 서버마다 값이 달라 여기서 맞춘다.
      def pad(pcm)
        seconds = ENV["AUDIO_MIN_CHUNK_SEC"].presence&.to_f || 2.0
        minimum = [ (seconds * 16_000).ceil * 2, MAX_BYTES ].min
        pcm.ljust(minimum, "\0".b)
      end

      def silent?(pcm)
        pcm.unpack("s<*").all? { |s| s.abs < SILENCE_PEAK }
      end

      def join_text(segments)
        Array(segments)
          .map { |s| s["text"].to_s.strip }
          .reject(&:empty?)
          .join(" ")
      end

      def bad_request(message)
        render json: { error: message }, status: :bad_request
      end

      def too_long
        render json: { error: "음성은 60초까지입니다" }, status: :content_too_large
      end
    end
  end
end
