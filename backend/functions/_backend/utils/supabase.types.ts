export type Json =
  | string
  | number
  | boolean
  | null
  | { [key: string]: Json | undefined }
  | Json[]

export type Database = {
  // Allows to automatically instantiate createClient with right options
  // instead of createClient<Database, { PostgrestVersion: 'XX' }>(URL, KEY)
  __InternalSupabase: {
    PostgrestVersion: "14.15"
  }
  public: {
    Tables: {
      agent_doc_feedback: {
        Row: {
          apikey_id: number | null
          context: Json | null
          created_at: string
          first_seen_at: string
          id: string
          ip_hash: string | null
          kind: string
          last_seen_at: string
          message: string
          message_hash: string
          org_id: string | null
          page_path: string
          page_url: string
          repeat_count: number
          source: string
          user_id: string | null
        }
        ComputedFields: never
        Insert: {
          apikey_id?: number | null
          context?: Json | null
          created_at?: string
          first_seen_at?: string
          id?: string
          ip_hash?: string | null
          kind: string
          last_seen_at?: string
          message: string
          message_hash: string
          org_id?: string | null
          page_path: string
          page_url: string
          repeat_count?: number
          source: string
          user_id?: string | null
        }
        Update: {
          apikey_id?: number | null
          context?: Json | null
          created_at?: string
          first_seen_at?: string
          id?: string
          ip_hash?: string | null
          kind?: string
          last_seen_at?: string
          message?: string
          message_hash?: string
          org_id?: string | null
          page_path?: string
          page_url?: string
          repeat_count?: number
          source?: string
          user_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "agent_doc_feedback_apikey_id_fkey"
            columns: ["apikey_id"]
            isOneToOne: false
            referencedRelation: "apikeys"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "agent_doc_feedback_org_id_fkey"
            columns: ["org_id"]
            isOneToOne: false
            referencedRelation: "orgs"
            referencedColumns: ["id"]
          },
        ]
      }
      agent_doc_feedback_quota: {
        Row: {
          identity_key: string
          request_count: number
          window_started_at: string
        }
        ComputedFields: never
        Insert: {
          identity_key: string
          request_count?: number
          window_started_at?: string
        }
        Update: {
          identity_key?: string
          request_count?: number
          window_started_at?: string
        }
        Relationships: []
      }
      agent_identity_registrations: {
        Row: {
          apikey_id: number | null
          approved_at: string | null
          claim_attempt_token_hash: string | null
          claim_token_hash: string
          code_verified_by: string | null
          created_at: string
          encrypted_private_key: string
          encrypted_token: string | null
          exchanged_at: string | null
          expires_at: string
          id: string
          ip_hash: string | null
          last_polled_at: string | null
          login_hint: string
          public_key: string
          registration_type: string
          status: string
          user_code_attempts: number
          user_code_expires_at: string | null
          user_code_hash: string | null
          user_id: string | null
        }
        ComputedFields: never
        Insert: {
          apikey_id?: number | null
          approved_at?: string | null
          claim_attempt_token_hash?: string | null
          claim_token_hash: string
          code_verified_by?: string | null
          created_at?: string
          encrypted_private_key: string
          encrypted_token?: string | null
          exchanged_at?: string | null
          expires_at: string
          id?: string
          ip_hash?: string | null
          last_polled_at?: string | null
          login_hint: string
          public_key: string
          registration_type?: string
          status?: string
          user_code_attempts?: number
          user_code_expires_at?: string | null
          user_code_hash?: string | null
          user_id?: string | null
        }
        Update: {
          apikey_id?: number | null
          approved_at?: string | null
          claim_attempt_token_hash?: string | null
          claim_token_hash?: string
          code_verified_by?: string | null
          created_at?: string
          encrypted_private_key?: string
          encrypted_token?: string | null
          exchanged_at?: string | null
          expires_at?: string
          id?: string
          ip_hash?: string | null
          last_polled_at?: string | null
          login_hint?: string
          public_key?: string
          registration_type?: string
          status?: string
          user_code_attempts?: number
          user_code_expires_at?: string | null
          user_code_hash?: string | null
          user_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "agent_identity_registrations_apikey_id_fkey"
            columns: ["apikey_id"]
            isOneToOne: false
            referencedRelation: "apikeys"
            referencedColumns: ["id"]
          },
        ]
      }
      ai_release_usage_daily: {
        Row: {
          app_id: string
          changelog_requests: number
          day: string
          failures: number
          org_id: string
          requests: number
          successes: number
        }
        ComputedFields: never
        Insert: {
          app_id: string
          changelog_requests?: number
          day: string
          failures?: number
          org_id: string
          requests?: number
          successes?: number
        }
        Update: {
          app_id?: string
          changelog_requests?: number
          day?: string
          failures?: number
          org_id?: string
          requests?: number
          successes?: number
        }
        Relationships: [
          {
            foreignKeyName: "ai_release_usage_daily_org_id_fkey"
            columns: ["org_id"]
            isOneToOne: false
            referencedRelation: "orgs"
            referencedColumns: ["id"]
          },
        ]
      }
      apikey_global_permissions: {
        Row: {
          apikey_rbac_id: string
          created_at: string
          granted_by: string | null
          id: number
          permission_key: string
          reason: string | null
        }
        ComputedFields: never
        Insert: {
          apikey_rbac_id: string
          created_at?: string
          granted_by?: string | null
          id?: number
          permission_key: string
          reason?: string | null
        }
        Update: {
          apikey_rbac_id?: string
          created_at?: string
          granted_by?: string | null
          id?: number
          permission_key?: string
          reason?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "apikey_global_permissions_apikey_rbac_id_fkey"
            columns: ["apikey_rbac_id"]
            isOneToOne: false
            referencedRelation: "apikeys"
            referencedColumns: ["rbac_id"]
          },
          {
            foreignKeyName: "apikey_global_permissions_granted_by_fkey"
            columns: ["granted_by"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
        ]
      }
      apikeys: {
        Row: {
          created_at: string | null
          expires_at: string | null
          id: number
          key: string | null
          key_hash: string | null
          name: string
          rbac_id: string
          updated_at: string | null
          user_id: string
          check_apikey_hashed_key_enforcement: boolean | null
        }
        ComputedFields: "check_apikey_hashed_key_enforcement"
        Insert: {
          created_at?: string | null
          expires_at?: string | null
          id?: number
          key?: string | null
          key_hash?: string | null
          name: string
          rbac_id?: string
          updated_at?: string | null
          user_id: string
        }
        Update: {
          created_at?: string | null
          expires_at?: string | null
          id?: number
          key?: string | null
          key_hash?: string | null
          name?: string
          rbac_id?: string
          updated_at?: string | null
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "apikeys_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
        ]
      }
      app_build_credentials: {
        Row: {
          app_id: string
          ciphertext: string
          created_at: string
          created_by: string | null
          id: string
          key_version: string
          owner_org: string
          platform: string
          summary: NonNullable<Json>
          updated_at: string
          updated_by: string | null
        }
        ComputedFields: never
        Insert: {
          app_id: string
          ciphertext: string
          created_at?: string
          created_by?: string | null
          id?: string
          key_version: string
          owner_org: string
          platform: string
          summary?: NonNullable<Json>
          updated_at?: string
          updated_by?: string | null
        }
        Update: {
          app_id?: string
          ciphertext?: string
          created_at?: string
          created_by?: string | null
          id?: string
          key_version?: string
          owner_org?: string
          platform?: string
          summary?: NonNullable<Json>
          updated_at?: string
          updated_by?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "app_build_credentials_app_id_fkey"
            columns: ["app_id"]
            isOneToOne: false
            referencedRelation: "apps"
            referencedColumns: ["app_id"]
          },
        ]
      }
      app_code_sync: {
        Row: {
          account_login: string | null
          app_id: string
          branch: string
          ciphertext: string
          created_at: string
          created_by: string | null
          key_version: string
          owner_org: string
          provider: string
          repository: string
          updated_at: string
          updated_by: string | null
        }
        ComputedFields: never
        Insert: {
          account_login?: string | null
          app_id: string
          branch?: string
          ciphertext: string
          created_at?: string
          created_by?: string | null
          key_version: string
          owner_org: string
          provider?: string
          repository: string
          updated_at?: string
          updated_by?: string | null
        }
        Update: {
          account_login?: string | null
          app_id?: string
          branch?: string
          ciphertext?: string
          created_at?: string
          created_by?: string | null
          key_version?: string
          owner_org?: string
          provider?: string
          repository?: string
          updated_at?: string
          updated_by?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "app_code_sync_app_id_fkey"
            columns: ["app_id"]
            isOneToOne: true
            referencedRelation: "apps"
            referencedColumns: ["app_id"]
          },
          {
            foreignKeyName: "app_code_sync_created_by_fkey"
            columns: ["created_by"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "app_code_sync_updated_by_fkey"
            columns: ["updated_by"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
        ]
      }
      app_metrics_cache: {
        Row: {
          cached_at: string
          end_date: string
          id: number
          org_id: string
          response: NonNullable<Json>
          start_date: string
        }
        ComputedFields: never
        Insert: {
          cached_at?: string
          end_date: string
          id?: number
          org_id: string
          response: NonNullable<Json>
          start_date: string
        }
        Update: {
          cached_at?: string
          end_date?: string
          id?: number
          org_id?: string
          response?: NonNullable<Json>
          start_date?: string
        }
        Relationships: [
          {
            foreignKeyName: "app_metrics_cache_org_id_fkey"
            columns: ["org_id"]
            isOneToOne: false
            referencedRelation: "orgs"
            referencedColumns: ["id"]
          },
        ]
      }
      app_onboarding: {
        Row: {
          app_id: string
          queued_refresh_at: string | null
          refreshed_at: string | null
        }
        ComputedFields: never
        Insert: {
          app_id: string
          queued_refresh_at?: string | null
          refreshed_at?: string | null
        }
        Update: {
          app_id?: string
          queued_refresh_at?: string | null
          refreshed_at?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "app_onboarding_app_id_fkey"
            columns: ["app_id"]
            isOneToOne: true
            referencedRelation: "apps"
            referencedColumns: ["app_id"]
          },
        ]
      }
      app_ota_key_vault: {
        Row: {
          app_id: string
          created_at: string
          created_by: string | null
          envelope: NonNullable<Json>
          public_key: string
          public_key_sha256: string
          revision: number
          updated_at: string
          updated_by: string | null
        }
        ComputedFields: never
        Insert: {
          app_id: string
          created_at?: string
          created_by?: string | null
          envelope: NonNullable<Json>
          public_key: string
          public_key_sha256: string
          revision?: number
          updated_at?: string
          updated_by?: string | null
        }
        Update: {
          app_id?: string
          created_at?: string
          created_by?: string | null
          envelope?: NonNullable<Json>
          public_key?: string
          public_key_sha256?: string
          revision?: number
          updated_at?: string
          updated_by?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "app_ota_key_vault_app_id_fkey"
            columns: ["app_id"]
            isOneToOne: true
            referencedRelation: "apps"
            referencedColumns: ["app_id"]
          },
        ]
      }
      app_stats_refresh_state: {
        Row: {
          app_id: string
          owner_org: string
          stats_refresh_requested_at: string | null
          stats_updated_at: string | null
        }
        ComputedFields: never
        Insert: {
          app_id: string
          owner_org: string
          stats_refresh_requested_at?: string | null
          stats_updated_at?: string | null
        }
        Update: {
          app_id?: string
          owner_org?: string
          stats_refresh_requested_at?: string | null
          stats_updated_at?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "app_stats_refresh_state_app_id_fkey"
            columns: ["app_id"]
            isOneToOne: true
            referencedRelation: "apps"
            referencedColumns: ["app_id"]
          },
          {
            foreignKeyName: "app_stats_refresh_state_owner_org_fkey"
            columns: ["owner_org"]
            isOneToOne: false
            referencedRelation: "orgs"
            referencedColumns: ["id"]
          },
        ]
      }
      app_storage_cleanups: {
        Row: {
          app_id: string
          created_at: string
          deletion_recorded: boolean
          due_at: string
          first_pass_done: boolean
          owner_org: string
          pass: number
          record: NonNullable<Json>
          requeues: number
          running: boolean
        }
        ComputedFields: never
        Insert: {
          app_id: string
          created_at?: string
          deletion_recorded?: boolean
          due_at: string
          first_pass_done?: boolean
          owner_org: string
          pass?: number
          record: NonNullable<Json>
          requeues?: number
          running?: boolean
        }
        Update: {
          app_id?: string
          created_at?: string
          deletion_recorded?: boolean
          due_at?: string
          first_pass_done?: boolean
          owner_org?: string
          pass?: number
          record?: NonNullable<Json>
          requeues?: number
          running?: boolean
        }
        Relationships: []
      }
      app_versions: {
        Row: {
          app_id: string
          checksum: string | null
          cli_version: string | null
          comment: string | null
          created_at: string | null
          created_by_apikey_rbac_id: string | null
          deleted: boolean
          deleted_at: string | null
          external_url: string | null
          id: number
          key_id: string | null
          link: string | null
          manifest:
            | Database["public"]["CompositeTypes"]["manifest_entry"][]
            | null
          manifest_count: number
          min_update_version: string | null
          name: string
          native_packages: Json[] | null
          owner_org: string
          r2_path: string | null
          session_key: string | null
          storage_provider: string
          updated_at: string | null
          user_id: string | null
        }
        ComputedFields: never
        Insert: {
          app_id: string
          checksum?: string | null
          cli_version?: string | null
          comment?: string | null
          created_at?: string | null
          created_by_apikey_rbac_id?: string | null
          deleted?: boolean
          deleted_at?: string | null
          external_url?: string | null
          id?: number
          key_id?: string | null
          link?: string | null
          manifest?:
            | Database["public"]["CompositeTypes"]["manifest_entry"][]
            | null
          manifest_count?: number
          min_update_version?: string | null
          name: string
          native_packages?: Json[] | null
          owner_org: string
          r2_path?: string | null
          session_key?: string | null
          storage_provider?: string
          updated_at?: string | null
          user_id?: string | null
        }
        Update: {
          app_id?: string
          checksum?: string | null
          cli_version?: string | null
          comment?: string | null
          created_at?: string | null
          created_by_apikey_rbac_id?: string | null
          deleted?: boolean
          deleted_at?: string | null
          external_url?: string | null
          id?: number
          key_id?: string | null
          link?: string | null
          manifest?:
            | Database["public"]["CompositeTypes"]["manifest_entry"][]
            | null
          manifest_count?: number
          min_update_version?: string | null
          name?: string
          native_packages?: Json[] | null
          owner_org?: string
          r2_path?: string | null
          session_key?: string | null
          storage_provider?: string
          updated_at?: string | null
          user_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "app_versions_app_id_fkey"
            columns: ["app_id"]
            isOneToOne: false
            referencedRelation: "apps"
            referencedColumns: ["app_id"]
          },
          {
            foreignKeyName: "owner_org_id_fkey"
            columns: ["owner_org"]
            isOneToOne: false
            referencedRelation: "orgs"
            referencedColumns: ["id"]
          },
        ]
      }
      app_versions_meta: {
        Row: {
          app_id: string
          checksum: string
          created_at: string | null
          id: number
          owner_org: string
          size: number
          updated_at: string | null
        }
        ComputedFields: never
        Insert: {
          app_id: string
          checksum: string
          created_at?: string | null
          id?: number
          owner_org: string
          size: number
          updated_at?: string | null
        }
        Update: {
          app_id?: string
          checksum?: string
          created_at?: string | null
          id?: number
          owner_org?: string
          size?: number
          updated_at?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "app_versions_meta_app_id_fkey"
            columns: ["app_id"]
            isOneToOne: false
            referencedRelation: "apps"
            referencedColumns: ["app_id"]
          },
          {
            foreignKeyName: "app_versions_meta_id_fkey"
            columns: ["id"]
            isOneToOne: true
            referencedRelation: "app_versions"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "owner_org_id_fkey"
            columns: ["owner_org"]
            isOneToOne: false
            referencedRelation: "orgs"
            referencedColumns: ["id"]
          },
        ]
      }
      apps: {
        Row: {
          allow_device_custom_id: boolean
          allow_preview: boolean
          android_store_url: string | null
          app_id: string
          block_provider_infra_requests: boolean
          build_timeout_seconds: number
          build_timeout_updated_at: string
          bundle_incompatible_alert: string
          channel_device_count: number
          created_at: string | null
          created_from_onboarding: boolean
          default_upload_channel: string
          device_data_collection: NonNullable<Json>
          existing_app: boolean
          expose_metadata: boolean
          icon_url: string
          id: string | null
          ios_store_url: string | null
          last_version: string | null
          manifest_bundle_count: number
          name: string | null
          need_onboarding: boolean
          onboarding: NonNullable<Json>
          onboarding_completed_at: string | null
          owner_org: string
          retention: number
          rollout_channel_count: number
          rollout_paused_version_names: string[]
          serving_region_mode: string
          serving_regions: string[]
          transfer_history: Json[] | null
          updated_at: string | null
          user_id: string | null
        }
        ComputedFields: never
        Insert: {
          allow_device_custom_id?: boolean
          allow_preview?: boolean
          android_store_url?: string | null
          app_id: string
          block_provider_infra_requests?: boolean
          build_timeout_seconds?: number
          build_timeout_updated_at?: string
          bundle_incompatible_alert?: string
          channel_device_count?: number
          created_at?: string | null
          created_from_onboarding?: boolean
          default_upload_channel?: string
          device_data_collection?: NonNullable<Json>
          existing_app?: boolean
          expose_metadata?: boolean
          icon_url: string
          id?: string | null
          ios_store_url?: string | null
          last_version?: string | null
          manifest_bundle_count?: number
          name?: string | null
          need_onboarding?: boolean
          onboarding?: NonNullable<Json>
          onboarding_completed_at?: string | null
          owner_org: string
          retention?: number
          rollout_channel_count?: number
          rollout_paused_version_names?: string[]
          serving_region_mode?: string
          serving_regions?: string[]
          transfer_history?: Json[] | null
          updated_at?: string | null
          user_id?: string | null
        }
        Update: {
          allow_device_custom_id?: boolean
          allow_preview?: boolean
          android_store_url?: string | null
          app_id?: string
          block_provider_infra_requests?: boolean
          build_timeout_seconds?: number
          build_timeout_updated_at?: string
          bundle_incompatible_alert?: string
          channel_device_count?: number
          created_at?: string | null
          created_from_onboarding?: boolean
          default_upload_channel?: string
          device_data_collection?: NonNullable<Json>
          existing_app?: boolean
          expose_metadata?: boolean
          icon_url?: string
          id?: string | null
          ios_store_url?: string | null
          last_version?: string | null
          manifest_bundle_count?: number
          name?: string | null
          need_onboarding?: boolean
          onboarding?: NonNullable<Json>
          onboarding_completed_at?: string | null
          owner_org?: string
          retention?: number
          rollout_channel_count?: number
          rollout_paused_version_names?: string[]
          serving_region_mode?: string
          serving_regions?: string[]
          transfer_history?: Json[] | null
          updated_at?: string | null
          user_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "apps_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "owner_org_id_fkey"
            columns: ["owner_org"]
            isOneToOne: false
            referencedRelation: "orgs"
            referencedColumns: ["id"]
          },
        ]
      }
      audit_logs: {
        Row: {
          actor_apikey_id: number | null
          actor_apikey_name: string | null
          actor_type: string
          actor_user_email: string | null
          actor_user_id: string | null
          changed_fields: string[] | null
          created_at: string
          id: number
          new_record: Json | null
          old_record: Json | null
          operation: string
          org_id: string
          record_id: string
          table_name: string
          user_id: string | null
        }
        ComputedFields: never
        Insert: {
          actor_apikey_id?: number | null
          actor_apikey_name?: string | null
          actor_type?: string
          actor_user_email?: string | null
          actor_user_id?: string | null
          changed_fields?: string[] | null
          created_at?: string
          id?: number
          new_record?: Json | null
          old_record?: Json | null
          operation: string
          org_id: string
          record_id: string
          table_name: string
          user_id?: string | null
        }
        Update: {
          actor_apikey_id?: number | null
          actor_apikey_name?: string | null
          actor_type?: string
          actor_user_email?: string | null
          actor_user_id?: string | null
          changed_fields?: string[] | null
          created_at?: string
          id?: number
          new_record?: Json | null
          old_record?: Json | null
          operation?: string
          org_id?: string
          record_id?: string
          table_name?: string
          user_id?: string | null
        }
        Relationships: []
      }
      backfill_progress: {
        Row: {
          created_at: string
          cutover_at: string
          job_name: string
          last_processed_id: number | null
          last_processed_occurred_at: string | null
          scope_key: string
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          cutover_at: string
          job_name: string
          last_processed_id?: number | null
          last_processed_occurred_at?: string | null
          scope_key: string
          updated_at?: string
        }
        Update: {
          created_at?: string
          cutover_at?: string
          job_name?: string
          last_processed_id?: number | null
          last_processed_occurred_at?: string | null
          scope_key?: string
          updated_at?: string
        }
        Relationships: []
      }
      bandwidth_usage: {
        Row: {
          app_id: string
          device_id: string
          file_size: number
          id: number
          timestamp: string
        }
        ComputedFields: never
        Insert: {
          app_id: string
          device_id: string
          file_size: number
          id?: number
          timestamp?: string
        }
        Update: {
          app_id?: string
          device_id?: string
          file_size?: number
          id?: number
          timestamp?: string
        }
        Relationships: []
      }
      build_credentials_upload_token_uses: {
        Row: {
          app_id: string
          expires_at: string
          nonce: string
          used_at: string
        }
        ComputedFields: never
        Insert: {
          app_id: string
          expires_at: string
          nonce: string
          used_at?: string
        }
        Update: {
          app_id?: string
          expires_at?: string
          nonce?: string
          used_at?: string
        }
        Relationships: []
      }
      build_ios_devices: {
        Row: {
          app_id: string
          apple_device_id: string | null
          created_at: string
          id: string
          last_error: string | null
          name: string
          os_version: string
          owner_org: string
          product: string
          status: string
          udid: string
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          app_id: string
          apple_device_id?: string | null
          created_at?: string
          id?: string
          last_error?: string | null
          name?: string
          os_version?: string
          owner_org: string
          product?: string
          status?: string
          udid: string
          updated_at?: string
        }
        Update: {
          app_id?: string
          apple_device_id?: string | null
          created_at?: string
          id?: string
          last_error?: string | null
          name?: string
          os_version?: string
          owner_org?: string
          product?: string
          status?: string
          udid?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "build_ios_devices_app_id_fkey"
            columns: ["app_id"]
            isOneToOne: false
            referencedRelation: "apps"
            referencedColumns: ["app_id"]
          },
        ]
      }
      build_logs: {
        Row: {
          app_id: string | null
          billable_seconds: number
          build_id: string
          build_time_unit: number
          created_at: string
          id: string
          org_id: string
          platform: string
          user_id: string | null
        }
        ComputedFields: never
        Insert: {
          app_id?: string | null
          billable_seconds: number
          build_id: string
          build_time_unit: number
          created_at?: string
          id?: string
          org_id: string
          platform: string
          user_id?: string | null
        }
        Update: {
          app_id?: string | null
          billable_seconds?: number
          build_id?: string
          build_time_unit?: number
          created_at?: string
          id?: string
          org_id?: string
          platform?: string
          user_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "build_logs_app_id_fkey"
            columns: ["app_id"]
            isOneToOne: false
            referencedRelation: "apps"
            referencedColumns: ["app_id"]
          },
          {
            foreignKeyName: "build_logs_org_id_fkey"
            columns: ["org_id"]
            isOneToOne: false
            referencedRelation: "orgs"
            referencedColumns: ["id"]
          },
        ]
      }
      build_requests: {
        Row: {
          ai_analyzed: boolean
          app_id: string
          build_config: Json | null
          build_mode: string
          builder_job_id: string | null
          completed_at: string | null
          created_at: string
          id: string
          ios_dependency_manager: string | null
          is_trial: boolean
          last_error: string | null
          owner_org: string
          platform: string
          queue_priority: number | null
          requested_by: string
          runner_wait_seconds: number
          started_at: string | null
          status: string
          updated_at: string
          upload_expires_at: string
          upload_path: string
          upload_session_key: string
          upload_url: string
          uses_stored_credentials: boolean
          xcode_version: string | null
        }
        ComputedFields: never
        Insert: {
          ai_analyzed?: boolean
          app_id: string
          build_config?: Json | null
          build_mode?: string
          builder_job_id?: string | null
          completed_at?: string | null
          created_at?: string
          id?: string
          ios_dependency_manager?: string | null
          is_trial?: boolean
          last_error?: string | null
          owner_org: string
          platform: string
          queue_priority?: number | null
          requested_by: string
          runner_wait_seconds?: number
          started_at?: string | null
          status?: string
          updated_at?: string
          upload_expires_at: string
          upload_path: string
          upload_session_key: string
          upload_url: string
          uses_stored_credentials?: boolean
          xcode_version?: string | null
        }
        Update: {
          ai_analyzed?: boolean
          app_id?: string
          build_config?: Json | null
          build_mode?: string
          builder_job_id?: string | null
          completed_at?: string | null
          created_at?: string
          id?: string
          ios_dependency_manager?: string | null
          is_trial?: boolean
          last_error?: string | null
          owner_org?: string
          platform?: string
          queue_priority?: number | null
          requested_by?: string
          runner_wait_seconds?: number
          started_at?: string | null
          status?: string
          updated_at?: string
          upload_expires_at?: string
          upload_path?: string
          upload_session_key?: string
          upload_url?: string
          uses_stored_credentials?: boolean
          xcode_version?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "build_requests_app_id_fkey"
            columns: ["app_id"]
            isOneToOne: false
            referencedRelation: "apps"
            referencedColumns: ["app_id"]
          },
          {
            foreignKeyName: "build_requests_owner_org_fkey"
            columns: ["owner_org"]
            isOneToOne: false
            referencedRelation: "orgs"
            referencedColumns: ["id"]
          },
        ]
      }
      build_trial_attempts: {
        Row: {
          app_id: string
          attempts: number
          created_at: string
          owner_org: string
          platform: string
          succeeded: boolean
          updated_at: string
          user_id: string
        }
        ComputedFields: never
        Insert: {
          app_id: string
          attempts?: number
          created_at?: string
          owner_org: string
          platform: string
          succeeded?: boolean
          updated_at?: string
          user_id: string
        }
        Update: {
          app_id?: string
          attempts?: number
          created_at?: string
          owner_org?: string
          platform?: string
          succeeded?: boolean
          updated_at?: string
          user_id?: string
        }
        Relationships: []
      }
      cancel_attempts: {
        Row: {
          canceled_at: string | null
          created_at: string
          customer_id: string
          founder_call_clicked_at: string | null
          founder_call_shown: boolean
          id: string
          offer_id: string | null
          org_id: string
          reason: string
        }
        ComputedFields: never
        Insert: {
          canceled_at?: string | null
          created_at?: string
          customer_id: string
          founder_call_clicked_at?: string | null
          founder_call_shown?: boolean
          id?: string
          offer_id?: string | null
          org_id: string
          reason: string
        }
        Update: {
          canceled_at?: string | null
          created_at?: string
          customer_id?: string
          founder_call_clicked_at?: string | null
          founder_call_shown?: boolean
          id?: string
          offer_id?: string | null
          org_id?: string
          reason?: string
        }
        Relationships: [
          {
            foreignKeyName: "cancel_attempts_offer_id_fkey"
            columns: ["offer_id"]
            isOneToOne: false
            referencedRelation: "cancel_save_offers"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "cancel_attempts_org_id_fkey"
            columns: ["org_id"]
            isOneToOne: false
            referencedRelation: "orgs"
            referencedColumns: ["id"]
          },
        ]
      }
      cancel_save_offers: {
        Row: {
          billing_account: string
          coupon_id: string | null
          created_at: string
          credit_grant_id: string | null
          credits: number | null
          currency: string
          customer_id: string
          discount_end: string | null
          discount_start: string | null
          duration_months: number | null
          id: string
          monthly_amount: number
          offer_type: string
          org_id: string
          outcome: string
          percent_off: number | null
          reason: string
          responded_at: string | null
          subscription_id: string
        }
        ComputedFields: never
        Insert: {
          billing_account: string
          coupon_id?: string | null
          created_at?: string
          credit_grant_id?: string | null
          credits?: number | null
          currency: string
          customer_id: string
          discount_end?: string | null
          discount_start?: string | null
          duration_months?: number | null
          id?: string
          monthly_amount: number
          offer_type?: string
          org_id: string
          outcome?: string
          percent_off?: number | null
          reason: string
          responded_at?: string | null
          subscription_id: string
        }
        Update: {
          billing_account?: string
          coupon_id?: string | null
          created_at?: string
          credit_grant_id?: string | null
          credits?: number | null
          currency?: string
          customer_id?: string
          discount_end?: string | null
          discount_start?: string | null
          duration_months?: number | null
          id?: string
          monthly_amount?: number
          offer_type?: string
          org_id?: string
          outcome?: string
          percent_off?: number | null
          reason?: string
          responded_at?: string | null
          subscription_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "cancel_save_offers_credit_grant_id_fkey"
            columns: ["credit_grant_id"]
            isOneToOne: false
            referencedRelation: "usage_credit_grants"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "cancel_save_offers_org_id_fkey"
            columns: ["org_id"]
            isOneToOne: false
            referencedRelation: "orgs"
            referencedColumns: ["id"]
          },
        ]
      }
      capgo_credits_steps: {
        Row: {
          created_at: string
          id: number
          org_id: string | null
          price_per_unit: number
          step_max: number
          step_min: number
          type: string
          unit_factor: number
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          id?: number
          org_id?: string | null
          price_per_unit: number
          step_max: number
          step_min: number
          type: string
          unit_factor?: number
          updated_at?: string
        }
        Update: {
          created_at?: string
          id?: number
          org_id?: string | null
          price_per_unit?: number
          step_max?: number
          step_min?: number
          type?: string
          unit_factor?: number
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "capgo_credits_steps_org_id_fkey"
            columns: ["org_id"]
            isOneToOne: false
            referencedRelation: "orgs"
            referencedColumns: ["id"]
          },
        ]
      }
      channel_auto_pause_attempts: {
        Row: {
          channel_id: number
          failed_at: string
        }
        ComputedFields: never
        Insert: {
          channel_id: number
          failed_at: string
        }
        Update: {
          channel_id?: number
          failed_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "channel_auto_pause_attempts_channel_id_fkey"
            columns: ["channel_id"]
            isOneToOne: true
            referencedRelation: "channels"
            referencedColumns: ["id"]
          },
        ]
      }
      channel_devices: {
        Row: {
          app_id: string
          channel_id: number
          created_at: string | null
          device_id: string
          id: number
          is_self_set: boolean
          owner_org: string
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          app_id: string
          channel_id: number
          created_at?: string | null
          device_id: string
          id?: number
          is_self_set?: boolean
          owner_org: string
          updated_at?: string
        }
        Update: {
          app_id?: string
          channel_id?: number
          created_at?: string | null
          device_id?: string
          id?: number
          is_self_set?: boolean
          owner_org?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "channel_devices_app_id_fkey"
            columns: ["app_id"]
            isOneToOne: false
            referencedRelation: "apps"
            referencedColumns: ["app_id"]
          },
          {
            foreignKeyName: "channel_devices_channel_id_fkey"
            columns: ["channel_id"]
            isOneToOne: false
            referencedRelation: "channels"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "owner_org_id_fkey"
            columns: ["owner_org"]
            isOneToOne: false
            referencedRelation: "orgs"
            referencedColumns: ["id"]
          },
        ]
      }
      channel_permission_overrides: {
        Row: {
          channel_id: number
          created_at: string
          id: string
          is_allowed: boolean
          permission_key: string
          principal_id: string
          principal_type: string
        }
        ComputedFields: never
        Insert: {
          channel_id: number
          created_at?: string
          id?: string
          is_allowed: boolean
          permission_key: string
          principal_id: string
          principal_type: string
        }
        Update: {
          channel_id?: number
          created_at?: string
          id?: string
          is_allowed?: boolean
          permission_key?: string
          principal_id?: string
          principal_type?: string
        }
        Relationships: [
          {
            foreignKeyName: "channel_permission_overrides_channel_id_fkey"
            columns: ["channel_id"]
            isOneToOne: false
            referencedRelation: "channels"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "channel_permission_overrides_permission_key_fkey"
            columns: ["permission_key"]
            isOneToOne: false
            referencedRelation: "permissions"
            referencedColumns: ["key"]
          },
        ]
      }
      channels: {
        Row: {
          allow_dev: boolean
          allow_device: boolean
          allow_device_self_set: boolean
          allow_emulator: boolean
          allow_prod: boolean
          android: boolean
          app_id: string
          auto_pause_action: string
          auto_pause_confidence: number
          auto_pause_cooldown_minutes: number
          auto_pause_enabled: boolean
          auto_pause_failure_rate_bps: number | null
          auto_pause_last_checked_at: string | null
          auto_pause_last_triggered_at: string | null
          auto_pause_min_attempts: number | null
          auto_pause_min_failures: number | null
          auto_pause_window_minutes: number
          bundle_alert_enabled: boolean | null
          created_at: string
          created_by: string
          disable_auto_update: Database["public"]["Enums"]["disable_update"]
          disable_auto_update_under_native: boolean
          electron: boolean
          id: number
          ios: boolean
          name: string
          owner_org: string
          paused_at: string | null
          public: boolean
          rbac_id: string
          rollout_cache_ttl_seconds: number
          rollout_enabled: boolean
          rollout_id: string
          rollout_pause_reason: string | null
          rollout_paused_at: string | null
          rollout_percentage_bps: number
          rollout_version: number | null
          update_package: Database["public"]["Enums"]["channel_update_package"]
          updated_at: string
          version: number | null
        }
        ComputedFields: never
        Insert: {
          allow_dev?: boolean
          allow_device?: boolean
          allow_device_self_set?: boolean
          allow_emulator?: boolean
          allow_prod?: boolean
          android?: boolean
          app_id: string
          auto_pause_action?: string
          auto_pause_confidence?: number
          auto_pause_cooldown_minutes?: number
          auto_pause_enabled?: boolean
          auto_pause_failure_rate_bps?: number | null
          auto_pause_last_checked_at?: string | null
          auto_pause_last_triggered_at?: string | null
          auto_pause_min_attempts?: number | null
          auto_pause_min_failures?: number | null
          auto_pause_window_minutes?: number
          bundle_alert_enabled?: boolean | null
          created_at?: string
          created_by: string
          disable_auto_update?: Database["public"]["Enums"]["disable_update"]
          disable_auto_update_under_native?: boolean
          electron?: boolean
          id?: number
          ios?: boolean
          name: string
          owner_org: string
          paused_at?: string | null
          public?: boolean
          rbac_id?: string
          rollout_cache_ttl_seconds?: number
          rollout_enabled?: boolean
          rollout_id?: string
          rollout_pause_reason?: string | null
          rollout_paused_at?: string | null
          rollout_percentage_bps?: number
          rollout_version?: number | null
          update_package?: Database["public"]["Enums"]["channel_update_package"]
          updated_at?: string
          version?: number | null
        }
        Update: {
          allow_dev?: boolean
          allow_device?: boolean
          allow_device_self_set?: boolean
          allow_emulator?: boolean
          allow_prod?: boolean
          android?: boolean
          app_id?: string
          auto_pause_action?: string
          auto_pause_confidence?: number
          auto_pause_cooldown_minutes?: number
          auto_pause_enabled?: boolean
          auto_pause_failure_rate_bps?: number | null
          auto_pause_last_checked_at?: string | null
          auto_pause_last_triggered_at?: string | null
          auto_pause_min_attempts?: number | null
          auto_pause_min_failures?: number | null
          auto_pause_window_minutes?: number
          bundle_alert_enabled?: boolean | null
          created_at?: string
          created_by?: string
          disable_auto_update?: Database["public"]["Enums"]["disable_update"]
          disable_auto_update_under_native?: boolean
          electron?: boolean
          id?: number
          ios?: boolean
          name?: string
          owner_org?: string
          paused_at?: string | null
          public?: boolean
          rbac_id?: string
          rollout_cache_ttl_seconds?: number
          rollout_enabled?: boolean
          rollout_id?: string
          rollout_pause_reason?: string | null
          rollout_paused_at?: string | null
          rollout_percentage_bps?: number
          rollout_version?: number | null
          update_package?: Database["public"]["Enums"]["channel_update_package"]
          updated_at?: string
          version?: number | null
        }
        Relationships: [
          {
            foreignKeyName: "channels_app_id_fkey"
            columns: ["app_id"]
            isOneToOne: false
            referencedRelation: "apps"
            referencedColumns: ["app_id"]
          },
          {
            foreignKeyName: "channels_rollout_version_fkey"
            columns: ["rollout_version"]
            isOneToOne: false
            referencedRelation: "app_versions"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "channels_version_fkey"
            columns: ["version"]
            isOneToOne: false
            referencedRelation: "app_versions"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "owner_org_id_fkey"
            columns: ["owner_org"]
            isOneToOne: false
            referencedRelation: "orgs"
            referencedColumns: ["id"]
          },
        ]
      }
      compatibility_events: {
        Row: {
          app_id: string
          change_occurred_at: string
          channel_id: number | null
          channel_name: string
          created_at: string
          current_version_id: number | null
          current_version_name: string
          id: number
          offenders: NonNullable<Json>
          org_id: string
          platform: string
          previous_version_id: number | null
          previous_version_name: string
          resolution_kind: string | null
          resolution_note: string | null
          resolved_at: string | null
          resolved_by: string | null
          source: string
        }
        ComputedFields: never
        Insert: {
          app_id: string
          change_occurred_at?: string
          channel_id?: number | null
          channel_name: string
          created_at?: string
          current_version_id?: number | null
          current_version_name: string
          id?: never
          offenders?: NonNullable<Json>
          org_id: string
          platform: string
          previous_version_id?: number | null
          previous_version_name: string
          resolution_kind?: string | null
          resolution_note?: string | null
          resolved_at?: string | null
          resolved_by?: string | null
          source: string
        }
        Update: {
          app_id?: string
          change_occurred_at?: string
          channel_id?: number | null
          channel_name?: string
          created_at?: string
          current_version_id?: number | null
          current_version_name?: string
          id?: never
          offenders?: NonNullable<Json>
          org_id?: string
          platform?: string
          previous_version_id?: number | null
          previous_version_name?: string
          resolution_kind?: string | null
          resolution_note?: string | null
          resolved_at?: string | null
          resolved_by?: string | null
          source?: string
        }
        Relationships: [
          {
            foreignKeyName: "compatibility_events_app_id_fkey"
            columns: ["app_id"]
            isOneToOne: false
            referencedRelation: "apps"
            referencedColumns: ["app_id"]
          },
          {
            foreignKeyName: "compatibility_events_org_id_fkey"
            columns: ["org_id"]
            isOneToOne: false
            referencedRelation: "orgs"
            referencedColumns: ["id"]
          },
        ]
      }
      credit_auto_top_up_claims: {
        Row: {
          amount: number
          claimed_at: string
          id: string
          org_id: string
          released_at: string | null
        }
        ComputedFields: never
        Insert: {
          amount: number
          claimed_at?: string
          id?: string
          org_id: string
          released_at?: string | null
        }
        Update: {
          amount?: number
          claimed_at?: string
          id?: string
          org_id?: string
          released_at?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "credit_auto_top_up_claims_org_id_fkey"
            columns: ["org_id"]
            isOneToOne: false
            referencedRelation: "orgs"
            referencedColumns: ["id"]
          },
        ]
      }
      cron_scheduler_state: {
        Row: {
          id: boolean
          last_minute_run: string
        }
        ComputedFields: never
        Insert: {
          id?: boolean
          last_minute_run?: string
        }
        Update: {
          id?: boolean
          last_minute_run?: string
        }
        Relationships: []
      }
      cron_tasks: {
        Row: {
          batch_size: number | null
          created_at: string
          description: string | null
          enabled: boolean
          hour_interval: number | null
          id: number
          minute_interval: number | null
          name: string
          payload: Json | null
          run_at_hour: number | null
          run_at_minute: number | null
          run_at_second: number | null
          run_on_day: number | null
          run_on_dow: number | null
          second_interval: number | null
          target: string
          task_type: Database["public"]["Enums"]["cron_task_type"]
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          batch_size?: number | null
          created_at?: string
          description?: string | null
          enabled?: boolean
          hour_interval?: number | null
          id?: number
          minute_interval?: number | null
          name: string
          payload?: Json | null
          run_at_hour?: number | null
          run_at_minute?: number | null
          run_at_second?: number | null
          run_on_day?: number | null
          run_on_dow?: number | null
          second_interval?: number | null
          target: string
          task_type?: Database["public"]["Enums"]["cron_task_type"]
          updated_at?: string
        }
        Update: {
          batch_size?: number | null
          created_at?: string
          description?: string | null
          enabled?: boolean
          hour_interval?: number | null
          id?: number
          minute_interval?: number | null
          name?: string
          payload?: Json | null
          run_at_hour?: number | null
          run_at_minute?: number | null
          run_at_second?: number | null
          run_on_day?: number | null
          run_on_dow?: number | null
          second_interval?: number | null
          target?: string
          task_type?: Database["public"]["Enums"]["cron_task_type"]
          updated_at?: string
        }
        Relationships: []
      }
      daily_bandwidth: {
        Row: {
          app_id: string
          bandwidth: number
          date: string
          id: number
        }
        ComputedFields: never
        Insert: {
          app_id: string
          bandwidth: number
          date: string
          id?: number
        }
        Update: {
          app_id?: string
          bandwidth?: number
          date?: string
          id?: number
        }
        Relationships: []
      }
      daily_build_time: {
        Row: {
          app_id: string
          build_count: number
          build_time_unit: number
          date: string
        }
        ComputedFields: never
        Insert: {
          app_id: string
          build_count?: number
          build_time_unit?: number
          date: string
        }
        Update: {
          app_id?: string
          build_count?: number
          build_time_unit?: number
          date?: string
        }
        Relationships: []
      }
      daily_mau: {
        Row: {
          app_id: string
          date: string
          id: number
          mau: number
        }
        ComputedFields: never
        Insert: {
          app_id: string
          date: string
          id?: number
          mau: number
        }
        Update: {
          app_id?: string
          date?: string
          id?: number
          mau?: number
        }
        Relationships: []
      }
      daily_revenue_metrics: {
        Row: {
          churn_mrr: number
          churn_mrr_enterprise: number
          churn_mrr_maker: number
          churn_mrr_solo: number
          churn_mrr_team: number
          churn_reason: string | null
          contraction_mrr: number
          contraction_mrr_enterprise: number
          contraction_mrr_maker: number
          contraction_mrr_solo: number
          contraction_mrr_team: number
          created_at: string
          customer_id: string
          date_id: string
          expansion_mrr: number
          new_business_mrr: number
          opening_mrr: number
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          churn_mrr?: number
          churn_mrr_enterprise?: number
          churn_mrr_maker?: number
          churn_mrr_solo?: number
          churn_mrr_team?: number
          churn_reason?: string | null
          contraction_mrr?: number
          contraction_mrr_enterprise?: number
          contraction_mrr_maker?: number
          contraction_mrr_solo?: number
          contraction_mrr_team?: number
          created_at?: string
          customer_id: string
          date_id: string
          expansion_mrr?: number
          new_business_mrr?: number
          opening_mrr?: number
          updated_at?: string
        }
        Update: {
          churn_mrr?: number
          churn_mrr_enterprise?: number
          churn_mrr_maker?: number
          churn_mrr_solo?: number
          churn_mrr_team?: number
          churn_reason?: string | null
          contraction_mrr?: number
          contraction_mrr_enterprise?: number
          contraction_mrr_maker?: number
          contraction_mrr_solo?: number
          contraction_mrr_team?: number
          created_at?: string
          customer_id?: string
          date_id?: string
          expansion_mrr?: number
          new_business_mrr?: number
          opening_mrr?: number
          updated_at?: string
        }
        Relationships: []
      }
      daily_storage_hourly: {
        Row: {
          app_id: string
          created_at: string
          cycle_start: string
          date: string
          owner_org: string
          segment_start: string
          storage_byte_hours: number
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          app_id: string
          created_at?: string
          cycle_start: string
          date: string
          owner_org: string
          segment_start?: string
          storage_byte_hours?: number
          updated_at?: string
        }
        Update: {
          app_id?: string
          created_at?: string
          cycle_start?: string
          date?: string
          owner_org?: string
          segment_start?: string
          storage_byte_hours?: number
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "daily_storage_hourly_owner_org_fkey"
            columns: ["owner_org"]
            isOneToOne: false
            referencedRelation: "orgs"
            referencedColumns: ["id"]
          },
        ]
      }
      daily_storage_hourly_refreshes: {
        Row: {
          app_id: string
          calculated_until: string
          cycle_start: string
          owner_org: string
          segment_start: string
          written_at: string
        }
        ComputedFields: never
        Insert: {
          app_id: string
          calculated_until: string
          cycle_start: string
          owner_org: string
          segment_start: string
          written_at: string
        }
        Update: {
          app_id?: string
          calculated_until?: string
          cycle_start?: string
          owner_org?: string
          segment_start?: string
          written_at?: string
        }
        Relationships: []
      }
      daily_version: {
        Row: {
          app_id: string
          date: string
          fail: number | null
          get: number | null
          install: number | null
          uninstall: number | null
          version_id: number | null
          version_name: string
        }
        ComputedFields: never
        Insert: {
          app_id: string
          date: string
          fail?: number | null
          get?: number | null
          install?: number | null
          uninstall?: number | null
          version_id?: number | null
          version_name: string
        }
        Update: {
          app_id?: string
          date?: string
          fail?: number | null
          get?: number | null
          install?: number | null
          uninstall?: number | null
          version_id?: number | null
          version_name?: string
        }
        Relationships: []
      }
      deleted_account: {
        Row: {
          created_at: string | null
          email: string
          id: string
        }
        ComputedFields: never
        Insert: {
          created_at?: string | null
          email?: string
          id?: string
        }
        Update: {
          created_at?: string | null
          email?: string
          id?: string
        }
        Relationships: []
      }
      deleted_apps: {
        Row: {
          app_id: string
          created_at: string | null
          deleted_at: string | null
          id: number
          owner_org: string
          transfer_history: Json[] | null
        }
        ComputedFields: never
        Insert: {
          app_id: string
          created_at?: string | null
          deleted_at?: string | null
          id?: number
          owner_org: string
          transfer_history?: Json[] | null
        }
        Update: {
          app_id?: string
          created_at?: string | null
          deleted_at?: string | null
          id?: number
          owner_org?: string
          transfer_history?: Json[] | null
        }
        Relationships: []
      }
      delta_files: {
        Row: {
          app_id: string
          created_at: string
          entry_key: string
          file_hash: string
          file_hash_bin: string | null
          file_name: string
          file_size: number
          id: number
          path_key: string
          path_org: string | null
          path_session: string | null
          path_session_id: number | null
          path_sha: string | null
          s3_path: string
        }
        ComputedFields: never
        Insert: {
          app_id: string
          created_at?: string
          entry_key: string
          file_hash: string
          file_hash_bin?: string | null
          file_name: string
          file_size?: number
          id?: number
          path_key: string
          path_org?: string | null
          path_session?: string | null
          path_session_id?: number | null
          path_sha?: string | null
          s3_path: string
        }
        Update: {
          app_id?: string
          created_at?: string
          entry_key?: string
          file_hash?: string
          file_hash_bin?: string | null
          file_name?: string
          file_size?: number
          id?: number
          path_key?: string
          path_org?: string | null
          path_session?: string | null
          path_session_id?: number | null
          path_sha?: string | null
          s3_path?: string
        }
        Relationships: [
          {
            foreignKeyName: "delta_files_app_id_fkey"
            columns: ["app_id"]
            isOneToOne: false
            referencedRelation: "apps"
            referencedColumns: ["app_id"]
          },
        ]
      }
      delta_gc_orphan_prefixes: {
        Row: {
          app_id: string
          claimed_until: string | null
          created_at: string
          lease_until: string | null
          list_cursor: string | null
          org: string
          prefix: string
        }
        ComputedFields: never
        Insert: {
          app_id: string
          claimed_until?: string | null
          created_at?: string
          lease_until?: string | null
          list_cursor?: string | null
          org: string
          prefix: string
        }
        Update: {
          app_id?: string
          claimed_until?: string | null
          created_at?: string
          lease_until?: string | null
          list_cursor?: string | null
          org?: string
          prefix?: string
        }
        Relationships: []
      }
      delta_gc_state: {
        Row: {
          app_id: string
          known_orgs: string[]
          known_orgs_synced: boolean
          last_error: string | null
          last_run_at: string | null
          lease_until: string | null
          list_cursor: string | null
          list_org: string | null
          next_run_at: string
          pending_orgs: string[] | null
        }
        ComputedFields: never
        Insert: {
          app_id: string
          known_orgs?: string[]
          known_orgs_synced?: boolean
          last_error?: string | null
          last_run_at?: string | null
          lease_until?: string | null
          list_cursor?: string | null
          list_org?: string | null
          next_run_at?: string
          pending_orgs?: string[] | null
        }
        Update: {
          app_id?: string
          known_orgs?: string[]
          known_orgs_synced?: boolean
          last_error?: string | null
          last_run_at?: string | null
          lease_until?: string | null
          list_cursor?: string | null
          list_org?: string | null
          next_run_at?: string
          pending_orgs?: string[] | null
        }
        Relationships: [
          {
            foreignKeyName: "delta_gc_state_app_id_fkey"
            columns: ["app_id"]
            isOneToOne: true
            referencedRelation: "apps"
            referencedColumns: ["app_id"]
          },
        ]
      }
      delta_gc_unsettled_deletes: {
        Row: {
          app_id: string
          backup_id: string | null
          checks: number
          path: string
          recorded_at: string
        }
        ComputedFields: never
        Insert: {
          app_id: string
          backup_id?: string | null
          checks?: number
          path: string
          recorded_at?: string
        }
        Update: {
          app_id?: string
          backup_id?: string | null
          checks?: number
          path?: string
          recorded_at?: string
        }
        Relationships: []
      }
      delta_sessions: {
        Row: {
          app_id: string
          id: number
          session: string
        }
        ComputedFields: never
        Insert: {
          app_id: string
          id?: number
          session: string
        }
        Update: {
          app_id?: string
          id?: number
          session?: string
        }
        Relationships: [
          {
            foreignKeyName: "delta_sessions_app_id_fkey"
            columns: ["app_id"]
            isOneToOne: false
            referencedRelation: "apps"
            referencedColumns: ["app_id"]
          },
        ]
      }
      delta_version_prune_queue: {
        Row: {
          app_id: string
          app_version_id: number
          prune_after: string
        }
        ComputedFields: never
        Insert: {
          app_id: string
          app_version_id: number
          prune_after: string
        }
        Update: {
          app_id?: string
          app_version_id?: number
          prune_after?: string
        }
        Relationships: [
          {
            foreignKeyName: "delta_version_prune_queue_app_version_id_fkey"
            columns: ["app_version_id"]
            isOneToOne: true
            referencedRelation: "app_versions"
            referencedColumns: ["id"]
          },
        ]
      }
      deploy_history: {
        Row: {
          app_id: string
          channel_id: number
          created_at: string | null
          created_by: string
          deployed_at: string | null
          id: number
          install_stats_email_sent_at: string | null
          owner_org: string
          updated_at: string | null
          version_id: number
        }
        ComputedFields: never
        Insert: {
          app_id: string
          channel_id: number
          created_at?: string | null
          created_by: string
          deployed_at?: string | null
          id?: number
          install_stats_email_sent_at?: string | null
          owner_org: string
          updated_at?: string | null
          version_id: number
        }
        Update: {
          app_id?: string
          channel_id?: number
          created_at?: string | null
          created_by?: string
          deployed_at?: string | null
          id?: number
          install_stats_email_sent_at?: string | null
          owner_org?: string
          updated_at?: string | null
          version_id?: number
        }
        Relationships: [
          {
            foreignKeyName: "deploy_history_app_id_fkey"
            columns: ["app_id"]
            isOneToOne: false
            referencedRelation: "apps"
            referencedColumns: ["app_id"]
          },
          {
            foreignKeyName: "deploy_history_channel_id_fkey"
            columns: ["channel_id"]
            isOneToOne: false
            referencedRelation: "channels"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "deploy_history_created_by_fkey"
            columns: ["created_by"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "deploy_history_version_id_fkey"
            columns: ["version_id"]
            isOneToOne: false
            referencedRelation: "app_versions"
            referencedColumns: ["id"]
          },
        ]
      }
      device_usage: {
        Row: {
          app_id: string
          device_id: string
          id: number
          org_id: string
          platform: string | null
          timestamp: string
          version_build: string | null
        }
        ComputedFields: never
        Insert: {
          app_id: string
          device_id: string
          id?: number
          org_id: string
          platform?: string | null
          timestamp?: string
          version_build?: string | null
        }
        Update: {
          app_id?: string
          device_id?: string
          id?: number
          org_id?: string
          platform?: string | null
          timestamp?: string
          version_build?: string | null
        }
        Relationships: []
      }
      devices: {
        Row: {
          app_id: string
          country_code: string | null
          custom_id: string
          default_channel: string | null
          device_id: string
          id: number
          install_source: string | null
          is_emulator: boolean | null
          is_prod: boolean | null
          key_id: string | null
          os_version: string | null
          platform: Database["public"]["Enums"]["platform_os"] | null
          plugin_version: string
          updated_at: string
          version: number | null
          version_build: string | null
          version_name: string
        }
        ComputedFields: never
        Insert: {
          app_id: string
          country_code?: string | null
          custom_id?: string
          default_channel?: string | null
          device_id: string
          id?: never
          install_source?: string | null
          is_emulator?: boolean | null
          is_prod?: boolean | null
          key_id?: string | null
          os_version?: string | null
          platform?: Database["public"]["Enums"]["platform_os"] | null
          plugin_version?: string
          updated_at: string
          version?: number | null
          version_build?: string | null
          version_name?: string
        }
        Update: {
          app_id?: string
          country_code?: string | null
          custom_id?: string
          default_channel?: string | null
          device_id?: string
          id?: never
          install_source?: string | null
          is_emulator?: boolean | null
          is_prod?: boolean | null
          key_id?: string | null
          os_version?: string | null
          platform?: Database["public"]["Enums"]["platform_os"] | null
          plugin_version?: string
          updated_at?: string
          version?: number | null
          version_build?: string | null
          version_name?: string
        }
        Relationships: []
      }
      group_members: {
        Row: {
          added_at: string
          added_by: string | null
          group_id: string
          user_id: string
        }
        ComputedFields: never
        Insert: {
          added_at?: string
          added_by?: string | null
          group_id: string
          user_id: string
        }
        Update: {
          added_at?: string
          added_by?: string | null
          group_id?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "group_members_group_id_fkey"
            columns: ["group_id"]
            isOneToOne: false
            referencedRelation: "groups"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "group_members_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
        ]
      }
      groups: {
        Row: {
          created_at: string
          created_by: string | null
          description: string | null
          id: string
          is_system: boolean
          name: string
          org_id: string
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          created_by?: string | null
          description?: string | null
          id?: string
          is_system?: boolean
          name: string
          org_id: string
        }
        Update: {
          created_at?: string
          created_by?: string | null
          description?: string | null
          id?: string
          is_system?: boolean
          name?: string
          org_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "groups_org_id_fkey"
            columns: ["org_id"]
            isOneToOne: false
            referencedRelation: "orgs"
            referencedColumns: ["id"]
          },
        ]
      }
      http_dispatch_outbox: {
        Row: {
          body: NonNullable<Json>
          calls: number
          created_at: string
          id: number
          target: string
          timeout_ms: number
          url: string
        }
        ComputedFields: never
        Insert: {
          body: NonNullable<Json>
          calls: number
          created_at?: string
          id?: never
          target: string
          timeout_ms: number
          url: string
        }
        Update: {
          body?: NonNullable<Json>
          calls?: number
          created_at?: string
          id?: never
          target?: string
          timeout_ms?: number
          url?: string
        }
        Relationships: []
      }
      invoice_email_deliveries: {
        Row: {
          accepted_recipients: string[]
          billing_account: string
          completed_at: string | null
          created_at: string
          customer_id: string
          id: string
          invoice_id: string
          org_id: string
          recipients: string[]
        }
        ComputedFields: never
        Insert: {
          accepted_recipients?: string[]
          billing_account: string
          completed_at?: string | null
          created_at?: string
          customer_id: string
          id?: string
          invoice_id: string
          org_id: string
          recipients: string[]
        }
        Update: {
          accepted_recipients?: string[]
          billing_account?: string
          completed_at?: string | null
          created_at?: string
          customer_id?: string
          id?: string
          invoice_id?: string
          org_id?: string
          recipients?: string[]
        }
        Relationships: [
          {
            foreignKeyName: "invoice_email_deliveries_org_id_fkey"
            columns: ["org_id"]
            isOneToOne: false
            referencedRelation: "orgs"
            referencedColumns: ["id"]
          },
        ]
      }
      invoice_email_preferences: {
        Row: {
          enabled: boolean
          org_id: string
          recipients: string[]
        }
        ComputedFields: never
        Insert: {
          enabled?: boolean
          org_id: string
          recipients?: string[]
        }
        Update: {
          enabled?: boolean
          org_id?: string
          recipients?: string[]
        }
        Relationships: [
          {
            foreignKeyName: "invoice_email_preferences_org_id_fkey"
            columns: ["org_id"]
            isOneToOne: true
            referencedRelation: "orgs"
            referencedColumns: ["id"]
          },
        ]
      }
      manifest_per_version: {
        Row: {
          created_at: string
          entry_count: number
          format_version: number
          manifest: string
          manifest_size: string | null
          manifest_size_payload_hash: string | null
          payload_hash: string
          size_receipts_provided: boolean
          total_file_size: number
          version_id: number
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          entry_count: number
          format_version: number
          manifest: string
          manifest_size?: string | null
          manifest_size_payload_hash?: string | null
          payload_hash: string
          size_receipts_provided?: boolean
          total_file_size: number
          version_id: number
        }
        Update: {
          created_at?: string
          entry_count?: number
          format_version?: number
          manifest?: string
          manifest_size?: string | null
          manifest_size_payload_hash?: string | null
          payload_hash?: string
          size_receipts_provided?: boolean
          total_file_size?: number
          version_id?: number
        }
        Relationships: [
          {
            foreignKeyName: "manifest_per_version_version_id_fkey"
            columns: ["version_id"]
            isOneToOne: true
            referencedRelation: "app_versions"
            referencedColumns: ["id"]
          },
        ]
      }
      mcp_oauth_clients: {
        Row: {
          client_id: string
          client_name: string
          client_uri: string | null
          created_at: string
          ip_hash: string | null
          last_used_at: string | null
          logo_uri: string | null
          redirect_uris: string[]
        }
        ComputedFields: never
        Insert: {
          client_id: string
          client_name: string
          client_uri?: string | null
          created_at?: string
          ip_hash?: string | null
          last_used_at?: string | null
          logo_uri?: string | null
          redirect_uris: string[]
        }
        Update: {
          client_id?: string
          client_name?: string
          client_uri?: string | null
          created_at?: string
          ip_hash?: string | null
          last_used_at?: string | null
          logo_uri?: string | null
          redirect_uris?: string[]
        }
        Relationships: []
      }
      mcp_oauth_requests: {
        Row: {
          apikey_id: number | null
          apikey_lifetime_seconds: number | null
          client_id: string
          client_name: string
          code_challenge: string
          code_expires_at: string | null
          code_hash: string | null
          created_at: string
          encrypted_refresh_token: string | null
          encrypted_token: string | null
          exchanged_at: string | null
          expires_at: string
          granted_key_hash: string | null
          id: string
          ip_hash: string | null
          issuer: string
          previous_refresh_token_hash: string | null
          redirect_uri: string
          refresh_expires_at: string | null
          refresh_token_hash: string | null
          refreshed_at: string | null
          resource: string | null
          scope: string | null
          state: string | null
          status: string
          user_id: string | null
        }
        ComputedFields: never
        Insert: {
          apikey_id?: number | null
          apikey_lifetime_seconds?: number | null
          client_id: string
          client_name: string
          code_challenge: string
          code_expires_at?: string | null
          code_hash?: string | null
          created_at?: string
          encrypted_refresh_token?: string | null
          encrypted_token?: string | null
          exchanged_at?: string | null
          expires_at: string
          granted_key_hash?: string | null
          id?: string
          ip_hash?: string | null
          issuer: string
          previous_refresh_token_hash?: string | null
          redirect_uri: string
          refresh_expires_at?: string | null
          refresh_token_hash?: string | null
          refreshed_at?: string | null
          resource?: string | null
          scope?: string | null
          state?: string | null
          status?: string
          user_id?: string | null
        }
        Update: {
          apikey_id?: number | null
          apikey_lifetime_seconds?: number | null
          client_id?: string
          client_name?: string
          code_challenge?: string
          code_expires_at?: string | null
          code_hash?: string | null
          created_at?: string
          encrypted_refresh_token?: string | null
          encrypted_token?: string | null
          exchanged_at?: string | null
          expires_at?: string
          granted_key_hash?: string | null
          id?: string
          ip_hash?: string | null
          issuer?: string
          previous_refresh_token_hash?: string | null
          redirect_uri?: string
          refresh_expires_at?: string | null
          refresh_token_hash?: string | null
          refreshed_at?: string | null
          resource?: string | null
          scope?: string | null
          state?: string | null
          status?: string
          user_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "mcp_oauth_requests_apikey_id_fkey"
            columns: ["apikey_id"]
            isOneToOne: false
            referencedRelation: "apikeys"
            referencedColumns: ["id"]
          },
        ]
      }
      notification_app_settings: {
        Row: {
          app_id: string
          created_at: string
          created_by: string | null
          id: string
          owner_org: string
          push_update_channel: string | null
          push_update_enabled: boolean
          push_update_install_mode: string
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          app_id: string
          created_at?: string
          created_by?: string | null
          id?: string
          owner_org: string
          push_update_channel?: string | null
          push_update_enabled?: boolean
          push_update_install_mode?: string
          updated_at?: string
        }
        Update: {
          app_id?: string
          created_at?: string
          created_by?: string | null
          id?: string
          owner_org?: string
          push_update_channel?: string | null
          push_update_enabled?: boolean
          push_update_install_mode?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "notification_app_settings_app_id_fkey"
            columns: ["app_id"]
            isOneToOne: true
            referencedRelation: "apps"
            referencedColumns: ["app_id"]
          },
          {
            foreignKeyName: "notification_app_settings_owner_org_app_id_fkey"
            columns: ["owner_org", "app_id"]
            isOneToOne: false
            referencedRelation: "apps"
            referencedColumns: ["owner_org", "app_id"]
          },
          {
            foreignKeyName: "notification_app_settings_owner_org_fkey"
            columns: ["owner_org"]
            isOneToOne: false
            referencedRelation: "orgs"
            referencedColumns: ["id"]
          },
        ]
      }
      notification_campaigns: {
        Row: {
          app_id: string
          audience: NonNullable<Json>
          completed_at: string | null
          counters: NonNullable<Json>
          created_at: string
          created_by: string | null
          id: string
          kind: string
          name: string
          owner_org: string
          payload: NonNullable<Json>
          queued_at: string | null
          scheduled_at: string | null
          status: string
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          app_id: string
          audience?: NonNullable<Json>
          completed_at?: string | null
          counters?: NonNullable<Json>
          created_at?: string
          created_by?: string | null
          id?: string
          kind?: string
          name: string
          owner_org: string
          payload?: NonNullable<Json>
          queued_at?: string | null
          scheduled_at?: string | null
          status: string
          updated_at?: string
        }
        Update: {
          app_id?: string
          audience?: NonNullable<Json>
          completed_at?: string | null
          counters?: NonNullable<Json>
          created_at?: string
          created_by?: string | null
          id?: string
          kind?: string
          name?: string
          owner_org?: string
          payload?: NonNullable<Json>
          queued_at?: string | null
          scheduled_at?: string | null
          status?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "notification_campaigns_app_id_fkey"
            columns: ["app_id"]
            isOneToOne: false
            referencedRelation: "apps"
            referencedColumns: ["app_id"]
          },
          {
            foreignKeyName: "notification_campaigns_owner_org_app_id_fkey"
            columns: ["owner_org", "app_id"]
            isOneToOne: false
            referencedRelation: "apps"
            referencedColumns: ["owner_org", "app_id"]
          },
          {
            foreignKeyName: "notification_campaigns_owner_org_fkey"
            columns: ["owner_org"]
            isOneToOne: false
            referencedRelation: "orgs"
            referencedColumns: ["id"]
          },
        ]
      }
      notification_provider_configs: {
        Row: {
          app_id: string
          config: NonNullable<Json>
          created_at: string
          created_by: string | null
          id: string
          owner_org: string
          provider: string
          secret_ciphertext: string | null
          secret_ref: string | null
          status: string
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          app_id: string
          config?: NonNullable<Json>
          created_at?: string
          created_by?: string | null
          id?: string
          owner_org: string
          provider: string
          secret_ciphertext?: string | null
          secret_ref?: string | null
          status: string
          updated_at?: string
        }
        Update: {
          app_id?: string
          config?: NonNullable<Json>
          created_at?: string
          created_by?: string | null
          id?: string
          owner_org?: string
          provider?: string
          secret_ciphertext?: string | null
          secret_ref?: string | null
          status?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "notification_provider_configs_app_id_fkey"
            columns: ["app_id"]
            isOneToOne: false
            referencedRelation: "apps"
            referencedColumns: ["app_id"]
          },
          {
            foreignKeyName: "notification_provider_configs_owner_org_app_id_fkey"
            columns: ["owner_org", "app_id"]
            isOneToOne: false
            referencedRelation: "apps"
            referencedColumns: ["owner_org", "app_id"]
          },
          {
            foreignKeyName: "notification_provider_configs_owner_org_fkey"
            columns: ["owner_org"]
            isOneToOne: false
            referencedRelation: "orgs"
            referencedColumns: ["id"]
          },
        ]
      }
      notifications: {
        Row: {
          created_at: string | null
          event: string
          last_send_at: string
          owner_org: string
          total_send: number
          uniq_id: string
          updated_at: string | null
        }
        ComputedFields: never
        Insert: {
          created_at?: string | null
          event: string
          last_send_at?: string
          owner_org: string
          total_send?: number
          uniq_id: string
          updated_at?: string | null
        }
        Update: {
          created_at?: string | null
          event?: string
          last_send_at?: string
          owner_org?: string
          total_send?: number
          uniq_id?: string
          updated_at?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "owner_org_id_fkey"
            columns: ["owner_org"]
            isOneToOne: false
            referencedRelation: "orgs"
            referencedColumns: ["id"]
          },
        ]
      }
      old_apps: {
        Row: {
          app_created_at: string | null
          app_id: string
          created_at: string
          deleted_at: string
          email: string
          id: number
          owner_org: string
          user_id: string | null
        }
        ComputedFields: never
        Insert: {
          app_created_at?: string | null
          app_id: string
          created_at?: string
          deleted_at?: string
          email: string
          id?: number
          owner_org: string
          user_id?: string | null
        }
        Update: {
          app_created_at?: string | null
          app_id?: string
          created_at?: string
          deleted_at?: string
          email?: string
          id?: number
          owner_org?: string
          user_id?: string | null
        }
        Relationships: []
      }
      onboarding_demo_data: {
        Row: {
          app_id: string
          created_at: string
          id: string
          owner_org: string
          relation_name: string
          row_key: string
          seed_id: string
        }
        ComputedFields: never
        Insert: {
          app_id: string
          created_at?: string
          id?: string
          owner_org: string
          relation_name: string
          row_key: string
          seed_id: string
        }
        Update: {
          app_id?: string
          created_at?: string
          id?: string
          owner_org?: string
          relation_name?: string
          row_key?: string
          seed_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "onboarding_demo_data_app_id_fkey"
            columns: ["app_id"]
            isOneToOne: false
            referencedRelation: "apps"
            referencedColumns: ["app_id"]
          },
          {
            foreignKeyName: "onboarding_demo_data_owner_org_fkey"
            columns: ["owner_org"]
            isOneToOne: false
            referencedRelation: "orgs"
            referencedColumns: ["id"]
          },
        ]
      }
      org_custom_domains: {
        Row: {
          created_at: string
          hostname: string
          org_id: string
          provider_id: string | null
          provider_route_id: string | null
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          hostname: string
          org_id: string
          provider_id?: string | null
          provider_route_id?: string | null
        }
        Update: {
          created_at?: string
          hostname?: string
          org_id?: string
          provider_id?: string | null
          provider_route_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "org_custom_domains_org_id_fkey"
            columns: ["org_id"]
            isOneToOne: true
            referencedRelation: "orgs"
            referencedColumns: ["id"]
          },
        ]
      }
      org_id_tombstones: {
        Row: {
          deleted_at: string
          org_id: string
        }
        ComputedFields: never
        Insert: {
          deleted_at?: string
          org_id: string
        }
        Update: {
          deleted_at?: string
          org_id?: string
        }
        Relationships: []
      }
      org_invitation_email_requests: {
        Row: {
          bento_email: string | null
          bento_synced_at: string | null
          id: string
          invited_by_user_id: string | null
          message_id: string | null
          org_user_id: number | null
          requested_at: string
          sent_at: string | null
          tmp_user_id: number | null
        }
        ComputedFields: never
        Insert: {
          bento_email?: string | null
          bento_synced_at?: string | null
          id?: string
          invited_by_user_id?: string | null
          message_id?: string | null
          org_user_id?: number | null
          requested_at?: string
          sent_at?: string | null
          tmp_user_id?: number | null
        }
        Update: {
          bento_email?: string | null
          bento_synced_at?: string | null
          id?: string
          invited_by_user_id?: string | null
          message_id?: string | null
          org_user_id?: number | null
          requested_at?: string
          sent_at?: string | null
          tmp_user_id?: number | null
        }
        Relationships: [
          {
            foreignKeyName: "org_invitation_email_requests_invited_by_user_id_fkey"
            columns: ["invited_by_user_id"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "org_invitation_email_requests_org_user_id_fkey"
            columns: ["org_user_id"]
            isOneToOne: true
            referencedRelation: "org_users"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "org_invitation_email_requests_tmp_user_id_fkey"
            columns: ["tmp_user_id"]
            isOneToOne: true
            referencedRelation: "tmp_users"
            referencedColumns: ["id"]
          },
        ]
      }
      org_metrics_cache: {
        Row: {
          bandwidth: number
          build_time_unit: number
          cached_at: string
          end_date: string
          fail: number
          get: number
          install: number
          mau: number
          org_id: string
          start_date: string
          storage: number
          uninstall: number
        }
        ComputedFields: never
        Insert: {
          bandwidth: number
          build_time_unit: number
          cached_at?: string
          end_date: string
          fail: number
          get: number
          install: number
          mau: number
          org_id: string
          start_date: string
          storage: number
          uninstall: number
        }
        Update: {
          bandwidth?: number
          build_time_unit?: number
          cached_at?: string
          end_date?: string
          fail?: number
          get?: number
          install?: number
          mau?: number
          org_id?: string
          start_date?: string
          storage?: number
          uninstall?: number
        }
        Relationships: [
          {
            foreignKeyName: "org_metrics_cache_org_id_fkey"
            columns: ["org_id"]
            isOneToOne: true
            referencedRelation: "orgs"
            referencedColumns: ["id"]
          },
        ]
      }
      org_stats_refresh_state: {
        Row: {
          manual_refresh_requested_at: string | null
          manual_refresh_scheduled_until: string | null
          org_id: string
          plan_calculated_at: string | null
          stats_refresh_requested_at: string | null
          stats_updated_at: string | null
        }
        ComputedFields: never
        Insert: {
          manual_refresh_requested_at?: string | null
          manual_refresh_scheduled_until?: string | null
          org_id: string
          plan_calculated_at?: string | null
          stats_refresh_requested_at?: string | null
          stats_updated_at?: string | null
        }
        Update: {
          manual_refresh_requested_at?: string | null
          manual_refresh_scheduled_until?: string | null
          org_id?: string
          plan_calculated_at?: string | null
          stats_refresh_requested_at?: string | null
          stats_updated_at?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "org_stats_refresh_state_org_id_fkey"
            columns: ["org_id"]
            isOneToOne: true
            referencedRelation: "orgs"
            referencedColumns: ["id"]
          },
        ]
      }
      org_users: {
        Row: {
          app_id: string | null
          channel_id: number | null
          created_at: string | null
          id: number
          is_invite: boolean
          org_id: string
          rbac_role_name: string | null
          updated_at: string | null
          user_id: string
        }
        ComputedFields: never
        Insert: {
          app_id?: string | null
          channel_id?: number | null
          created_at?: string | null
          id?: number
          is_invite?: boolean
          org_id: string
          rbac_role_name?: string | null
          updated_at?: string | null
          user_id: string
        }
        Update: {
          app_id?: string | null
          channel_id?: number | null
          created_at?: string | null
          id?: number
          is_invite?: boolean
          org_id?: string
          rbac_role_name?: string | null
          updated_at?: string | null
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "org_users_app_id_fkey"
            columns: ["app_id"]
            isOneToOne: false
            referencedRelation: "apps"
            referencedColumns: ["app_id"]
          },
          {
            foreignKeyName: "org_users_channel_id_fkey"
            columns: ["channel_id"]
            isOneToOne: false
            referencedRelation: "channels"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "org_users_org_id_fkey"
            columns: ["org_id"]
            isOneToOne: false
            referencedRelation: "orgs"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "org_users_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
        ]
      }
      orgs: {
        Row: {
          auto_top_up_enabled: boolean
          auto_top_up_last_attempt_at: string | null
          auto_top_up_monthly_limit: number
          auto_top_up_threshold: number
          created_at: string | null
          created_by: string
          created_via_apikey_rbac_id: string | null
          customer_id: string | null
          default_channels_enabled: boolean
          email_preferences: NonNullable<Json>
          enforce_encrypted_bundles: boolean
          enforce_hashed_api_keys: boolean
          enforcing_2fa: boolean
          has_usage_credits: boolean
          id: string
          last_stats_updated_at: string | null
          logo: string | null
          management_email: string
          max_apikey_expiration_days: number | null
          name: string
          onboarding: NonNullable<Json>
          password_policy_config: Json | null
          require_apikey_expiration: boolean
          required_encryption_key: string | null
          signup_plugin: string | null
          stats_refresh_requested_at: string | null
          stats_updated_at: string | null
          support_channel_set_at: string | null
          support_channel_type: string | null
          support_channel_url: string | null
          updated_at: string | null
          website: string | null
        }
        ComputedFields: never
        Insert: {
          auto_top_up_enabled?: boolean
          auto_top_up_last_attempt_at?: string | null
          auto_top_up_monthly_limit?: number
          auto_top_up_threshold?: number
          created_at?: string | null
          created_by: string
          created_via_apikey_rbac_id?: string | null
          customer_id?: string | null
          default_channels_enabled?: boolean
          email_preferences?: NonNullable<Json>
          enforce_encrypted_bundles?: boolean
          enforce_hashed_api_keys?: boolean
          enforcing_2fa?: boolean
          has_usage_credits?: boolean
          id?: string
          last_stats_updated_at?: string | null
          logo?: string | null
          management_email: string
          max_apikey_expiration_days?: number | null
          name: string
          onboarding?: NonNullable<Json>
          password_policy_config?: Json | null
          require_apikey_expiration?: boolean
          required_encryption_key?: string | null
          signup_plugin?: string | null
          stats_refresh_requested_at?: string | null
          stats_updated_at?: string | null
          support_channel_set_at?: string | null
          support_channel_type?: string | null
          support_channel_url?: string | null
          updated_at?: string | null
          website?: string | null
        }
        Update: {
          auto_top_up_enabled?: boolean
          auto_top_up_last_attempt_at?: string | null
          auto_top_up_monthly_limit?: number
          auto_top_up_threshold?: number
          created_at?: string | null
          created_by?: string
          created_via_apikey_rbac_id?: string | null
          customer_id?: string | null
          default_channels_enabled?: boolean
          email_preferences?: NonNullable<Json>
          enforce_encrypted_bundles?: boolean
          enforce_hashed_api_keys?: boolean
          enforcing_2fa?: boolean
          has_usage_credits?: boolean
          id?: string
          last_stats_updated_at?: string | null
          logo?: string | null
          management_email?: string
          max_apikey_expiration_days?: number | null
          name?: string
          onboarding?: NonNullable<Json>
          password_policy_config?: Json | null
          require_apikey_expiration?: boolean
          required_encryption_key?: string | null
          signup_plugin?: string | null
          stats_refresh_requested_at?: string | null
          stats_updated_at?: string | null
          support_channel_set_at?: string | null
          support_channel_type?: string | null
          support_channel_url?: string | null
          updated_at?: string | null
          website?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "orgs_created_by_fkey"
            columns: ["created_by"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "orgs_customer_id_fkey"
            columns: ["customer_id"]
            isOneToOne: true
            referencedRelation: "stripe_info"
            referencedColumns: ["customer_id"]
          },
        ]
      }
      permissions: {
        Row: {
          bundle_id: number | null
          created_at: string
          description: string | null
          id: string
          key: string
          scope_type: string
        }
        ComputedFields: never
        Insert: {
          bundle_id?: number | null
          created_at?: string
          description?: string | null
          id?: string
          key: string
          scope_type: string
        }
        Update: {
          bundle_id?: number | null
          created_at?: string
          description?: string | null
          id?: string
          key?: string
          scope_type?: string
        }
        Relationships: [
          {
            foreignKeyName: "permissions_bundle_id_fkey"
            columns: ["bundle_id"]
            isOneToOne: false
            referencedRelation: "app_versions"
            referencedColumns: ["id"]
          },
        ]
      }
      plans: {
        Row: {
          alt_price_m_ids: string[]
          alt_price_y_ids: string[]
          bandwidth: number
          build_time_unit: number
          created_at: string
          credit_id: string
          credit_id_us: string | null
          description: string
          id: string
          market_desc: string | null
          mau: number
          name: string
          native_build_concurrency: number
          native_build_queue_priority: number
          observe_events: number
          price_amounts: NonNullable<Json>
          price_m: number
          price_m_id: string
          price_m_id_us: string | null
          price_y: number
          price_y_id: string
          price_y_id_us: string | null
          regional_price_ids: NonNullable<Json>
          storage: number
          stripe_id: string
          stripe_id_us: string | null
          terminal_concurrency: number
          terminal_max_session_minutes: number
          terminal_time_unit: number
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          alt_price_m_ids?: string[]
          alt_price_y_ids?: string[]
          bandwidth: number
          build_time_unit?: number
          created_at?: string
          credit_id: string
          credit_id_us?: string | null
          description?: string
          id?: string
          market_desc?: string | null
          mau?: number
          name?: string
          native_build_concurrency?: number
          native_build_queue_priority?: number
          observe_events?: number
          price_amounts?: NonNullable<Json>
          price_m?: number
          price_m_id: string
          price_m_id_us?: string | null
          price_y?: number
          price_y_id: string
          price_y_id_us?: string | null
          regional_price_ids?: NonNullable<Json>
          storage: number
          stripe_id?: string
          stripe_id_us?: string | null
          terminal_concurrency?: number
          terminal_max_session_minutes?: number
          terminal_time_unit?: number
          updated_at?: string
        }
        Update: {
          alt_price_m_ids?: string[]
          alt_price_y_ids?: string[]
          bandwidth?: number
          build_time_unit?: number
          created_at?: string
          credit_id?: string
          credit_id_us?: string | null
          description?: string
          id?: string
          market_desc?: string | null
          mau?: number
          name?: string
          native_build_concurrency?: number
          native_build_queue_priority?: number
          observe_events?: number
          price_amounts?: NonNullable<Json>
          price_m?: number
          price_m_id?: string
          price_m_id_us?: string | null
          price_y?: number
          price_y_id?: string
          price_y_id_us?: string | null
          regional_price_ids?: NonNullable<Json>
          storage?: number
          stripe_id?: string
          stripe_id_us?: string | null
          terminal_concurrency?: number
          terminal_max_session_minutes?: number
          terminal_time_unit?: number
          updated_at?: string
        }
        Relationships: []
      }
      platform_impersonation_sessions: {
        Row: {
          admin_user_id: string
          created_at: string
          expires_at: string
          session_id: string
          target_user_id: string
        }
        ComputedFields: never
        Insert: {
          admin_user_id: string
          created_at?: string
          expires_at: string
          session_id: string
          target_user_id: string
        }
        Update: {
          admin_user_id?: string
          created_at?: string
          expires_at?: string
          session_id?: string
          target_user_id?: string
        }
        Relationships: []
      }
      plugin_state_sync_apps: {
        Row: {
          app_id: string
          app_synced_at: string | null
          full_synced_at: string | null
          synced_at: string
        }
        ComputedFields: never
        Insert: {
          app_id: string
          app_synced_at?: string | null
          full_synced_at?: string | null
          synced_at: string
        }
        Update: {
          app_id?: string
          app_synced_at?: string | null
          full_synced_at?: string | null
          synced_at?: string
        }
        Relationships: []
      }
      plugin_state_sync_cooldowns: {
        Row: {
          app_id: string
          next_write_at: string
        }
        ComputedFields: never
        Insert: {
          app_id: string
          next_write_at: string
        }
        Update: {
          app_id?: string
          next_write_at?: string
        }
        Relationships: []
      }
      plugin_state_sync_failed: {
        Row: {
          app_id: string
          kind: string
          ref: string
          repair_at: string
        }
        ComputedFields: never
        Insert: {
          app_id: string
          kind: string
          ref?: string
          repair_at: string
        }
        Update: {
          app_id?: string
          kind?: string
          ref?: string
          repair_at?: string
        }
        Relationships: []
      }
      plugin_state_sync_pending: {
        Row: {
          app_id: string
          attempts: number
          due_at: string
          id: number
          kind: string
          lease_token: string | null
          leased_until: string | null
          producer_job_key: string | null
          producer_xid: unknown
          ref: string
          source_commit_at: string | null
        }
        ComputedFields: never
        Insert: {
          app_id: string
          attempts?: number
          due_at?: string
          id?: never
          kind: string
          lease_token?: string | null
          leased_until?: string | null
          producer_job_key?: never
          producer_xid?: unknown
          ref?: string
          source_commit_at?: string | null
        }
        Update: {
          app_id?: string
          attempts?: number
          due_at?: string
          id?: never
          kind?: string
          lease_token?: string | null
          leased_until?: string | null
          producer_job_key?: never
          producer_xid?: unknown
          ref?: string
          source_commit_at?: string | null
        }
        Relationships: []
      }
      plugin_state_sync_state: {
        Row: {
          backfill_after: string | null
          backfill_done_at: string | null
          gc_cursor: string | null
          gc_due_at: string
          gc_lease_token: string | null
          gc_leased_until: string | null
          id: boolean
          repair_requested: boolean
          source_commit_at: string | null
        }
        ComputedFields: never
        Insert: {
          backfill_after?: string | null
          backfill_done_at?: string | null
          gc_cursor?: string | null
          gc_due_at?: string
          gc_lease_token?: string | null
          gc_leased_until?: string | null
          id?: boolean
          repair_requested?: boolean
          source_commit_at?: string | null
        }
        Update: {
          backfill_after?: string | null
          backfill_done_at?: string | null
          gc_cursor?: string | null
          gc_due_at?: string
          gc_lease_token?: string | null
          gc_leased_until?: string | null
          id?: boolean
          repair_requested?: boolean
          source_commit_at?: string | null
        }
        Relationships: []
      }
      processed_stripe_events: {
        Row: {
          created_at: string
          customer_id: string
          date_id: string
          event_id: string
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          customer_id: string
          date_id: string
          event_id: string
        }
        Update: {
          created_at?: string
          customer_id?: string
          date_id?: string
          event_id?: string
        }
        Relationships: []
      }
      read_replica_commit_marker: {
        Row: {
          committed_at: string
          id: number
        }
        ComputedFields: never
        Insert: {
          committed_at: string
          id: number
        }
        Update: {
          committed_at?: string
          id?: number
        }
        Relationships: []
      }
      role_bindings: {
        Row: {
          app_id: string | null
          bundle_id: number | null
          channel_id: string | null
          expires_at: string | null
          granted_at: string
          granted_by: string
          id: string
          is_direct: boolean
          org_id: string | null
          parent_binding_id: string | null
          principal_id: string
          principal_type: string
          reason: string | null
          role_id: string
          scope_type: string
        }
        ComputedFields: never
        Insert: {
          app_id?: string | null
          bundle_id?: number | null
          channel_id?: string | null
          expires_at?: string | null
          granted_at?: string
          granted_by: string
          id?: string
          is_direct?: boolean
          org_id?: string | null
          parent_binding_id?: string | null
          principal_id: string
          principal_type: string
          reason?: string | null
          role_id: string
          scope_type: string
        }
        Update: {
          app_id?: string | null
          bundle_id?: number | null
          channel_id?: string | null
          expires_at?: string | null
          granted_at?: string
          granted_by?: string
          id?: string
          is_direct?: boolean
          org_id?: string | null
          parent_binding_id?: string | null
          principal_id?: string
          principal_type?: string
          reason?: string | null
          role_id?: string
          scope_type?: string
        }
        Relationships: [
          {
            foreignKeyName: "role_bindings_app_id_fkey"
            columns: ["app_id"]
            isOneToOne: false
            referencedRelation: "apps"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "role_bindings_bundle_id_fkey"
            columns: ["bundle_id"]
            isOneToOne: false
            referencedRelation: "app_versions"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "role_bindings_channel_id_fkey"
            columns: ["channel_id"]
            isOneToOne: false
            referencedRelation: "channels"
            referencedColumns: ["rbac_id"]
          },
          {
            foreignKeyName: "role_bindings_org_id_fkey"
            columns: ["org_id"]
            isOneToOne: false
            referencedRelation: "orgs"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "role_bindings_parent_binding_id_fkey"
            columns: ["parent_binding_id"]
            isOneToOne: false
            referencedRelation: "role_bindings"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "role_bindings_role_id_fkey"
            columns: ["role_id"]
            isOneToOne: false
            referencedRelation: "roles"
            referencedColumns: ["id"]
          },
        ]
      }
      role_hierarchy: {
        Row: {
          child_role_id: string
          parent_role_id: string
        }
        ComputedFields: never
        Insert: {
          child_role_id: string
          parent_role_id: string
        }
        Update: {
          child_role_id?: string
          parent_role_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "role_hierarchy_child_role_id_fkey"
            columns: ["child_role_id"]
            isOneToOne: false
            referencedRelation: "roles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "role_hierarchy_parent_role_id_fkey"
            columns: ["parent_role_id"]
            isOneToOne: false
            referencedRelation: "roles"
            referencedColumns: ["id"]
          },
        ]
      }
      role_permissions: {
        Row: {
          permission_id: string
          role_id: string
        }
        ComputedFields: never
        Insert: {
          permission_id: string
          role_id: string
        }
        Update: {
          permission_id?: string
          role_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "role_permissions_permission_id_fkey"
            columns: ["permission_id"]
            isOneToOne: false
            referencedRelation: "permissions"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "role_permissions_role_id_fkey"
            columns: ["role_id"]
            isOneToOne: false
            referencedRelation: "roles"
            referencedColumns: ["id"]
          },
        ]
      }
      roles: {
        Row: {
          created_at: string
          created_by: string | null
          description: string | null
          id: string
          is_assignable: boolean
          name: string
          priority_rank: number
          scope_type: string
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          created_by?: string | null
          description?: string | null
          id?: string
          is_assignable?: boolean
          name: string
          priority_rank?: number
          scope_type: string
        }
        Update: {
          created_at?: string
          created_by?: string | null
          description?: string | null
          id?: string
          is_assignable?: boolean
          name?: string
          priority_rank?: number
          scope_type?: string
        }
        Relationships: []
      }
      serving_policy_sync_failed: {
        Row: {
          app_id: string
          failed_at: string
          id: number
        }
        ComputedFields: never
        Insert: {
          app_id: string
          failed_at?: string
          id: number
        }
        Update: {
          app_id?: string
          failed_at?: string
          id?: number
        }
        Relationships: []
      }
      serving_policy_sync_pending: {
        Row: {
          app_id: string
          attempts: number
          due_at: string
          id: number
          leased_until: string | null
          purge_required: boolean
          source_commit_at: string | null
          token: string | null
        }
        ComputedFields: never
        Insert: {
          app_id: string
          attempts?: number
          due_at?: string
          id?: never
          leased_until?: string | null
          purge_required?: boolean
          source_commit_at?: string | null
          token?: string | null
        }
        Update: {
          app_id?: string
          attempts?: number
          due_at?: string
          id?: never
          leased_until?: string | null
          purge_required?: boolean
          source_commit_at?: string | null
          token?: string | null
        }
        Relationships: []
      }
      serving_policy_sync_progress: {
        Row: {
          after_app: string | null
          done_at: string | null
          epoch: string
          id: boolean
          source_commit_at: string | null
        }
        ComputedFields: never
        Insert: {
          after_app?: string | null
          done_at?: string | null
          epoch?: string
          id?: boolean
          source_commit_at?: string | null
        }
        Update: {
          after_app?: string | null
          done_at?: string | null
          epoch?: string
          id?: boolean
          source_commit_at?: string | null
        }
        Relationships: []
      }
      simulator_sessions: {
        Row: {
          app_id: string
          created_at: string
          device_stopped_at: string | null
          emulator_id: string | null
          finished_at: string | null
          id: string
          max_duration_minutes: number
          name: string | null
          owner_org: string
          platform: string
          requested_by: string | null
          started_at: string | null
          status: string
          trial_build_request_id: string | null
          updated_at: string
          url: string | null
        }
        ComputedFields: never
        Insert: {
          app_id: string
          created_at?: string
          device_stopped_at?: string | null
          emulator_id?: string | null
          finished_at?: string | null
          id?: string
          max_duration_minutes?: number
          name?: string | null
          owner_org: string
          platform: string
          requested_by?: string | null
          started_at?: string | null
          status?: string
          trial_build_request_id?: string | null
          updated_at?: string
          url?: string | null
        }
        Update: {
          app_id?: string
          created_at?: string
          device_stopped_at?: string | null
          emulator_id?: string | null
          finished_at?: string | null
          id?: string
          max_duration_minutes?: number
          name?: string | null
          owner_org?: string
          platform?: string
          requested_by?: string | null
          started_at?: string | null
          status?: string
          trial_build_request_id?: string | null
          updated_at?: string
          url?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "simulator_sessions_app_id_fkey"
            columns: ["app_id"]
            isOneToOne: false
            referencedRelation: "apps"
            referencedColumns: ["app_id"]
          },
          {
            foreignKeyName: "simulator_sessions_owner_org_fkey"
            columns: ["owner_org"]
            isOneToOne: false
            referencedRelation: "orgs"
            referencedColumns: ["id"]
          },
        ]
      }
      sso_provider_org_links: {
        Row: {
          created_at: string
          id: string
          linked_by: string | null
          org_id: string
          role_mapping: Json | null
          sso_provider_id: string
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          id?: string
          linked_by?: string | null
          org_id: string
          role_mapping?: Json | null
          sso_provider_id: string
          updated_at?: string
        }
        Update: {
          created_at?: string
          id?: string
          linked_by?: string | null
          org_id?: string
          role_mapping?: Json | null
          sso_provider_id?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "sso_provider_org_links_org_id_fkey"
            columns: ["org_id"]
            isOneToOne: false
            referencedRelation: "orgs"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "sso_provider_org_links_sso_provider_id_fkey"
            columns: ["sso_provider_id"]
            isOneToOne: false
            referencedRelation: "sso_providers"
            referencedColumns: ["id"]
          },
        ]
      }
      sso_providers: {
        Row: {
          attribute_mapping: Json | null
          created_at: string
          dns_verification_token: string
          dns_verified_at: string | null
          domain: string
          enforce_sso: boolean
          id: string
          metadata_url: string | null
          metadata_xml: string | null
          org_id: string
          provider_id: string | null
          role_mapping: Json | null
          status: string
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          attribute_mapping?: Json | null
          created_at?: string
          dns_verification_token: string
          dns_verified_at?: string | null
          domain: string
          enforce_sso?: boolean
          id?: string
          metadata_url?: string | null
          metadata_xml?: string | null
          org_id: string
          provider_id?: string | null
          role_mapping?: Json | null
          status?: string
          updated_at?: string
        }
        Update: {
          attribute_mapping?: Json | null
          created_at?: string
          dns_verification_token?: string
          dns_verified_at?: string | null
          domain?: string
          enforce_sso?: boolean
          id?: string
          metadata_url?: string | null
          metadata_xml?: string | null
          org_id?: string
          provider_id?: string | null
          role_mapping?: Json | null
          status?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "sso_providers_org_id_fkey"
            columns: ["org_id"]
            isOneToOne: false
            referencedRelation: "orgs"
            referencedColumns: ["id"]
          },
        ]
      }
      stats: {
        Row: {
          action: Database["public"]["Enums"]["stats_action"]
          app_id: string
          created_at: string
          device_id: string
          id: number
          metadata: Json | null
          version_name: string
        }
        ComputedFields: never
        Insert: {
          action: Database["public"]["Enums"]["stats_action"]
          app_id: string
          created_at: string
          device_id: string
          id?: never
          metadata?: Json | null
          version_name?: string
        }
        Update: {
          action?: Database["public"]["Enums"]["stats_action"]
          app_id?: string
          created_at?: string
          device_id?: string
          id?: never
          metadata?: Json | null
          version_name?: string
        }
        Relationships: []
      }
      storage_usage: {
        Row: {
          app_id: string
          device_id: string
          file_size: number
          id: number
          timestamp: string
        }
        ComputedFields: never
        Insert: {
          app_id: string
          device_id: string
          file_size: number
          id?: number
          timestamp?: string
        }
        Update: {
          app_id?: string
          device_id?: string
          file_size?: number
          id?: number
          timestamp?: string
        }
        Relationships: []
      }
      stripe_info: {
        Row: {
          bandwidth_exceeded: boolean | null
          billing_account: string
          billing_address: Json | null
          billing_currency: string | null
          build_time_exceeded: boolean | null
          canceled_at: string | null
          churn_reason: string | null
          created_at: string
          customer_country: string | null
          customer_id: string
          dunning_emails: string[]
          extra_mau: number
          id: number
          is_above_plan: boolean | null
          is_good_plan: boolean | null
          last_stripe_event_at: string | null
          mau_exceeded: boolean | null
          paid_at: string | null
          past_due_at: string | null
          plan_calculated_at: string | null
          plan_usage: number | null
          price_id: string | null
          product_id: string
          status: Database["public"]["Enums"]["stripe_status"] | null
          storage_exceeded: boolean | null
          subscription_anchor_end: string
          subscription_anchor_start: string
          subscription_id: string | null
          terminal_time_exceeded: boolean | null
          trial_at: string
          updated_at: string
          upgraded_at: string | null
        }
        ComputedFields: never
        Insert: {
          bandwidth_exceeded?: boolean | null
          billing_account?: string
          billing_address?: Json | null
          billing_currency?: string | null
          build_time_exceeded?: boolean | null
          canceled_at?: string | null
          churn_reason?: string | null
          created_at?: string
          customer_country?: string | null
          customer_id: string
          dunning_emails?: string[]
          extra_mau?: number
          id?: number
          is_above_plan?: boolean | null
          is_good_plan?: boolean | null
          last_stripe_event_at?: string | null
          mau_exceeded?: boolean | null
          paid_at?: string | null
          past_due_at?: string | null
          plan_calculated_at?: string | null
          plan_usage?: number | null
          price_id?: string | null
          product_id: string
          status?: Database["public"]["Enums"]["stripe_status"] | null
          storage_exceeded?: boolean | null
          subscription_anchor_end?: string
          subscription_anchor_start?: string
          subscription_id?: string | null
          terminal_time_exceeded?: boolean | null
          trial_at?: string
          updated_at?: string
          upgraded_at?: string | null
        }
        Update: {
          bandwidth_exceeded?: boolean | null
          billing_account?: string
          billing_address?: Json | null
          billing_currency?: string | null
          build_time_exceeded?: boolean | null
          canceled_at?: string | null
          churn_reason?: string | null
          created_at?: string
          customer_country?: string | null
          customer_id?: string
          dunning_emails?: string[]
          extra_mau?: number
          id?: number
          is_above_plan?: boolean | null
          is_good_plan?: boolean | null
          last_stripe_event_at?: string | null
          mau_exceeded?: boolean | null
          paid_at?: string | null
          past_due_at?: string | null
          plan_calculated_at?: string | null
          plan_usage?: number | null
          price_id?: string | null
          product_id?: string
          status?: Database["public"]["Enums"]["stripe_status"] | null
          storage_exceeded?: boolean | null
          subscription_anchor_end?: string
          subscription_anchor_start?: string
          subscription_id?: string | null
          terminal_time_exceeded?: boolean | null
          trial_at?: string
          updated_at?: string
          upgraded_at?: string | null
        }
        Relationships: []
      }
      terminal_sessions: {
        Row: {
          apikey_id: number | null
          app_id: string
          billed_at: string | null
          billed_minutes: number
          created_at: string
          ended_at: string | null
          max_duration_minutes: number
          owner_org: string
          reserved_included_seconds: number | null
          session_key: string
          started_at: string
          status: string
          teardown_reason: string | null
          updated_at: string
          ws_connect_token_expires_at: string | null
          ws_connect_token_hash: string | null
        }
        ComputedFields: never
        Insert: {
          apikey_id?: number | null
          app_id: string
          billed_at?: string | null
          billed_minutes?: number
          created_at?: string
          ended_at?: string | null
          max_duration_minutes?: number
          owner_org: string
          reserved_included_seconds?: number | null
          session_key: string
          started_at?: string
          status?: string
          teardown_reason?: string | null
          updated_at?: string
          ws_connect_token_expires_at?: string | null
          ws_connect_token_hash?: string | null
        }
        Update: {
          apikey_id?: number | null
          app_id?: string
          billed_at?: string | null
          billed_minutes?: number
          created_at?: string
          ended_at?: string | null
          max_duration_minutes?: number
          owner_org?: string
          reserved_included_seconds?: number | null
          session_key?: string
          started_at?: string
          status?: string
          teardown_reason?: string | null
          updated_at?: string
          ws_connect_token_expires_at?: string | null
          ws_connect_token_hash?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "terminal_sessions_apikey_id_fkey"
            columns: ["apikey_id"]
            isOneToOne: false
            referencedRelation: "apikeys"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "terminal_sessions_owner_org_fkey"
            columns: ["owner_org"]
            isOneToOne: false
            referencedRelation: "orgs"
            referencedColumns: ["id"]
          },
        ]
      }
      tmp_users: {
        Row: {
          cancelled_at: string | null
          created_at: string
          email: string
          first_name: string
          future_uuid: string
          id: number
          invite_magic_string: string
          invited_by_user_id: string | null
          last_name: string
          org_id: string
          rbac_role_name: string
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          cancelled_at?: string | null
          created_at?: string
          email: string
          first_name: string
          future_uuid?: string
          id?: number
          invite_magic_string?: string
          invited_by_user_id?: string | null
          last_name: string
          org_id: string
          rbac_role_name?: string
          updated_at?: string
        }
        Update: {
          cancelled_at?: string | null
          created_at?: string
          email?: string
          first_name?: string
          future_uuid?: string
          id?: number
          invite_magic_string?: string
          invited_by_user_id?: string | null
          last_name?: string
          org_id?: string
          rbac_role_name?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "tmp_users_org_id_fkey"
            columns: ["org_id"]
            isOneToOne: false
            referencedRelation: "orgs"
            referencedColumns: ["id"]
          },
        ]
      }
      to_delete_accounts: {
        Row: {
          account_id: string
          created_at: string
          id: number
          removal_date: string
          removed_data: Json | null
        }
        ComputedFields: never
        Insert: {
          account_id: string
          created_at?: string
          id?: number
          removal_date: string
          removed_data?: Json | null
        }
        Update: {
          account_id?: string
          created_at?: string
          id?: number
          removal_date?: string
          removed_data?: Json | null
        }
        Relationships: [
          {
            foreignKeyName: "to_delete_accounts_account_id_fkey"
            columns: ["account_id"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
        ]
      }
      trial_activation_receipts: {
        Row: {
          attempt_id: string
          billing_account: string
          committed: boolean
          customer_id: string
          deleted_at: string | null
          org_id: string | null
          retry_at: string | null
        }
        ComputedFields: never
        Insert: {
          attempt_id: string
          billing_account: string
          committed?: boolean
          customer_id: string
          deleted_at?: string | null
          org_id?: string | null
          retry_at?: string | null
        }
        Update: {
          attempt_id?: string
          billing_account?: string
          committed?: boolean
          customer_id?: string
          deleted_at?: string | null
          org_id?: string | null
          retry_at?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "trial_activation_receipts_org_id_fkey"
            columns: ["org_id"]
            isOneToOne: false
            referencedRelation: "orgs"
            referencedColumns: ["id"]
          },
        ]
      }
      trial_schedule_recovery: {
        Row: {
          activation: Json | null
          attempt_id: string
          billing_account: string
          customer_id: string
          retry_at: string
          verify_empty_after: string
        }
        ComputedFields: never
        Insert: {
          activation?: Json | null
          attempt_id?: string
          billing_account: string
          customer_id: string
          retry_at?: string
          verify_empty_after?: string
        }
        Update: {
          activation?: Json | null
          attempt_id?: string
          billing_account?: string
          customer_id?: string
          retry_at?: string
          verify_empty_after?: string
        }
        Relationships: []
      }
      updates_cache_purge_pending: {
        Row: {
          app_id: string
          due_at: string
          id: number
          initial: boolean
          lease_token: string | null
          leased_until: string | null
          scope: string
        }
        ComputedFields: never
        Insert: {
          app_id: string
          due_at: string
          id?: never
          initial?: boolean
          lease_token?: string | null
          leased_until?: string | null
          scope?: string
        }
        Update: {
          app_id?: string
          due_at?: string
          id?: never
          initial?: boolean
          lease_token?: string | null
          leased_until?: string | null
          scope?: string
        }
        Relationships: []
      }
      updates_cache_purge_state: {
        Row: {
          id: boolean
          last_claim_at: string
        }
        ComputedFields: never
        Insert: {
          id?: boolean
          last_claim_at?: string
        }
        Update: {
          id?: boolean
          last_claim_at?: string
        }
        Relationships: []
      }
      usage_credit_consumptions: {
        Row: {
          applied_at: string
          credits_used: number
          grant_id: string
          id: number
          metric: Database["public"]["Enums"]["credit_metric_type"]
          org_id: string
          overage_event_id: string | null
        }
        ComputedFields: never
        Insert: {
          applied_at?: string
          credits_used: number
          grant_id: string
          id?: number
          metric: Database["public"]["Enums"]["credit_metric_type"]
          org_id: string
          overage_event_id?: string | null
        }
        Update: {
          applied_at?: string
          credits_used?: number
          grant_id?: string
          id?: number
          metric?: Database["public"]["Enums"]["credit_metric_type"]
          org_id?: string
          overage_event_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "usage_credit_consumptions_grant_id_fkey"
            columns: ["grant_id"]
            isOneToOne: false
            referencedRelation: "usage_credit_grants"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "usage_credit_consumptions_org_id_fkey"
            columns: ["org_id"]
            isOneToOne: false
            referencedRelation: "orgs"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "usage_credit_consumptions_overage_event_id_fkey"
            columns: ["overage_event_id"]
            isOneToOne: false
            referencedRelation: "usage_overage_events"
            referencedColumns: ["id"]
          },
        ]
      }
      usage_credit_grants: {
        Row: {
          credits_consumed: number
          credits_total: number
          expires_at: string
          granted_at: string
          id: string
          notes: string | null
          org_id: string
          source: string
          source_ref: Json | null
        }
        ComputedFields: never
        Insert: {
          credits_consumed?: number
          credits_total: number
          expires_at?: string
          granted_at?: string
          id?: string
          notes?: string | null
          org_id: string
          source?: string
          source_ref?: Json | null
        }
        Update: {
          credits_consumed?: number
          credits_total?: number
          expires_at?: string
          granted_at?: string
          id?: string
          notes?: string | null
          org_id?: string
          source?: string
          source_ref?: Json | null
        }
        Relationships: [
          {
            foreignKeyName: "usage_credit_grants_org_id_fkey"
            columns: ["org_id"]
            isOneToOne: false
            referencedRelation: "orgs"
            referencedColumns: ["id"]
          },
        ]
      }
      usage_credit_transactions: {
        Row: {
          amount: number
          balance_after: number | null
          description: string | null
          grant_id: string | null
          id: number
          occurred_at: string
          org_id: string
          source_ref: Json | null
          transaction_type: Database["public"]["Enums"]["credit_transaction_type"]
        }
        ComputedFields: never
        Insert: {
          amount: number
          balance_after?: number | null
          description?: string | null
          grant_id?: string | null
          id?: number
          occurred_at?: string
          org_id: string
          source_ref?: Json | null
          transaction_type: Database["public"]["Enums"]["credit_transaction_type"]
        }
        Update: {
          amount?: number
          balance_after?: number | null
          description?: string | null
          grant_id?: string | null
          id?: number
          occurred_at?: string
          org_id?: string
          source_ref?: Json | null
          transaction_type?: Database["public"]["Enums"]["credit_transaction_type"]
        }
        Relationships: [
          {
            foreignKeyName: "usage_credit_transactions_grant_id_fkey"
            columns: ["grant_id"]
            isOneToOne: false
            referencedRelation: "usage_credit_grants"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "usage_credit_transactions_org_id_fkey"
            columns: ["org_id"]
            isOneToOne: false
            referencedRelation: "orgs"
            referencedColumns: ["id"]
          },
        ]
      }
      usage_overage_events: {
        Row: {
          billing_cycle_end: string | null
          billing_cycle_start: string | null
          created_at: string
          credit_step_id: number | null
          credits_debited: number
          credits_estimated: number
          details: Json | null
          id: string
          metric: Database["public"]["Enums"]["credit_metric_type"]
          org_id: string
          overage_amount: number
        }
        ComputedFields: never
        Insert: {
          billing_cycle_end?: string | null
          billing_cycle_start?: string | null
          created_at?: string
          credit_step_id?: number | null
          credits_debited?: number
          credits_estimated: number
          details?: Json | null
          id?: string
          metric: Database["public"]["Enums"]["credit_metric_type"]
          org_id: string
          overage_amount: number
        }
        Update: {
          billing_cycle_end?: string | null
          billing_cycle_start?: string | null
          created_at?: string
          credit_step_id?: number | null
          credits_debited?: number
          credits_estimated?: number
          details?: Json | null
          id?: string
          metric?: Database["public"]["Enums"]["credit_metric_type"]
          org_id?: string
          overage_amount?: number
        }
        Relationships: [
          {
            foreignKeyName: "usage_overage_events_credit_step_id_fkey"
            columns: ["credit_step_id"]
            isOneToOne: false
            referencedRelation: "capgo_credits_steps"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "usage_overage_events_org_id_fkey"
            columns: ["org_id"]
            isOneToOne: false
            referencedRelation: "orgs"
            referencedColumns: ["id"]
          },
        ]
      }
      user_aha_email_sync_leases: {
        Row: {
          aliases: string[]
          expires_at: string
          last_backoff_token: string | null
          lease_key: string
          revision: number
          sweep_attempts: number
          sweep_token: string | null
          updated_at: string
          user_id: string
        }
        ComputedFields: never
        Insert: {
          aliases?: string[]
          expires_at: string
          last_backoff_token?: string | null
          lease_key: string
          revision?: number
          sweep_attempts?: number
          sweep_token?: string | null
          updated_at?: string
          user_id: string
        }
        Update: {
          aliases?: string[]
          expires_at?: string
          last_backoff_token?: string | null
          lease_key?: string
          revision?: number
          sweep_attempts?: number
          sweep_token?: string | null
          updated_at?: string
          user_id?: string
        }
        Relationships: []
      }
      user_password_compliance: {
        Row: {
          created_at: string
          id: number
          org_id: string
          policy_hash: string
          updated_at: string
          user_id: string
          validated_at: string
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          id?: number
          org_id: string
          policy_hash: string
          updated_at?: string
          user_id: string
          validated_at?: string
        }
        Update: {
          created_at?: string
          id?: number
          org_id?: string
          policy_hash?: string
          updated_at?: string
          user_id?: string
          validated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "user_password_compliance_org_id_fkey"
            columns: ["org_id"]
            isOneToOne: false
            referencedRelation: "orgs"
            referencedColumns: ["id"]
          },
        ]
      }
      user_security: {
        Row: {
          created_at: string
          email_otp_verified_at: string | null
          updated_at: string
          user_id: string
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          email_otp_verified_at?: string | null
          updated_at?: string
          user_id: string
        }
        Update: {
          created_at?: string
          email_otp_verified_at?: string | null
          updated_at?: string
          user_id?: string
        }
        Relationships: []
      }
      users: {
        Row: {
          ban_time: string | null
          country: string | null
          created_at: string | null
          created_via_invite: boolean
          discord_username: string | null
          email: string
          email_preferences: NonNullable<Json>
          enable_notifications: boolean
          first_name: string | null
          format_locale: string | null
          github_id: number | null
          github_username: string | null
          id: string
          image_url: string | null
          last_name: string | null
          onboarding: NonNullable<Json>
          opt_for_newsletters: boolean
          updated_at: string | null
        }
        ComputedFields: never
        Insert: {
          ban_time?: string | null
          country?: string | null
          created_at?: string | null
          created_via_invite?: boolean
          discord_username?: string | null
          email: string
          email_preferences?: NonNullable<Json>
          enable_notifications?: boolean
          first_name?: string | null
          format_locale?: string | null
          github_id?: number | null
          github_username?: string | null
          id: string
          image_url?: string | null
          last_name?: string | null
          onboarding?: NonNullable<Json>
          opt_for_newsletters?: boolean
          updated_at?: string | null
        }
        Update: {
          ban_time?: string | null
          country?: string | null
          created_at?: string | null
          created_via_invite?: boolean
          discord_username?: string | null
          email?: string
          email_preferences?: NonNullable<Json>
          enable_notifications?: boolean
          first_name?: string | null
          format_locale?: string | null
          github_id?: number | null
          github_username?: string | null
          id?: string
          image_url?: string | null
          last_name?: string | null
          onboarding?: NonNullable<Json>
          opt_for_newsletters?: boolean
          updated_at?: string | null
        }
        Relationships: []
      }
      version_files: {
        Row: {
          app_version_id: number
          created_at: string
          file_ids: number[]
        }
        ComputedFields: never
        Insert: {
          app_version_id: number
          created_at?: string
          file_ids: number[]
        }
        Update: {
          app_version_id?: number
          created_at?: string
          file_ids?: number[]
        }
        Relationships: [
          {
            foreignKeyName: "version_files_app_version_id_fkey"
            columns: ["app_version_id"]
            isOneToOne: true
            referencedRelation: "app_versions"
            referencedColumns: ["id"]
          },
        ]
      }
      version_meta: {
        Row: {
          app_id: string
          lifetime: number
          recorded_at: string
          size: number
          timestamp: string
          version_id: number
        }
        ComputedFields: never
        Insert: {
          app_id: string
          lifetime?: number
          recorded_at?: string
          size: number
          timestamp?: string
          version_id: number
        }
        Update: {
          app_id?: string
          lifetime?: number
          recorded_at?: string
          size?: number
          timestamp?: string
          version_id?: number
        }
        Relationships: []
      }
      version_usage: {
        Row: {
          action: Database["public"]["Enums"]["version_action"]
          app_id: string
          channel_id: number | null
          channel_name: string | null
          id: number
          timestamp: string
          version_id: number | null
          version_name: string | null
        }
        ComputedFields: never
        Insert: {
          action: Database["public"]["Enums"]["version_action"]
          app_id: string
          channel_id?: number | null
          channel_name?: string | null
          id?: number
          timestamp?: string
          version_id?: number | null
          version_name?: string | null
        }
        Update: {
          action?: Database["public"]["Enums"]["version_action"]
          app_id?: string
          channel_id?: number | null
          channel_name?: string | null
          id?: number
          timestamp?: string
          version_id?: number | null
          version_name?: string | null
        }
        Relationships: []
      }
      webhook_deliveries: {
        Row: {
          attempt_count: number
          audit_log_id: number | null
          completed_at: string | null
          created_at: string
          delivery_version: string
          duration_ms: number | null
          event_type: string
          id: string
          max_attempts: number
          next_retry_at: string | null
          org_id: string
          request_payload: NonNullable<Json>
          response_body: string | null
          response_headers: Json | null
          response_status: number | null
          status: string
          webhook_id: string
        }
        ComputedFields: never
        Insert: {
          attempt_count?: number
          audit_log_id?: number | null
          completed_at?: string | null
          created_at?: string
          delivery_version?: string
          duration_ms?: number | null
          event_type: string
          id?: string
          max_attempts?: number
          next_retry_at?: string | null
          org_id: string
          request_payload: NonNullable<Json>
          response_body?: string | null
          response_headers?: Json | null
          response_status?: number | null
          status?: string
          webhook_id: string
        }
        Update: {
          attempt_count?: number
          audit_log_id?: number | null
          completed_at?: string | null
          created_at?: string
          delivery_version?: string
          duration_ms?: number | null
          event_type?: string
          id?: string
          max_attempts?: number
          next_retry_at?: string | null
          org_id?: string
          request_payload?: NonNullable<Json>
          response_body?: string | null
          response_headers?: Json | null
          response_status?: number | null
          status?: string
          webhook_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "webhook_deliveries_org_id_fkey"
            columns: ["org_id"]
            isOneToOne: false
            referencedRelation: "orgs"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "webhook_deliveries_webhook_id_fkey"
            columns: ["webhook_id"]
            isOneToOne: false
            referencedRelation: "webhooks"
            referencedColumns: ["id"]
          },
        ]
      }
      webhooks: {
        Row: {
          created_at: string
          created_by: string
          delivery_version: string
          enabled: boolean
          events: string[]
          expires_at: string | null
          id: string
          mcp_arguments: Json | null
          mcp_event: string | null
          mcp_verified_at: string | null
          name: string
          org_id: string
          secret: string
          source: string
          updated_at: string
          url: string
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          created_by: string
          delivery_version?: string
          enabled?: boolean
          events: string[]
          expires_at?: string | null
          id?: string
          mcp_arguments?: Json | null
          mcp_event?: string | null
          mcp_verified_at?: string | null
          name: string
          org_id: string
          secret?: string
          source?: string
          updated_at?: string
          url: string
        }
        Update: {
          created_at?: string
          created_by?: string
          delivery_version?: string
          enabled?: boolean
          events?: string[]
          expires_at?: string | null
          id?: string
          mcp_arguments?: Json | null
          mcp_event?: string | null
          mcp_verified_at?: string | null
          name?: string
          org_id?: string
          secret?: string
          source?: string
          updated_at?: string
          url?: string
        }
        Relationships: [
          {
            foreignKeyName: "webhooks_created_by_fkey"
            columns: ["created_by"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "webhooks_org_id_fkey"
            columns: ["org_id"]
            isOneToOne: false
            referencedRelation: "orgs"
            referencedColumns: ["id"]
          },
        ]
      }
    }
    Views: {
      manifest: {
        Row: {
          app_version_id: number | null
          file_hash: string | null
          file_name: string | null
          file_size: number | null
          id: number | null
          s3_path: string | null
        }
        ComputedFields: never
        Insert: {
          app_version_id?: number | null
          file_hash?: string | null
          file_name?: string | null
          file_size?: number | null
          id?: number | null
          s3_path?: string | null
        }
        Update: {
          app_version_id?: number | null
          file_hash?: string | null
          file_name?: string | null
          file_size?: number | null
          id?: number | null
          s3_path?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "version_files_app_version_id_fkey"
            columns: ["app_version_id"]
            isOneToOne: true
            referencedRelation: "app_versions"
            referencedColumns: ["id"]
          },
        ]
      }
      usage_credit_balances: {
        Row: {
          available_credits: number | null
          next_expiration: string | null
          org_id: string | null
          total_credits: number | null
        }
        ComputedFields: never
        Relationships: [
          {
            foreignKeyName: "usage_credit_grants_org_id_fkey"
            columns: ["org_id"]
            isOneToOne: false
            referencedRelation: "orgs"
            referencedColumns: ["id"]
          },
        ]
      }
      usage_credit_ledger: {
        Row: {
          amount: number | null
          balance_after: number | null
          billing_cycle_end: string | null
          billing_cycle_start: string | null
          description: string | null
          details: Json | null
          grant_allocations: Json | null
          id: number | null
          metric: Database["public"]["Enums"]["credit_metric_type"] | null
          occurred_at: string | null
          org_id: string | null
          overage_amount: number | null
          overage_event_id: string | null
          source_ref: Json | null
          transaction_type:
            | Database["public"]["Enums"]["credit_transaction_type"]
            | null
        }
        ComputedFields: never
        Relationships: []
      }
      version_manifest: {
        Row: {
          app_version_id: number | null
          file_hash: string | null
          file_name: string | null
          file_size: number | null
          id: number | null
          s3_path: string | null
        }
        ComputedFields: never
        Relationships: [
          {
            foreignKeyName: "version_files_app_version_id_fkey"
            columns: ["app_version_id"]
            isOneToOne: true
            referencedRelation: "app_versions"
            referencedColumns: ["id"]
          },
        ]
      }
    }
    Functions: {
      accept_invitation_to_org: { Args: { org_id: string }; Returns: string }
      accept_tmp_user_invitation: {
        Args: { p_invite_magic_string: string; p_user_id: string }
        Returns: string
      }
      ack_plugin_state_gc: {
        Args: { p_complete: boolean; p_cursor: string; p_lease_token: string }
        Returns: undefined
      }
      ack_plugin_state_sync: {
        Args: {
          p_app_published?: string[]
          p_changed_apps?: string[]
          p_continuations?: Json
          p_deferred?: string[]
          p_done: string[]
          p_failed?: string[]
          p_full_done?: string[]
          p_lease_token: string
          p_removed?: string[]
          p_retry_after_seconds?: number
          p_versions_changed?: string[]
        }
        Returns: undefined
      }
      ack_plugin_state_sync_progress: {
        Args: {
          p_app_published?: string[]
          p_changed_apps?: string[]
          p_completed?: Json
          p_continuations?: Json
          p_deferred?: string[]
          p_done: string[]
          p_failed?: string[]
          p_full_done?: string[]
          p_lease_token: string
          p_removed?: string[]
          p_retry_after_seconds?: number
          p_versions_changed?: string[]
        }
        Returns: undefined
      }
      ack_serving_policy_sync:
        | { Args: { p_ok: boolean; p_token: string }; Returns: undefined }
        | {
            Args: { p_changed: boolean; p_ok: boolean; p_token: string }
            Returns: undefined
          }
      ack_updates_cache_purge: {
        Args: {
          p_lease_token: string
          p_retry_after_seconds?: number
          p_success: boolean
        }
        Returns: undefined
      }
      acknowledge_compatibility_event: {
        Args: { event_id: number; note: string }
        Returns: undefined
      }
      acknowledge_compatibility_events: {
        Args: { event_ids: number[]; note: string }
        Returns: undefined
      }
      activate_serving_policy_publication: {
        Args: { p_epoch: string; p_verified: Json }
        Returns: undefined
      }
      add_double_intent_onboarding_paths: {
        Args: { p_onboarding: Json }
        Returns: Json
      }
      apikey_has_current_org_create_capability: {
        Args: { p_apikey_rbac_id: string }
        Returns: boolean
      }
      apikey_has_global_permission: {
        Args: { p_apikey: string; p_permission_key: string }
        Returns: boolean
      }
      app_has_real_bundle: { Args: { p_app_id: string }; Returns: boolean }
      app_onboarding_cicd_timestamp: {
        Args: Record<PropertyKey, never>
        Returns: string
      }
      app_storage_cleanup_message: {
        Args: { p_app_id: string; p_owner_org: string; p_pass: number }
        Returns: Json
      }
      app_version_manifest_jsonb_unmigrated: {
        Args: {
          p_manifest: Database["public"]["CompositeTypes"]["manifest_entry"][]
          p_version_id: number
        }
        Returns: boolean
      }
      app_versions_readable_app_ids: {
        Args: Record<PropertyKey, never>
        Returns: string[]
      }
      apply_usage_overage: {
        Args: {
          p_billing_cycle_end: string
          p_billing_cycle_start: string
          p_details?: Json
          p_included_amount?: number
          p_metric: Database["public"]["Enums"]["credit_metric_type"]
          p_org_id: string
          p_overage_amount: number
        }
        Returns: {
          credit_step_id: number
          credits_applied: number
          credits_remaining: number
          credits_required: number
          overage_amount: number
          overage_covered: number
          overage_event_id: string
          overage_unpaid: number
        }[]
      }
      apps_readable_app_ids: {
        Args: Record<PropertyKey, never>
        Returns: string[]
      }
      assert_console_daily_window: {
        Args: { p_app_ids: string[]; p_end: string; p_start: string }
        Returns: undefined
      }
      assert_effective_super_admin_binding_removal:
        | { Args: { p_binding_id: string }; Returns: undefined }
        | {
            Args: { p_binding_id: string; p_error_code: string }
            Returns: undefined
          }
      assert_effective_super_admin_group_member_removal: {
        Args: { p_group_id: string; p_user_id: string }
        Returns: undefined
      }
      assert_effective_super_admin_group_removal: {
        Args: { p_group_id: string; p_org_id: string }
        Returns: undefined
      }
      assert_group_member_is_org_member: {
        Args: { p_group_id: string; p_user_id: string }
        Returns: undefined
      }
      assert_preview_bundle_owner: {
        Args: { p_app_id: string; p_owner_org: string; p_version_id: number }
        Returns: undefined
      }
      assert_principal_can_grant_org_role: {
        Args: {
          p_mutation: string
          p_org_id: string
          p_principal_id: string
          p_role_name: string
        }
        Returns: undefined
      }
      assert_request_principal_holds_role_permissions: {
        Args: {
          p_app_id: string
          p_bundle_id?: number
          p_channel_rbac_id: string
          p_org_id: string
          p_role_id: string
        }
        Returns: undefined
      }
      assert_request_principal_rank: {
        Args: {
          p_mutation: string
          p_org_id: string
          p_target_priority: number
        }
        Returns: undefined
      }
      audit_logs_allowed_orgs: {
        Args: Record<PropertyKey, never>
        Returns: string[]
      }
      backfill_missing_storage_lifetimes: {
        Args: Record<PropertyKey, never>
        Returns: number
      }
      begin_app_storage_cleanup_pass: {
        Args: {
          p_app_id: string
          p_lease_seconds: number
          p_owner_org: string
          p_pass: number
          p_record: Json
        }
        Returns: string
      }
      billing_cycle_anchor: {
        Args: { p_period_end: string; p_period_start: string }
        Returns: string
      }
      billing_cycle_for_anchor: {
        Args: { p_now?: string; p_period_end: string; p_period_start: string }
        Returns: {
          cycle_end: string
          cycle_start: string
        }[]
      }
      billing_period_completed_cycle: {
        Args: { p_anchor_start: string; p_as_of?: string }
        Returns: {
          cycle_end: string
          cycle_start: string
          is_anniversary: boolean
        }[]
      }
      calculate_credit_cost:
        | {
            Args: {
              p_metric: Database["public"]["Enums"]["credit_metric_type"]
              p_overage_amount: number
            }
            Returns: {
              credit_cost_per_unit: number
              credit_step_id: number
              credits_required: number
            }[]
          }
        | {
            Args: {
              p_included_amount: number
              p_metric: Database["public"]["Enums"]["credit_metric_type"]
              p_overage_amount: number
            }
            Returns: {
              credit_cost_per_unit: number
              credit_step_id: number
              credits_required: number
            }[]
          }
      calculate_org_metrics_cache_entry: {
        Args: { p_end_date: string; p_org_id: string; p_start_date: string }
        Returns: {
          bandwidth: number
          build_time_unit: number
          cached_at: string
          end_date: string
          fail: number
          get: number
          install: number
          mau: number
          org_id: string
          start_date: string
          storage: number
          uninstall: number
        }
        SetofOptions: {
          from: "*"
          to: "org_metrics_cache"
          isOneToOne: true
          isSetofReturn: false
        }
      }
      canceled_org_billing_access_end: {
        Args: { p_org_id: string }
        Returns: string
      }
      canceled_org_ids_past_grace: {
        Args: { p_days: number }
        Returns: string[]
      }
      canceled_org_last_activity_at: {
        Args: { p_org_id: string }
        Returns: string
      }
      canceled_org_may_receive_retention_deletion: {
        Args: { p_days: number; p_org_id: string }
        Returns: boolean
      }
      canceled_org_retention_anchor: {
        Args: { p_org_id: string }
        Returns: string
      }
      canceled_org_retention_credit_purchase_exempt: {
        Args: { p_org_id: string }
        Returns: boolean
      }
      canceled_org_retention_states: {
        Args: Record<PropertyKey, never>
        Returns: {
          access_end: string
          anchor_at: string
          credit_exempt: boolean
          org_id: string
        }[]
      }
      canceled_org_retention_uniq_id: {
        Args: { p_alert_type: string; p_org_id: string }
        Returns: string
      }
      canceled_org_retention_warning_meets_lead_time: {
        Args: { p_alert_type: string; p_lead_days?: number; p_org_id: string }
        Returns: boolean
      }
      canceled_org_retention_warning_meets_lead_time_at: {
        Args: {
          p_alert_type: string
          p_anchor_at: string
          p_lead_days?: number
          p_org_id: string
        }
        Returns: boolean
      }
      channel_forced_devices_denied_channel_ids: {
        Args: Record<PropertyKey, never>
        Returns: number[]
      }
      channel_forced_devices_manageable_scopes: {
        Args: Record<PropertyKey, never>
        Returns: string[]
      }
      channel_forced_devices_readable_channel_ids: {
        Args: Record<PropertyKey, never>
        Returns: number[]
      }
      channel_permission_override_readable_channel_ids: {
        Args: Record<PropertyKey, never>
        Returns: number[]
      }
      channel_read_denied_channel_ids: {
        Args: Record<PropertyKey, never>
        Returns: number[]
      }
      channel_readable_channel_ids: {
        Args: Record<PropertyKey, never>
        Returns: number[]
      }
      channel_update_package_mismatch: {
        Args: {
          p_channel_name: string
          p_update_package: Database["public"]["Enums"]["channel_update_package"]
          p_version_id: number
        }
        Returns: string
      }
      check_apikey_hashed_key_enforcement: {
        Args: {
          apikey_row: Omit<
            Database["public"]["Tables"]["apikeys"]["Row"],
            Database["public"]["Tables"]["apikeys"]["ComputedFields"]
          >
        }
        Returns: boolean
      }
      check_domain_sso: {
        Args: { p_domain: string }
        Returns: {
          has_sso: boolean
          org_id: string
          provider_id: string
        }[]
      }
      check_org_encrypted_bundle_enforcement: {
        Args: { org_id: string; session_key: string }
        Returns: boolean
      }
      check_org_hashed_key_enforcement: {
        Args: {
          apikey_row: Omit<
            Database["public"]["Tables"]["apikeys"]["Row"],
            Database["public"]["Tables"]["apikeys"]["ComputedFields"]
          >
          org_id: string
        }
        Returns: boolean
      }
      check_org_members_2fa_enabled: {
        Args: { org_id: string }
        Returns: {
          "2fa_enabled": boolean
          user_id: string
        }[]
      }
      check_org_members_password_policy: {
        Args: { org_id: string }
        Returns: {
          email: string
          first_name: string
          last_name: string
          password_policy_compliant: boolean
          user_id: string
        }[]
      }
      check_revert_to_builtin_version: {
        Args: { appid: string }
        Returns: number
      }
      claim_legacy_onboarding_demo_data: {
        Args: { p_app_uuid: string }
        Returns: undefined
      }
      claim_plugin_state_gc: { Args: Record<PropertyKey, never>; Returns: Json }
      claim_plugin_state_sync: { Args: { p_limit?: number }; Returns: Json }
      claim_serving_policy_sync: {
        Args: Record<PropertyKey, never>
        Returns: {
          active_epoch: string
          app_id: string
          generation: string
          token: string
        }[]
      }
      claim_serving_policy_sync_source: {
        Args: Record<PropertyKey, never>
        Returns: {
          active_epoch: string
          app_id: string
          attempts: number
          generation: string
          purge_required: boolean
          required_commit_at: string
          token: string
        }[]
      }
      claim_updates_cache_purge: { Args: { p_limit?: number }; Returns: Json }
      cleanup_audit_logs_bookkeeping_noise: {
        Args: {
          batch_size?: number
          max_batches?: number
          max_runtime_ms?: number
        }
        Returns: number
      }
      cleanup_audit_logs_for_long_canceled_orgs: {
        Args: {
          batch_size?: number
          max_batches?: number
          max_runtime_ms?: number
        }
        Returns: number
      }
      cleanup_completed_onboarding_apps: {
        Args: Record<PropertyKey, never>
        Returns: undefined
      }
      cleanup_expired_apikeys: {
        Args: Record<PropertyKey, never>
        Returns: undefined
      }
      cleanup_expired_demo_apps: {
        Args: Record<PropertyKey, never>
        Returns: undefined
      }
      cleanup_expired_mcp_webhooks: {
        Args: Record<PropertyKey, never>
        Returns: undefined
      }
      cleanup_expired_platform_impersonation_sessions: {
        Args: { batch_size?: number }
        Returns: undefined
      }
      cleanup_frequent_job_details: {
        Args: Record<PropertyKey, never>
        Returns: undefined
      }
      cleanup_job_run_details_7days: {
        Args: Record<PropertyKey, never>
        Returns: undefined
      }
      cleanup_long_canceled_org_data: {
        Args: Record<PropertyKey, never>
        Returns: undefined
      }
      cleanup_old_audit_logs: {
        Args: Record<PropertyKey, never>
        Returns: undefined
      }
      cleanup_old_channel_devices: {
        Args: Record<PropertyKey, never>
        Returns: undefined
      }
      cleanup_queue_messages: {
        Args: {
          batch_size?: number
          max_batches_total?: number
          max_runtime_ms?: number
        }
        Returns: undefined
      }
      cleanup_tmp_users: {
        Args: Record<PropertyKey, never>
        Returns: undefined
      }
      cleanup_webhook_deliveries: {
        Args: Record<PropertyKey, never>
        Returns: undefined
      }
      clear_onboarding_app_data:
        | { Args: { p_app_uuid: string }; Returns: undefined }
        | {
            Args: { p_app_uuid: string; p_preserve_app_version_id: number }
            Returns: undefined
          }
      cli_check_permission: {
        Args: {
          apikey?: string
          app_id?: string
          channel_id?: number
          org_id?: string
          permission_key?: string
        }
        Returns: boolean
      }
      close_orphaned_storage_lifetimes: {
        Args: Record<PropertyKey, never>
        Returns: number
      }
      commit_plugin_state_inventory: {
        Args: {
          p_after: string
          p_epoch: string
          p_ids: string[]
          p_kind: string
          p_required: string
        }
        Returns: boolean
      }
      convert_bytes_to_gb: { Args: { bytes_value: number }; Returns: number }
      convert_bytes_to_mb: { Args: { bytes_value: number }; Returns: number }
      convert_gb_to_bytes: { Args: { gb: number }; Returns: number }
      convert_mb_to_bytes: { Args: { gb: number }; Returns: number }
      convert_number_to_percent: {
        Args: { max_val: number; val: number }
        Returns: number
      }
      count_active_users: { Args: { app_ids: string[] }; Returns: number }
      count_all_need_upgrade: {
        Args: Record<PropertyKey, never>
        Returns: number
      }
      count_all_onboarded: { Args: Record<PropertyKey, never>; Returns: number }
      count_all_plans_v2: {
        Args: Record<PropertyKey, never>
        Returns: {
          count: number
          plan_name: string
        }[]
      }
      count_non_compliant_bundles: {
        Args: { org_id: string; required_key?: string }
        Returns: {
          non_encrypted_count: number
          total_non_compliant: number
          wrong_key_count: number
        }[]
      }
      current_app_preview_apikey_rbac_id: {
        Args: { p_app_id: string; p_owner_org: string }
        Returns: string
      }
      current_app_preview_binding_id: {
        Args: { p_app_id: string; p_owner_org: string }
        Returns: string
      }
      current_request_role: {
        Args: Record<PropertyKey, never>
        Returns: string
      }
      current_user_member_org_ids: {
        Args: Record<PropertyKey, never>
        Returns: string[]
      }
      defer_serving_policy_sync: {
        Args: { p_token: string }
        Returns: undefined
      }
      delay_cron_bandwidth_zone_queue_messages: {
        Args: { p_delay_seconds?: number; p_msg_ids: number[] }
        Returns: number
      }
      delete_accounts_marked_for_deletion: {
        Args: Record<PropertyKey, never>
        Returns: {
          deleted_count: number
          deleted_user_ids: string[]
        }[]
      }
      delete_apps_for_long_canceled_orgs: {
        Args: { p_batch_size?: number }
        Returns: number
      }
      delete_group_with_bindings: {
        Args: { group_id: string }
        Returns: undefined
      }
      delete_non_compliant_bundles: {
        Args: { org_id: string; required_key?: string }
        Returns: number
      }
      delete_old_deleted_apps: {
        Args: Record<PropertyKey, never>
        Returns: undefined
      }
      delete_old_deleted_versions: {
        Args: Record<PropertyKey, never>
        Returns: undefined
      }
      delete_org_member_role: {
        Args: { p_org_id: string; p_user_id: string }
        Returns: string
      }
      delete_user: { Args: Record<PropertyKey, never>; Returns: undefined }
      delta_app_has_unconverted_references: {
        Args: { p_app_id: string }
        Returns: boolean
      }
      delta_app_has_upload_in_progress: {
        Args: { p_app_id: string }
        Returns: boolean
      }
      delta_canonical_path: { Args: { p_s3_path: string }; Returns: string }
      delta_entry_key: {
        Args: { p_file_hash: string; p_file_name: string; p_s3_path: string }
        Returns: string
      }
      delta_file_hash: {
        Args: { p_file_hash: string; p_file_hash_bin: string }
        Returns: string
      }
      delta_file_s3_path: {
        Args: {
          p_app_id: string
          p_file_name: string
          p_path_org: string
          p_path_session: string
          p_path_sha: string
          p_s3_path: string
        }
        Returns: string
      }
      delta_files_compact: { Args: { p_batch_size?: number }; Returns: number }
      delta_files_compact_on_insert_enabled: {
        Args: Record<PropertyKey, never>
        Returns: boolean
      }
      delta_gc_begin_delete: {
        Args: { p_app_id: string; p_lease_ms?: number; p_paths: string[] }
        Returns: string[]
      }
      delta_gc_begin_orphan_delete: {
        Args: { p_lease_ms?: number; p_paths: string[]; p_prefix: string }
        Returns: string[]
      }
      delta_gc_claim: {
        Args: { p_limit?: number }
        Returns: {
          app_id: string
          list_cursor: string
          list_org: string
        }[]
      }
      delta_gc_claim_orphan_prefixes: {
        Args: { p_limit?: number }
        Returns: {
          list_cursor: string
          prefix: string
        }[]
      }
      delta_gc_claim_unsettled: {
        Args: { p_limit?: number }
        Returns: {
          path: string
          referenced: boolean
        }[]
      }
      delta_gc_confirm_deleted: {
        Args: { p_paths: string[] }
        Returns: undefined
      }
      delta_gc_end_delete: { Args: { p_app_id: string }; Returns: undefined }
      delta_gc_end_orphan_delete: {
        Args: { p_prefix: string }
        Returns: undefined
      }
      delta_gc_finish: {
        Args: {
          p_app_id: string
          p_error?: string
          p_list_cursor: string
          p_page_done?: boolean
        }
        Returns: undefined
      }
      delta_gc_finish_orphan_prefix: {
        Args: { p_list_cursor: string; p_page_done?: boolean; p_prefix: string }
        Returns: undefined
      }
      delta_gc_lock_key: { Args: { p_app_id: string }; Returns: number }
      delta_gc_settle: {
        Args: { p_path: string; p_referenced?: boolean }
        Returns: undefined
      }
      delta_gc_unreferenced_paths: {
        Args: { p_paths: string[] }
        Returns: string[]
      }
      delta_path_key: { Args: { p_s3_path: string }; Returns: string }
      delta_prune_expired_versions: {
        Args: { p_max_files?: number; p_max_versions?: number }
        Returns: {
          files_pruned: number
          versions_pruned: number
        }[]
      }
      delta_sessions_attach: { Args: { p_ids: number[] }; Returns: number }
      delta_sessions_move: { Args: { p_batch_size?: number }; Returns: number }
      delta_storage_gc_enabled: {
        Args: Record<PropertyKey, never>
        Returns: boolean
      }
      delta_storage_setting: {
        Args: { p_default: boolean; p_name: string }
        Returns: boolean
      }
      delta_version_has_entry: {
        Args: { p_file_hash: string; p_s3_path: string; p_version_id: number }
        Returns: boolean
      }
      delta_version_keeps_files: {
        Args: { p_deleted: boolean; p_deleted_at: string; p_updated_at: string }
        Returns: boolean
      }
      dismiss_getting_started: { Args: { p_app_id: string }; Returns: Json }
      enqueue_app_onboarding_refreshes: {
        Args: { p_limit?: number }
        Returns: number
      }
      enqueue_cron_tick: {
        Args: { payload: Json; queue_name: string }
        Returns: undefined
      }
      enqueue_plugin_state_full_sync: {
        Args: { p_app_ids?: string[] }
        Returns: number
      }
      enqueue_zone_bandwidth_jobs: {
        Args: { p_from?: string; p_to?: string }
        Returns: number
      }
      exist_app: { Args: { appid: string }; Returns: boolean }
      exist_app_v2: { Args: { appid: string }; Returns: boolean }
      exist_app_versions:
        | { Args: { appid: string; name_version: string }; Returns: boolean }
        | {
            Args: { apikey: string; appid: string; name_version: string }
            Returns: boolean
          }
      expire_simulator_sessions: { Args: { p_org_id: string }; Returns: number }
      expire_usage_credits: {
        Args: Record<PropertyKey, never>
        Returns: number
      }
      find_apikey_by_value: {
        Args: { key_value: string }
        Returns: {
          created_at: string | null
          expires_at: string | null
          id: number
          key: string | null
          key_hash: string | null
          name: string
          rbac_id: string
          updated_at: string | null
          user_id: string
        }[]
        SetofOptions: {
          from: "*"
          to: "apikeys"
          isOneToOne: false
          isSetofReturn: true
        }
      }
      find_best_plan_v3: {
        Args: {
          bandwidth: number
          build_time_unit?: number
          mau: number
          storage: number
        }
        Returns: string
      }
      find_fit_plan_v3: {
        Args: {
          bandwidth: number
          build_time_unit?: number
          mau: number
          storage: number
        }
        Returns: {
          name: string
        }[]
      }
      finish_app_storage_cleanup_pass: {
        Args: {
          p_app_id: string
          p_delay_seconds: number
          p_done: boolean
          p_lease_seconds: number
          p_owner_org: string
          p_pass: number
        }
        Returns: number
      }
      get_accessible_apps_for_apikey_v2: {
        Args: { apikey?: string }
        Returns: {
          allow_device_custom_id: boolean
          allow_preview: boolean
          android_store_url: string | null
          app_id: string
          block_provider_infra_requests: boolean
          build_timeout_seconds: number
          build_timeout_updated_at: string
          bundle_incompatible_alert: string
          channel_device_count: number
          created_at: string | null
          created_from_onboarding: boolean
          default_upload_channel: string
          device_data_collection: NonNullable<Json>
          existing_app: boolean
          expose_metadata: boolean
          icon_url: string
          id: string | null
          ios_store_url: string | null
          last_version: string | null
          manifest_bundle_count: number
          name: string | null
          need_onboarding: boolean
          onboarding: NonNullable<Json>
          onboarding_completed_at: string | null
          owner_org: string
          retention: number
          rollout_channel_count: number
          rollout_paused_version_names: string[]
          serving_region_mode: string
          serving_regions: string[]
          transfer_history: Json[] | null
          updated_at: string | null
          user_id: string | null
        }[]
        SetofOptions: {
          from: "*"
          to: "apps"
          isOneToOne: false
          isSetofReturn: true
        }
      }
      get_account_removal_date: {
        Args: Record<PropertyKey, never>
        Returns: string
      }
      get_apikey: { Args: Record<PropertyKey, never>; Returns: string }
      get_apikey_header: { Args: Record<PropertyKey, never>; Returns: string }
      get_app_access_rbac: {
        Args: { p_app_id: string }
        Returns: {
          expires_at: string
          granted_at: string
          granted_by: string
          id: string
          is_direct: boolean
          principal_id: string
          principal_name: string
          principal_type: string
          reason: string
          role_description: string
          role_id: string
          role_name: string
        }[]
      }
      get_app_cicd_encryption_policy: {
        Args: { p_app_id: string }
        Returns: {
          enforce_encrypted_bundles: boolean
          owner_org: string
        }[]
      }
      get_app_list_org_ids: {
        Args: Record<PropertyKey, never>
        Returns: {
          gid: string
        }[]
      }
      get_app_metrics:
        | {
            Args: { org_id: string }
            Returns: {
              app_id: string
              bandwidth: number
              build_time_unit: number
              date: string
              fail: number
              get: number
              install: number
              mau: number
              storage: number
              uninstall: number
            }[]
          }
        | {
            Args: { end_date: string; org_id: string; start_date: string }
            Returns: {
              app_id: string
              bandwidth: number
              build_time_unit: number
              date: string
              fail: number
              get: number
              install: number
              mau: number
              storage: number
              uninstall: number
            }[]
          }
        | {
            Args: {
              p_app_id: string
              p_end_date: string
              p_org_id: string
              p_start_date: string
            }
            Returns: {
              app_id: string
              bandwidth: number
              build_time_unit: number
              date: string
              fail: number
              get: number
              install: number
              mau: number
              storage: number
              uninstall: number
            }[]
          }
      get_app_stats_refresh_state: {
        Args: { p_app_id: string }
        Returns: {
          owner_org: string
          stats_refresh_requested_at: string
          stats_updated_at: string
        }[]
      }
      get_app_versions: {
        Args: { apikey: string; appid: string; name_version: string }
        Returns: number
      }
      get_build_time_daily_seconds: {
        Args: {
          p_app_id?: string
          p_end: string
          p_org_id?: string
          p_start: string
        }
        Returns: {
          billable_seconds: number
          day_index: number
        }[]
      }
      get_bundle_channel_removals: {
        Args: {
          p_app_id: string
          p_ascending?: boolean
          p_channel_ids?: string[]
          p_limit?: number
          p_version_id: number
        }
        Returns: Json
      }
      get_bundle_upload_daily_counts: {
        Args: { p_app_ids: string[]; p_end: string; p_start: string }
        Returns: {
          app_id: string
          day_index: number
          uploads: number
        }[]
      }
      get_channel_current_bundle_rbac: {
        Args: { p_app_id: string; p_channel_id: number }
        Returns: {
          bundle_name: string
        }[]
      }
      get_channels_previous_deploys: {
        Args: {
          p_app_id: string
          p_channel_ids: number[]
          p_cutoffs: string[]
          p_exclude_version_id: number
          p_per_channel: number
        }
        Returns: {
          channel_id: number
          created_at: string
          deployed_at: string
          version_id: number
        }[]
      }
      get_credit_auto_top_up_month_total: {
        Args: { p_org_id: string }
        Returns: number
      }
      get_current_plan_max_org: {
        Args: { orgid: string }
        Returns: {
          bandwidth: number
          build_time_unit: number
          mau: number
          native_build_concurrency: number
          native_build_queue_priority: number
          storage: number
        }[]
      }
      get_current_plan_name_org: { Args: { orgid: string }; Returns: string }
      get_customer_counts: {
        Args: Record<PropertyKey, never>
        Returns: {
          monthly: number
          total: number
          yearly: number
        }[]
      }
      get_cycle_info_org: {
        Args: { orgid: string }
        Returns: {
          subscription_anchor_end: string
          subscription_anchor_start: string
        }[]
      }
      get_db_url: { Args: Record<PropertyKey, never>; Returns: string }
      get_deploy_daily_counts: {
        Args: { p_app_ids: string[]; p_end: string; p_start: string }
        Returns: {
          app_id: string
          channel_id: number
          channel_name: string
          day_index: number
          deploys: number
        }[]
      }
      get_global_metrics:
        | {
            Args: { org_id: string }
            Returns: {
              bandwidth: number
              date: string
              fail: number
              get: number
              install: number
              mau: number
              storage: number
              uninstall: number
            }[]
          }
        | {
            Args: { end_date: string; org_id: string; start_date: string }
            Returns: {
              bandwidth: number
              date: string
              fail: number
              get: number
              install: number
              mau: number
              storage: number
              uninstall: number
            }[]
          }
      get_invite_by_magic_lookup: {
        Args: { lookup: string }
        Returns: {
          org_logo: string
          org_name: string
          role: string
        }[]
      }
      get_mfa_email_otp_enforced_at: {
        Args: Record<PropertyKey, never>
        Returns: string
      }
      get_next_cron_time: {
        Args: { p_schedule: string; p_timestamp: string }
        Returns: string
      }
      get_next_cron_value: {
        Args: { current_val: number; max_val: number; pattern: string }
        Returns: number
      }
      get_next_stats_update_date: { Args: { org: string }; Returns: string }
      get_org_apikeys: {
        Args: { p_org_id: string }
        Returns: {
          created_at: string
          expires_at: string
          id: number
          name: string
          owner_email: string
          rbac_id: string
          user_id: string
        }[]
      }
      get_org_apps_with_last_upload: {
        Args: {
          p_limit?: number
          p_offset?: number
          p_org_id: string
          p_search?: string
          p_sort_by?: string
          p_sort_desc?: boolean
        }
        Returns: {
          allow_device_custom_id: boolean
          allow_preview: boolean
          android_store_url: string
          app_id: string
          block_provider_infra_requests: boolean
          build_timeout_seconds: number
          build_timeout_updated_at: string
          channel_device_count: number
          created_at: string
          default_upload_channel: string
          existing_app: boolean
          expose_metadata: boolean
          icon_url: string
          id: string
          ios_store_url: string
          last_upload_at: string
          last_version: string
          manifest_bundle_count: number
          name: string
          need_onboarding: boolean
          owner_org: string
          retention: number
          stats_refresh_requested_at: string
          stats_updated_at: string
          total_count: number
          transfer_history: Json[]
          updated_at: string
          user_id: string
        }[]
      }
      get_org_billing_cycle: {
        Args: { orgid: string }
        Returns: {
          cycle_end: string
          cycle_start: string
        }[]
      }
      get_org_build_time_unit: {
        Args: { p_end_date: string; p_org_id: string; p_start_date: string }
        Returns: {
          total_build_time_unit: number
          total_builds: number
        }[]
      }
      get_org_credits_used_in_period: {
        Args: { p_end: string; p_org_id: string; p_start: string }
        Returns: number
      }
      get_org_members:
        | {
            Args: { guild_id: string }
            Returns: {
              aid: number
              email: string
              image_url: string
              is_tmp: boolean
              role: string
              uid: string
            }[]
          }
        | {
            Args: { guild_id: string; user_id: string }
            Returns: {
              aid: number
              email: string
              image_url: string
              is_tmp: boolean
              role: string
              uid: string
            }[]
          }
      get_org_members_rbac: {
        Args: { p_org_id: string }
        Returns: {
          binding_id: string
          email: string
          granted_at: string
          image_url: string
          is_invite: boolean
          is_tmp: boolean
          org_user_id: number
          role_id: string
          role_name: string
          user_id: string
        }[]
      }
      get_org_native_build_queue_priority: {
        Args: { p_org_id: string }
        Returns: number
      }
      get_org_perm_for_apikey: {
        Args: { apikey: string; app_id: string }
        Returns: string
      }
      get_org_perm_for_apikey_v2: {
        Args: { apikey: string; app_id: string }
        Returns: string
      }
      get_org_stats_refresh_state: {
        Args: { p_org_id: string }
        Returns: {
          stats_refresh_requested_at: string
          stats_refresh_scheduled_until: string
          stats_updated_at: string
        }[]
      }
      get_org_storage_billable_bytes: {
        Args: { p_end_date: string; p_org_id: string; p_start_date: string }
        Returns: number
      }
      get_org_storage_usage: {
        Args: { orgid: string }
        Returns: {
          cycle_hours: number
          storage_byte_hours: number
        }[]
      }
      get_org_terminal_time_unit: {
        Args: { p_end_date: string; p_org_id: string; p_start_date: string }
        Returns: number
      }
      get_org_user_access_rbac: {
        Args: { p_org_id: string; p_user_id: string }
        Returns: {
          app_id: string
          channel_id: string
          expires_at: string
          granted_at: string
          granted_by: string
          group_name: string
          id: string
          is_direct: boolean
          org_id: string
          principal_id: string
          principal_name: string
          principal_type: string
          reason: string
          role_description: string
          role_id: string
          role_name: string
          scope_type: string
          user_email: string
        }[]
      }
      get_organization_cli_warnings: {
        Args: { cli_version: string; orgid: string }
        Returns: Json[]
      }
      get_orgs_v6: {
        Args: Record<PropertyKey, never>
        Returns: {
          app_count: number
          can_use_more: boolean
          created_by: string
          gid: string
          is_canceled: boolean
          is_yearly: boolean
          logo: string
          management_email: string
          name: string
          paying: boolean
          role: string
          subscription_end: string
          subscription_start: string
          trial_left: number
        }[]
      }
      get_orgs_v7:
        | {
            Args: Record<PropertyKey, never>
            Returns: {
              "2fa_has_access": boolean
              app_count: number
              can_use_more: boolean
              created_at: string
              created_by: string
              credit_available: number
              credit_next_expiration: string
              credit_total: number
              enforce_encrypted_bundles: boolean
              enforce_hashed_api_keys: boolean
              enforcing_2fa: boolean
              gid: string
              is_canceled: boolean
              is_invite: boolean
              is_yearly: boolean
              logo: string
              management_email: string
              max_apikey_expiration_days: number
              name: string
              next_stats_update_at: string
              password_has_access: boolean
              password_policy_config: Json
              paying: boolean
              require_apikey_expiration: boolean
              required_encryption_key: string
              role: string
              stats_refresh_requested_at: string
              stats_updated_at: string
              subscription_end: string
              subscription_start: string
              trial_left: number
              website: string
            }[]
          }
        | {
            Args: { userid: string }
            Returns: {
              "2fa_has_access": boolean
              app_count: number
              can_use_more: boolean
              created_at: string
              created_by: string
              credit_available: number
              credit_next_expiration: string
              credit_total: number
              enforce_encrypted_bundles: boolean
              enforce_hashed_api_keys: boolean
              enforcing_2fa: boolean
              gid: string
              is_canceled: boolean
              is_invite: boolean
              is_yearly: boolean
              logo: string
              management_email: string
              max_apikey_expiration_days: number
              name: string
              next_stats_update_at: string
              password_has_access: boolean
              password_policy_config: Json
              paying: boolean
              require_apikey_expiration: boolean
              required_encryption_key: string
              role: string
              stats_refresh_requested_at: string
              stats_updated_at: string
              subscription_end: string
              subscription_start: string
              trial_left: number
              website: string
            }[]
          }
      get_owner_org_by_app_id_internal: {
        Args: { p_app_id: string }
        Returns: string
      }
      get_password_policy_hash: {
        Args: { policy_config: Json }
        Returns: string
      }
      get_plan_usage_and_fit: {
        Args: { orgid: string }
        Returns: {
          bandwidth_percent: number
          build_time_percent: number
          is_good_plan: boolean
          mau_percent: number
          storage_percent: number
          total_percent: number
        }[]
      }
      get_plan_usage_and_fit_uncached: {
        Args: { orgid: string }
        Returns: {
          bandwidth_percent: number
          build_time_percent: number
          is_good_plan: boolean
          mau_percent: number
          storage_percent: number
          total_percent: number
        }[]
      }
      get_plan_usage_percent_detailed:
        | {
            Args: { orgid: string }
            Returns: {
              bandwidth_percent: number
              build_time_percent: number
              mau_percent: number
              storage_percent: number
              total_percent: number
            }[]
          }
        | {
            Args: { cycle_end: string; cycle_start: string; orgid: string }
            Returns: {
              bandwidth_percent: number
              build_time_percent: number
              mau_percent: number
              storage_percent: number
              total_percent: number
            }[]
          }
      get_public_builder_metrics: {
        Args: Record<PropertyKey, never>
        Returns: Json
      }
      get_sso_enforcement_by_domain: {
        Args: { p_domain: string }
        Returns: {
          enforce_sso: boolean
          org_id: string
        }[]
      }
      get_total_app_storage_size_orgs: {
        Args: { app_id: string; org_id: string }
        Returns: number
      }
      get_total_metrics:
        | {
            Args: Record<PropertyKey, never>
            Returns: {
              bandwidth: number
              build_time_unit: number
              fail: number
              get: number
              install: number
              mau: number
              storage: number
              uninstall: number
            }[]
          }
        | {
            Args: { org_id: string }
            Returns: {
              bandwidth: number
              build_time_unit: number
              fail: number
              get: number
              install: number
              mau: number
              storage: number
              uninstall: number
            }[]
          }
        | {
            Args: { end_date: string; org_id: string; start_date: string }
            Returns: {
              bandwidth: number
              build_time_unit: number
              fail: number
              get: number
              install: number
              mau: number
              storage: number
              uninstall: number
            }[]
          }
      get_total_storage_size_org: { Args: { org_id: string }; Returns: number }
      get_update_daily_counts: {
        Args: { p_app_ids: string[]; p_end: string; p_start: string }
        Returns: {
          app_id: string
          date: string
          fail_count: number
          get_count: number
          install_count: number
        }[]
      }
      get_update_stats: {
        Args: Record<PropertyKey, never>
        Returns: {
          app_id: string
          failed: number
          get: number
          healthy: boolean
          install: number
          success_rate: number
        }[]
      }
      get_user_id:
        | { Args: { apikey: string }; Returns: string }
        | { Args: { apikey: string; app_id: string }; Returns: string }
      get_user_main_org_id: { Args: { user_id: string }; Returns: string }
      get_user_main_org_id_by_app_id: {
        Args: { app_id: string }
        Returns: string
      }
      get_user_org_ids: {
        Args: Record<PropertyKey, never>
        Returns: {
          org_id: string
        }[]
      }
      get_versions_with_no_metadata: {
        Args: Record<PropertyKey, never>
        Returns: {
          app_id: string
          checksum: string | null
          cli_version: string | null
          comment: string | null
          created_at: string | null
          created_by_apikey_rbac_id: string | null
          deleted: boolean
          deleted_at: string | null
          external_url: string | null
          id: number
          key_id: string | null
          link: string | null
          manifest:
            | Database["public"]["CompositeTypes"]["manifest_entry"][]
            | null
          manifest_count: number
          min_update_version: string | null
          name: string
          native_packages: Json[] | null
          owner_org: string
          r2_path: string | null
          session_key: string | null
          storage_provider: string
          updated_at: string | null
          user_id: string | null
        }[]
        SetofOptions: {
          from: "*"
          to: "app_versions"
          isOneToOne: false
          isSetofReturn: true
        }
      }
      get_weekly_stats: {
        Args: { app_id: string }
        Returns: {
          all_updates: number
          failed_updates: number
          open_app: number
        }[]
      }
      grant_apikey_org_super_admin_on_org_create: {
        Args: {
          p_apikey_rbac_id: string
          p_granted_by: string
          p_org_id: string
          p_role_id: string
        }
        Returns: undefined
      }
      group_max_role_priority: { Args: { p_group_id: string }; Returns: number }
      groups_is_insert_returning_row: {
        Args: { p_created_by: string; p_id: string }
        Returns: boolean
      }
      has_2fa_enabled:
        | { Args: Record<PropertyKey, never>; Returns: boolean }
        | { Args: { user_id: string }; Returns: boolean }
      has_effective_active_org_super_admin: {
        Args: { p_excluded_user_id?: string; p_org_id: string }
        Returns: boolean
      }
      has_effective_non_expiring_org_super_admin_after_removal: {
        Args: {
          p_excluded_binding_id?: string
          p_excluded_group_id?: string
          p_excluded_group_member_group_id?: string
          p_excluded_group_member_user_id?: string
          p_excluded_user_id?: string
          p_org_id: string
        }
        Returns: boolean
      }
      has_seeded_demo_data: { Args: { p_app_id: string }; Returns: boolean }
      has_usage_credits_org:
        | { Args: { orgid: string }; Returns: boolean }
        | { Args: { appid: string; orgid: string }; Returns: boolean }
      hook_before_user_created: { Args: { event: Json }; Returns: Json }
      hook_send_email: { Args: { event: Json }; Returns: Json }
      http_dispatch_post: {
        Args: {
          p_body: Json
          p_calls?: number
          p_headers: Json
          p_target: string
          p_timeout_ms: number
          p_url: string
        }
        Returns: undefined
      }
      internal_request_db_user_names: {
        Args: Record<PropertyKey, never>
        Returns: string[]
      }
      internal_request_role_names: {
        Args: Record<PropertyKey, never>
        Returns: string[]
      }
      invite_user_to_org_rbac: {
        Args: { email: string; org_id: string; role_name: string }
        Returns: string
      }
      is_account_disabled: { Args: { user_id: string }; Returns: boolean }
      is_active_org_super_admin_binding: {
        Args: {
          p_expires_at: string
          p_org_id: string
          p_principal_type: string
          p_role_id: string
          p_scope_type: string
        }
        Returns: boolean
      }
      is_active_platform_impersonation: {
        Args: Record<PropertyKey, never>
        Returns: boolean
      }
      is_allowed_action: {
        Args: { apikey: string; appid: string }
        Returns: boolean
      }
      is_allowed_action_org: { Args: { orgid: string }; Returns: boolean }
      is_allowed_action_org_action:
        | {
            Args: {
              actions: Database["public"]["Enums"]["action_type"][]
              orgid: string
            }
            Returns: boolean
          }
        | {
            Args: {
              actions: Database["public"]["Enums"]["action_type"][]
              appid: string
              orgid: string
            }
            Returns: boolean
          }
      is_allowed_capgkey:
        | { Args: { apikey: string; keymode: string[] }; Returns: boolean }
        | {
            Args: { apikey: string; appid: string; keymode: string[] }
            Returns: boolean
          }
      is_apikey_expired: { Args: { key_expires_at: string }; Returns: boolean }
      is_app_owner:
        | { Args: { apikey: string; appid: string }; Returns: boolean }
        | { Args: { appid: string }; Returns: boolean }
        | { Args: { appid: string; userid: string }; Returns: boolean }
      is_bandwidth_exceeded_by_org: {
        Args: { org_id: string }
        Returns: boolean
      }
      is_build_time_exceeded_by_org: {
        Args: { org_id: string }
        Returns: boolean
      }
      is_bundle_encrypted: { Args: { session_key: string }; Returns: boolean }
      is_canceled_org: { Args: { orgid: string }; Returns: boolean }
      is_current_user_group_member: {
        Args: { p_group_id: string }
        Returns: boolean
      }
      is_effective_active_org_super_admin_user: {
        Args: { p_org_id: string; p_user_id: string }
        Returns: boolean
      }
      is_good_plan_v5_org: { Args: { orgid: string }; Returns: boolean }
      is_internal_request_role: {
        Args: { caller_role: string }
        Returns: boolean
      }
      is_mau_exceeded_by_org: { Args: { org_id: string }; Returns: boolean }
      is_member_of_org: {
        Args: { org_id: string; user_id: string }
        Returns: boolean
      }
      is_nested_self_org_departure_cleanup: {
        Args: { p_org_id: string; p_user_id: string }
        Returns: boolean
      }
      is_not_deleted: { Args: { email_check: string }; Returns: boolean }
      is_numeric: { Args: { "": string }; Returns: boolean }
      is_onboarded_org: { Args: { orgid: string }; Returns: boolean }
      is_onboarding_needed_org: { Args: { orgid: string }; Returns: boolean }
      is_org_delete_cascade: { Args: { p_org_id: string }; Returns: boolean }
      is_org_yearly: { Args: { orgid: string }; Returns: boolean }
      is_paying_and_good_plan_org: { Args: { orgid: string }; Returns: boolean }
      is_paying_and_good_plan_org_action:
        | {
            Args: {
              actions: Database["public"]["Enums"]["action_type"][]
              orgid: string
            }
            Returns: boolean
          }
        | {
            Args: {
              actions: Database["public"]["Enums"]["action_type"][]
              appid: string
              orgid: string
            }
            Returns: boolean
          }
      is_paying_org: { Args: { orgid: string }; Returns: boolean }
      is_platform_admin:
        | { Args: Record<PropertyKey, never>; Returns: boolean }
        | { Args: { userid: string }; Returns: boolean }
      is_recent_email_otp_verified: {
        Args: { user_id: string }
        Returns: boolean
      }
      is_sso_auth_provider: {
        Args: { p_provider: string; p_providers: Json }
        Returns: boolean
      }
      is_storage_exceeded_by_org: { Args: { org_id: string }; Returns: boolean }
      is_trial_org: { Args: { orgid: string }; Returns: number }
      is_user_app_admin: {
        Args: { p_app_id: string; p_user_id: string }
        Returns: boolean
      }
      is_user_org_admin: {
        Args: { p_org_id: string; p_user_id: string }
        Returns: boolean
      }
      is_version_scoped_app_version_r2_path: {
        Args: { p_app_id: string; p_r2_path: string; p_version_name: string }
        Returns: boolean
      }
      lock_channel_bundle_lifecycle: {
        Args: { p_rollout_version_id: number; p_version_id: number }
        Returns: undefined
      }
      lock_rbac_apikey_principal: {
        Args: { p_rbac_id: string }
        Returns: undefined
      }
      lock_rbac_apikey_principals: {
        Args: { p_rbac_ids: string[] }
        Returns: undefined
      }
      lock_rbac_orgs: {
        Args: { p_first_org_id: string; p_second_org_id?: string }
        Returns: undefined
      }
      long_canceled_org_ids: {
        Args: Record<PropertyKey, never>
        Returns: string[]
      }
      mark_app_stats_refreshed: { Args: { p_app_id: string }; Returns: string }
      mark_onboarding_feature_started: {
        Args: { p_app_id: string; p_feature_key: string }
        Returns: Json
      }
      mark_org_stats_refreshed: {
        Args: { p_org_id: string; p_stats_target_at?: string }
        Returns: string
      }
      mass_edit_queue_messages_cf_ids: {
        Args: {
          updates: Database["public"]["CompositeTypes"]["message_update"][]
        }
        Returns: undefined
      }
      merge_app_onboarding_feature: {
        Args: {
          p_existing: Json
          p_last_used_at: string
          p_stage?: string
          p_started_at: string
          p_succeeded_at: string
        }
        Returns: Json
      }
      merge_app_onboarding_setup: {
        Args: { p_existing: Json; p_patch: Json }
        Returns: Json
      }
      native_build_effective_queue_priority: {
        Args: { p_base_priority: number; p_enqueued_at: string }
        Returns: number
      }
      native_build_queue_aging_bonus: {
        Args: { p_enqueued_at: string }
        Returns: number
      }
      native_build_queue_aging_interval_seconds: {
        Args: Record<PropertyKey, never>
        Returns: number
      }
      native_build_queue_aging_points_per_interval: {
        Args: Record<PropertyKey, never>
        Returns: number
      }
      native_build_queue_max_aging_bonus: {
        Args: Record<PropertyKey, never>
        Returns: number
      }
      native_build_queue_tier_from_priority: {
        Args: { p_priority: number }
        Returns: string
      }
      new_builder_onboarding_setup_v1: {
        Args: Record<PropertyKey, never>
        Returns: Json
      }
      new_ota_onboarding_steps_v1: {
        Args: { p_legacy_steps?: Json }
        Returns: Json
      }
      notify_plugin_state_sync: {
        Args: { p_app_ids: string[]; p_kind: string; p_refs?: string[] }
        Returns: undefined
      }
      notify_updates_edge_cache_purge: {
        Args: { p_app_ids: string[]; p_scope: string }
        Returns: undefined
      }
      null_migrated_app_version_manifests: {
        Args: Record<PropertyKey, never>
        Returns: undefined
      }
      one_month_ahead: { Args: Record<PropertyKey, never>; Returns: string }
      org_member_readable_org_ids: {
        Args: Record<PropertyKey, never>
        Returns: string[]
      }
      orgs_admin_org_ids: {
        Args: Record<PropertyKey, never>
        Returns: string[]
      }
      orgs_readable_org_ids: {
        Args: Record<PropertyKey, never>
        Returns: string[]
      }
      parse_cron_field: {
        Args: { current_val: number; field: string; max_val: number }
        Returns: number
      }
      parse_step_pattern: { Args: { pattern: string }; Returns: number }
      password_signup_blocked_for_email: {
        Args: { p_email: string }
        Returns: boolean
      }
      pg_log: { Args: { decision: string; input?: Json }; Returns: undefined }
      plugin_state_sync_enabled: {
        Args: Record<PropertyKey, never>
        Returns: boolean
      }
      plugin_state_sync_tick: {
        Args: Record<PropertyKey, never>
        Returns: undefined
      }
      postgrest_pre_request: {
        Args: Record<PropertyKey, never>
        Returns: undefined
      }
      prepare_plugin_state_inventory: {
        Args: { p_kind: string }
        Returns: Json
      }
      principal_can_manage_group_rank: {
        Args: {
          p_group_id: string
          p_principal_id: string
          p_principal_type: string
        }
        Returns: boolean
      }
      principal_max_role_priority: {
        Args: {
          p_org_id: string
          p_principal_id: string
          p_principal_type: string
        }
        Returns: number
      }
      process_all_cron_tasks: {
        Args: Record<PropertyKey, never>
        Returns: undefined
      }
      process_billing_period_stats_email: {
        Args: Record<PropertyKey, never>
        Returns: undefined
      }
      process_channel_device_counts_queue: {
        Args: { batch_size?: number }
        Returns: number
      }
      process_cron_stat_org_jobs: {
        Args: { p_batch_size?: number; p_org_id?: string }
        Returns: number
      }
      process_cron_stats_jobs: {
        Args: Record<PropertyKey, never>
        Returns: undefined
      }
      process_cron_sync_sub_jobs: {
        Args: Record<PropertyKey, never>
        Returns: undefined
      }
      process_daily_fail_ratio_email: {
        Args: Record<PropertyKey, never>
        Returns: undefined
      }
      process_deploy_install_stats_email: {
        Args: Record<PropertyKey, never>
        Returns: undefined
      }
      process_failed_uploads: {
        Args: Record<PropertyKey, never>
        Returns: undefined
      }
      process_free_trial_expired: {
        Args: Record<PropertyKey, never>
        Returns: undefined
      }
      process_function_queue:
        | {
            Args: { batch_size?: number; queue_name: string }
            Returns: undefined
          }
        | {
            Args: { batch_size?: number; queue_names: string[] }
            Returns: undefined
          }
      process_stats_email_monthly: {
        Args: Record<PropertyKey, never>
        Returns: undefined
      }
      process_stats_email_weekly: {
        Args: Record<PropertyKey, never>
        Returns: undefined
      }
      process_subscribed_orgs: {
        Args: Record<PropertyKey, never>
        Returns: undefined
      }
      queue_canceled_org_retention_alerts: {
        Args: {
          p_alert_type: string
          p_batch_size?: number
          p_min_days: number
        }
        Returns: number
      }
      queue_cron_stat_app_for_app: {
        Args: { p_app_id: string; p_delay_seconds?: number; p_org_id?: string }
        Returns: boolean
      }
      queue_cron_stat_org_for_org: {
        Args: { customer_id: string; org_id: string }
        Returns: undefined
      }
      queue_org_invitation_bento_sync: {
        Args: { p_email: string }
        Returns: undefined
      }
      queue_org_invitation_email: {
        Args: { p_invite_id: number; p_inviter_id?: string; p_kind: string }
        Returns: string
      }
      rbac_caller_can_check_user_permission: {
        Args: {
          p_org_id: string
          p_skip_password_policy?: boolean
          p_target_user_id: string
        }
        Returns: boolean
      }
      rbac_check_permission: {
        Args: {
          p_app_id?: string
          p_channel_id?: number
          p_org_id?: string
          p_permission_key: string
        }
        Returns: boolean
      }
      rbac_check_permission_direct: {
        Args: {
          p_apikey?: string
          p_app_id: string
          p_channel_id: number
          p_org_id: string
          p_permission_key: string
          p_user_id: string
        }
        Returns: boolean
      }
      rbac_check_permission_direct_no_password_policy: {
        Args: {
          p_apikey?: string
          p_app_id: string
          p_channel_id: number
          p_org_id: string
          p_permission_key: string
          p_user_id: string
        }
        Returns: boolean
      }
      rbac_check_permission_no_password_policy: {
        Args: {
          p_app_id?: string
          p_channel_id?: number
          p_org_id?: string
          p_permission_key: string
        }
        Returns: boolean
      }
      rbac_check_permission_request: {
        Args: {
          p_app_id?: string
          p_channel_id?: number
          p_org_id?: string
          p_permission_key: string
        }
        Returns: boolean
      }
      rbac_check_permissions: {
        Args: { p_checks: Json }
        Returns: {
          allowed: boolean
          idx: number
          key: string
        }[]
      }
      rbac_denied_channel_ids_for_permission: {
        Args: { p_permission_key: string }
        Returns: number[]
      }
      rbac_direct_channel_ids_for_permission: {
        Args: { p_permission_key: string }
        Returns: number[]
      }
      rbac_has_permission: {
        Args: {
          p_app_id: string
          p_channel_id: number
          p_org_id: string
          p_permission_key: string
          p_principal_id: string
          p_principal_type: string
        }
        Returns: boolean
      }
      rbac_org_ids_for_permission: {
        Args: { p_permission_key: string }
        Returns: string[]
      }
      rbac_perm_app_build_native: {
        Args: Record<PropertyKey, never>
        Returns: string
      }
      rbac_perm_app_create_channel: {
        Args: Record<PropertyKey, never>
        Returns: string
      }
      rbac_perm_app_delete: {
        Args: Record<PropertyKey, never>
        Returns: string
      }
      rbac_perm_app_manage_apikeys: {
        Args: Record<PropertyKey, never>
        Returns: string
      }
      rbac_perm_app_manage_devices: {
        Args: Record<PropertyKey, never>
        Returns: string
      }
      rbac_perm_app_read: { Args: Record<PropertyKey, never>; Returns: string }
      rbac_perm_app_read_audit: {
        Args: Record<PropertyKey, never>
        Returns: string
      }
      rbac_perm_app_read_bundles: {
        Args: Record<PropertyKey, never>
        Returns: string
      }
      rbac_perm_app_read_channels: {
        Args: Record<PropertyKey, never>
        Returns: string
      }
      rbac_perm_app_read_devices: {
        Args: Record<PropertyKey, never>
        Returns: string
      }
      rbac_perm_app_read_logs: {
        Args: Record<PropertyKey, never>
        Returns: string
      }
      rbac_perm_app_transfer: {
        Args: Record<PropertyKey, never>
        Returns: string
      }
      rbac_perm_app_update_settings: {
        Args: Record<PropertyKey, never>
        Returns: string
      }
      rbac_perm_app_update_user_roles: {
        Args: Record<PropertyKey, never>
        Returns: string
      }
      rbac_perm_app_upload_bundle: {
        Args: Record<PropertyKey, never>
        Returns: string
      }
      rbac_perm_bundle_delete: {
        Args: Record<PropertyKey, never>
        Returns: string
      }
      rbac_perm_bundle_read: {
        Args: Record<PropertyKey, never>
        Returns: string
      }
      rbac_perm_bundle_update: {
        Args: Record<PropertyKey, never>
        Returns: string
      }
      rbac_perm_channel_delete: {
        Args: Record<PropertyKey, never>
        Returns: string
      }
      rbac_perm_channel_manage_forced_devices: {
        Args: Record<PropertyKey, never>
        Returns: string
      }
      rbac_perm_channel_promote_bundle: {
        Args: Record<PropertyKey, never>
        Returns: string
      }
      rbac_perm_channel_read: {
        Args: Record<PropertyKey, never>
        Returns: string
      }
      rbac_perm_channel_read_audit: {
        Args: Record<PropertyKey, never>
        Returns: string
      }
      rbac_perm_channel_read_forced_devices: {
        Args: Record<PropertyKey, never>
        Returns: string
      }
      rbac_perm_channel_read_history: {
        Args: Record<PropertyKey, never>
        Returns: string
      }
      rbac_perm_channel_rollback_bundle: {
        Args: Record<PropertyKey, never>
        Returns: string
      }
      rbac_perm_channel_update_settings: {
        Args: Record<PropertyKey, never>
        Returns: string
      }
      rbac_perm_org_create: {
        Args: Record<PropertyKey, never>
        Returns: string
      }
      rbac_perm_org_create_app: {
        Args: Record<PropertyKey, never>
        Returns: string
      }
      rbac_perm_org_delete: {
        Args: Record<PropertyKey, never>
        Returns: string
      }
      rbac_perm_org_invite_user: {
        Args: Record<PropertyKey, never>
        Returns: string
      }
      rbac_perm_org_manage_apikeys: {
        Args: Record<PropertyKey, never>
        Returns: string
      }
      rbac_perm_org_read: { Args: Record<PropertyKey, never>; Returns: string }
      rbac_perm_org_read_audit: {
        Args: Record<PropertyKey, never>
        Returns: string
      }
      rbac_perm_org_read_billing: {
        Args: Record<PropertyKey, never>
        Returns: string
      }
      rbac_perm_org_read_billing_audit: {
        Args: Record<PropertyKey, never>
        Returns: string
      }
      rbac_perm_org_read_invoices: {
        Args: Record<PropertyKey, never>
        Returns: string
      }
      rbac_perm_org_read_members: {
        Args: Record<PropertyKey, never>
        Returns: string
      }
      rbac_perm_org_update_billing: {
        Args: Record<PropertyKey, never>
        Returns: string
      }
      rbac_perm_org_update_settings: {
        Args: Record<PropertyKey, never>
        Returns: string
      }
      rbac_perm_org_update_user_roles: {
        Args: Record<PropertyKey, never>
        Returns: string
      }
      rbac_perm_platform_db_break_glass: {
        Args: Record<PropertyKey, never>
        Returns: string
      }
      rbac_perm_platform_delete_orphan_users: {
        Args: Record<PropertyKey, never>
        Returns: string
      }
      rbac_perm_platform_impersonate_user: {
        Args: Record<PropertyKey, never>
        Returns: string
      }
      rbac_perm_platform_manage_apps_any: {
        Args: Record<PropertyKey, never>
        Returns: string
      }
      rbac_perm_platform_manage_channels_any: {
        Args: Record<PropertyKey, never>
        Returns: string
      }
      rbac_perm_platform_manage_orgs_any: {
        Args: Record<PropertyKey, never>
        Returns: string
      }
      rbac_perm_platform_read_all_audit: {
        Args: Record<PropertyKey, never>
        Returns: string
      }
      rbac_perm_platform_run_maintenance_jobs: {
        Args: Record<PropertyKey, never>
        Returns: string
      }
      rbac_principal_apikey: {
        Args: Record<PropertyKey, never>
        Returns: string
      }
      rbac_principal_group: {
        Args: Record<PropertyKey, never>
        Returns: string
      }
      rbac_principal_has_org_binding: {
        Args: {
          p_org_id: string
          p_principal_id: string
          p_principal_type: string
        }
        Returns: boolean
      }
      rbac_principal_user: { Args: Record<PropertyKey, never>; Returns: string }
      rbac_resolve_permission_scope: {
        Args: { p_app_id: string; p_channel_id: number; p_org_id: string }
        Returns: {
          effective_app_id: string
          effective_org_id: string
          ok: boolean
        }[]
      }
      rbac_role_apikey_manager: {
        Args: Record<PropertyKey, never>
        Returns: string
      }
      rbac_role_apikey_org_reader: {
        Args: Record<PropertyKey, never>
        Returns: string
      }
      rbac_role_app_admin: { Args: Record<PropertyKey, never>; Returns: string }
      rbac_role_app_developer: {
        Args: Record<PropertyKey, never>
        Returns: string
      }
      rbac_role_app_reader: {
        Args: Record<PropertyKey, never>
        Returns: string
      }
      rbac_role_app_uploader: {
        Args: Record<PropertyKey, never>
        Returns: string
      }
      rbac_role_bundle_admin: {
        Args: Record<PropertyKey, never>
        Returns: string
      }
      rbac_role_bundle_reader: {
        Args: Record<PropertyKey, never>
        Returns: string
      }
      rbac_role_channel_admin: {
        Args: Record<PropertyKey, never>
        Returns: string
      }
      rbac_role_channel_developer: {
        Args: Record<PropertyKey, never>
        Returns: string
      }
      rbac_role_channel_reader: {
        Args: Record<PropertyKey, never>
        Returns: string
      }
      rbac_role_channel_uploader: {
        Args: Record<PropertyKey, never>
        Returns: string
      }
      rbac_role_org_admin: { Args: Record<PropertyKey, never>; Returns: string }
      rbac_role_org_billing_admin: {
        Args: Record<PropertyKey, never>
        Returns: string
      }
      rbac_role_org_member: {
        Args: Record<PropertyKey, never>
        Returns: string
      }
      rbac_role_org_super_admin: {
        Args: Record<PropertyKey, never>
        Returns: string
      }
      rbac_role_platform_super_admin: {
        Args: Record<PropertyKey, never>
        Returns: string
      }
      rbac_scope_app: { Args: Record<PropertyKey, never>; Returns: string }
      rbac_scope_bundle: { Args: Record<PropertyKey, never>; Returns: string }
      rbac_scope_channel: { Args: Record<PropertyKey, never>; Returns: string }
      rbac_scope_org: { Args: Record<PropertyKey, never>; Returns: string }
      rbac_scope_platform: { Args: Record<PropertyKey, never>; Returns: string }
      rbac_should_use_apikey_principal: {
        Args: { p_apikey: string; p_user_id: string }
        Returns: boolean
      }
      read_bandwidth_usage: {
        Args: { p_app_id: string; p_period_end: string; p_period_start: string }
        Returns: {
          app_id: string
          bandwidth: number
          date: string
        }[]
      }
      read_device_usage: {
        Args: { p_app_id: string; p_period_end: string; p_period_start: string }
        Returns: {
          app_id: string
          date: string
          mau: number
        }[]
      }
      read_native_active_devices_summary: {
        Args: { p_app_id: string; p_period_end: string; p_period_start: string }
        Returns: {
          devices: number
          platform: string
        }[]
      }
      read_native_daily_platform_active: {
        Args: { p_app_id: string; p_period_end: string; p_period_start: string }
        Returns: {
          date: string
          devices: number
          platform: string
        }[]
      }
      read_native_version_usage: {
        Args: { p_app_id: string; p_period_end: string; p_period_start: string }
        Returns: {
          date: string
          devices: number
          platform: string
          version_build: string
        }[]
      }
      read_version_usage: {
        Args: {
          p_app_id: string
          p_channel_id?: number
          p_channel_name?: string
          p_period_end: string
          p_period_start: string
        }
        Returns: {
          app_id: string
          date: string
          fail: number
          get: number
          install: number
          uninstall: number
          version_name: string
        }[]
      }
      readable_app_version_ids: {
        Args: Record<PropertyKey, never>
        Returns: number[]
      }
      readable_group_ids: {
        Args: Record<PropertyKey, never>
        Returns: string[]
      }
      readable_org_customer_ids: {
        Args: Record<PropertyKey, never>
        Returns: string[]
      }
      reconcile_double_intent_app_onboarding: {
        Args: { p_user_id: string }
        Returns: number
      }
      record_app_cicd_deploy: {
        Args: {
          p_apikey_rbac_id: string
          p_app_id: string
          p_ci_provider: string
          p_product: string
        }
        Returns: boolean
      }
      record_app_cicd_setup: {
        Args: {
          p_apikey_rbac_id?: string
          p_app_id: string
          p_event: string
          p_selection?: Json
        }
        Returns: Json
      }
      record_app_deletion_once: {
        Args: {
          p_app_id: string
          p_created_at: string
          p_owner_org: string
          p_transfer_history: Json
        }
        Returns: boolean
      }
      record_build_time: {
        Args: {
          p_app_id: string
          p_build_id: string
          p_build_time_unit: number
          p_org_id: string
          p_platform: string
          p_user_id: string
        }
        Returns: string
      }
      record_email_otp_verified: {
        Args: { p_user_id: string }
        Returns: string
      }
      refresh_app_rollout_channel_count_for_app: {
        Args: { p_app_id: string }
        Returns: undefined
      }
      refresh_app_rollups_after_demo_reset: {
        Args: { p_app_id: string; p_app_uuid: string; p_owner_org: string }
        Returns: undefined
      }
      refresh_one_app_onboarding_progress: {
        Args: { p_app_id: string }
        Returns: Json
      }
      refresh_orgs_has_usage_credits: {
        Args: Record<PropertyKey, never>
        Returns: undefined
      }
      regenerate_hashed_apikey: {
        Args: { p_apikey_id: number }
        Returns: {
          created_at: string | null
          expires_at: string | null
          id: number
          key: string | null
          key_hash: string | null
          name: string
          rbac_id: string
          updated_at: string | null
          user_id: string
        }
        SetofOptions: {
          from: "*"
          to: "apikeys"
          isOneToOne: true
          isSetofReturn: false
        }
      }
      regenerate_hashed_apikey_for_user: {
        Args: { p_apikey_id: number; p_user_id: string }
        Returns: {
          created_at: string | null
          expires_at: string | null
          id: number
          key: string | null
          key_hash: string | null
          name: string
          rbac_id: string
          updated_at: string | null
          user_id: string
        }
        SetofOptions: {
          from: "*"
          to: "apikeys"
          isOneToOne: true
          isSetofReturn: false
        }
      }
      reject_access_due_to_2fa: {
        Args: { org_id: string; user_id: string }
        Returns: boolean
      }
      reject_access_due_to_2fa_for_app: {
        Args: { app_id: string }
        Returns: boolean
      }
      reject_access_due_to_2fa_for_org: {
        Args: { org_id: string }
        Returns: boolean
      }
      reject_access_due_to_password_policy: {
        Args: { org_id: string; user_id: string }
        Returns: boolean
      }
      remove_old_jobs: { Args: Record<PropertyKey, never>; Returns: undefined }
      repair_serving_policy_sync: {
        Args: { p_limit?: number }
        Returns: number
      }
      replace_app_storage_hourly: {
        Args: {
          p_app_id: string
          p_app_uuid?: string
          p_calculated_until?: string
          p_cycle_end_day: string
          p_cycle_start_day: string
          p_end_exclusive_day: string
          p_owner_org: string
          p_require_current_owner?: boolean
          p_rows: Json
          p_segment_start: string
          p_transfer_count?: number
          p_written_at: string
        }
        Returns: undefined
      }
      request_actor_email_adress: {
        Args: Record<PropertyKey, never>
        Returns: string
      }
      request_actor_user_id: {
        Args: Record<PropertyKey, never>
        Returns: string
      }
      request_app_chart_refresh: {
        Args: { app_id: string }
        Returns: {
          queued_app_ids: string[]
          queued_count: number
          requested_at: string
          skipped_count: number
        }[]
      }
      request_has_app_read_access: {
        Args: { appid: string; orgid: string }
        Returns: boolean
      }
      request_has_org_or_app_read_access: {
        Args: { appid: string; orgid: string }
        Returns: boolean
      }
      request_has_org_read_access: { Args: { orgid: string }; Returns: boolean }
      request_org_chart_refresh: {
        Args: { org_id: string }
        Returns: {
          queued_app_ids: string[]
          queued_count: number
          requested_at: string
          scheduled_until: string
          skipped_count: number
        }[]
      }
      request_principal_max_role_priority: {
        Args: { p_org_id: string }
        Returns: number
      }
      requeue_stalled_app_storage_cleanups: {
        Args: { p_limit?: number }
        Returns: number
      }
      rescind_invitation: {
        Args: { email: string; org_id: string }
        Returns: string
      }
      reserve_plugin_state_source_barrier: {
        Args: Record<PropertyKey, never>
        Returns: string
      }
      reset_and_seed_demo_customer_data: {
        Args: Record<PropertyKey, never>
        Returns: undefined
      }
      reset_onboarding_demo_app_data: {
        Args: { p_app_uuid: string }
        Returns: undefined
      }
      restore_deleted_account: {
        Args: Record<PropertyKey, never>
        Returns: undefined
      }
      role_bindings_readable_ids: {
        Args: Record<PropertyKey, never>
        Returns: string[]
      }
      seed_get_app_metrics_caches: {
        Args: { p_end_date: string; p_org_id: string; p_start_date: string }
        Returns: {
          cached_at: string
          end_date: string
          id: number
          org_id: string
          response: NonNullable<Json>
          start_date: string
        }
        SetofOptions: {
          from: "*"
          to: "app_metrics_cache"
          isOneToOne: true
          isSetofReturn: false
        }
      }
      seed_org_metrics_cache: {
        Args: { p_end_date: string; p_org_id: string; p_start_date: string }
        Returns: {
          bandwidth: number
          build_time_unit: number
          cached_at: string
          end_date: string
          fail: number
          get: number
          install: number
          mau: number
          org_id: string
          start_date: string
          storage: number
          uninstall: number
        }
        SetofOptions: {
          from: "*"
          to: "org_metrics_cache"
          isOneToOne: true
          isSetofReturn: false
        }
      }
      serving_policy_active_epoch: {
        Args: Record<PropertyKey, never>
        Returns: string
      }
      serving_policy_sync_tick: {
        Args: Record<PropertyKey, never>
        Returns: undefined
      }
      set_build_time_exceeded_by_org: {
        Args: { disabled: boolean; org_id: string }
        Returns: undefined
      }
      soft_delete_versions_for_long_canceled_orgs: {
        Args: { p_batch_size?: number }
        Returns: number
      }
      strip_html: { Args: { input: string }; Returns: string }
      sweep_deleted_version_manifests: {
        Args: { p_batch_size?: number }
        Returns: number
      }
      sweep_trial_schedule_recovery: {
        Args: Record<PropertyKey, never>
        Returns: undefined
      }
      terminal_count_active_sessions: {
        Args: { p_now: string; p_org_id: string }
        Returns: number
      }
      terminal_org_limits: {
        Args: { p_now?: string; p_org_id: string }
        Returns: Json
      }
      terminal_session_consume_ws_token: {
        Args: { p_session_key: string; p_token_hash: string }
        Returns: number
      }
      terminal_session_finish: {
        Args: { p_ended_at?: string; p_reason?: string; p_session_key: string }
        Returns: number
      }
      terminal_session_reserve: {
        Args: {
          p_apikey_id: number
          p_app_id: string
          p_max_concurrency?: number
          p_max_duration_minutes?: number
          p_org_id: string
          p_session_key: string
        }
        Returns: Json
      }
      terminal_session_set_ws_token: {
        Args: {
          p_session_key: string
          p_token_hash: string
          p_ttl_seconds?: number
        }
        Returns: boolean
      }
      top_up_usage_credits: {
        Args: {
          p_amount: number
          p_expires_at?: string
          p_notes?: string
          p_org_id: string
          p_source?: string
          p_source_ref?: Json
        }
        Returns: {
          available_credits: number
          grant_id: string
          next_expiration: string
          total_credits: number
          transaction_id: number
        }[]
      }
      total_bundle_storage_bytes: {
        Args: Record<PropertyKey, never>
        Returns: number
      }
      touch_read_replica_commit_marker: {
        Args: Record<PropertyKey, never>
        Returns: undefined
      }
      track_onboarding_demo_data: {
        Args: {
          p_app_id: string
          p_owner_org: string
          p_relation_name: string
          p_row_keys: string[]
          p_seed_id: string
        }
        Returns: undefined
      }
      transfer_app: {
        Args: { p_app_id: string; p_new_org_id: string }
        Returns: undefined
      }
      try_claim_credit_auto_top_up: {
        Args: { p_org_id: string }
        Returns: {
          auto_top_up_enabled: boolean
          auto_top_up_threshold: number
          available_credits: number
          claim_id: string
          claimed: boolean
          customer_id: string
        }[]
      }
      try_complete_pending_onboarding: {
        Args: { p_app_id: string }
        Returns: boolean
      }
      try_complete_pending_onboarding_if_setup_done: {
        Args: { p_app_id: string }
        Returns: boolean
      }
      update_app_versions_retention: {
        Args: Record<PropertyKey, never>
        Returns: undefined
      }
      update_org_invite_role_rbac: {
        Args: { p_new_role_name: string; p_org_id: string; p_user_id: string }
        Returns: string
      }
      update_org_member_role: {
        Args: { p_new_role_name: string; p_org_id: string; p_user_id: string }
        Returns: string
      }
      update_tmp_invite_role_rbac: {
        Args: { p_email: string; p_new_role_name: string; p_org_id: string }
        Returns: string
      }
      updates_cache_purge_enabled: {
        Args: Record<PropertyKey, never>
        Returns: boolean
      }
      upsert_version_meta: {
        Args: {
          p_app_id: string
          p_size: number
          p_timestamp?: string
          p_version_id: number
        }
        Returns: boolean
      }
      usage_credit_readable_org_ids: {
        Args: Record<PropertyKey, never>
        Returns: string[]
      }
      user_has_app_update_user_roles: {
        Args: { p_app_id: string; p_user_id: string }
        Returns: boolean
      }
      user_has_role_in_app: {
        Args: { p_app_id: string; p_user_id: string }
        Returns: boolean
      }
      user_holds_org_role_permissions: {
        Args: { p_org_id: string; p_role_id: string; p_user_id: string }
        Returns: boolean
      }
      user_meets_password_policy: {
        Args: { org_id: string; user_id: string }
        Returns: boolean
      }
      verify_api_key_hash: {
        Args: { plain_key: string; stored_hash: string }
        Returns: boolean
      }
      verify_email_otp_auth: {
        Args: Record<PropertyKey, never>
        Returns: boolean
      }
      verify_getting_started: { Args: { p_app_id: string }; Returns: Json }
      verify_mfa: { Args: Record<PropertyKey, never>; Returns: boolean }
      wake_cron_bandwidth_zone_queue: {
        Args: Record<PropertyKey, never>
        Returns: undefined
      }
      wake_org_stats_refresh: { Args: { p_app_id: string }; Returns: undefined }
      wake_plugin_state_sync: {
        Args: Record<PropertyKey, never>
        Returns: undefined
      }
      wake_sync_trial_plan_schedule: {
        Args: { p_customer_id: string; p_trial_at: string }
        Returns: undefined
      }
      wake_updates_cache_purge: {
        Args: Record<PropertyKey, never>
        Returns: undefined
      }
      wake_updates_cache_purge_if_due: {
        Args: Record<PropertyKey, never>
        Returns: undefined
      }
    }
    Enums: {
      action_type: "mau" | "storage" | "bandwidth" | "build_time"
      channel_update_package:
        | "all"
        | "zip"
        | "delta"
        | "zip_from_builtin"
        | "delta_from_builtin"
      credit_metric_type:
        | "mau"
        | "bandwidth"
        | "storage"
        | "build_time"
        | "terminal_time"
      credit_transaction_type:
        | "grant"
        | "purchase"
        | "manual_grant"
        | "deduction"
        | "expiry"
        | "refund"
      cron_task_type: "function" | "queue" | "function_queue"
      disable_update: "major" | "minor" | "patch" | "version_number" | "none"
      platform_os: "ios" | "android" | "electron"
      stats_action:
        | "delete"
        | "reset"
        | "set"
        | "get"
        | "set_fail"
        | "update_fail"
        | "download_fail"
        | "windows_path_fail"
        | "canonical_path_fail"
        | "directory_path_fail"
        | "unzip_fail"
        | "low_mem_fail"
        | "download_10"
        | "download_20"
        | "download_30"
        | "download_40"
        | "download_50"
        | "download_60"
        | "download_70"
        | "download_80"
        | "download_90"
        | "download_complete"
        | "decrypt_fail"
        | "app_moved_to_foreground"
        | "app_moved_to_background"
        | "uninstall"
        | "needPlanUpgrade"
        | "missingBundle"
        | "noNew"
        | "disablePlatformIos"
        | "disablePlatformAndroid"
        | "disableAutoUpdateToMajor"
        | "cannotUpdateViaPrivateChannel"
        | "disableAutoUpdateToMinor"
        | "disableAutoUpdateToPatch"
        | "channelMisconfigured"
        | "disableAutoUpdateMetadata"
        | "disableAutoUpdateUnderNative"
        | "disableDevBuild"
        | "disableEmulator"
        | "cannotGetBundle"
        | "checksum_fail"
        | "NoChannelOrOverride"
        | "setChannel"
        | "getChannel"
        | "rateLimited"
        | "disableAutoUpdate"
        | "keyMismatch"
        | "ping"
        | "InvalidIp"
        | "blocked_by_server_url"
        | "download_manifest_start"
        | "download_manifest_complete"
        | "download_zip_start"
        | "download_zip_complete"
        | "download_manifest_file_fail"
        | "download_manifest_checksum_fail"
        | "download_manifest_brotli_fail"
        | "backend_refusal"
        | "download_0"
        | "disableProdBuild"
        | "disableDevice"
        | "disablePlatformElectron"
        | "customIdBlocked"
        | "app_crash"
        | "app_crash_native"
        | "app_anr"
        | "app_killed_low_memory"
        | "app_killed_excessive_resource_usage"
        | "app_initialization_failure"
        | "app_memory_warning"
        | "webview_javascript_error"
        | "webview_unhandled_rejection"
        | "webview_resource_error"
        | "webview_security_policy_violation"
        | "webview_unclean_restart"
        | "webview_render_process_gone"
        | "webview_content_process_terminated"
        | "os_version_changed"
        | "native_app_version_changed"
        | "finish_download_fail"
        | "checksum_required"
        | "manifest_path_fail"
        | "rate_limit_reached"
        | "set_next"
        | "insufficient_disk_space"
        | "app_launch_start"
        | "app_launch_ready"
        | "app_launch_timeout"
        | "webview_dom_content_loaded"
        | "webview_page_loaded"
        | "app_nav"
        | "channelPaused"
        | "update_check_error"
      stripe_status:
        | "created"
        | "succeeded"
        | "updated"
        | "failed"
        | "deleted"
        | "canceled"
      user_role: "read" | "upload" | "write" | "admin"
      version_action: "get" | "fail" | "install" | "uninstall"
    }
    CompositeTypes: {
      manifest_entry: {
        file_name: string | null
        s3_path: string | null
        file_hash: string | null
      }
      message_update: {
        msg_id: number | null
        cf_id: string | null
        queue: string | null
      }
      orgs_table: {
        id: string | null
        created_by: string | null
        created_at: string | null
        updated_at: string | null
        logo: string | null
        name: string | null
      }
      owned_orgs: {
        id: string | null
        created_by: string | null
        logo: string | null
        name: string | null
        role: string | null
      }
      stats_table: {
        mau: number | null
        bandwidth: number | null
        storage: number | null
      }
    }
  }
}

type DatabaseWithoutInternals = Omit<Database, "__InternalSupabase">

type DefaultSchema = DatabaseWithoutInternals[Extract<keyof Database, "public">]

export type Tables<
  DefaultSchemaTableNameOrOptions extends
    | keyof (DefaultSchema["Tables"] & DefaultSchema["Views"])
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends (DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"] &
        DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Views"])
    : never) = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"] &
      DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Views"])[TableName] extends {
      Row: infer R
    }
    ? R
    : never
  : DefaultSchemaTableNameOrOptions extends keyof (DefaultSchema["Tables"] &
        DefaultSchema["Views"])
    ? (DefaultSchema["Tables"] &
        DefaultSchema["Views"])[DefaultSchemaTableNameOrOptions] extends {
        Row: infer R
      }
      ? R
      : never
    : never

export type TablesInsert<
  DefaultSchemaTableNameOrOptions extends
    | keyof DefaultSchema["Tables"]
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends (DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"]
    : never) = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"][TableName] extends {
      Insert: infer I
    }
    ? I
    : never
  : DefaultSchemaTableNameOrOptions extends keyof DefaultSchema["Tables"]
    ? DefaultSchema["Tables"][DefaultSchemaTableNameOrOptions] extends {
        Insert: infer I
      }
      ? I
      : never
    : never

export type TablesUpdate<
  DefaultSchemaTableNameOrOptions extends
    | keyof DefaultSchema["Tables"]
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends (DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"]
    : never) = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"][TableName] extends {
      Update: infer U
    }
    ? U
    : never
  : DefaultSchemaTableNameOrOptions extends keyof DefaultSchema["Tables"]
    ? DefaultSchema["Tables"][DefaultSchemaTableNameOrOptions] extends {
        Update: infer U
      }
      ? U
      : never
    : never

export type Enums<
  DefaultSchemaEnumNameOrOptions extends
    | keyof DefaultSchema["Enums"]
    | { schema: keyof DatabaseWithoutInternals },
  EnumName extends (DefaultSchemaEnumNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions["schema"]]["Enums"]
    : never) = never,
> = DefaultSchemaEnumNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions["schema"]]["Enums"][EnumName]
  : DefaultSchemaEnumNameOrOptions extends keyof DefaultSchema["Enums"]
    ? DefaultSchema["Enums"][DefaultSchemaEnumNameOrOptions]
    : never

export type CompositeTypes<
  PublicCompositeTypeNameOrOptions extends
    | keyof DefaultSchema["CompositeTypes"]
    | { schema: keyof DatabaseWithoutInternals },
  CompositeTypeName extends (PublicCompositeTypeNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions["schema"]]["CompositeTypes"]
    : never) = never,
> = PublicCompositeTypeNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions["schema"]]["CompositeTypes"][CompositeTypeName]
  : PublicCompositeTypeNameOrOptions extends keyof DefaultSchema["CompositeTypes"]
    ? DefaultSchema["CompositeTypes"][PublicCompositeTypeNameOrOptions]
    : never

export const Constants = {
  public: {
    Enums: {
      action_type: ["mau", "storage", "bandwidth", "build_time"],
      channel_update_package: [
        "all",
        "zip",
        "delta",
        "zip_from_builtin",
        "delta_from_builtin",
      ],
      credit_metric_type: [
        "mau",
        "bandwidth",
        "storage",
        "build_time",
        "terminal_time",
      ],
      credit_transaction_type: [
        "grant",
        "purchase",
        "manual_grant",
        "deduction",
        "expiry",
        "refund",
      ],
      cron_task_type: ["function", "queue", "function_queue"],
      disable_update: ["major", "minor", "patch", "version_number", "none"],
      platform_os: ["ios", "android", "electron"],
      stats_action: [
        "delete",
        "reset",
        "set",
        "get",
        "set_fail",
        "update_fail",
        "download_fail",
        "windows_path_fail",
        "canonical_path_fail",
        "directory_path_fail",
        "unzip_fail",
        "low_mem_fail",
        "download_10",
        "download_20",
        "download_30",
        "download_40",
        "download_50",
        "download_60",
        "download_70",
        "download_80",
        "download_90",
        "download_complete",
        "decrypt_fail",
        "app_moved_to_foreground",
        "app_moved_to_background",
        "uninstall",
        "needPlanUpgrade",
        "missingBundle",
        "noNew",
        "disablePlatformIos",
        "disablePlatformAndroid",
        "disableAutoUpdateToMajor",
        "cannotUpdateViaPrivateChannel",
        "disableAutoUpdateToMinor",
        "disableAutoUpdateToPatch",
        "channelMisconfigured",
        "disableAutoUpdateMetadata",
        "disableAutoUpdateUnderNative",
        "disableDevBuild",
        "disableEmulator",
        "cannotGetBundle",
        "checksum_fail",
        "NoChannelOrOverride",
        "setChannel",
        "getChannel",
        "rateLimited",
        "disableAutoUpdate",
        "keyMismatch",
        "ping",
        "InvalidIp",
        "blocked_by_server_url",
        "download_manifest_start",
        "download_manifest_complete",
        "download_zip_start",
        "download_zip_complete",
        "download_manifest_file_fail",
        "download_manifest_checksum_fail",
        "download_manifest_brotli_fail",
        "backend_refusal",
        "download_0",
        "disableProdBuild",
        "disableDevice",
        "disablePlatformElectron",
        "customIdBlocked",
        "app_crash",
        "app_crash_native",
        "app_anr",
        "app_killed_low_memory",
        "app_killed_excessive_resource_usage",
        "app_initialization_failure",
        "app_memory_warning",
        "webview_javascript_error",
        "webview_unhandled_rejection",
        "webview_resource_error",
        "webview_security_policy_violation",
        "webview_unclean_restart",
        "webview_render_process_gone",
        "webview_content_process_terminated",
        "os_version_changed",
        "native_app_version_changed",
        "finish_download_fail",
        "checksum_required",
        "manifest_path_fail",
        "rate_limit_reached",
        "set_next",
        "insufficient_disk_space",
        "app_launch_start",
        "app_launch_ready",
        "app_launch_timeout",
        "webview_dom_content_loaded",
        "webview_page_loaded",
        "app_nav",
        "channelPaused",
        "update_check_error",
      ],
      stripe_status: [
        "created",
        "succeeded",
        "updated",
        "failed",
        "deleted",
        "canceled",
      ],
      user_role: ["read", "upload", "write", "admin"],
      version_action: ["get", "fail", "install", "uninstall"],
    },
  },
} as const
