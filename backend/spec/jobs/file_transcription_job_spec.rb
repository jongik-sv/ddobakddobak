require "rails_helper"

RSpec.describe FileTranscriptionJob, type: :job do
  let(:creator) { create(:user, language_mode: "multi", selected_languages: "ko,en") }
  let(:meeting) { create(:meeting, creator: creator, status: "transcribing") }

  let(:sidecar) { instance_double(SidecarClient) }

  before do
    allow_any_instance_of(described_class).to receive(:convert_to_pcm).and_return("/tmp/x_pcm.raw")
    allow(File).to receive(:exist?).and_return(true)
    allow(File).to receive(:delete)
    allow(SidecarClient).to receive(:new).and_return(sidecar)
    allow(sidecar).to receive(:transcribe_file).and_return({ "segments" => [] })
    allow(sidecar).to receive(:get_speakers).and_return({ "speakers" => [] })
    allow(sidecar).to receive(:get_transcribe_progress).and_return(nil)
    allow_any_instance_of(described_class).to receive(:generate_summary)
  end

  it "passes the meeting creator's language config to the sidecar, not ENV" do
    ENV["SELECTED_LANGUAGES"] = "ja"
    ENV["LANGUAGE_MODE"] = "single"

    expect(sidecar).to receive(:transcribe_file).with(
      anything,
      hash_including(languages: %w[ko en], mode: "multi")
    ).and_return({ "segments" => [] })

    described_class.perform_now(meeting.id)
  ensure
    ENV.delete("SELECTED_LANGUAGES")
    ENV.delete("LANGUAGE_MODE")
  end

  it "빌더의 context_hint 를 sidecar 로 넘긴다" do
    allow(SttContextHintBuilder).to receive(:build).with(meeting).and_return("가나, 다라")
    expect(sidecar).to receive(:transcribe_file).with(
      anything, hash_including(context_hint: "가나, 다라")
    ).and_return({ "segments" => [] })

    described_class.perform_now(meeting.id)
  end

  it "힌트가 비활성(nil)이면 context_hint: nil 로 넘긴다" do
    allow(SttContextHintBuilder).to receive(:build).and_return(nil)
    expect(sidecar).to receive(:transcribe_file).with(
      anything, hash_including(context_hint: nil)
    ).and_return({ "segments" => [] })

    described_class.perform_now(meeting.id)
  end

  it "빌더가 예외를 던져도 전사는 진행한다" do
    allow(SttContextHintBuilder).to receive(:build).and_raise(StandardError, "boom")
    expect(sidecar).to receive(:transcribe_file).with(
      anything, hash_including(context_hint: nil)
    ).and_return({ "segments" => [] })

    described_class.perform_now(meeting.id)
  end

  it "재생성 후 SpeakerDB 이름(name != id)만 speaker_name으로 재적용한다" do
    allow(sidecar).to receive(:transcribe_file).and_return({
      "segments" => [
        { "text" => "안녕하세요", "speaker_label" => "화자 1", "started_at_ms" => 0, "ended_at_ms" => 1000 },
        { "text" => "반갑습니다", "speaker_label" => "화자 2", "started_at_ms" => 1000, "ended_at_ms" => 2000 }
      ]
    })
    allow(sidecar).to receive(:get_speakers).with(meeting.id).and_return({
      "speakers" => [
        { "id" => "화자 1", "name" => "앨리스" },
        { "id" => "화자 2", "name" => "화자 2" }
      ]
    })

    described_class.perform_now(meeting.id)

    expect(meeting.transcripts.find_by(speaker_label: "화자 1").speaker_name).to eq("앨리스")
    expect(meeting.transcripts.find_by(speaker_label: "화자 2").speaker_name).to be_nil
  end

  it "get_speakers 실패 시에도 잡은 정상 완료한다 (이름 미적용)" do
    allow(sidecar).to receive(:transcribe_file).and_return({
      "segments" => [
        { "text" => "안녕하세요", "speaker_label" => "화자 1", "started_at_ms" => 0, "ended_at_ms" => 1000 }
      ]
    })
    allow(sidecar).to receive(:get_speakers)
      .and_raise(SidecarClient::ConnectionError, "down")

    described_class.perform_now(meeting.id)

    expect(meeting.reload.status).to eq("completed")
    expect(meeting.transcripts.first.speaker_name).to be_nil
  end

  describe "STT 폴링 진행률" do
    let(:job) { described_class.new }

    it "processed/total 을 5~90% 로 선형 매핑한다" do
      expect(job.send(:stt_poll_percent, 0, 1000)).to eq(5)
      expect(job.send(:stt_poll_percent, 1000, 1000)).to eq(90)
      expect(job.send(:stt_poll_percent, 500, 1000)).to eq(48) # 5 + 0.5*85 = 47.5 → 48
      expect(job.send(:stt_poll_percent, 100, 0)).to eq(5)     # total 0 → 최소
    end

    it "경과 시간을 표기한다 (10% 미만이면 잔여 없음)" do
      # pct = 5 + 1000/100000*85 ≈ 6 (<10) → 잔여 미표기
      msg = job.send(:stt_poll_message, 6, 90, 1000, 100000)
      expect(msg).to eq("음성 인식 중… 경과 1:30")
    end

    it "10% 이상이면 경과 + 잔여(추정)를 표기한다" do
      # elapsed 60s, processed 50%/total → 잔여 = 60*(1-0.5)/0.5 = 60s, pct=48(≥10)
      msg = job.send(:stt_poll_message, 48, 60, 5000, 10000)
      expect(msg).to eq("음성 인식 중… 경과 1:00 · 잔여 ~1:00")
    end

    it "format_hms: 1시간 이상은 H:MM:SS, 음수는 0:00" do
      expect(job.send(:format_hms, 90)).to eq("1:30")
      expect(job.send(:format_hms, 3661)).to eq("1:01:01")
      expect(job.send(:format_hms, -5)).to eq("0:00")
    end

    it "전사 중 진행률을 broadcast 한다" do
      allow(sidecar).to receive(:get_transcribe_progress).with(meeting.id)
        .and_return({ "processed_ms" => 5000, "total_ms" => 10000 })
      allow(sidecar).to receive(:transcribe_file) { sleep 0.1; { "segments" => [] } }

      broadcasts = []
      allow(ActionCable.server).to receive(:broadcast) { |_ch, msg| broadcasts << msg }

      described_class.perform_now(meeting.id)

      prog = broadcasts.select { |m| m[:type] == "transcription_progress" && m[:message].to_s.include?("음성 인식 중") }
      expect(prog).not_to be_empty
      expect(prog.first[:progress]).to eq(48)
    end

    it "phase=post(화자분리·후처리) 중엔 90%로 안내한다" do
      allow(sidecar).to receive(:get_transcribe_progress).with(meeting.id)
        .and_return({ "phase" => "post", "processed_ms" => 10000, "total_ms" => 10000 })
      allow(sidecar).to receive(:transcribe_file) { sleep 0.1; { "segments" => [] } }

      broadcasts = []
      allow(ActionCable.server).to receive(:broadcast) { |_ch, msg| broadcasts << msg }

      described_class.perform_now(meeting.id)

      post = broadcasts.select { |m| m[:type] == "transcription_progress" && m[:message].to_s.include?("화자 분리") }
      expect(post).not_to be_empty
      expect(post.first[:progress]).to eq(90)
    end
  end

  describe "EmbedBackfillJob enqueue (reconcile_embeddings!)" do
    include ActiveJob::TestHelper

    it "perform 완료 후 EmbedBackfillJob이 meeting_id로 enqueue된다" do
      expect {
        described_class.perform_now(meeting.id)
      }.to have_enqueued_job(EmbedBackfillJob).with(meeting_id: meeting.id)
    end
  end

  context "화자분리 ON" do
    before do
      allow(AppSettings).to receive(:diarization_config).and_return({ "enable" => true, "clustering_threshold" => 0.6 })
    end

    it "화자분리 ON 이어도 요약을 생성하고 completed로 만든다" do
      expect_any_instance_of(described_class).to receive(:generate_summary)
      described_class.perform_now(meeting.id)
      expect(meeting.reload.status).to eq("completed")
    end

    [true, false].each do |legacy_arg|
      it "구 큐 잡의 force_summary=#{legacy_arg} 인자와 무관하게 요약을 생성한다" do
        expect_any_instance_of(described_class).to receive(:generate_summary)
        described_class.perform_now(meeting.id, legacy_arg)
      end
    end

    it "expected_participants가 있으면 diarization_config에 expected_speakers로 넣어 보낸다" do
      meeting.update!(expected_participants: 5)
      expect(sidecar).to receive(:transcribe_file)
        .with(anything, hash_including(diarization_config: hash_including("expected_speakers" => 5, "enable" => true)))
        .and_return({ "segments" => [] })
      described_class.perform_now(meeting.id)
    end
  end

  # 파일 전사 경유 final 요약도 summary_error 라이프사이클에 참여한다 —
  # 성공 저장 시 이전 실패 기록 클리어(재전사 후 오탐 배지 방지), 실패 시 영속 기록.
  describe "#generate_summary — summary_error 라이프사이클" do
    let(:llm) { instance_double(LlmService) }

    before do
      # 상단 before 의 generate_summary 스텁을 원복해 실제 구현을 검증한다
      allow_any_instance_of(described_class).to receive(:generate_summary).and_call_original
      allow(LlmService).to receive(:new).and_return(llm)
      create(:transcript, meeting: meeting, sequence_number: 1, content: "발화", applied_to_minutes: false)
    end

    it "성공 저장 시 이전 summary_error 를 클리어한다 (재전사 후 오탐 배지 잔존 방지)" do
      meeting.update_columns(summary_error_message: "이전 실패", summary_error_at: Time.current)
      allow(llm).to receive(:refine_notes)
        .and_return({ "notes_markdown" => "## 회의록", "ok" => true })

      described_class.new.send(:generate_summary, meeting)

      expect(meeting.reload.summary_error_message).to be_nil
      expect(meeting.summary_error_at).to be_nil
      expect(meeting.summaries.find_by(summary_type: "final").notes_markdown).to eq("## 회의록")
      expect(meeting.transcripts.where(applied_to_minutes: false).count).to eq(0)
    end

    it "업로드 final 요약 저장 시 ai_notes_markdown 도 기록" do
      allow(llm).to receive(:refine_notes)
        .and_return({ "notes_markdown" => "## AI 원본", "ok" => true })

      described_class.new.send(:generate_summary, meeting)

      s = meeting.summaries.find_by(summary_type: "final")
      expect(s.ai_notes_markdown).to eq("## AI 원본")
      expect(s.ai_generated_at).to be_present
    end

    it "실패(ok:false) 시 summary_error 를 영속 기록하고 요약을 저장하지 않는다" do
      allow(llm).to receive(:refine_notes)
        .and_return({ "notes_markdown" => "", "ok" => false, "error" => "요약 생성 중 오류가 발생했습니다" })

      described_class.new.send(:generate_summary, meeting)

      expect(meeting.reload.summary_error_message).to include("오류가 발생했습니다")
      expect(meeting.summary_error_at).to be_present
      expect(meeting.summaries.find_by(summary_type: "final")).to be_nil
      expect(meeting.transcripts.where(applied_to_minutes: false).count).to eq(1)
    end

    it "ok:true 인데 notes 가 비면 하드 실패로 영속 기록한다" do
      allow(llm).to receive(:refine_notes)
        .and_return({ "notes_markdown" => "", "ok" => true })

      described_class.new.send(:generate_summary, meeting)

      expect(meeting.reload.summary_error_message).to include("비어 있습니다")
      expect(meeting.summary_error_at).to be_present
    end
  end
end
