# STT 컨텍스트 힌트 — 회의의 용어(정답 표기)만 모아 sidecar STT 에 넘길 "용어1, 용어2, …" 문자열을 만든다.
# 우선순위: 용어집 literal(to) → stt_auto 도메인 파일 용어 → 나머지 도메인 파일 용어.
# 오인식(mispronunciations)·설명은 넣지 않는다. regex 항목은 to 에 역참조가 있을 수 있어 제외.
# 개수 상한은 ENV STT_CONTEXT_HINT_MAX_TERMS (기본 "50" — 2026-12-08 오프라인 A/B 결과, "0"=비활성,
# "all"=무제한, N=앞 N개). A/B: Qwen 오인식 33→8·정답 30→96(상한 50이 100·전체보다 우수).
class SttContextHintBuilder
  MAX_CHARS = 2000
  MIN_LEN = 2
  MAX_LEN = 40
  CACHE_TTL = 60.seconds
  SEPARATOR = ", ".freeze
  DEFAULT_MAX_TERMS = "50"
  VARIANT_PARENS = /\s*[(（][^()（）]*[·・][^()（）]*[)）]/

  class << self
    # 정규화·중복 제거된 전체 용어(상한 없음).
    def terms(meeting)
      seen = {}
      result = []
      collect(meeting).each do |raw|
        term = raw.to_s.strip.gsub(/\s+/, " ")
        # "압연(압영·아변)"처럼 괄호 안 오인식 변형 목록은 떼어낸다(틀린 표기로 편향 방지).
        term = term.gsub(VARIANT_PARENS, "").strip
        # 괄호 밖에 남은 "·" = 설명 조각("회의록엔 2EGL·3ECL로 전사됨") — 용어가 아니므로 제외.
        next if term.match?(/[·・]/)
        next if term.length < MIN_LEN || term.length > MAX_LEN
        key = term.downcase.delete(" ")
        next if seen[key]
        seen[key] = true
        result << term
      end
      result
    end

    def build(meeting, max_terms: :env)
      if max_terms == :env
        cap = env_cap
        return nil if cap == 0
        cache_key = "stt_hint:v1:#{meeting.id}:#{cap.nil? ? 'all' : cap}"
        Rails.cache.fetch(cache_key, expires_in: CACHE_TTL) { compose(meeting, cap) }
      else
        compose(meeting, max_terms)
      end
    end

    private

    # 0 → 비활성, nil → 무제한, N → 개수 상한
    def env_cap
      raw = ENV.fetch("STT_CONTEXT_HINT_MAX_TERMS", DEFAULT_MAX_TERMS).to_s.strip.downcase
      return nil if raw == "all"
      n = Integer(raw, exception: false)
      n && n >= 0 ? n : 0
    end

    def compose(meeting, cap)
      list = terms(meeting)
      list = list.first(cap) if cap
      out = []
      len = 0
      list.each do |t|
        add = out.empty? ? t.length : SEPARATOR.length + t.length
        break if len + add > MAX_CHARS
        out << t
        len += add
      end
      out.empty? ? nil : out.join(SEPARATOR)
    end

    def collect(meeting)
      list = GlossaryResolver.for(meeting)
                             .select { |e| e[:match_type] == "literal" }
                             .map { |e| e[:to] }
      files = meeting.effective_domain_files.map { |h| h[:file] }
      auto, other = files.partition(&:stt_auto?)
      (auto + other).each do |file|
        list.concat(DomainFile.parse_terms(file.content).map { |t| t[:term] })
      end
      list
    end
  end
end
