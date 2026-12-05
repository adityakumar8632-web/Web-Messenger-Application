# Security Threat Model

## Assets
1. Plaintext business communications and attachment contents (protected by client-side MLS E2EE).
2. User credentials, session refresh tokens, and JWT signing keys.
3. Multi-tenant organization and conversation membership boundaries.
4. Audit trail integrity.

## Threats, Mitigations & Residual Risks

| Threat | Implemented Mitigation | Residual Risk |
|---|---|---|
| Credential stuffing / brute force | Argon2id (64 MiB), generic login errors, dummy hash timing equalization, strict auth rate limits (`/auth/*`) | Distributed botnets across many IPs require edge WAF/CDN rate limiting in production |
| Session theft & refresh replay | `HttpOnly` `Secure` `SameSite=Lax` cookies, SHA-256 hashed DB storage, per-use rotation, full token-family revocation on reuse | Compromised short-lived JWT (<=15m) remains valid until expiry or explicit session revocation check |
| CSRF on cookie endpoints | `SameSite=Lax`, explicit CORS origin allowlist, `X-CSRF-Protected: 1` header enforcement | Browser XSS could still invoke authenticated APIs; frontend CSP & strict output escaping are mandatory |
| IDOR / Cross-tenant leakage | UUID identifiers, server-derived `request.actor`, organization & conversation membership checks on every route/socket | Requires ongoing regression testing as new endpoints are added |
| 100-member limit race condition | PostgreSQL `SELECT ... FOR UPDATE` on `conversations` row before recounting and inserting | None within single primary PostgreSQL instance |
| Message spoofing / duplicates | `senderUserId`/`senderDeviceId` derived from verified JWT+DB session; unique `(sender_device_id, client_message_id)` | Compromised client device can send valid messages until revoked |
| Socket room subscription abuse | Handshake JWT + DB session check; `conversation:join` requires active DB membership; eviction on removal/revocation | Multi-instance scaling will require Socket.IO Redis adapter for cross-node eviction |
| KeyPackage exhaustion / double-claim | Atomic `FOR UPDATE SKIP LOCKED` claim; upload caps; rate limiting | Per-user claim rate limiting should be tuned under production telemetry |
| S3 bucket exposure / oversized files | Private bucket (`mc anonymous set none`), short-lived presigned URLs, `MAX_ATTACHMENT_BYTES` enforcement, `HEAD` size verification on complete | Signed URLs can be shared during their 5-minute TTL; ciphertext remains encrypted |
| Secret/plaintext leakage in logs | Pino redaction of auth headers, cookies, passwords, keys, plaintext, ciphertext; generic 500 error responses | Developers must avoid logging raw request bodies |
