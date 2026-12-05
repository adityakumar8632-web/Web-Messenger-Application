# Secure Business Group Chat — Backend

Production-minded, modular-monolith backend for a web-only, end-to-end encrypted (MLS RFC 9420) business group-chat application.

## Scope & Fixed Product Contract
- **Platform:** Web application
- **Design Target:** 10,000 registered accounts
- **Group Capacity:** Hard maximum of **100 active members** per group (transactionally enforced with `SELECT ... FOR UPDATE`)
- **Encryption:** Mandatory End-to-End Encryption (MLS RFC 9420 Delivery Service & Authentication Service boundary — zero plaintext on server)
- **Architecture:** Single deployable Fastify + Socket.IO modular monolith backed by PostgreSQL 16 + S3-compatible object storage (MinIO locally)

## Tech Stack
- **Runtime:** Node.js 22 LTS, TypeScript (`strict: true`), `pnpm`
- **HTTP & Validation:** Fastify v5, Zod (`fastify-type-provider-zod`), OpenAPI 3.1 (`@fastify/swagger`)
- **Realtime:** Socket.IO v4 with authenticated handshakes, server-authorized rooms, and transactional outbox fan-out
- **Database:** PostgreSQL 16, Drizzle ORM, versioned SQL migrations (`0000_initial_schema.sql`)
- **Security:** Argon2id password hashing, HS256 JWT access tokens (`jose`), HTTP-only `SameSite=Lax` refresh cookies with family rotation & reuse detection, CSRF protection, Helmet, strict CORS allowlist, rate limiting, Pino log redaction
- **Attachments:** Client-encrypted ciphertext blobs via S3-compatible presigned URLs (`@aws-sdk/client-s3`)

## Quick Start (Local Development)

```bash
# 1. Copy environment template
cp .env.example .env

# 2. Start PostgreSQL 16 and MinIO
docker compose up -d

# 3. Install dependencies
pnpm install

# 4. Run database migrations
pnpm db:migrate

# 5. Run typecheck, lint, unit tests, and build
pnpm typecheck
pnpm lint
pnpm test:unit
pnpm build

# 6. Run full PostgreSQL + Socket.IO integration tests
TEST_DATABASE_URL="postgresql://groupchat:replace_with_local_dev_password@localhost:5432/groupchat_dev" pnpm test:integration

# 7. Start development server
pnpm dev
```

## Key Endpoints
- **OpenAPI UI (dev/test):** `http://localhost:3001/docs`
- **Liveness:** `GET /health/live`
- **Readiness:** `GET /health/ready`
- **Metrics:** `GET /metrics` (requires `X-Metrics-Token` header)
- **REST API:** `/api/v1/*`

## Documentation Map
- `docs/architecture/decisions/` — Architecture Decision Records (ADRs 001–004)
- `docs/database/data-model.md` — Entities, constraints, indexes, and retention policy
- `docs/api/api-contract.md` — REST endpoint catalog, error format, and pagination
- `docs/realtime/event-contract.md` — Socket.IO event schemas, acks, and delivery semantics
- `docs/security/e2ee-implementation.md` — MLS RFC 9420 trust boundary, library selection, and limitations
- `docs/security/threat-model.md` — Threat model, mitigations, and residual risks
- `docs/operations/deployment-and-backup-runbook.md` — Production deploy, Nginx/TLS, backups, and restore
- `docs/operations/load-test-plan.md` — Measurable load-test scenarios and assumptions
- `docs/implementation-report.md` — Completed deliverables, verification commands, and known gaps
