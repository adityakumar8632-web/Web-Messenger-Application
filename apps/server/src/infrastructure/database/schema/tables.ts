import {
  bigint,
  boolean,
  check,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { sql } from 'drizzle-orm';

export const users = pgTable(
  'users',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    email: text('email').notNull(),
    emailNormalized: text('email_normalized').notNull(),
    displayName: text('display_name').notNull(),
    passwordHash: text('password_hash').notNull(),
    emailVerifiedAt: timestamp('email_verified_at', { withTimezone: true }),
    status: text('status').notNull().default('active'), // active | deactivated
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    uniqueIndex('users_email_normalized_uq').on(t.emailNormalized),
    check('users_status_chk', sql`${t.status} IN ('active', 'deactivated')`),
  ]
);

export const verificationTokens = pgTable(
  'verification_tokens',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    purpose: text('purpose').notNull(), // email_verify | password_reset
    tokenHash: text('token_hash').notNull(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    consumedAt: timestamp('consumed_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    uniqueIndex('verification_tokens_hash_uq').on(t.tokenHash),
    index('verification_tokens_user_purpose_idx').on(t.userId, t.purpose),
    check('verification_tokens_purpose_chk', sql`${t.purpose} IN ('email_verify', 'password_reset')`),
  ]
);

export const devices = pgTable(
  'devices',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    deviceLabel: text('device_label').notNull(),
    identityPublicKey: text('identity_public_key').notNull(), // Base64 MLS signature public key
    signatureAlgorithm: text('signature_algorithm').notNull().default('ed25519'),
    revokedAt: timestamp('revoked_at', { withTimezone: true }),
    lastSeenAt: timestamp('last_seen_at', { withTimezone: true }).defaultNow().notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    index('devices_user_idx').on(t.userId),
    uniqueIndex('devices_user_identity_key_active_uq')
      .on(t.userId, t.identityPublicKey)
      .where(sql`${t.revokedAt} IS NULL`),
  ]
);

export const sessions = pgTable(
  'sessions',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    deviceId: uuid('device_id')
      .notNull()
      .references(() => devices.id, { onDelete: 'cascade' }),
    tokenFamilyId: uuid('token_family_id').notNull(),
    refreshTokenHash: text('refresh_token_hash').notNull(),
    replacedBySessionId: uuid('replaced_by_session_id'),
    userAgent: text('user_agent'),
    ipAddress: text('ip_address'),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    revokedAt: timestamp('revoked_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    uniqueIndex('sessions_refresh_hash_uq').on(t.refreshTokenHash),
    index('sessions_family_idx').on(t.tokenFamilyId),
    index('sessions_user_device_idx').on(t.userId, t.deviceId),
  ]
);

export const organizations = pgTable(
  'organizations',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    name: text('name').notNull(),
    slug: text('slug').notNull(),
    createdByUserId: uuid('created_by_user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'restrict' }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [uniqueIndex('organizations_slug_uq').on(t.slug)]
);

export const organizationMembers = pgTable(
  'organization_members',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    organizationId: uuid('organization_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    role: text('role').notNull().default('member'), // owner | admin | member
    status: text('status').notNull().default('active'), // active | removed
    joinedAt: timestamp('joined_at', { withTimezone: true }).defaultNow().notNull(),
    removedAt: timestamp('removed_at', { withTimezone: true }),
  },
  (t) => [
    uniqueIndex('org_members_active_uq')
      .on(t.organizationId, t.userId)
      .where(sql`${t.status} = 'active'`),
    index('org_members_user_idx').on(t.userId, t.status),
    check('org_members_role_chk', sql`${t.role} IN ('owner', 'admin', 'member')`),
    check('org_members_status_chk', sql`${t.status} IN ('active', 'removed')`),
  ]
);

export const organizationInvitations = pgTable(
  'organization_invitations',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    organizationId: uuid('organization_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),
    invitedEmailNormalized: text('invited_email_normalized').notNull(),
    role: text('role').notNull().default('member'),
    invitedByUserId: uuid('invited_by_user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'restrict' }),
    status: text('status').notNull().default('pending'), // pending | accepted | declined | expired
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    index('org_invitations_org_email_idx').on(t.organizationId, t.invitedEmailNormalized),
    check('org_invitations_role_chk', sql`${t.role} IN ('admin', 'member')`),
    check(
      'org_invitations_status_chk',
      sql`${t.status} IN ('pending', 'accepted', 'declined', 'expired')`
    ),
  ]
);

export const conversations = pgTable(
  'conversations',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    organizationId: uuid('organization_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),
    type: text('type').notNull(), // direct | group
    title: text('title'),
    createdByUserId: uuid('created_by_user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'restrict' }),
    maxMembers: integer('max_members').notNull().default(100),
    nextSequence: bigint('next_sequence', { mode: 'number' }).notNull().default(0),
    mlsGroupId: text('mls_group_id').notNull(),
    mlsEpoch: bigint('mls_epoch', { mode: 'number' }).notNull().default(0),
    mlsCipherSuite: text('mls_cipher_suite')
      .notNull()
      .default('MLS_128_DHKEMX25519_AES128GCM_SHA256_Ed25519'),
    archivedAt: timestamp('archived_at', { withTimezone: true }),
    lastMessageAt: timestamp('last_message_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    uniqueIndex('conversations_mls_group_id_uq').on(t.mlsGroupId),
    index('conversations_org_activity_idx').on(t.organizationId, t.lastMessageAt),
    check('conversations_type_chk', sql`${t.type} IN ('direct', 'group')`),
    check('conversations_max_members_chk', sql`${t.maxMembers} >= 2 AND ${t.maxMembers} <= 100`),
    check('conversations_mls_epoch_chk', sql`${t.mlsEpoch} >= 0`),
  ]
);

export const conversationMembers = pgTable(
  'conversation_members',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    conversationId: uuid('conversation_id')
      .notNull()
      .references(() => conversations.id, { onDelete: 'cascade' }),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    role: text('role').notNull().default('member'), // owner | admin | member
    status: text('status').notNull().default('active'), // active | removed | left
    joinedEpoch: bigint('joined_epoch', { mode: 'number' }).notNull().default(0),
    joinedAt: timestamp('joined_at', { withTimezone: true }).defaultNow().notNull(),
    leftAt: timestamp('left_at', { withTimezone: true }),
  },
  (t) => [
    uniqueIndex('conv_members_active_uq')
      .on(t.conversationId, t.userId)
      .where(sql`${t.status} = 'active'`),
    index('conv_members_user_active_idx').on(t.userId, t.status),
    index('conv_members_conv_active_idx').on(t.conversationId, t.status),
    check('conv_members_role_chk', sql`${t.role} IN ('owner', 'admin', 'member')`),
    check('conv_members_status_chk', sql`${t.status} IN ('active', 'removed', 'left')`),
  ]
);

export const conversationInvitations = pgTable(
  'conversation_invitations',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    conversationId: uuid('conversation_id')
      .notNull()
      .references(() => conversations.id, { onDelete: 'cascade' }),
    invitedUserId: uuid('invited_user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    invitedByUserId: uuid('invited_by_user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'restrict' }),
    status: text('status').notNull().default('pending'), // pending | accepted | declined | cancelled
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    index('conv_invitations_conv_user_idx').on(t.conversationId, t.invitedUserId, t.status),
    check(
      'conv_invitations_status_chk',
      sql`${t.status} IN ('pending', 'accepted', 'declined', 'cancelled')`
    ),
  ]
);

export const mlsKeyPackages = pgTable(
  'mls_key_packages',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    deviceId: uuid('device_id')
      .notNull()
      .references(() => devices.id, { onDelete: 'cascade' }),
    keyPackageRef: text('key_package_ref').notNull(), // Hex/base64 hash ref from RFC 9420
    cipherSuite: text('cipher_suite').notNull(),
    keyPackageBlob: text('key_package_blob').notNull(), // Opaque base64 MLS KeyPackage
    status: text('status').notNull().default('available'), // available | claimed | expired | revoked
    claimedByUserId: uuid('claimed_by_user_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    claimedAt: timestamp('claimed_at', { withTimezone: true }),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    uniqueIndex('mls_key_packages_ref_uq').on(t.keyPackageRef),
    index('mls_key_packages_lookup_idx').on(t.userId, t.deviceId, t.status, t.expiresAt),
    check(
      'mls_key_packages_status_chk',
      sql`${t.status} IN ('available', 'claimed', 'expired', 'revoked')`
    ),
  ]
);

export const mlsProtocolMessages = pgTable(
  'mls_protocol_messages',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    conversationId: uuid('conversation_id')
      .notNull()
      .references(() => conversations.id, { onDelete: 'cascade' }),
    senderUserId: uuid('sender_user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'restrict' }),
    senderDeviceId: uuid('sender_device_id')
      .notNull()
      .references(() => devices.id, { onDelete: 'restrict' }),
    messageType: text('message_type').notNull(), // proposal | commit | welcome
    epoch: bigint('epoch', { mode: 'number' }).notNull(),
    targetUserId: uuid('target_user_id').references(() => users.id, { onDelete: 'cascade' }),
    targetDeviceId: uuid('target_device_id').references(() => devices.id, { onDelete: 'cascade' }),
    payloadBlob: text('payload_blob').notNull(), // Opaque base64 MLS wire message
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    index('mls_protocol_conv_epoch_idx').on(t.conversationId, t.epoch, t.createdAt),
    index('mls_protocol_target_device_idx').on(t.targetDeviceId, t.createdAt),
    check(
      'mls_protocol_type_chk',
      sql`${t.messageType} IN ('proposal', 'commit', 'welcome')`
    ),
  ]
);

export const messages = pgTable(
  'messages',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    conversationId: uuid('conversation_id')
      .notNull()
      .references(() => conversations.id, { onDelete: 'cascade' }),
    sequence: bigint('sequence', { mode: 'number' }).notNull(),
    senderUserId: uuid('sender_user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'restrict' }),
    senderDeviceId: uuid('sender_device_id')
      .notNull()
      .references(() => devices.id, { onDelete: 'restrict' }),
    clientMessageId: uuid('client_message_id').notNull(),
    protocolVersion: text('protocol_version').notNull().default('mls10'),
    contentType: text('content_type').notNull().default('application'), // application | reaction | edit | tombstone
    mlsEpoch: bigint('mls_epoch', { mode: 'number' }).notNull(),
    ciphertextBlob: text('ciphertext_blob').notNull(), // Opaque base64 MLS PrivateMessage
    replyToMessageId: uuid('reply_to_message_id'),
    attachmentIds: jsonb('attachment_ids').$type<string[]>().notNull().default([]),
    clientTimestamp: timestamp('client_timestamp', { withTimezone: true }),
    deletedAt: timestamp('deleted_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    uniqueIndex('messages_conv_sequence_uq').on(t.conversationId, t.sequence),
    uniqueIndex('messages_idempotency_uq').on(t.senderDeviceId, t.clientMessageId),
    index('messages_conv_created_idx').on(t.conversationId, t.createdAt),
    check(
      'messages_content_type_chk',
      sql`${t.contentType} IN ('application', 'reaction', 'edit', 'tombstone')`
    ),
  ]
);

export const messageReceipts = pgTable(
  'message_receipts',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    conversationId: uuid('conversation_id')
      .notNull()
      .references(() => conversations.id, { onDelete: 'cascade' }),
    messageId: uuid('message_id')
      .notNull()
      .references(() => messages.id, { onDelete: 'cascade' }),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    status: text('status').notNull(), // delivered | read
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    uniqueIndex('message_receipts_msg_user_uq').on(t.messageId, t.userId),
    index('message_receipts_conv_idx').on(t.conversationId, t.userId),
    check('message_receipts_status_chk', sql`${t.status} IN ('delivered', 'read')`),
  ]
);

export const attachments = pgTable(
  'attachments',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    organizationId: uuid('organization_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),
    conversationId: uuid('conversation_id')
      .notNull()
      .references(() => conversations.id, { onDelete: 'cascade' }),
    uploaderUserId: uuid('uploader_user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'restrict' }),
    storageKey: text('storage_key').notNull(),
    ciphertextSizeBytes: integer('ciphertext_size_bytes').notNull(),
    ciphertextSha256: text('ciphertext_sha256').notNull(),
    status: text('status').notNull().default('pending_upload'), // pending_upload | uploaded | deleted
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    uploadedAt: timestamp('uploaded_at', { withTimezone: true }),
    deletedAt: timestamp('deleted_at', { withTimezone: true }),
  },
  (t) => [
    uniqueIndex('attachments_storage_key_uq').on(t.storageKey),
    index('attachments_conv_idx').on(t.conversationId, t.status),
    check('attachments_size_chk', sql`${t.ciphertextSizeBytes} > 0`),
    check(
      'attachments_status_chk',
      sql`${t.status} IN ('pending_upload', 'uploaded', 'deleted')`
    ),
  ]
);

export const outboxEvents = pgTable(
  'outbox_events',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    eventType: text('event_type').notNull(),
    aggregateType: text('aggregate_type').notNull(),
    aggregateId: uuid('aggregate_id').notNull(),
    payload: jsonb('payload').$type<Record<string, unknown>>().notNull(),
    status: text('status').notNull().default('pending'), // pending | published | dead_letter
    attempts: integer('attempts').notNull().default(0),
    nextAttemptAt: timestamp('next_attempt_at', { withTimezone: true }).defaultNow().notNull(),
    lastError: text('last_error'),
    publishedAt: timestamp('published_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    index('outbox_pending_idx').on(t.status, t.nextAttemptAt, t.createdAt),
    check('outbox_status_chk', sql`${t.status} IN ('pending', 'published', 'dead_letter')`),
  ]
);

export const auditEvents = pgTable(
  'audit_events',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    organizationId: uuid('organization_id').references(() => organizations.id, {
      onDelete: 'set null',
    }),
    actorUserId: uuid('actor_user_id').references(() => users.id, { onDelete: 'set null' }),
    actorDeviceId: uuid('actor_device_id').references(() => devices.id, { onDelete: 'set null' }),
    action: text('action').notNull(),
    targetType: text('target_type').notNull(),
    targetId: text('target_id'),
    metadata: jsonb('metadata').$type<Record<string, unknown>>().notNull().default({}),
    ipAddress: text('ip_address'),
    requestId: text('request_id'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    index('audit_org_created_idx').on(t.organizationId, t.createdAt),
    index('audit_actor_created_idx').on(t.actorUserId, t.createdAt),
  ]
);
