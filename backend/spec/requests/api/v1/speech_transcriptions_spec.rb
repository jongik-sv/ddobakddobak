require "rails_helper"

RSpec.describe "Api::V1::SpeechTranscriptions", type: :request do
  let(:path) { "/api/v1/speech/transcriptions" }
  let(:sidecar) { instance_double(SidecarClient) }
  let(:voice) { Base64.strict_encode64(([ 3000, -3000 ] * 16_000).pack("s<*")) }

  before { allow(SidecarClient).to receive(:new).and_return(sidecar) }

  # settings.yaml 이 있는 PC 에서도 같은 값으로 시험한다
  around do |example|
    before = ENV["AUDIO_MIN_CHUNK_SEC"]
    ENV["AUDIO_MIN_CHUNK_SEC"] = "2"
    example.run
  ensure
    ENV["AUDIO_MIN_CHUNK_SEC"] = before
  end

  def segments(*texts) = { "segments" => texts.map { |t| { "text" => t } } }

  context "로그인한 사용자" do
    include_context "server mode"
    before { login_as(create(:user)) }

    it "sidecar 결과를 이어 붙여 돌려준다" do
      expect(sidecar).to receive(:transcribe).with(voice, languages: [ "ko" ], mode: "single")
        .and_return(segments("시안 만들어 줘.", " 주문 구분은 빼줘. "))
      post path, params: { audio: voice }, as: :json
      expect(response).to have_http_status(:ok)
      expect(response.parsed_body).to eq("text" => "시안 만들어 줘. 주문 구분은 빼줘.")
    end

    it "글 내용으로는 거르지 않는다" do
      allow(sidecar).to receive(:transcribe).and_return(segments("그렇죠.", "  "))
      post path, params: { audio: voice }, as: :json
      expect(response.parsed_body).to eq("text" => "그렇죠.")
    end

    it "무음은 sidecar 를 부르지 않는다" do
      expect(sidecar).not_to receive(:transcribe)
      post path, params: { audio: Base64.strict_encode64("\0" * 64_000) }, as: :json
      expect(response.parsed_body).to eq("text" => "")
    end

    it "sidecar 최소 길이(min_chunk_sec)보다 짧으면 뒤를 무음으로 채운다" do
      ENV["AUDIO_MIN_CHUNK_SEC"] = "3"
      sent = nil
      allow(sidecar).to receive(:transcribe) { |audio, **| sent = Base64.strict_decode64(audio); segments("네") }
      post path, params: { audio: voice }, as: :json
      expect(sent.bytesize).to eq(3 * 32_000)
      expect(sent).to start_with(Base64.strict_decode64(voice))
      expect(sent.byteslice(2 * 32_000..)).to eq("\0".b * 32_000)
    end

    it "60초를 넘으면 413" do
      expect(sidecar).not_to receive(:transcribe)
      post path, params: { audio: Base64.strict_encode64("\1" * (60 * 32_000 + 2)) }, as: :json
      expect(response).to have_http_status(:content_too_large)
    end

    it "audio 가 없거나 형식이 틀리면 400" do
      [ {}, { audio: "" }, { audio: "not base64!" }, { audio: Base64.strict_encode64("abc") }, { audio: [ "x" ] } ].each do |body|
        post path, params: body, as: :json
        expect(response).to have_http_status(:bad_request), body.inspect
      end
    end

    it "sidecar 오류는 503, 내용은 노출하지 않는다" do
      allow(sidecar).to receive(:transcribe).and_raise(SidecarClient::SidecarError, "422 #{voice}")
      post path, params: { audio: voice }, as: :json
      expect(response).to have_http_status(:service_unavailable)
      expect(response.body).not_to include(voice[0, 40])
    end

    it "sidecar 시간 초과는 504" do
      allow(sidecar).to receive(:transcribe).and_raise(SidecarClient::TimeoutError)
      post path, params: { audio: voice }, as: :json
      expect(response).to have_http_status(:gateway_timeout)
    end
  end

  context "용어 힌트" do
    include_context "server mode"
    let(:user) { create(:user) }
    let(:meeting) { create(:meeting, creator: user) }
    let(:opts) { { languages: [ "ko" ], mode: "single" } }

    before { login_as(user) }

    it "화면 용어를 학습 용어 앞에 붙이고 겹침을 없앤다" do
      allow(SttContextHintBuilder).to receive(:build).with(meeting).and_return("주문 구분, 출고 상태")
      expect(sidecar).to receive(:transcribe).with(voice, **opts, context_hint: "상품유형, 주문구분, 출고 상태")
        .and_return(segments("네"))
      post path, params: { audio: voice, meeting_id: meeting.id, terms: [ "상품유형", "주문구분" ] }, as: :json
      expect(response.parsed_body).to eq("text" => "네")
    end

    it "형식이 틀린 용어는 버리고 30개까지만 쓴다" do
      terms = [ 1, nil, "", "가", "나" * 41, "주문,\n수량", [ "x" ] ] + (1..40).map { |i| "용어#{i}" }
      expected = [ "주문 수량" ] + (1..29).map { |i| "용어#{i}" }
      expect(sidecar).to receive(:transcribe).with(voice, **opts, context_hint: expected.join(", "))
        .and_return(segments("네"))
      post path, params: { audio: voice, terms: terms }, as: :json
      expect(response).to have_http_status(:ok)
    end

    it "4000자를 넘기지 않는다" do
      allow(SttContextHintBuilder).to receive(:build).and_return((1..200).map { |i| "학습용어#{i}" + "가" * 30 }.join(", "))
      sent = nil
      allow(sidecar).to receive(:transcribe) do |_, **kwargs|
        sent = kwargs[:context_hint]
        segments("네")
      end
      post path, params: { audio: voice, meeting_id: meeting.id }, as: :json
      expect(sent.length).to be_between(3900, 4000)
    end

    it "힌트를 넣은 결과가 비면 힌트 없이 한 번 더" do
      expect(sidecar).to receive(:transcribe).with(voice, **opts, context_hint: "상품유형").ordered.and_return(segments)
      expect(sidecar).to receive(:transcribe).with(voice, **opts).ordered.and_return(segments("상품유형 빼 줘"))
      post path, params: { audio: voice, terms: [ "상품유형" ] }, as: :json
      expect(response.parsed_body).to eq("text" => "상품유형 빼 줘")
    end

    it "첫 번째가 오래 걸렸으면 다시 부르지 않고 빈 결과" do
      stub_const("Api::V1::SpeechTranscriptionsController::RETRY_WITHIN_SECONDS", 0)
      expect(sidecar).to receive(:transcribe).once.and_return(segments)
      post path, params: { audio: voice, terms: [ "상품유형" ] }, as: :json
      expect(response.parsed_body).to eq("text" => "")
    end

    it "힌트 만들기가 실패해도 받아쓴다" do
      allow(SttContextHintBuilder).to receive(:build).and_raise(RuntimeError, "boom")
      expect(sidecar).to receive(:transcribe).with(voice, **opts).once.and_return(segments("네"))
      post path, params: { audio: voice, meeting_id: meeting.id }, as: :json
      expect(response.parsed_body).to eq("text" => "네")
    end

    it "없는 회의·휴지통 회의는 404" do
      expect(sidecar).not_to receive(:transcribe)
      post path, params: { audio: voice, meeting_id: 0 }, as: :json
      expect(response).to have_http_status(:not_found)
      meeting.update_columns(deleted_at: Time.current)
      post path, params: { audio: voice, meeting_id: meeting.id }, as: :json
      expect(response).to have_http_status(:not_found)
    end

    it "읽기 권한이 없으면 403" do
      expect(sidecar).not_to receive(:transcribe)
      expect(SttContextHintBuilder).not_to receive(:build)
      post path, params: { audio: voice, meeting_id: create(:meeting).id }, as: :json
      expect(response).to have_http_status(:forbidden)
    end

    it "meeting_id 형식이 틀리면 400" do
      expect(sidecar).not_to receive(:transcribe)
      [ [ meeting.id ], "abc" ].each do |id|
        post path, params: { audio: voice, meeting_id: id }, as: :json
        expect(response).to have_http_status(:bad_request), id.inspect
      end
    end
  end

  context "로그인 없는 원격 요청" do
    include_context "server mode"

    it "401" do
      expect(sidecar).not_to receive(:transcribe)
      post path, params: { audio: voice }, as: :json, env: { "REMOTE_ADDR" => "10.0.0.9" }
      expect(response).to have_http_status(:unauthorized)
    end
  end

  it "audio·terms 파라미터는 로그에서 가려진다" do
    filter = ActiveSupport::ParameterFilter.new(Rails.application.config.filter_parameters)
    expect(filter.filter("audio" => "abc")["audio"]).to eq("[FILTERED]")
    nested = filter.filter("speech_transcription" => { "terms" => [ "주문" ] })
    expect(nested["speech_transcription"]["terms"]).to eq("[FILTERED]")
  end
end
