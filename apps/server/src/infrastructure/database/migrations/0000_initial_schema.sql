-- Initial PostgreSQL schema for Secure Business Group Chat
-- Versioned migration 0000_initial_schema

CREATE EXTENSION IF NOT EXISTS "pgcrypto";

CREATE TABLE IF NOT EXISTS "users" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "email" text NOT NULL,
  "email_normalized" text NOT NULL,
  "display_name" text NOT NULL,
  "password_hash" text NOT NULL,
  "email_verified_at" timestamptz,
  "status" text DEFAULT 'active' NOT NULL,
  "created_at" timestamptz DEFAULT now() NOT NULL,
  "updated_at" timestamptz DEFAULT now() NOT NULL,
  CONSTRAINT "users_status_chk" CHECK ("status" IN ('active', 'deactivated'))
);
CREATE UNIQUE INDEX IF NOT EXISTS "users_email_normalized_uq" ON "users" ("email_normalized");

CREATE TABLE IF NOT EXISTS "verification_tokens" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "user_id" uuid NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
  "purpose" text NOT NULL,
  "token_hash" text NOT NULL,
  "expires_at" timestamptz NOT NULL,
  "consumed_at" timestamptz,
  "created_at" timestamptz DEFAULT now() NOT NULL,
  CONSTRAINT "verification_tokens_purpose_chk" CHECK ("purpose" IN ('email_verify', 'password_reset'))
);
CREATE UNIQUE INDEX IF NOT EXISTS "verification_tokens_hash_uq" ON "verification_tokens" ("token_hash");
CREATE INDEX IF NOT EXISTS "verification_tokens_user_purpose_idx" ON "verification_tokens" ("user_id", "purpose");

CREATE TABLE IF NOT EXISTS "devices" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "user_id" uuid NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
  "device_label" text NOT NULL,
  "identity_public_key" text NOT NULL,
  "signature_algorithm" text DEFAULT 'ed25519' NOT NULL,
  "revoked_at" timestamptz,
  "last_seen_at" timestamptz DEFAULT now() NOT NULL,
  "created_at" timestamptz DEFAULT now() NOT NULL
);
CREATE INDEX IF NOT EXISTS "devices_user_idx" ON "devices" ("user_id");
CREATE UNIQUE INDEX IF NOT EXISTS "devices_user_identity_key_active_uq"
  ON "devices" ("user_id", "identity_public_key") WHERE "revoked_at" IS NULL;

CREATE TABLE IF NOT EXISTS "sessions" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "user_id" uuid NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
  "device_id" uuid NOT NULL REFERENCES "devices"("id") ON DELETE CASCADE,
  "token_family_id" uuid NOT NULL,
  "refresh_token_hash" text NOT NULL,
  "replaced_by_session_id" uuid,
  "user_agent" text,
  "ip_address" text,
  "expires_at" timestamptz NOT NULL,
  "revoked_at" timestamptz,
  "created_at" timestamptz DEFAULT now() NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS "sessions_refresh_hash_uq" ON "sessions" ("refresh_token_hash");
CREATE INDEX IF NOT EXISTS "sessions_family_idx" ON "sessions" ("token_family_id");
CREATE INDEX IF NOT EXISTS "sessions_user_device_idx" ON "sessions" ("user_id", "device_id");

CREATE TABLE IF NOT EXISTS "organizations" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "name" text NOT NULL,
  "slug" text NOT NULL,
  "created_by_user_id" uuid NOT NULL REFERENCES "users"("id") ON DELETE RESTRICT,
  "created_at" timestamptz DEFAULT now() NOT NULL,
  "updated_at" timestamptz DEFAULT now() NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS "organizations_slug_uq" ON "organizations" ("slug");

CREATE TABLE IF NOT EXISTS "organization_members" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "organization_id" uuid NOT NULL REFERENCES "organizations"("id") ON DELETE CASCADE,
  "user_id" uuid NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
  "role" text DEFAULT 'member' NOT NULL,
  "status" text DEFAULT 'active' NOT NULL,
  "joined_at" timestamptz DEFAULT now() NOT NULL,
  "removed_at" timestamptz,
  CONSTRAINT "org_members_role_chk" CHECK ("role" IN ('owner', 'admin', 'member')),
  CONSTRAINT "org_members_status_chk" CHECK ("status" IN ('active', 'removed'))
);
CREATE UNIQUE INDEX IF NOT EXISTS "org_members_active_uq"
  ON "organization_members" ("organization_id", "user_id") WHERE "status" = 'active';
CREATE INDEX IF NOT EXISTS "org_members_user_idx" ON "organization_members" ("user_id", "status");

CREATE TABLE IF NOT EXISTS "organization_invitations" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "organization_id" uuid NOT NULL REFERENCES "organizations"("id") ON DELETE CASCADE,
  "invited_email_normalized" text NOT NULL,
  "role" text DEFAULT 'member' NOT NULL,
  "invited_by_user_id" uuid NOT NULL REFERENCES "users"("id") ON DELETE RESTRICT,
  "status" text DEFAULT 'pending' NOT NULL,
  "expires_at" timestamptz NOT NULL,
  "created_at" timestamptz DEFAULT now() NOT NULL,
  CONSTRAINT "org_invitations_role_chk" CHECK ("role" IN ('admin', 'member')),
  CONSTRAINT "org_invitations_status_chk" CHECK ("status" IN ('pending', 'accepted', 'declined', 'expired'))
);
CREATE INDEX IF NOT EXISTS "org_invitations_org_email_idx"
  ON "organization_invitations" ("organization_id", "invited_email_normalized");

CREATE TABLE IF NOT EXISTS "conversations" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "organization_id" uuid NOT NULL REFERENCES "organizations"("id") ON DELETE CASCADE,
  "type" text NOT NULL,
  "title" text,
  "created_by_user_id" uuid NOT NULL REFERENCES "users"("id") ON DELETE RESTRICT,
  "max_members" integer DEFAULT 100 NOT NULL,
  "next_sequence" bigint DEFAULT 0 NOT NULL,
  "mls_group_id" text NOT NULL,
  "mls_epoch" bigint DEFAULT 0 NOT NULL,
  "mls_cipher_suite" text DEFAULT 'MLS_128_DHKEMX25519_AES128GCM_SHA256_Ed25519' NOT NULL,
  "archived_at" timestamptz,
  "last_message_at" timestamptz,
  "created_at" timestamptz DEFAULT now() NOT NULL,
  "updated_at" timestamptz DEFAULT now() NOT NULL,
  CONSTRAINT "conversations_type_chk" CHECK ("type" IN ('direct', 'group')),
  CONSTRAINT "conversations_max_members_chk" CHECK ("max_members" >= 2 AND "max_members" <= 100),
  CONSTRAINT "conversations_mls_epoch_chk" CHECK ("mls_epoch" >= 0)
);
CREATE UNIQUE INDEX IF NOT EXISTS "conversations_mls_group_id_uq" ON "conversations" ("mls_group_id");
CREATE INDEX IF NOT EXISTS "conversations_org_activity_idx" ON "conversations" ("organization_id", "last_message_at");

CREATE TABLE IF NOT EXISTS "conversation_members" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "conversation_id" uuid NOT NULL REFERENCES "conversations"("id") ON DELETE CASCADE,
  "user_id" uuid NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
  "role" text DEFAULT 'member' NOT NULL,
  "status" text DEFAULT 'active' NOT NULL,
  "joined_epoch" bigint DEFAULT 0 NOT NULL,
  "joined_at" timestamptz DEFAULT now() NOT NULL,
  "left_at" timestamptz,
  CONSTRAINT "conv_members_role_chk" CHECK ("role" IN ('owner', 'admin', 'member')),
  CONSTRAINT "conv_members_status_chk" CHECK ("status" IN ('active', 'removed', 'left'))
);
CREATE UNIQUE INDEX IF NOT EXISTS "conv_members_active_uq"
  ON "conversation_members" ("conversation_id", "user_id") WHERE "status" = 'active';
CREATE INDEX IF NOT EXISTS "conv_members_user_active_idx" ON "conversation_members" ("user_id", "status");
CREATE INDEX IF NOT EXISTS "conv_members_conv_active_idx" ON "conversation_members" ("conversation_id", "status");

CREATE TABLE IF NOT EXISTS "conversation_invitations" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "conversation_id" uuid NOT NULL REFERENCES "conversations"("id") ON DELETE CASCADE,
  "invited_user_id" uuid NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
  "invited_by_user_id" uuid NOT NULL REFERENCES "users"("id") ON DELETE RESTRICT,
  "status" text DEFAULT 'pending' NOT NULL,
  "expires_at" timestamptz NOT NULL,
  "created_at" timestamptz DEFAULT now() NOT NULL,
  CONSTRAINT "conv_invitations_status_chk" CHECK ("status" IN ('pending', 'accepted', 'declined', 'cancelled'))
);
CREATE INDEX IF NOT EXISTS "conv_invitations_conv_user_idx"
  ON "conversation_invitations" ("conversation_id", "invited_user_id", "status");

CREATE TABLE IF NOT EXISTS "mls_key_packages" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "user_id" uuid NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
  "device_id" uuid NOT NULL REFERENCES "devices"("id") ON DELETE CASCADE,
  "key_package_ref" text NOT NULL,
  "cipher_suite" text NOT NULL,
  "key_package_blob" text NOT NULL,
  "status" text DEFAULT 'available' NOT NULL,
  "claimed_by_user_id" uuid REFERENCES "users"("id") ON DELETE SET NULL,
  "claimed_at" timestamptz,
  "expires_at" timestamptz NOT NULL,
  "created_at" timestamptz DEFAULT now() NOT NULL,
  CONSTRAINT "mls_key_packages_status_chk" CHECK ("status" IN ('available', 'claimed', 'expired', 'revoked'))
);
CREATE UNIQUE INDEX IF NOT EXISTS "mls_key_packages_ref_uq" ON "mls_key_packages" ("key_package_ref");
CREATE INDEX IF NOT EXISTS "mls_key_packages_lookup_idx"
  ON "mls_key_packages" ("user_id", "device_id", "status", "expires_at");

CREATE TABLE IF NOT EXISTS "mls_protocol_messages" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "conversation_id" uuid NOT NULL REFERENCES "conversations"("id") ON DELETE CASCADE,
  "sender_user_id" uuid NOT NULL REFERENCES "users"("id") ON DELETE RESTRICT,
  "sender_device_id" uuid NOT NULL REFERENCES "devices"("id") ON DELETE RESTRICT,
  "message_type" text NOT NULL,
  "epoch" bigint NOT NULL,
  "target_user_id" uuid REFERENCES "users"("id") ON DELETE CASCADE,
  "target_device_id" uuid REFERENCES "devices"("id") ON DELETE CASCADE,
  "payload_blob" text NOT NULL,
  "created_at" timestamptz DEFAULT now() NOT NULL,
  CONSTRAINT "mls_protocol_type_chk" CHECK ("message_type" IN ('proposal', 'commit', 'welcome'))
);
CREATE INDEX IF NOT EXISTS "mls_protocol_conv_epoch_idx"
  ON "mls_protocol_messages" ("conversation_id", "epoch", "created_at");
CREATE INDEX IF NOT EXISTS "mls_protocol_target_device_idx"
  ON "mls_protocol_messages" ("target_device_id", "created_at");

CREATE TABLE IF NOT EXISTS "messages" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "conversation_id" uuid NOT NULL REFERENCES "conversations"("id") ON DELETE CASCADE,
  "sequence" bigint NOT NULL,
  "sender_user_id" uuid NOT NULL REFERENCES "users"("id") ON DELETE RESTRICT,
  "sender_device_id" uuid NOT NULL REFERENCES "devices"("id") ON DELETE RESTRICT,
  "client_message_id" uuid NOT NULL,
  "protocol_version" text DEFAULT 'mls10' NOT NULL,
  "content_type" text DEFAULT 'application' NOT NULL,
  "mls_epoch" bigint NOT NULL,
  "ciphertext_blob" text NOT NULL,
  "reply_to_message_id" uuid,
  "attachment_ids" jsonb DEFAULT '[]'::jsonb NOT NULL,
  "client_timestamp" timestamptz,
  "deleted_at" timestamptz,
  "created_at" timestamptz DEFAULT now() NOT NULL,
  CONSTRAINT "messages_content_type_chk" CHECK ("content_type" IN ('application', 'reaction', 'edit', 'tombstone'))
);
CREATE UNIQUE INDEX IF NOT EXISTS "messages_conv_sequence_uq" ON "messages" ("conversation_id", "sequence");
CREATE UNIQUE INDEX IF NOT EXISTS "messages_idempotency_uq" ON "messages" ("sender_device_id", "client_message_id");
CREATE INDEX IF NOT EXISTS "messages_conv_created_idx" ON "messages" ("conversation_id", "created_at");

CREATE TABLE IF NOT EXISTS "message_receipts" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "conversation_id" uuid NOT NULL REFERENCES "conversations"("id") ON DELETE CASCADE,
  "message_id" uuid NOT NULL REFERENCES "messages"("id") ON DELETE CASCADE,
  "user_id" uuid NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
  "status" text NOT NULL,
  "updated_at" timestamptz DEFAULT now() NOT NULL,
  CONSTRAINT "message_receipts_status_chk" CHECK ("status" IN ('delivered', 'read'))
);
CREATE UNIQUE INDEX IF NOT EXISTS "message_receipts_msg_user_uq" ON "message_receipts" ("message_id", "user_id");
CREATE INDEX IF NOT EXISTS "message_receipts_conv_idx" ON "message_receipts" ("conversation_id", "user_id");

CREATE TABLE IF NOT EXISTS "attachments" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "organization_id" uuid NOT NULL REFERENCES "organizations"("id") ON DELETE CASCADE,
  "conversation_id" uuid NOT NULL REFERENCES "conversations"("id") ON DELETE CASCADE,
  "uploader_user_id" uuid NOT NULL REFERENCES "users"("id") ON DELETE RESTRICT,
  "storage_key" text NOT NULL,
  "ciphertext_size_bytes" integer NOT NULL,
  "ciphertext_sha256" text NOT NULL,
  "status" text DEFAULT 'pending_upload' NOT NULL,
  "created_at" timestamptz DEFAULT now() NOT NULL,
  "uploaded_at" timestamptz,
  "deleted_at" timestamptz,
  CONSTRAINT "attachments_size_chk" CHECK ("ciphertext_size_bytes" > 0),
  CONSTRAINT "attachments_status_chk" CHECK ("status" IN ('pending_upload', 'uploaded', 'deleted'))
);
CREATE UNIQUE INDEX IF NOT EXISTS "attachments_storage_key_uq" ON "attachments" ("storage_key");
CREATE INDEX IF NOT EXISTS "attachments_conv_idx" ON "attachments" ("conversation_id", "status");

CREATE TABLE IF NOT EXISTS "outbox_events" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "event_type" text NOT NULL,
  "aggregate_type" text NOT NULL,
  "aggregate_id" uuid NOT NULL,
  "payload" jsonb NOT NULL,
  "status" text DEFAULT 'pending' NOT NULL,
  "attempts" integer DEFAULT 0 NOT NULL,
  "next_attempt_at" timestamptz DEFAULT now() NOT NULL,
  "last_error" text,
  "published_at" timestamptz,
  "created_at" timestamptz DEFAULT now() NOT NULL,
  CONSTRAINT "outbox_status_chk" CHECK ("status" IN ('pending', 'published', 'dead_letter'))
);
CREATE INDEX IF NOT EXISTS "outbox_pending_idx" ON "outbox_events" ("status", "next_attempt_at", "created_at");

CREATE TABLE IF NOT EXISTS "audit_events" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "organization_id" uuid REFERENCES "organizations"("id") ON DELETE SET NULL,
  "actor_user_id" uuid REFERENCES "users"("id") ON DELETE SET NULL,
  "actor_device_id" uuid REFERENCES "devices"("id") ON DELETE SET NULL,
  "action" text NOT NULL,
  "target_type" text NOT NULL,
  "target_id" text,
  "metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
  "ip_address" text,
  "request_id" text,
  "created_at" timestamptz DEFAULT now() NOT NULL
);
CREATE INDEX IF NOT EXISTS "audit_org_created_idx" ON "audit_events" ("organization_id", "created_at");
CREATE INDEX IF NOT EXISTS "audit_actor_created_idx" ON "audit_events" ("actor_user_id", "created_at");
