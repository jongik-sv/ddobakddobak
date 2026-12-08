class FileTranscriptionJob < ApplicationJob
  include PcmConvertible
  queue_as :file_transcription

  POLL_INTERVAL_SEC = 2
  STT_PROGRESS_MIN = 5
  STT_PROGRESS_MAX = 90
  STT_ETA_MIN_PERCENT = 10  # 진행률이 이 % 이상일 때만 완료 추정(잔여) 표기 — 초반 과대추정 회피

  # force_summary: 구 큐 잡 호환용 인자 — 무시한다. 화자분리 ON/OFF 와 무관하게 항상 요약까지 생성.
  def perform(meeting_id, _force_summary = false)
    meeting = Meeting.find_by(id: meeting_id)
    return unless meeting&.transcribing?

    channel = meeting.transcription_stream

    # 1. ffmpeg로 원본 → raw PCM 16kHz mono 변환
    pcm_path = convert_to_pcm(meeting)
    broadcast_progress(channel, 5, "음성 파일 변환 완료")

    # 2. Sidecar /transcribe-file 호출 (회의 생성자의 개인 언어 설정 + 청크 분할 시간 전달)
    lang = meeting.creator&.effective_language_config || ::User.server_default_language_config
    languages = lang[:languages]
    mode = lang[:mode]
    file_chunk_sec = ENV.fetch("AUDIO_FILE_CHUNK_SEC", "30").to_i
    diarization_config = AppSettings.diarization_config
    if meeting.expected_participants.present?
      diarization_config["expected_speakers"] = meeting.expected_participants
    end
    result = with_stt_progress_poller(meeting, channel) do
      SidecarClient.new.transcribe_file(
        pcm_path,
        meeting_id: meeting.id,
        languages: languages,
        mode: mode,
        file_chunk_sec: file_chunk_sec,
        diarization_config: diarization_config,
        context_hint: context_hint_for(meeting)
      )
    end
    broadcast_progress(channel, 90, "음성 인식 완료")

    # 3. Transcript 레코드 일괄 생성
    store_transcripts(meeting, result["segments"])
    apply_speaker_names(meeting)
    apply_glossary_corrections(meeting)
    broadcast_progress(channel, 93, "트랜스크립트 저장 완료")

    # 4. AI 회의록 생성 (final 모드) — 화자분리 ON 이어도 항상 생성
    broadcast_progress(channel, 95, "AI 회의록(요약) 생성 중…")
    generate_summary(meeting)
    broadcast_progress(channel, 99, "AI 회의록 생성 완료")

    # 6. 완료 — 실제 사용된 배치 STT 엔진을 회의 정보에 기록(sidecar resolve 결과)
    meeting.update!(
      status: :completed,
      transcription_progress: 100,
      ended_at: Time.current,
      stt_engine: result["engine"]
    )
    # 전사 content 확정 — 라이브 밖에서 임베딩 일괄 reconcile(재STT 새 전사 포함).
    meeting.reconcile_embeddings!
    ActionCable.server.broadcast(channel, {
      type: "file_transcription_complete",
      meeting_id: meeting.id
    })

    # 임시 PCM 파일 정리
    File.delete(pcm_path) if pcm_path && File.exist?(pcm_path)

    Rails.logger.info "[FileTranscriptionJob] meeting=#{meeting.id} 완료"
  rescue => e
    Rails.logger.error "[FileTranscriptionJob] meeting=#{meeting_id} error=#{e.class}: #{e.message}"
    if meeting
      meeting.update(status: :pending, transcription_progress: 0)
      ActionCable.server.broadcast(meeting.transcription_stream, {
        type: "file_transcription_error",
        error: e.message
      })
    end
  end

  private

  # 힌트 실패가 전사를 막지 않는다 — 예외는 로그 후 nil(힌트 없음).
  def context_hint_for(meeting)
    SttContextHintBuilder.build(meeting)
  rescue StandardError => e
    Rails.logger.warn "[FileTranscriptionJob] STT 컨텍스트 힌트 생성 실패 meeting=#{meeting.id}: #{e.class}: #{e.message}"
    nil
  end

  # 블로킹 transcribe_file 동안 sidecar 진행 레지스트리를 폴링해 5~90% 를 broadcast 한다.
  # 폴러 스레드는 HTTP 폴링 + ActionCable broadcast 만 수행(ActiveRecord 미접근 → 스레드 안전).
  def with_stt_progress_poller(meeting, channel)
    stop = false
    started = Process.clock_gettime(Process::CLOCK_MONOTONIC)
    poller = Thread.new do
      client = SidecarClient.new
      until stop
        prog = client.get_transcribe_progress(meeting.id)
        if prog
          total = prog["total_ms"].to_i
          if prog["phase"] == "post"
            # STT 끝, 화자분리·후처리 중 — 90% 고정 + 안내(진행바 정지 방지)
            broadcast_progress(channel, STT_PROGRESS_MAX, "화자 분리·후처리 중…")
          elsif total.positive?
            processed = prog["processed_ms"].to_i
            pct = stt_poll_percent(processed, total)
            elapsed = Process.clock_gettime(Process::CLOCK_MONOTONIC) - started
            broadcast_progress(channel, pct, stt_poll_message(pct, elapsed, processed, total))
          end
        end
        break if stop
        sleep POLL_INTERVAL_SEC
      end
    rescue => e
      Rails.logger.debug { "[FileTranscriptionJob] STT poller 종료: #{e.class}: #{e.message}" }
    end

    yield
  ensure
    stop = true
    if poller
      poller.kill
      poller.join
    end
  end

  def stt_poll_percent(processed_ms, total_ms)
    return STT_PROGRESS_MIN if total_ms.to_i <= 0

    span = STT_PROGRESS_MAX - STT_PROGRESS_MIN
    (STT_PROGRESS_MIN + processed_ms.to_f / total_ms * span).round.clamp(STT_PROGRESS_MIN, STT_PROGRESS_MAX)
  end

  # 경과(벽시계) + 완료 추정(잔여). 잔여는 진행률이 STT_ETA_MIN_PERCENT 이상일 때만(초반 과대추정 회피).
  def stt_poll_message(percent, elapsed_s, processed_ms, total_ms)
    msg = "음성 인식 중… 경과 #{format_hms(elapsed_s)}"
    if percent >= STT_ETA_MIN_PERCENT && processed_ms.to_i.positive? && total_ms.to_i.positive?
      frac = processed_ms.to_f / total_ms
      remaining = elapsed_s * (1 - frac) / frac
      msg += " · 잔여 ~#{format_hms(remaining)}"
    end
    msg
  end

  # 초 → "M:SS" (1시간 이상이면 "H:MM:SS"). 음수는 0:00.
  def format_hms(seconds)
    s = seconds.to_f.round
    s = 0 if s.negative?
    h = s / 3600
    m = (s % 3600) / 60
    sec = s % 60
    h.positive? ? format("%d:%02d:%02d", h, m, sec) : format("%d:%02d", m, sec)
  end

  def store_transcripts(meeting, segments)
    return if segments.blank?

    # 한 트랜잭션으로 묶어 SQLite 커밋/fsync를 N→1로 줄인다.
    # 콜백(FTS upsert)·검증·sequence 순서는 그대로 — 결과셋 동일, 에러 시 부분저장 대신 롤백.
    Transcript.transaction do
      segments.each_with_index do |seg, idx|
        meeting.transcripts.create!(
          content: seg["text"],
          speaker_label: seg["speaker_label"] || "화자 1",
          started_at_ms: seg["started_at_ms"],
          ended_at_ms: seg["ended_at_ms"],
          sequence_number: idx + 1,
          applied_to_minutes: false
        )
      end
    end
  end

  # SpeakerDB names 맵을 비정규화 사본(speaker_name)으로 재적용한다.
  # name == id 는 "이름 미설정" — 복사하지 않는다. 실패해도 잡은 계속 진행.
  def apply_speaker_names(meeting)
    speakers = SidecarClient.new.get_speakers(meeting.id)["speakers"]
    return if speakers.blank?

    speakers.each do |sp|
      next if sp["name"].blank? || sp["name"] == sp["id"]
      meeting.transcripts.where(speaker_label: sp["id"]).update_all(speaker_name: sp["name"])
    end
  rescue SidecarClient::SidecarError, SidecarClient::ConnectionError, SidecarClient::TimeoutError => e
    Rails.logger.warn "[FileTranscriptionJob] meeting=#{meeting.id} speaker_name 재적용 실패: #{e.message}"
  end

  # 폴더/회의 오타사전을 트랜스크립트에 자동 재적용(요약 생성 전). 실패해도 전사는 진행.
  def apply_glossary_corrections(meeting)
    entries = GlossaryResolver.for(meeting)
    return if entries.empty?
    count = MeetingGlossaryApplier.new(meeting, entries).apply_transcripts!
    Rails.logger.info("[FileTranscriptionJob] glossary applied meeting=#{meeting.id} changed=#{count}")
  rescue => e
    Rails.logger.warn("[FileTranscriptionJob] glossary skip meeting=#{meeting.id} err=#{e.class}: #{e.message}")
  end

  def generate_summary(meeting)
    transcripts = meeting.transcripts.order(:sequence_number)
    return if transcripts.empty?

    payload = Transcript.to_sidecar_payload(transcripts)

    llm = LlmService.new(llm_config: meeting.creator&.effective_llm_config)
    result = llm.refine_notes(
      "", payload,
      meeting_title: meeting.title,
      meeting_type: meeting.meeting_type,
      sections_prompt: PromptTemplate.sections_prompt_for(meeting.meeting_type),
      attendees: meeting.attendees,
      verbosity: meeting.summary_verbosity,
      chronological: !meeting.summary_restructure, # 증분 선택 업로드 = 시간 흐름 요약
      domain_reference: DomainReferenceBuilder.build(meeting),
      custom_prompt: meeting.summary_custom_prompt
    )
    notes_markdown = result["notes_markdown"]

    if result["ok"] && notes_markdown.present?
      # 학습된 쌍 확정 치환(MeetingSummarizationJob final 과 동일 헬퍼). 여기선 학습 run 대기를 하지 않는다 —
      # STT 재생성은 전사를 새로 만들어 요약을 다시 쓰는 경로라, 대기하려면 전사 단계 전체를 미뤄야 하고
      # 이미 도메인 파일에 반영된 학습분은 치환·교정 힌트로 적용된다(진행 중 run 분은 후속 학습에서 반영).
      learned_applier = SttTermLearning::LearnedPairApplier.build_for(meeting)
      notes_markdown = learned_applier.apply_text(notes_markdown) if learned_applier
      stt_learning_snapshot_before_overwrite(meeting)
      summary = meeting.summaries.find_or_initialize_by(summary_type: "final")
      summary.write_ai_final!(notes_markdown)
      learned_applier&.apply_other_columns_safely!(summary)
      # 성공 저장 — 재전사 이전의 실패 기록이 남아 오탐 배지가 되지 않게 클리어
      # (MeetingSummarizationJob final 과 동일한 summary_error 라이프사이클).
      meeting.clear_summary_error!
      meeting.transcripts.update_all(applied_to_minutes: true)
    else
      # 파일 전사 경유 final 실패도 영속 기록 — meeting_json 배지로 새로고침 후에도 레포트.
      error = if result["ok"]
        "요약 결과가 비어 있습니다"
      else
        result["error"].presence || "요약 생성에 실패했습니다"
      end
      meeting.record_summary_error!(error)
      Rails.logger.warn "[FileTranscriptionJob] meeting=#{meeting.id} 요약 실패: #{error}"
    end
  end

  def broadcast_progress(channel, percent, message = nil)
    ActionCable.server.broadcast(channel, {
      type: "transcription_progress",
      progress: percent,
      message: message
    })
  end

  # STT 용어 학습(스펙 §5.1): AI final 이 기존 final 행(사람 편집본)을 덮어쓰기 직전 pre_overwrite 스냅샷.
  # 학습 쪽 실패는 AI 저장을 막지 않는다 — 로그만 남긴다.
  def stt_learning_snapshot_before_overwrite(meeting)
    SttTermLearning::Snapshot.before_overwrite!(meeting)
  rescue => e
    Rails.logger.error "[FileTranscriptionJob] STT 학습 스냅샷 실패 meeting=#{meeting&.id}: #{e.class}: #{e.message}"
    nil
  end
end
