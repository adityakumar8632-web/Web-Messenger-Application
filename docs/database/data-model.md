# Database Data Model & Integrity Rules

All tables use UUID primary keys, UTC `timestamptz` timestamps, explicit foreign keys, and `CHECK` constraints. Schema source: `apps/server/src/infrastructure/database/schema/tables.ts`. Initial migration: `apps/server/src/infrastructure/database/migrations/0000_initial_schema.sql`.

## Core Entities
- `users`: Normalized unique email (`users_email_normalized_uq`), Argon2id hash, verification timestamp, active/deactivated status.
- `verification_tokens`: Hashed single-use `email_verify` and `password_reset` tokens with expiry.
- `devices`: Per-browser cryptographic identity (`identity_public_key`, `signature_algorithm`) and revocation timestamp.
- `sessions`: SHA-256 hashed refresh tokens grouped by `token_family_id` with `replaced_by_session_id` for reuse detection.
- `organizations`, `organization_members`, `organization_invitations`: Multi-tenant workspaces with partial unique active membership (`org_members_active_uq`).
- `conversations`, `conversation_members`, `conversation_invitations`: Direct (`max_members = 2`) and group (`max_members <= 100`) chats, `next_sequence`, `mls_group_id`, `mls_epoch`.
- `mls_key_packages`: One-time public MLS KeyPackages indexed by `(user_id, device_id, status, expires_at)` for `FOR UPDATE SKIP LOCKED` atomic claims.
- `mls_protocol_messages`: Opaque MLS `proposal`, `commit`, and `welcome` messages indexed by `(conversation_id, epoch, created_at)` and `target_device_id`.
- `messages`: Encrypted envelopes with unique `(conversation_id, sequence)` and unique `(sender_device_id, client_message_id)`.
- `message_receipts`: Delivered/read metadata per `(message_id, user_id)`.
- `attachments`: Encrypted object-storage keys, declared ciphertext size, SHA-256 hash, and upload lifecycle status.
- `outbox_events`: Transactional outbox rows (`pending`, `published`, `dead_letter`).
- `audit_events`: Append-only security/business audit trail.

## Retention & Deletion Policy
- **Revoked sessions & expired tokens:** Safe to purge 30 days after expiry/revocation via scheduled SQL maintenance job.
- **Unused expired KeyPackages:** Transition to `expired` and purge after 30 days.
- **Published outbox events:** Safe to purge 7 days after `published_at`; `dead_letter` events retained for operator inspection.
- **Audit events:** Never silently deleted on user deactivation; `actor_user_id` uses `ON DELETE SET NULL` to preserve organizational audit trails.
- **Orphaned attachments:** `pending_upload` rows older than 24 hours should be cleaned up alongside unreferenced S3 objects.
