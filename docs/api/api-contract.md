# REST API Contract (`/api/v1`)

Interactive OpenAPI 3.1 documentation is automatically served from Zod route schemas at `GET /docs` in non-production environments.

## Standard Error Envelope
```json
{
  "error": {
    "code": "CONVERSATION_MEMBER_LIMIT_REACHED",
    "message": "This conversation has reached its maximum active member limit of 100.",
    "requestId": "uuid-or-client-correlation-id"
  }
}
```

## Endpoint Families

### Operational
- `GET /health/live` — Liveness probe
- `GET /health/ready` — PostgreSQL readiness probe
- `GET /metrics` — Protected operational metrics (`X-Metrics-Token`)

### Authentication (`/api/v1/auth`)
- `POST /register` — Create account, initial device, session, and email verification token
- `POST /verify-email` — Consume single-use verification token
- `POST /login` — Authenticate with Argon2id; sets `HttpOnly` refresh cookie
- `POST /refresh` — Rotate refresh cookie (`X-CSRF-Protected: 1` required)
- `POST /logout` / `POST /logout-all` — Revoke current or all sessions (`X-CSRF-Protected: 1`)
- `POST /password-reset/request` / `POST /password-reset/complete` — Password recovery
- `GET /sessions` / `DELETE /sessions/:sessionId` — Session inventory & revocation

### Users & Devices
- `GET /api/v1/users/me`, `PATCH /api/v1/users/me`
- `GET /api/v1/devices`, `POST /api/v1/devices`, `DELETE /api/v1/devices/:deviceId`

### Organizations (`/api/v1/organizations`)
- `POST /`, `GET /`, `GET /:organizationId`, `GET /:organizationId/members`
- `POST /:organizationId/invitations`, `POST /invitations/:invitationId/respond`
- `PATCH /:organizationId/members/:userId/role`, `DELETE /:organizationId/members/:userId`

### Conversations (`/api/v1/conversations`)
- `POST /`, `GET /` (cursor-paginated), `GET /:conversationId`, `GET /:conversationId/members`
- `POST /:conversationId/members` (row-locked 100-member enforcement)
- `POST /:conversationId/invitations`, `POST /invitations/:invitationId/accept`
- `DELETE /:conversationId/members/:userId`, `POST /:conversationId/leave`, `POST /:conversationId/transfer-ownership`

### Encryption — MLS (`/api/v1/encryption` & `/api/v1/conversations/:conversationId/encryption`)
- `POST /api/v1/encryption/key-packages`, `GET /api/v1/encryption/key-packages/count`, `POST /api/v1/encryption/key-packages/claim`
- `POST /api/v1/conversations/:conversationId/encryption/protocol-messages`
- `GET /api/v1/conversations/:conversationId/encryption/protocol-messages?fromEpoch=0`
- `GET /api/v1/conversations/:conversationId/encryption/devices`

### Messaging (`/api/v1/conversations/:conversationId/messages`)
- `POST /` — Idempotent encrypted message send
- `GET /?beforeSequence=N&limit=50` — Reverse cursor history
- `GET /sync?afterSequence=N&limit=50` — Forward reconnect catch-up
- `GET /:messageId`, `POST /:messageId/receipt`

### Attachments (`/api/v1/attachments`)
- `POST /upload-url`, `POST /:attachmentId/complete`, `GET /:attachmentId/download-url`, `DELETE /:attachmentId`
