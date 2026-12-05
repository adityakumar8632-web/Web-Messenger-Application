# Deployment, Operations & Backup Runbook

## Initial Production Topology
- 1x Backend container (`apps/server/Dockerfile`, Node.js 22 LTS)
- 1x Managed PostgreSQL 16 instance (TLS required)
- 1x Private S3-compatible bucket (versioning + server-side encryption at rest enabled)
- 1x Reverse proxy (`infrastructure/nginx/nginx.conf`) terminating TLS 1.2/1.3 and proxying WebSocket upgrades for `/socket.io/`

## Release & Migration Procedure
1. Build image: `docker build -f apps/server/Dockerfile -t groupchat-server:<sha> .`
2. Run migrations as a controlled pre-start release step:
   `DATABASE_URL=<prod_url> pnpm db:migrate`
3. Start container with validated environment secrets injected via secret manager.
4. Verify `GET /health/live` (200) and `GET /health/ready` (200).

## Rollback Strategy
- Migrations are forward-only and additive where possible.
- To roll back application code, redeploy the previous container tag `<prev_sha>`.
- For destructive schema failures, restore PostgreSQL from the pre-release snapshot/PITR.

## Backups & Recovery Objectives (Proposed Targets — Not Guarantees)
- **Proposed RPO:** 15 minutes (via continuous WAL archiving / PITR)
- **Proposed RTO:** 60 minutes
- **PostgreSQL Backups:** Daily encrypted logical/physical backups retained for 30 days + WAL archiving.
- **Object Storage:** Bucket versioning enabled; lifecycle rule to expire non-current versions after 30 days.

### Backup & Verified Restore Exercise (Local / Staging)
```bash
# Backup
pg_dump "$DATABASE_URL" --format=custom --file=backup.dump

# Restore into a fresh disposable database
createdb groupchat_restore_test
pg_restore --dbname="postgresql://.../groupchat_restore_test" --no-owner backup.dump

# Verify row counts and schema integrity
psql "postgresql://.../groupchat_restore_test" -c "\dt"
```

## Scaling Beyond Initial Deployment
When measured CPU, memory, or socket counts justify horizontal scaling:
1. Add Redis and configure `@socket.io/redis-adapter` so Socket.IO rooms and evictions propagate across instances.
2. Move `@fastify/rate-limit` store to Redis.
3. Keep `OutboxDispatcherWorker` using `FOR UPDATE SKIP LOCKED` or a dedicated singleton worker process.
