require "rails_helper"

RSpec.describe "Ext::V1::MeetingAttachments", type: :request do
  let(:owner)    { create(:user) }
  let(:outsider) { create(:user) }
  let(:project)  { create(:project, creator: owner) }
  let!(:meeting) { create(:meeting, project: project, creator: owner, status: "completed") }
  let(:attachments_dir) { Rails.root.join("tmp", "test_ext_att_#{SecureRandom.hex(4)}").to_s }
  let(:upload_dir) { Rails.root.join("tmp", "test_ext_up_#{SecureRandom.hex(4)}").to_s }

  around do |example|
    prev = ENV["ATTACHMENTS_DIR"]
    ENV["ATTACHMENTS_DIR"] = attachments_dir
    FileUtils.mkdir_p(upload_dir)
    example.run
  ensure
    prev.nil? ? ENV.delete("ATTACHMENTS_DIR") : ENV["ATTACHMENTS_DIR"] = prev
    FileUtils.rm_rf(attachments_dir)
    FileUtils.rm_rf(upload_dir)
  end

  def issue_token(user, scopes: %w[meetings:read meetings:write], **attrs)
    ApiToken.issue!(user: user, name: "테스트", scopes: scopes, expires_at: 1.day.from_now, **attrs)
  end

  def auth(plaintext)
    { "Authorization" => "Bearer #{plaintext}" }
  end

  def upload(name = "mock.png", type = "image/png", body = "PNGDATA")
    path = File.join(upload_dir, SecureRandom.hex(4))
    File.binwrite(path, body)
    Rack::Test::UploadedFile.new(path, type, true, original_filename: name)
  end

  def post_attachment(params, token_user: owner, target: meeting, **token_attrs)
    _token, plaintext = issue_token(token_user, **token_attrs)
    post "/api/ext/v1/meetings/#{target.id}/attachments", params: params, headers: auth(plaintext)
  end

  def expect_error(status, code)
    expect(response).to have_http_status(status)
    expect(response.parsed_body["error"]["code"]).to eq(code)
    expect(MeetingAttachment.count).to eq(0)
    expect(Dir.glob(File.join(attachments_dir, "*"))).to be_empty
  end

  it "파일을 reference 첨부(source: ext_api)로 저장하고 201을 반환한다" do
    post_attachment({ file: upload })

    expect(response).to have_http_status(:created)
    json = response.parsed_body["attachment"]
    expect(json.keys).to contain_exactly("id", "display_name", "category", "content_type", "file_size", "created_at")
    expect(json).to include("display_name" => "mock.png", "category" => "reference",
                            "content_type" => "image/png", "file_size" => 7)

    att = MeetingAttachment.find(json["id"])
    expect(att.source).to eq("ext_api")
    expect(att.kind).to eq("file")
    expect(att.uploaded_by_id).to eq(owner.id)
    expect(File.binread(att.file_path)).to eq("PNGDATA")
    expect(File.dirname(att.file_path)).to eq(attachments_dir)
    expect(ApiTokenAuditLog.where(action: "attachments.create", meeting_id: meeting.id).count).to eq(1)
  end

  it "한글 파일명과 display_name을 보존한다" do
    post_attachment({ file: upload("생성 프롬프트.md", "application/octet-stream", "# 안녕"),
                      display_name: "화면 시안 프롬프트", category: "reference" })

    expect(response).to have_http_status(:created)
    att = MeetingAttachment.find(response.parsed_body["attachment"]["id"])
    expect(att.original_filename).to eq("생성 프롬프트.md")
    expect(att.display_name).to eq("화면 시안 프롬프트")
    expect(att.content_type).to eq("text/markdown")
    expect(File.binread(att.file_path)).to eq("# 안녕".b)
  end

  it "position은 같은 category 말미에 붙는다" do
    create(:meeting_attachment, meeting: meeting, position: 5000)
    post_attachment({ file: upload })
    expect(MeetingAttachment.order(:id).last.position).to be > 5000
  end

  it "file이 없으면 422 file_required" do
    post_attachment({ display_name: "x" })
    expect_error(:unprocessable_entity, "file_required")
  end

  it "file이 문자열이면 422 file_required" do
    post_attachment({ file: "not-a-file" })
    expect_error(:unprocessable_entity, "file_required")
  end

  %w[agenda minutes business_card stakeholder bogus].each do |category|
    it "category=#{category}는 422 invalid_category" do
      post_attachment({ file: upload, category: category })
      expect_error(:unprocessable_entity, "invalid_category")
    end
  end

  it "category가 배열이면 422 invalid_category" do
    post_attachment({ file: upload, category: [ "reference" ] })
    expect_error(:unprocessable_entity, "invalid_category")
  end

  it "허용하지 않는 형식은 422 file_type_not_allowed" do
    post_attachment({ file: upload("run.exe", "application/x-msdownload") })
    expect_error(:unprocessable_entity, "file_type_not_allowed")
  end

  it "크기 초과는 422 file_too_large" do
    stub_const("MeetingAttachment::MAX_FILE_SIZE", 3)
    post_attachment({ file: upload })
    expect_error(:unprocessable_entity, "file_too_large")
  end

  it "display_name이 255자를 넘으면 422 invalid_attachment (파일을 남기지 않는다)" do
    post_attachment({ file: upload, display_name: "가" * 256 })
    expect_error(:unprocessable_entity, "invalid_attachment")
  end

  it "meetings:write 스코프가 없으면 403" do
    post_attachment({ file: upload }, scopes: %w[meetings:read])
    expect_error(:forbidden, "insufficient_scope")
  end

  it "범위 밖 사용자는 404" do
    post_attachment({ file: upload }, token_user: outsider)
    expect_error(:not_found, "not_found")
  end

  it "토큰 project_ids 밖 회의는 404" do
    other = create(:project, creator: owner)
    post_attachment({ file: upload }, project_ids: [ other.id ])
    expect_error(:not_found, "not_found")
  end

  it "보이기만 하고 쓰기 권한이 없으면 403 insufficient_permission" do
    member = create(:user)
    create(:project_membership, user: member, project: project)
    meeting.update!(shared: true)
    post_attachment({ file: upload }, token_user: member)
    expect_error(:forbidden, "insufficient_permission")
  end

  it "잠긴 회의는 409 meeting_locked" do
    meeting.update!(locked_at: Time.current)
    post_attachment({ file: upload })
    expect_error(:conflict, "meeting_locked")
  end

  it "절단된 회의는 409 meeting_redacted (잠금보다 우선)" do
    meeting.update!(transcripts_redacted_at: Time.current, locked_at: Time.current)
    post_attachment({ file: upload })
    expect_error(:conflict, "meeting_redacted")
  end

  it "파일 저장 중 절단이 커밋되면 409이고 파일을 남기지 않는다" do
    allow(MeetingAttachmentStorage).to receive(:write!).and_wrap_original do |orig, *args|
      path = orig.call(*args)
      Meeting.where(id: meeting.id).update_all(transcripts_redacted_at: Time.current)
      path
    end
    post_attachment({ file: upload })
    expect_error(:conflict, "meeting_redacted")
  end

  it "토큰 없이는 401" do
    post "/api/ext/v1/meetings/#{meeting.id}/attachments", params: { file: upload }
    expect(response).to have_http_status(:unauthorized)
  end
end
