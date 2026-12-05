# ADR-001: Modular Monolith Architecture & Core Stack

- **Status:** Accepted
- **Date:** 2026-12-05

## Context
Target scale is 10,000 registered accounts and a hard cap of 100 active members per group. Strong data consistency, security, and maintainability are prioritized over distributed complexity.

## Decision
Implement a single deployable modular monolith (`apps/server/`) using Node.js 22 LTS, TypeScript (`strict`), Fastify v5, Socket.IO v4, PostgreSQL 16, Drizzle ORM, Zod, and Pino. Keep PostgreSQL as the single source of truth; omit Redis, Kafka, and Kubernetes in v1.

## Consequences
- Atomic PostgreSQL transactions enforce the 100-member limit, sequence ordering, and transactional outbox without distributed sagas.
- Feature modules (`auth`, `users`, `devices`, `organizations`, `conversations`, `encryption`, `messaging`, `attachments`, `audit`) have explicit service boundaries for future extraction if measured load requires it.
