# Realtime Event Contract (Socket.IO v4)

## Connection & Authentication
- Transport: WebSocket (polling fallback), `maxHttpBufferSize = MAX_CIPHERTEXT_BYTES + 16KB`.
- Handshake auth: `auth: { token: "<JWT access token>" }` or `Authorization: Bearer <token>`.
- Server validates JWT signature/claims and verifies the `sessions`, `devices`, and `users` records in PostgreSQL are active.
- Connection limit: Maximum **3** concurrent sockets per device (`MAX_SOCKETS_PER_DEVICE`).
- Rooms are strictly server-controlled: `user:<userId>`, `device:<deviceId>`, `conversation:<conversationId>`.

## Client -> Server Events

| Event | Authz | Durable | Ack Shape |
|---|---|---|---|
| `conversation:join` | Active conversation member | No | `{ ok: true, conversationId }` |
| `conversation:leave` | Authenticated | No | `{ ok: true }` |
| `message:send` | Active member + valid MLS epoch | Yes (PostgreSQL + Outbox) | `{ ok: true, messageId, sequence, createdAt, deduplicated }` |
| `message:sync` | Active member | Read-only | `{ ok: true, messages, hasMore, nextAfterSequence }` |
| `message:receipt` | Active member | Yes (PostgreSQL + Outbox) | `{ ok: true }` |
| `typing:update` | Joined conversation room | No (ephemeral) | None |

## Server -> Client Events

| Event | Room Target | Source |
|---|---|---|
| `message:created` | `conversation:<id>` | Transactional outbox |
| `message:receipt-updated` | `conversation:<id>` | Transactional outbox |
| `conversation:member-added` | `conversation:<id>` | Transactional outbox |
| `conversation:member-removed` | `conversation:<id>` | Transactional outbox (evicts user's sockets from room) |
| `encryption:protocol-message` | `conversation:<id>` or `device:<targetDeviceId>` (Welcomes) | Transactional outbox |
| `typing:updated` | `conversation:<id>` (excluding sender) | Ephemeral relay |
| `server:error` | Sender socket | Error fallback when no ack callback is supplied |

## Gap Detection & Reconnect Recovery
Clients track the highest contiguous `sequence` received per conversation. If a realtime `message:created` arrives with `sequence > lastSequence + 1`, or after any socket reconnect, the client invokes `message:sync` or `GET /api/v1/conversations/:id/messages/sync?afterSequence=<lastSequence>` in bounded pages until `hasMore === false`.
