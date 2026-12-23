# 첨부의 출처. "ext_api"(외부 API 업로드)는 기밀 절단 때 함께 파기한다.
# ⚠️ add_column만 쓴다 — SQLite에서 테이블을 재생성하면 CASCADE로 자식 행이 지워진 사고가 있었다.
class AddSourceToMeetingAttachments < ActiveRecord::Migration[8.1]
  def change
    add_column :meeting_attachments, :source, :string, null: false, default: "user"
  end
end
