# This file is auto-generated from the current state of the database. Instead
# of editing this file, please use the migrations feature of Active Record to
# incrementally modify your database, and then regenerate this schema definition.
#
# This file is the source Rails uses to define your schema when running `bin/rails
# db:schema:load`. When creating a new database, `bin/rails db:schema:load` tends to
# be faster and is potentially less error prone than running all of your
# migrations from scratch. Old migrations may fail to apply correctly if those
# migrations use external dependencies or application code.
#
# It's strongly recommended that you check this file into your version control system.

ActiveRecord::Schema[8.1].define(version: 2026_12_23_000001) do
  create_table "api_token_audit_logs", force: :cascade do |t|
    t.string "action", null: false
    t.integer "api_token_id", null: false
    t.datetime "created_at", null: false
    t.string "ip"
    t.integer "meeting_id"
    t.string "path"
    t.index ["api_token_id", "created_at"], name: "index_api_token_audit_logs_on_api_token_id_and_created_at"
    t.index ["api_token_id"], name: "index_api_token_audit_logs_on_api_token_id"
  end

  create_table "api_tokens", force: :cascade do |t|
    t.datetime "created_at", null: false
    t.datetime "expires_at", null: false
    t.text "folder_ids"
    t.datetime "last_used_at"
    t.string "name", null: false
    t.text "project_ids"
    t.datetime "revoked_at"
    t.text "scopes", default: "[]", null: false
    t.string "token_digest", null: false
    t.string "token_prefix", null: false
    t.datetime "updated_at", null: false
    t.integer "user_id", null: false
    t.index ["token_digest"], name: "index_api_tokens_on_token_digest", unique: true
    t.index ["user_id"], name: "index_api_tokens_on_user_id"
  end

  create_table "blocks", force: :cascade do |t|
    t.string "block_type", default: "text", null: false
    t.text "content"
    t.datetime "created_at", null: false
    t.integer "meeting_id", null: false
    t.integer "parent_block_id"
    t.float "position", null: false
    t.string "source", default: "user", null: false
    t.datetime "updated_at", null: false
    t.index ["meeting_id", "position"], name: "index_blocks_on_meeting_id_and_position"
    t.check_constraint "block_type IN ('text','heading1','heading2','heading3','bullet_list','numbered_list','checkbox','quote','divider')", name: "chk_blocks_block_type"
  end

  create_table "chat_messages", force: :cascade do |t|
    t.text "content", default: "", null: false
    t.datetime "created_at", null: false
    t.text "error_message"
    t.integer "meeting_id"
    t.string "model_name"
    t.string "role", null: false
    t.integer "scope_id"
    t.string "scope_type", default: "meeting", null: false
    t.string "status", default: "complete", null: false
    t.text "suggestions_json", default: "[]", null: false
    t.datetime "updated_at", null: false
    t.integer "user_id", null: false
    t.index ["meeting_id", "user_id", "created_at"], name: "index_chat_messages_on_meeting_id_and_user_id_and_created_at"
    t.index ["meeting_id"], name: "index_chat_messages_on_meeting_id"
    t.index ["scope_type", "scope_id", "user_id", "created_at"], name: "index_chat_messages_on_scope_and_user"
    t.index ["user_id"], name: "index_chat_messages_on_user_id"
  end

  create_table "domain_file_links", force: :cascade do |t|
    t.datetime "created_at", null: false
    t.integer "domain_file_id", null: false
    t.boolean "exclude", default: false, null: false
    t.bigint "owner_id", null: false
    t.string "owner_type", null: false
    t.datetime "updated_at", null: false
    t.index ["domain_file_id", "owner_type", "owner_id"], name: "idx_domain_file_links_unique", unique: true
    t.index ["domain_file_id"], name: "index_domain_file_links_on_domain_file_id"
    t.index ["owner_type", "owner_id"], name: "index_domain_file_links_on_owner_type_and_owner_id"
  end

  create_table "domain_files", force: :cascade do |t|
    t.string "auto_kind"
    t.bigint "auto_owner_id"
    t.string "auto_owner_type"
    t.text "content", default: "", null: false
    t.datetime "created_at", null: false
    t.integer "created_by_id", null: false
    t.string "name", null: false
    t.integer "project_id"
    t.datetime "updated_at", null: false
    t.index ["auto_kind", "auto_owner_type", "auto_owner_id"], name: "idx_domain_files_auto_owner", unique: true, where: "auto_kind IS NOT NULL"
    t.index ["auto_kind"], name: "idx_domain_files_auto_global", unique: true, where: "auto_kind = 'stt_auto' AND auto_owner_type IS NULL"
    t.index ["created_by_id"], name: "index_domain_files_on_created_by_id"
    t.index ["project_id", "name"], name: "index_domain_files_on_project_id_and_name", unique: true
    t.index ["project_id"], name: "index_domain_files_on_project_id"
  end

  create_table "folder_collaborators", force: :cascade do |t|
    t.datetime "created_at", null: false
    t.integer "folder_id", null: false
    t.datetime "updated_at", null: false
    t.integer "user_id", null: false
    t.index ["folder_id", "user_id"], name: "index_folder_collaborators_on_folder_id_and_user_id", unique: true
    t.index ["folder_id"], name: "index_folder_collaborators_on_folder_id"
    t.index ["user_id"], name: "index_folder_collaborators_on_user_id"
  end

  create_table "folders", force: :cascade do |t|
    t.datetime "created_at", null: false
    t.datetime "deleted_at"
    t.integer "deleted_by_id"
    t.boolean "important", default: false, null: false
    t.string "name", null: false
    t.integer "parent_id"
    t.integer "position", default: 0, null: false
    t.integer "project_id", null: false
    t.boolean "shared", default: true, null: false
    t.string "trash_group_id"
    t.boolean "trashed_as_root", default: false, null: false
    t.datetime "updated_at", null: false
    t.index ["deleted_at"], name: "index_folders_on_deleted_at"
    t.index ["parent_id"], name: "index_folders_on_parent_id"
    t.index ["project_id", "parent_id", "position"], name: "index_folders_on_project_id_and_parent_id_and_position"
    t.index ["shared"], name: "index_folders_on_shared"
    t.index ["trash_group_id"], name: "index_folders_on_trash_group_id"
  end

  create_table "glossary_entries", force: :cascade do |t|
    t.datetime "created_at", null: false
    t.bigint "created_by_id"
    t.boolean "enabled", default: true, null: false
    t.string "from_text", null: false
    t.string "match_type", default: "literal", null: false
    t.bigint "owner_id", null: false
    t.string "owner_type", null: false
    t.string "to_text", null: false
    t.datetime "updated_at", null: false
    t.index ["owner_type", "owner_id", "from_text", "match_type"], name: "idx_glossary_unique_from", unique: true
    t.index ["owner_type", "owner_id"], name: "index_glossary_entries_on_owner_type_and_owner_id"
  end

  create_table "llm_profiles", force: :cascade do |t|
    t.text "auth_token"
    t.string "base_url"
    t.datetime "created_at", null: false
    t.integer "max_input_tokens"
    t.integer "max_output_tokens"
    t.string "model"
    t.string "name", null: false
    t.string "preset_id", null: false
    t.string "provider", null: false
    t.datetime "updated_at", null: false
    t.integer "user_id"
    t.index ["user_id", "name"], name: "index_llm_profiles_on_user_id_and_name", unique: true
    t.index ["user_id"], name: "index_llm_profiles_on_user_id"
  end

  create_table "meeting_attachments", force: :cascade do |t|
    t.string "category", null: false
    t.string "content_type"
    t.datetime "created_at", null: false
    t.string "display_name", null: false
    t.string "file_path"
    t.integer "file_size"
    t.string "kind", null: false
    t.integer "meeting_id", null: false
    t.string "original_filename"
    t.float "position", null: false
    t.string "source", default: "user", null: false
    t.datetime "updated_at", null: false
    t.integer "uploaded_by_id", null: false
    t.string "url"
    t.index ["meeting_id", "category", "position"], name: "idx_attachments_meeting_cat_pos"
    t.index ["uploaded_by_id"], name: "index_meeting_attachments_on_uploaded_by_id"
    t.check_constraint "category IN ('agenda','reference','minutes','business_card','stakeholder')", name: "chk_meeting_attachments_category"
    t.check_constraint "kind IN ('file','link')", name: "chk_meeting_attachments_kind"
  end

  create_table "meeting_bookmarks", force: :cascade do |t|
    t.datetime "created_at", null: false
    t.string "label"
    t.integer "meeting_id", null: false
    t.integer "timestamp_ms", null: false
    t.datetime "updated_at", null: false
    t.index ["meeting_id", "timestamp_ms"], name: "index_meeting_bookmarks_on_meeting_id_and_timestamp_ms"
  end

  create_table "meeting_collaborators", force: :cascade do |t|
    t.datetime "created_at", null: false
    t.integer "meeting_id", null: false
    t.datetime "updated_at", null: false
    t.integer "user_id", null: false
    t.index ["meeting_id", "user_id"], name: "index_meeting_collaborators_on_meeting_id_and_user_id", unique: true
    t.index ["meeting_id"], name: "index_meeting_collaborators_on_meeting_id"
    t.index ["user_id"], name: "index_meeting_collaborators_on_user_id"
  end

  create_table "meeting_contacts", force: :cascade do |t|
    t.text "address"
    t.string "company"
    t.datetime "created_at", null: false
    t.bigint "created_by_id", null: false
    t.string "department"
    t.string "email"
    t.json "extra"
    t.string "fax"
    t.integer "meeting_id", null: false
    t.string "mobile"
    t.string "name"
    t.string "phone"
    t.text "raw_text"
    t.bigint "source_attachment_id"
    t.string "title"
    t.datetime "updated_at", null: false
    t.string "website"
    t.index ["meeting_id"], name: "index_meeting_contacts_on_meeting_id"
    t.index ["source_attachment_id"], name: "index_meeting_contacts_on_source_attachment_id"
  end

  create_table "meeting_templates", force: :cascade do |t|
    t.datetime "created_at", null: false
    t.integer "folder_id"
    t.string "meeting_type"
    t.string "name", null: false
    t.json "settings_json", default: {}
    t.datetime "updated_at", null: false
    t.index ["folder_id"], name: "index_meeting_templates_on_folder_id"
  end

  create_table "meeting_whiteboards", force: :cascade do |t|
    t.text "board_json"
    t.datetime "created_at", null: false
    t.string "digest"
    t.string "error_kind"
    t.text "error_message"
    t.integer "meeting_id", null: false
    t.string "prompt_version"
    t.integer "requested_by_id"
    t.string "run_token"
    t.string "status", default: "running", null: false
    t.datetime "updated_at", null: false
    t.index ["meeting_id"], name: "index_meeting_whiteboards_on_meeting_id", unique: true
    t.index ["requested_by_id"], name: "index_meeting_whiteboards_on_requested_by_id"
  end

  create_table "meetings", force: :cascade do |t|
    t.text "agenda_reference"
    t.datetime "agenda_reference_applied_at"
    t.text "attendees"
    t.integer "audio_duration_ms"
    t.string "audio_file_path"
    t.string "auto_start_mode"
    t.string "brief_summary"
    t.datetime "created_at", null: false
    t.integer "created_by_id", null: false
    t.datetime "deleted_at"
    t.integer "deleted_by_id"
    t.string "dflow_meeting_id"
    t.string "dflow_meeting_title"
    t.string "dflow_project_name"
    t.datetime "dflow_synced_at"
    t.string "dflow_url"
    t.float "diarization_threshold"
    t.datetime "ended_at"
    t.integer "expected_participants"
    t.integer "folder_id"
    t.boolean "important", default: false, null: false
    t.integer "last_refined_seq", default: 0, null: false
    t.datetime "last_reset_at"
    t.datetime "last_user_edit_at"
    t.datetime "locked_at"
    t.string "meeting_type", default: "general", null: false
    t.text "memo"
    t.datetime "paused_at"
    t.string "prev_condensed_digest"
    t.text "prev_condensed_notes"
    t.integer "previous_meeting_id"
    t.integer "project_id", null: false
    t.string "public_uid"
    t.datetime "re_diarize_started_at"
    t.datetime "recorder_heartbeat_at"
    t.string "recording_client_id"
    t.string "recording_client_platform"
    t.text "recurrence_rule"
    t.datetime "schedule_dismissed_at"
    t.datetime "scheduled_start_time"
    t.boolean "shared", default: true, null: false
    t.string "source", default: "live", null: false
    t.text "stakeholder_reference"
    t.datetime "stakeholder_reference_applied_at"
    t.datetime "started_at"
    t.string "status", default: "pending", null: false
    t.string "stt_engine"
    t.datetime "summarization_started_at"
    t.boolean "summarizing", default: false, null: false
    t.text "summary_custom_prompt"
    t.datetime "summary_error_at"
    t.text "summary_error_message"
    t.integer "summary_interval_sec", default: 180, null: false
    t.boolean "summary_restructure", default: true, null: false
    t.string "summary_verbosity", default: "standard", null: false
    t.string "title", null: false
    t.integer "transcription_progress", default: 0, null: false
    t.datetime "transcripts_redacted_at"
    t.string "trash_group_id"
    t.boolean "trashed_as_root", default: false, null: false
    t.datetime "updated_at", null: false
    t.index ["created_by_id", "shared"], name: "index_meetings_on_created_by_id_and_shared"
    t.index ["deleted_at"], name: "index_meetings_on_deleted_at"
    t.index ["folder_id"], name: "index_meetings_on_folder_id"
    t.index ["important"], name: "index_meetings_on_important"
    t.index ["previous_meeting_id"], name: "index_meetings_on_previous_meeting_id"
    t.index ["project_id", "status"], name: "index_meetings_on_project_id_and_status"
    t.index ["public_uid"], name: "index_meetings_on_public_uid", unique: true
    t.index ["scheduled_start_time"], name: "index_meetings_on_scheduled_start_time"
    t.index ["trash_group_id"], name: "index_meetings_on_trash_group_id"
    t.check_constraint "source IN ('live','upload')", name: "chk_meetings_source"
    t.check_constraint "status IN ('pending','recording','transcribing','completed')", name: "chk_meetings_status"
    t.check_constraint "summary_verbosity IN ('very_concise','concise','standard','detailed','very_detailed')", name: "chk_meetings_summary_verbosity"
  end

  create_table "project_favorites", force: :cascade do |t|
    t.datetime "created_at", null: false
    t.integer "project_id", null: false
    t.datetime "updated_at", null: false
    t.integer "user_id", null: false
    t.index ["project_id"], name: "index_project_favorites_on_project_id"
    t.index ["user_id", "project_id"], name: "index_project_favorites_on_user_id_and_project_id", unique: true
    t.index ["user_id"], name: "index_project_favorites_on_user_id"
  end

  create_table "project_invites", force: :cascade do |t|
    t.string "code", null: false
    t.datetime "created_at", null: false
    t.integer "created_by_id", null: false
    t.datetime "expires_at"
    t.integer "max_uses"
    t.integer "project_id", null: false
    t.datetime "updated_at", null: false
    t.integer "use_count", default: 0, null: false
    t.index ["code"], name: "index_project_invites_on_code", unique: true
    t.index ["project_id"], name: "index_project_invites_on_project_id"
  end

  create_table "project_memberships", force: :cascade do |t|
    t.datetime "created_at", null: false
    t.integer "project_id", null: false
    t.string "role", default: "member", null: false
    t.datetime "updated_at", null: false
    t.integer "user_id", null: false
    t.index ["project_id"], name: "index_project_memberships_on_project_id"
    t.index ["user_id", "project_id"], name: "index_project_memberships_on_user_id_and_project_id", unique: true
    t.check_constraint "role IN ('admin','member')", name: "chk_team_memberships_role"
  end

  create_table "projects", force: :cascade do |t|
    t.string "color"
    t.datetime "created_at", null: false
    t.integer "created_by_id", null: false
    t.datetime "deleted_at"
    t.integer "deleted_by_id"
    t.text "description"
    t.string "icon_type"
    t.string "icon_value"
    t.string "name", null: false
    t.boolean "personal", default: false, null: false
    t.string "trash_group_id"
    t.boolean "trashed_as_root", default: false, null: false
    t.datetime "updated_at", null: false
    t.index ["created_by_id"], name: "index_projects_on_created_by_id"
    t.index ["deleted_at"], name: "index_projects_on_deleted_at"
    t.index ["personal"], name: "index_projects_on_personal"
    t.index ["trash_group_id"], name: "index_projects_on_trash_group_id"
  end

  create_table "prompt_templates", force: :cascade do |t|
    t.datetime "created_at", null: false
    t.boolean "is_default", default: false, null: false
    t.string "label", null: false
    t.string "meeting_type", null: false
    t.text "sections_prompt", null: false
    t.datetime "updated_at", null: false
    t.index ["meeting_type"], name: "index_prompt_templates_on_meeting_type", unique: true
  end

  create_table "stt_misrecognitions", force: :cascade do |t|
    t.string "correct", null: false
    t.string "correct_key", null: false
    t.datetime "created_at", null: false
    t.integer "first_meeting_id"
    t.integer "hit_count", default: 0, null: false
    t.integer "last_meeting_id"
    t.datetime "last_seen_at"
    t.integer "project_id", null: false
    t.string "status", default: "undecided", null: false
    t.datetime "updated_at", null: false
    t.string "wrong", null: false
    t.string "wrong_key", null: false
    t.index ["first_meeting_id"], name: "index_stt_misrecognitions_on_first_meeting_id"
    t.index ["last_meeting_id"], name: "index_stt_misrecognitions_on_last_meeting_id"
    t.index ["project_id", "wrong_key", "correct_key"], name: "idx_stt_misrecognitions_unique_pair", unique: true
    t.index ["project_id"], name: "index_stt_misrecognitions_on_project_id"
  end

  create_table "stt_term_learning_items", force: :cascade do |t|
    t.string "category"
    t.text "change"
    t.float "confidence"
    t.string "correct", null: false
    t.string "correct_key", null: false
    t.datetime "created_at", null: false
    t.string "definition"
    t.integer "domain_file_id"
    t.bigint "level_owner_id"
    t.string "level_owner_type"
    t.integer "misrecognition_id"
    t.string "reason"
    t.string "revert_result"
    t.integer "run_id", null: false
    t.string "source", null: false
    t.datetime "updated_at", null: false
    t.string "verdict", null: false
    t.string "wrong", null: false
    t.string "wrong_key", null: false
    t.index ["domain_file_id", "correct_key"], name: "idx_on_domain_file_id_correct_key_b6ed42f3bb"
    t.index ["domain_file_id"], name: "index_stt_term_learning_items_on_domain_file_id"
    t.index ["misrecognition_id"], name: "index_stt_term_learning_items_on_misrecognition_id"
    t.index ["run_id"], name: "index_stt_term_learning_items_on_run_id"
  end

  create_table "stt_term_learning_runs", force: :cascade do |t|
    t.text "ai_text"
    t.datetime "created_at", null: false
    t.text "error"
    t.datetime "finished_at"
    t.text "human_text"
    t.string "input_digest"
    t.string "llm_model"
    t.string "llm_skipped_reason"
    t.integer "meeting_id", null: false
    t.datetime "started_at"
    t.string "status", default: "queued", null: false
    t.integer "summary_id"
    t.text "transcript_text"
    t.string "trigger", null: false
    t.datetime "updated_at", null: false
    t.index ["meeting_id", "input_digest"], name: "index_stt_term_learning_runs_on_meeting_id_and_input_digest"
    t.index ["meeting_id"], name: "index_stt_term_learning_runs_on_meeting_id"
    t.index ["status"], name: "index_stt_term_learning_runs_on_status"
    t.index ["summary_id"], name: "index_stt_term_learning_runs_on_summary_id"
  end

  create_table "stt_term_move_logs", force: :cascade do |t|
    t.integer "actor_id"
    t.datetime "created_at", null: false
    t.text "moves"
    t.text "result"
    t.datetime "updated_at", null: false
    t.index ["actor_id"], name: "index_stt_term_move_logs_on_actor_id"
  end

  create_table "summaries", force: :cascade do |t|
    t.datetime "ai_generated_at"
    t.text "ai_notes_markdown"
    t.datetime "created_at", null: false
    t.text "decisions"
    t.text "discussion_details"
    t.datetime "generated_at", null: false
    t.datetime "human_edited_at"
    t.text "key_points"
    t.integer "meeting_id", null: false
    t.text "notes_markdown"
    t.string "summary_type", default: "final", null: false
    t.datetime "updated_at", null: false
    t.index ["meeting_id"], name: "index_summaries_on_meeting_id"
    t.check_constraint "summary_type IN ('realtime','final')", name: "chk_summaries_summary_type"
  end

  create_table "taggings", force: :cascade do |t|
    t.datetime "created_at", null: false
    t.integer "tag_id", null: false
    t.integer "taggable_id", null: false
    t.string "taggable_type", null: false
    t.datetime "updated_at", null: false
    t.index ["tag_id", "taggable_type", "taggable_id"], name: "index_taggings_uniqueness", unique: true
    t.index ["taggable_type", "taggable_id"], name: "index_taggings_on_taggable"
  end

  create_table "tags", force: :cascade do |t|
    t.string "color", default: "#6b7280", null: false
    t.datetime "created_at", null: false
    t.string "name", null: false
    t.integer "project_id", null: false
    t.datetime "updated_at", null: false
    t.index ["project_id", "name"], name: "index_tags_on_project_id_and_name", unique: true
  end

  create_table "transcript_embeddings", force: :cascade do |t|
    t.datetime "created_at", null: false
    t.integer "dim", null: false
    t.binary "embedding", null: false
    t.integer "meeting_id", null: false
    t.string "model_version", null: false
    t.integer "transcript_id", null: false
    t.datetime "updated_at", null: false
    t.index ["meeting_id", "model_version"], name: "index_transcript_embeddings_on_meeting_id_and_model_version"
    t.index ["transcript_id"], name: "index_transcript_embeddings_on_transcript_id", unique: true
  end

  create_table "transcripts", force: :cascade do |t|
    t.boolean "applied_to_minutes", default: false, null: false
    t.string "audio_source", default: "mic", null: false
    t.text "content", null: false
    t.datetime "created_at", null: false
    t.integer "ended_at_ms", null: false
    t.integer "meeting_id", null: false
    t.integer "sequence_number", null: false
    t.string "speaker_label", null: false
    t.string "speaker_name"
    t.integer "started_at_ms", null: false
    t.index ["meeting_id", "applied_to_minutes"], name: "index_transcripts_on_meeting_id_and_applied"
    t.index ["meeting_id", "sequence_number"], name: "index_transcripts_on_meeting_id_and_sequence_number"
  end

  create_table "users", force: :cascade do |t|
    t.text "chat_llm_api_key"
    t.string "chat_llm_base_url"
    t.string "chat_llm_model"
    t.bigint "chat_llm_profile_id"
    t.string "chat_llm_provider"
    t.datetime "created_at", null: false
    t.string "email", default: "", null: false
    t.string "encrypted_password", default: "", null: false
    t.string "jti", null: false
    t.string "language_mode", default: "single"
    t.text "llm_api_key"
    t.string "llm_base_url"
    t.boolean "llm_enabled", default: true, null: false
    t.string "llm_model"
    t.bigint "llm_profile_id"
    t.string "llm_provider"
    t.string "name", default: "", null: false
    t.string "refresh_token_jti"
    t.string "role", default: "member", null: false
    t.string "selected_languages"
    t.datetime "updated_at", null: false
    t.index ["chat_llm_profile_id"], name: "index_users_on_chat_llm_profile_id"
    t.index ["email"], name: "index_users_on_email", unique: true
    t.index ["jti"], name: "index_users_on_jti", unique: true
    t.index ["llm_profile_id"], name: "index_users_on_llm_profile_id"
    t.index ["refresh_token_jti"], name: "index_users_on_refresh_token_jti", unique: true
    t.check_constraint "role IN ('admin','manager','member')", name: "chk_users_role"
  end

  add_foreign_key "api_token_audit_logs", "api_tokens"
  add_foreign_key "api_tokens", "users"
  add_foreign_key "chat_messages", "meetings", on_delete: :cascade
  add_foreign_key "chat_messages", "users"
  add_foreign_key "domain_file_links", "domain_files", on_delete: :cascade
  add_foreign_key "domain_files", "projects"
  add_foreign_key "domain_files", "users", column: "created_by_id"
  add_foreign_key "folder_collaborators", "folders"
  add_foreign_key "folder_collaborators", "users"
  add_foreign_key "llm_profiles", "users"
  add_foreign_key "meeting_bookmarks", "meetings"
  add_foreign_key "meeting_collaborators", "meetings"
  add_foreign_key "meeting_collaborators", "users"
  add_foreign_key "meeting_contacts", "meeting_attachments", column: "source_attachment_id", on_delete: :nullify
  add_foreign_key "meeting_contacts", "meetings"
  add_foreign_key "meeting_contacts", "users", column: "created_by_id"
  add_foreign_key "meeting_templates", "folders"
  add_foreign_key "meeting_whiteboards", "meetings"
  add_foreign_key "meeting_whiteboards", "users", column: "requested_by_id", on_delete: :nullify
  add_foreign_key "meetings", "folders", on_delete: :nullify
  add_foreign_key "meetings", "meetings", column: "previous_meeting_id", on_delete: :nullify
  add_foreign_key "meetings", "projects", on_delete: :cascade
  add_foreign_key "meetings", "users", column: "created_by_id"
  add_foreign_key "project_favorites", "projects", on_delete: :cascade
  add_foreign_key "project_favorites", "users", on_delete: :cascade
  add_foreign_key "project_invites", "projects", on_delete: :cascade
  add_foreign_key "project_memberships", "projects", on_delete: :cascade
  add_foreign_key "project_memberships", "users", on_delete: :cascade
  add_foreign_key "projects", "users", column: "created_by_id"
  add_foreign_key "stt_misrecognitions", "meetings", column: "first_meeting_id", on_delete: :nullify
  add_foreign_key "stt_misrecognitions", "meetings", column: "last_meeting_id", on_delete: :nullify
  add_foreign_key "stt_misrecognitions", "projects", on_delete: :cascade
  add_foreign_key "stt_term_learning_items", "domain_files", on_delete: :nullify
  add_foreign_key "stt_term_learning_items", "stt_misrecognitions", column: "misrecognition_id", on_delete: :nullify
  add_foreign_key "stt_term_learning_items", "stt_term_learning_runs", column: "run_id", on_delete: :cascade
  add_foreign_key "stt_term_learning_runs", "meetings", on_delete: :cascade
  add_foreign_key "stt_term_learning_runs", "summaries", on_delete: :nullify
  add_foreign_key "stt_term_move_logs", "users", column: "actor_id", on_delete: :nullify
  add_foreign_key "summaries", "meetings", on_delete: :cascade
  add_foreign_key "taggings", "tags"
  add_foreign_key "tags", "projects"
  add_foreign_key "transcript_embeddings", "transcripts", on_delete: :cascade
  add_foreign_key "transcripts", "meetings", on_delete: :cascade

  # Virtual tables defined in this database.
  # Note that virtual tables may not work with other database engines. Be careful if changing database.
  create_virtual_table "summaries_fts", "fts5", ["notes_markdown", "key_points", "decisions", "discussion_details", "source_id UNINDEXED", "tokenize='unicode61'"]
  create_virtual_table "transcripts_fts", "fts5", ["content", "speaker_label", "speaker_name", "source_id UNINDEXED", "tokenize='unicode61'"]
end
