# ADR-003: Mandatory E2EE via MLS (RFC 9420)

- **Status:** Accepted
- **Date:** 2026-12-05

## Decision
Adopt **Messaging Layer Security (MLS, RFC 9420)** as the group E2EE protocol. The backend operates strictly as an untrusted Delivery Service (DS) and Authentication Service (AS) coordinator:
- Stores and distributes opaque MLS `KeyPackage`, `Proposal`, `Commit`, `Welcome`, and `PrivateMessage` ciphertext blobs.
- Atomically claims one-time KeyPackages using `SELECT ... FOR UPDATE SKIP LOCKED`.
- Enforces epoch monotonicity on `Commit` and application messages via row locks on `conversations`.
- Never stores plaintext messages, attachment encryption keys, or client private keys.
