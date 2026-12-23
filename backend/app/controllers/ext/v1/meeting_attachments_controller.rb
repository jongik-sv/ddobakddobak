# /api/ext/v1/meetings/:id/attachments — 참고자료 파일 업로드. meetings:write 스코프 전용.
# 저장한 첨부는 source "ext_api"이며 기밀 절단 때 함께 파기된다(TranscriptRedactionService).
class Ext::V1::MeetingAttachmentsController < Ext::V1::BaseController
  include Ext::V1::MeetingWriteAuthorization

  ALLOWED_CATEGORY = "reference".freeze

  before_action -> { require_scope!("meetings:write") }
  before_action :set_writable_meeting!
  # meeting_notes와 동일 순서(절단 → 잠금).
  before_action :reject_if_meeting_redacted!
  before_action :reject_if_meeting_locked!

  # POST — multipart file(필수), display_name·category(선택, reference만).
  def create
    file = params[:file]
    unless file.is_a?(ActionDispatch::Http::UploadedFile)
      return render_error(:unprocessable_entity, "file_required", "file은 필수입니다")
    end

    unless params[:category].blank? || params[:category] == ALLOWED_CATEGORY
      return render_error(:unprocessable_entity, "invalid_category", "category는 reference만 지정할 수 있습니다")
    end

    content_type = MeetingAttachmentStorage.content_type_for(file)
    unless MeetingAttachment::ALLOWED_CONTENT_TYPES.include?(content_type)
      return render_error(:unprocessable_entity, "file_type_not_allowed", "허용하지 않는 파일 형식입니다")
    end

    if file.size > MeetingAttachment::MAX_FILE_SIZE
      return render_error(:unprocessable_entity, "file_too_large", "파일이 너무 큽니다(최대 50MB)")
    end

    attachment = save_attachment(file, content_type)
    return if performed?

    audit!("attachments.create", meeting_id: @meeting.id)
    render json: { attachment: ext_attachment_json(attachment) }, status: :created
  end

  private

  # 파일을 먼저 쓰고 레코드를 만든다. 파일을 쓰는 동안 절단·잠금이 커밋될 수 있으므로
  # 같은 트랜잭션 안에서 가드를 다시 본다. 레코드가 남지 않으면 파일도 지운다.
  def save_attachment(file, content_type)
    path = MeetingAttachmentStorage.write!(@meeting, file)
    attachment = @meeting.meeting_attachments.build(
      kind: "file",
      category: ALLOWED_CATEGORY,
      source: MeetingAttachment::EXT_API_SOURCE,
      display_name: params[:display_name].to_s.presence || file.original_filename,
      original_filename: file.original_filename,
      content_type: content_type,
      file_size: file.size,
      file_path: path,
      uploaded_by_id: current_api_user.id
    )

    saved = false
    MeetingAttachment.transaction do
      @meeting.reload
      reject_if_meeting_redacted!
      reject_if_meeting_locked! unless performed?
      next if performed?

      attachment.position = MeetingAttachmentStorage.next_position(@meeting, ALLOWED_CATEGORY)
      saved = attachment.save
      render_error(:unprocessable_entity, "invalid_attachment", attachment.errors.full_messages.join(", ")) unless saved
    end
    attachment
  ensure
    FileUtils.rm_f(path) if path && !saved
  end

  def ext_attachment_json(attachment)
    {
      id: attachment.id,
      display_name: attachment.display_name,
      category: attachment.category,
      content_type: attachment.content_type,
      file_size: attachment.file_size,
      created_at: attachment.created_at.iso8601
    }
  end
end
