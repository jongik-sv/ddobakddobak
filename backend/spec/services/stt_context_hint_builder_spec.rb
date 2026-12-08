require "rails_helper"

RSpec.describe SttContextHintBuilder do
  let(:user) { create(:user) }
  let(:project) { create(:project, creator: user) }
  let(:meeting) { create(:meeting, project: project, creator: user) }

  def link(content, **attrs)
    file = create(:domain_file, creator: user, content: content, **attrs)
    DomainFileLink.create!(owner: meeting, domain_file: file)
    file
  end

  describe ".terms" do
    it "용어집 literal → stt_auto 파일 → 일반 파일 순서이고 regex는 건너뛴다" do
      meeting.glossary_entries.create!(from_text: "에스티티", to_text: "STT")
      meeting.glossary_entries.create!(from_text: "(\\d+)번", to_text: "No.\\1", match_type: "regex")
      link("- **일반용어**: 설명")
      link("- **자동용어**: 설명", auto_kind: DomainFile::AUTO_KIND_STT)

      expect(described_class.terms(meeting)).to eq(%w[STT 자동용어 일반용어])
    end

    it "공백 정규화 후 대소문자·공백 무시 중복을 제거하고 먼저 나온 것을 남긴다" do
      meeting.glossary_entries.create!(from_text: "x", to_text: "Open  AI")
      link("- **open ai**: a\n- **OpenAI**: b\n- **Kafka**: c")

      expect(described_class.terms(meeting)).to eq(["Open AI", "Kafka"])
    end

    it "길이 2 미만·40 초과·빈 값을 제외한다" do
      long = "a" * 41
      ok = "b" * 40
      link("- **A**: x\n- **#{long}**: x\n- **#{ok}**: x\n- **BB**: x")

      expect(described_class.terms(meeting)).to eq([ok, "BB"])
    end

    it "괄호 안 오인식 변형 목록은 떼고, '·' 설명 조각은 제외하며, 일반 괄호 표기는 유지한다" do
      meeting.glossary_entries.create!(from_text: "y", to_text: "회의록엔 2EGL·3ECL로 전사됨")
      link("- **압연(압영·아변·아벤)**: x
- **저장위치(Storage Location)**: x
- **풀하드(FH)**: x")

      expect(described_class.terms(meeting)).to eq(["압연", "저장위치(Storage Location)", "풀하드(FH)"])
    end

    it "용어 없으면 빈 배열" do
      expect(described_class.terms(meeting)).to eq([])
    end
  end

  describe ".build" do
    before { link("- **가나**: x\n- **다라**: x\n- **마바**: x") }

    it "정수 상한이면 앞 N개를 ', '로 잇는다" do
      expect(described_class.build(meeting, max_terms: 2)).to eq("가나, 다라")
    end

    it "nil 상한이면 전부" do
      expect(described_class.build(meeting, max_terms: nil)).to eq("가나, 다라, 마바")
    end

    it "MAX_CHARS 를 넘기는 용어부터 드롭한다" do
      stub_const("SttContextHintBuilder::MAX_CHARS", 7)
      # "가나, 다라" = 6자, 다음 ", 마바" 가 +4 → 10 > 7
      expect(described_class.build(meeting, max_terms: nil)).to eq("가나, 다라")
    end

    it "용어가 없으면 nil" do
      other = create(:meeting, project: project, creator: user)
      expect(described_class.build(other, max_terms: nil)).to be_nil
    end

    context "ENV 모드" do
      around do |ex|
        orig = ENV["STT_CONTEXT_HINT_MAX_TERMS"]
        ex.run
      ensure
        orig.nil? ? ENV.delete("STT_CONTEXT_HINT_MAX_TERMS") : ENV["STT_CONTEXT_HINT_MAX_TERMS"] = orig
      end

      it "미설정이면 기본 상한 50" do
        ENV.delete("STT_CONTEXT_HINT_MAX_TERMS")
        expect(described_class.build(meeting)).to eq("가나, 다라, 마바")
        expect(described_class::DEFAULT_MAX_TERMS).to eq("50")
      end

      it "'0' 이면 nil" do
        ENV["STT_CONTEXT_HINT_MAX_TERMS"] = "0"
        expect(described_class.build(meeting)).to be_nil
      end

      it "'all' 이면 개수 무제한" do
        ENV["STT_CONTEXT_HINT_MAX_TERMS"] = "all"
        expect(described_class.build(meeting)).to eq("가나, 다라, 마바")
      end

      it "숫자면 앞 N개" do
        ENV["STT_CONTEXT_HINT_MAX_TERMS"] = "1"
        expect(described_class.build(meeting)).to eq("가나")
      end

      it "캐시 키 stt_hint:v1:<id>:<cap> 로 60초 캐시하고, 명시 상한은 캐시하지 않는다" do
        store = ActiveSupport::Cache::MemoryStore.new
        allow(Rails).to receive(:cache).and_return(store)
        ENV["STT_CONTEXT_HINT_MAX_TERMS"] = "2"

        expect(described_class.build(meeting)).to eq("가나, 다라")
        expect(store.read("stt_hint:v1:#{meeting.id}:2")).to eq("가나, 다라")

        link("- **사아**: x") # 캐시 유효 동안 결과 불변
        expect(described_class.build(meeting)).to eq("가나, 다라")

        described_class.build(meeting, max_terms: 1)
        expect(store.read("stt_hint:v1:#{meeting.id}:1")).to be_nil
      end
    end
  end
end
