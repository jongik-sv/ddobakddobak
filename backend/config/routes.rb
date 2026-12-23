Rails.application.routes.draw do
  get "up" => "rails/health#show", as: :rails_health_check
  mount ActionCable.server => "/cable"

  # ── Authentication (Devise + JWT) ──
  devise_for :users, path: "auth",
    path_names: { sign_in: "login", sign_out: "logout" },
    skip: [ :registrations ],
    controllers: {
      sessions: "auth/sessions"
    },
    defaults: { format: :json }

  # Refresh Token endpoint (inside devise_scope for mapping)
  devise_scope :user do
    post "auth/refresh", to: "auth/sessions#refresh"
  end

  # ── Browser Login / Register (서버 렌더링 HTML) ──
  scope "auth" do
    get  "web_login", to: "auth/browser_sessions#new",    as: :browser_login
    post "web_login", to: "auth/browser_sessions#create",  as: :browser_login_submit
  end

  # ── API v1 ──
  namespace :api do
    namespace :v1 do
      get "health", to: "health#show"
      get "search", to: "search#index"

      # 챗 입력용 음성 받아쓰기(저장 안 함)
      post "speech/transcriptions", to: "speech_transcriptions#create"

      # Trash (휴지통)
      get    "trash",                   to: "trash#index"
      post   "trash/:type/:id/restore", to: "trash#restore"
      delete "trash/:type/:id",         to: "trash#destroy"
      delete "trash",                   to: "trash#empty"

      # Meetings CRUD + start/stop + nested resources
      resources :meetings, only: %i[index create show update destroy] do
        collection do
          get  :scheduled
          post :upload_audio
          post :move_to_folder
          post :move_to_project
        end
        member do
          post :start
          post :stop
          post :reopen
          post :pause
          post :resume
          post :reset_content
          post :summarize
          post :regenerate_stt
          post :re_diarize
          post :regenerate_notes
          post :feedback
          get  :glossary
          get  :ai_original
          post :reapply_glossary
          post :apply_glossary_entry
          patch :update_notes
          post :audio, to: "meetings_audio#create"
          post :audio_chunk, to: "meetings_audio#chunk"
          post :audio_finalize, to: "meetings_audio#finalize"
          get  :audio, to: "meetings_audio#show"
          get  :peaks, to: "meetings_audio#peaks"
          get  :export
          get  :export_prompt
          get  :whiteboard, to: "meeting_whiteboards#show"
          post :whiteboard, to: "meeting_whiteboards#create"
          post :export, to: "meeting_transfers#export", as: :transfer_meeting_export
          get  :summary
          get  :transcripts
          post :lock
          delete :lock, to: "meetings#unlock"
          post :dismiss_schedule
          patch :owner, to: "meetings#update_owner"
          get    :collaborators
          post   :collaborators, action: :add_collaborator
          delete "collaborators/:user_id", action: :remove_collaborator, as: :remove_meeting_collaborator
          get   :domain_files
          put   :domain_files, to: "meetings#update_domain_files"
          post  :extract_terms
          # D'Flow 전송/연결 관리. ⚠️ `post :upload` 처럼 심볼만 쓰면 경로가 /meetings/:id/upload 가 됨
          # (기존 :start 라우트로 확인) — dflow/ 프리픽스를 원하므로 반드시 문자열 경로로 선언한다.
          post "dflow/upload", to: "meeting_dflow#upload"
          get  "dflow/status", to: "meeting_dflow#status"
          put  "dflow/link",   to: "meeting_dflow#link"
          post "dflow/claim",  to: "meeting_dflow#claim"
        end
        resources :transcripts, only: [] do
          member do
            patch :update_content
            patch :update_speaker
            post :split
          end
          collection do
            delete :destroy_batch
            post :bulk, action: :bulk_create
            # 기밀 구간 절단(비가역). 상세: docs/superpowers/specs/2026-07-31-transcript-redact-range-design.md
            post :redact
          end
        end
        resources :blocks, only: %i[index create update destroy] do
          member do
            patch :reorder
          end
        end
        resources :bookmarks, only: %i[index create update destroy],
                  controller: "meeting_bookmarks"
        resources :attachments, only: %i[index create update destroy],
                  controller: "meeting_attachments" do
          member do
            get :download
            patch :reorder
          end
        end
        resources :contacts, only: %i[index update destroy],
                  controller: "meeting_contacts"
        resources :glossary_entries, only: %i[create], controller: "glossary_entries"
        resources :chat_messages, only: %i[index create]
      end

      # Folders
      resources :folders, only: %i[index create update destroy] do
        member do
          post :move_to_project
          post :export, to: "folder_transfers#export"
          post :export_summaries, to: "folder_transfers#export_summaries"
          get  :domain_files
          put  :domain_files, to: "folders#update_domain_files"
          get    :collaborators
          post   :collaborators, action: :add_collaborator
          delete "collaborators/:user_id", action: :remove_collaborator, as: :remove_folder_collaborator
        end
        resources :glossary_entries, only: %i[index create], controller: "glossary_entries"
        resources :chat_messages, only: %i[index create],
                  controller: "scoped_chat_messages", defaults: { scope_type: "folder" }
      end
      resources :glossary_entries, only: %i[update destroy]

      # Domain files (용어집) — 기존 glossary(오타교정)와 완전 별개
      resources :domain_files, only: %i[index show create update destroy] do
        member do
          post :merge_terms
        end
      end

      # Tags
      resources :tags, only: %i[index create update destroy]

      # Speakers (화자 목록 조회 / 이름 변경 / 리셋)
      resources :speakers, only: %i[index update] do
        collection do
          delete :destroy_all
        end
      end

      # Meeting Templates
      resources :meeting_templates, only: %i[index create update destroy]

      # Prompt Templates
      resources :prompt_templates, only: %i[index create update destroy] do
        member do
          post :reset
        end
      end

      # Meeting & Folder transfer imports (nested under project for create-gate)
      post "projects/:project_id/meetings/import", to: "meeting_transfers#import"
      post "projects/:project_id/folders/import",  to: "folder_transfers#import"

      # Projects
      resources :projects, only: %i[index show create update destroy] do
        collection do
          post :import, to: "project_transfers#import"
        end
        member do
          get  :members
          post :members, action: :add_member
          patch  "members/:user_id", action: :update_member, as: :update_member
          delete "members/:user_id", action: :remove_member, as: :remove_member
          post :export, to: "project_transfers#export"
          post :export_summaries, to: "project_transfers#export_summaries"
          get  :domain_files
          put  :domain_files, to: "projects#update_domain_files"
          put  :favorite
        end
        resources :invites, only: %i[index create destroy], controller: "project_invites"
        resources :chat_messages, only: %i[index create],
                  controller: "scoped_chat_messages", defaults: { scope_type: "project" }
      end

      # 공개 초대(인증 불필요 — 미리보기 / redeem(가입 가능))
      get  "invite/:code", to: "invites#show"
      post "invite/:code/redeem", to: "invites#redeem"

      # Admin
      namespace :admin do
        resources :users, only: %i[index create update destroy] do
          member do
            post :reset_password
          end
        end

        # STT 용어 자동 학습 관리(컨트롤러 이름에 Admin::SttTermLearning 모듈을 만들지 않는다 — 서비스 상수 충돌 방지)
        scope "stt_term_learning" do
          get  "projects", to: "stt_term_learning#projects"
          get  "tree", to: "stt_term_learning#tree"
          get  "terms", to: "stt_term_learning#terms"
          post "terms/delete", to: "stt_term_learning#delete_terms"
          post "impact", to: "stt_term_learning#impact"
          post "moves", to: "stt_term_learning#moves"
          get  "settings", to: "stt_term_learning#settings"
          put  "settings", to: "stt_term_learning#update_settings"
          get  "runs", to: "stt_term_runs#index"
          get  "runs/:id", to: "stt_term_runs#show"
          post "runs/:id/revert", to: "stt_term_runs#revert"
          post "runs/:id/rerun", to: "stt_term_runs#rerun"
          post "runs/:run_id/items/:id/register", to: "stt_term_runs#register_item"
          post "meetings/:meeting_id/analyze", to: "stt_term_runs#analyze"
          get  "misrecognitions", to: "stt_misrecognitions#index"
          patch "misrecognitions/:id", to: "stt_misrecognitions#update"
        end
      end

      # LLM 프로필 (서버 풀 scope=server / 개인 풀 scope=personal)
      resources :llm_profiles, only: %i[index create update destroy]

      # 세컨드 브레인 외부 API(PAT) 발급·조회·폐기(웹 UI용, 기존 JWT 인증)
      resources :api_tokens, only: %i[index create destroy]
      get :skill_package, to: "skill_packages#show"

      # User-scoped settings
      namespace :user do
        resource :llm_settings, only: [ :show, :update ] do
          post :test, on: :collection
          post :models, on: :collection
          patch :toggle, on: :collection
        end
        resource :language_settings, only: [ :show, :update ]
        resource :password, only: [ :update ]
      end

      # Settings
      get  "settings", to: "settings#show"
      post "settings/stt_engine", to: "settings#update_stt"
      get  "settings/stt_file_engine", to: "settings#stt_file"
      put  "settings/stt_file_engine", to: "settings#update_stt_file"
      get  "settings/llm", to: "settings#llm"
      put  "settings/llm", to: "settings#update_llm"
      post "settings/llm/test", to: "settings#test_llm"
      get  "settings/hf", to: "settings#hf"
      put  "settings/hf", to: "settings#update_hf"
      get  "settings/app", to: "settings#app_settings"
      put  "settings/app", to: "settings#update_app_settings"
      get  "settings/dflow", to: "settings#dflow"
      put  "settings/dflow", to: "settings#update_dflow"
      get  "settings/whiteboard", to: "settings#whiteboard"
      put  "settings/whiteboard", to: "settings#update_whiteboard"

      # D'Flow 조회 프록시(시크릿을 프런트에 보내지 않기 위함). 인증: 로그인 사용자면 허용.
      get "dflow/minutes", to: "meeting_dflow#minutes"
      get "dflow/meta",    to: "meeting_dflow#meta"
    end
  end

  # ── 세컨드 브레인 외부 공개 API (PAT 인증, api/v1과 별도 인증·인가 경로) ──
  # /api/ext/v1/... 경로가 정본(§40·rack-attack initializer의 /api/ext/ prefix와 일치)이므로
  # 경로에만 /api 접두사를 붙이고, 컨트롤러 모듈은 Ext::V1::(namespace :api로 감싸면
  # Api::Ext::V1::... 을 찾게 되어 어긋난다) 그대로 두기 위해 scope를 쓴다.
  scope "/api" do
    namespace :ext do
      namespace :v1 do
        get :me, to: "me#show"
        post "meetings/:id/attachments", to: "meeting_attachments#create"
        get :search, to: "search#index"
        resources :projects, only: %i[index] do
          resources :folders, only: %i[index]
        end
        # 읽기 전용(index/show/transcripts/summary) — Ext::V1::MeetingsController.
        resources :meetings, only: %i[index show] do
          member do
            get :transcripts
            get :summary
          end
        end
        # 쓰기는 별도 컨트롤러로 분리 — Ext::V1::MeetingWritesController·MeetingNotesController.
        post "meetings",               to: "meeting_writes#create"
        post "meetings/:id/audio",     to: "meeting_writes#audio"
        post "meetings/:id/summarize", to: "meeting_writes#summarize"
        get  "meetings/:id/notes",     to: "meeting_notes#index"
        post "meetings/:id/notes",     to: "meeting_notes#create"
      end
    end
  end
end
