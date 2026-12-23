# 첨부 파일 저장 공용 코드 — 내부 API(Api::V1::MeetingAttachmentsController)와
# 외부 API(Ext::V1::MeetingAttachmentsController)가 함께 쓴다. 검증 실패 응답 형식은 호출부 몫이다.
module MeetingAttachmentStorage
  module_function

  # 클라이언트가 보낸 content_type. 비었거나 octet-stream이면 확장자로 추정한다.
  def content_type_for(file)
    content_type = file.content_type.to_s.split(";").first.to_s.strip
    return content_type unless content_type.blank? || content_type == "application/octet-stream"

    MeetingAttachment.content_type_for_filename(file.original_filename) || content_type
  end

  # 업로드 파일을 ATTACHMENTS_DIR에 저장하고 절대경로를 반환한다.
  def write!(meeting, file)
    dir = ENV.fetch("ATTACHMENTS_DIR") { Rails.root.join("storage", "attachments").to_s }
    FileUtils.mkdir_p(dir)

    sanitized = file.original_filename.gsub(/[^\w.\-]/, "_").slice(0, 200)
    dest_path = File.join(dir, "#{meeting.id}_#{SecureRandom.hex(8)}_#{sanitized}")

    File.open(dest_path, "wb") { |f| f.write(file.read) }
    dest_path
  end

  # category 말미 position.
  def next_position(meeting, category)
    last = meeting.meeting_attachments.where(category: category).order(:position).last
    last ? last.position + FractionalIndexing::DEFAULT_GAP : FractionalIndexing::DEFAULT_START
  end
end
