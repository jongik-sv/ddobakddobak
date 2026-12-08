# frozen_string_literal: true
# STT 문맥 힌트 오프라인 A/B 평가용 평가셋 추출 (읽기 전용).
#
# 사용:
#   RAILS_ENV=production bin/rails runner script/stt_hint_eval_export.rb OUT.json [--n=20] [--force]
#   (N 은 ENV STT_HINT_EVAL_N 으로도 지정 가능, 기본 20)
#
# 안전: 연결 직후 PRAGMA query_only = ON — 어떤 쓰기도 DB 에서 거부된다.
#       녹음 중 회의가 있으면 --force 없이는 중단한다.

require "json"
require "set"

args  = ARGV.dup
force = !args.delete("--force").nil?
n_arg = args.find { |a| a.start_with?("--n=") }
args.delete(n_arg) if n_arg
n_limit = (n_arg ? n_arg.split("=", 2)[1] : ENV["STT_HINT_EVAL_N"] || "20").to_i
n_limit = 20 if n_limit <= 0
out_path = args.find { |a| !a.start_with?("--") }
abort "usage: rails runner script/stt_hint_eval_export.rb OUT.json [--n=20] [--force]" unless out_path

begin
  ActiveRecord::Base.connection.execute("PRAGMA query_only = ON")
rescue => e
  abort "PRAGMA query_only 설정 실패 — 중단: #{e.class}: #{e.message}"
end

recording_count = Meeting.where(status: "recording").count
if recording_count > 0 && !force
  abort "녹음 중 회의 #{recording_count}건 — 실서버 부하 방지를 위해 중단 (--force 로 무시 가능)"
end

WINDOW_PAD_MS = 60_000
MAX_WINDOWS = 5
RANDOM_WINDOWS = 3
RANDOM_LEN_MS = 120_000

def merge_windows(wins)
  merged = []
  wins.sort_by(&:first).each do |s, e|
    if merged.any? && s <= merged.last[1]
      merged.last[1] = [merged.last[1], e].max
    else
      merged << [s, e]
    end
  end
  merged
end

def human_text_for(meeting)
  if defined?(SttTermLearningRun)
    run = meeting.stt_term_learning_runs.where.not(human_text: [nil, ""]).order(id: :desc).first
    return run.human_text if run
  end
  s = meeting.summaries.where.not(notes_markdown: [nil, ""]).order(id: :desc).first
  s&.notes_markdown.to_s
end

def eval_windows(meeting, pairs)
  segs = meeting.transcripts.order(:started_at_ms).to_a
  return [] if segs.empty?
  needles = pairs.flat_map { |p| [p[:from], p[:to]] }.map(&:to_s).reject { |t| t.length < 2 }.map(&:downcase).uniq
  hit = segs.select { |t| c = t.content.to_s.downcase; needles.any? { |nd| c.include?(nd) } }
  wins = hit.map { |t| [[t.started_at_ms - WINDOW_PAD_MS, 0].max, t.ended_at_ms + WINDOW_PAD_MS] }
  wins = merge_windows(wins).first(MAX_WINDOWS)
  if wins.empty?
    total = segs.map(&:ended_at_ms).max
    rng = Random.new(meeting.id)
    wins = Array.new(RANDOM_WINDOWS) do
      start = total > RANDOM_LEN_MS ? rng.rand(0..(total - RANDOM_LEN_MS)) : 0
      [start, [start + RANDOM_LEN_MS, total].min]
    end
    wins = merge_windows(wins)
  end
  wins.map { |s, e| { start_ms: s, end_ms: e } }
end

meetings = []
Meeting.where.not(audio_file_path: [nil, ""]).order(id: :desc).each do |m|
  break if meetings.size >= n_limit
  next unless File.exist?(m.audio_file_path)
  pairs = GlossaryResolver.for(m).select { |g| g[:match_type] == "literal" }
                          .map { |g| { from: g[:from], to: g[:to] } }
  next if pairs.empty?
  windows = eval_windows(m, pairs)
  next if windows.empty?
  meetings << {
    meeting_id: m.id,
    audio_path: m.audio_file_path,
    hints: {
      none: nil,
      "50" => SttContextHintBuilder.build(m, max_terms: 50),
      "100" => SttContextHintBuilder.build(m, max_terms: 100),
      all: SttContextHintBuilder.build(m, max_terms: nil)
    },
    terms: SttContextHintBuilder.terms(m),
    glossary_pairs: pairs,
    human_summary: human_text_for(m),
    windows: windows
  }
end

payload = {
  generated_at: Time.now.utc.iso8601,
  recording_meetings_at_export: recording_count,
  forced: force,
  meetings: meetings
}
File.write(out_path, JSON.pretty_generate(payload))
puts "meetings=#{meetings.size} recording_at_export=#{recording_count} -> #{out_path}"
