# Load-Test Plan & Measurement Assumptions

The 10,000-registered-account figure is an architectural design target, **not** an unverified throughput claim. Execute this plan (e.g., with `k6` or `Artillery`) against staging hardware matching production before declaring capacity.

## Baseline Test Environment Assumptions
- **App:** 1x 2 vCPU / 4 GB RAM container (`NODE_ENV=production`)
- **Database:** PostgreSQL 16, 2 vCPU / 4 GB RAM, `DB_POOL_MAX=20`
- **Dataset:** 10,000 seeded users, 200 organizations, 500 groups (including 20 groups at 90–100 members)

## Scenarios
1. **Auth Login Rate:** 10 req/s sustained for 5 min (note: Argon2id 64 MiB is intentionally CPU/memory-bound; verify event-loop lag stays < 50 ms).
2. **Conversation Listing:** 50 VUs polling `GET /api/v1/conversations?limit=50` for 5 min; target p95 < 100 ms.
3. **100-Member Boundary Concurrency:** 20 concurrent `POST /conversations/:id/members` requests against a 95-member group; verify exact 100 final active members and 15 `409 CONVERSATION_MEMBER_LIMIT_REACHED` responses.
4. **Encrypted Message Persistence + 100-Member Fan-Out:** 100 connected Socket.IO clients in one group; 5 msg/s of 2 KB base64 ciphertext for 10 min; verify p95 DB ack < 150 ms and zero lost sequences.
5. **Reconnect Sync Storm:** Disconnect 100 clients for 60 s while 200 messages accumulate, reconnect simultaneously, and verify `GET /messages/sync` recovers all 200 messages cleanly.
6. **Atomic KeyPackage Claim:** 25 concurrent `POST /encryption/key-packages/claim` against a user with 20 KeyPackages; verify 20 unique claims and 5 `404 KEY_PACKAGE_UNAVAILABLE`.
7. **Attachment Upload/Download Auth:** 20 req/s presigned URL generation; target p95 < 80 ms.

## Actual Results
- **Status:** Not yet executed (requires live Node.js + PostgreSQL staging environment). Record hardware specs, p50/p95/p99 latencies, error rates, and DB pool saturation here after running.
