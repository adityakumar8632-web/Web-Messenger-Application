# ADR-004: Per-Conversation Ordering & Transactional Outbox

- **Status:** Accepted
- **Date:** 2026-12-05

## Decision
1. Assign per-conversation monotonic `sequence` numbers by locking the `conversations` row (`FOR UPDATE`) and incrementing `next_sequence` inside the same transaction that inserts into `messages` and `outbox_events`.
2. Enforce send idempotency via a unique index on `(sender_device_id, client_message_id)`.
3. Publish realtime Socket.IO events asynchronously via `OutboxDispatcherWorker` polling `outbox_events` with exponential backoff and dead-lettering (`dead_letter` after `OUTBOX_MAX_ATTEMPTS`).

## Consequences
- Clients receive at-least-once realtime delivery and deduplicate using `(id / clientMessageId / sequence)`.
- Offline or disconnected clients recover deterministically via `GET /api/v1/conversations/:id/messages/sync?afterSequence=N`.
