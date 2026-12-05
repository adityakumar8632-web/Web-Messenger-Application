# ADR-002: Browser Authentication & Session Security

- **Status:** Accepted
- **Date:** 2026-12-05

## Decision
1. Password hashing via **Argon2id** (64 MiB memory, 3 iterations, 1 thread).
2. Short-lived signed JWT access tokens (`HS256`, 15 min TTL, validated `iss`, `aud`, `exp`, `alg`).
3. High-entropy opaque refresh tokens stored in `HttpOnly`, `Secure` (prod), `SameSite=Lax` cookies scoped to `/api/v1/auth`.
4. Only SHA-256 hashes of refresh tokens are stored in `sessions`. Every refresh rotates the token within a `token_family_id`; reuse of an already-rotated or revoked token revokes the entire token family and records an audit event.
5. Cookie-authenticated endpoints require `X-CSRF-Protected: 1` and Origin allowlist validation.
