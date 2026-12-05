# End-to-End Encryption (E2EE) Architecture & Limitations

## Protocol Choice: Messaging Layer Security (MLS, RFC 9420)
- **Cipher Suite Default:** `MLS_128_DHKEMX25519_AES128GCM_SHA256_Ed25519`
- **Recommended Web Client Implementation:** `ts-mls` (pure TypeScript RFC 9420 implementation for browsers) or OpenMLS compiled to WebAssembly (`openmls` Rust crate). Because the server is an untrusted Delivery Service (DS) and Authentication Service (AS) coordinator, **all MLS cryptographic state transitions, key generation, tree ratcheting, and AEAD encryption/decryption occur exclusively in the browser client**.

## Trust Boundary
The backend **cannot** read message plaintext, attachment plaintext, or client private keys:
1. Device private signing keys and MLS LeafNode secrets never leave the browser (IndexedDB / WebCrypto non-extractable keys).
2. `mls_key_packages` stores only public one-time KeyPackages and atomically marks them `claimed` (`FOR UPDATE SKIP LOCKED`) when another member adds that device.
3. `mls_protocol_messages` stores opaque `proposal`, `commit`, and `welcome` blobs. Commits are serialized per conversation with row locking (`FOR UPDATE`) and strict `expectedEpoch` validation to prevent split-brain forks.
4. `messages.ciphertext_blob` stores opaque base64 MLS `PrivateMessage` wire envelopes.
5. `attachments` stores only client-encrypted ciphertext in private S3 buckets; attachment symmetric keys and nonces are sent exclusively inside the encrypted MLS application message.

## Membership Changes & History Semantics
- **Adding a member:** Existing member claims the new member's device KeyPackage(s), generates an MLS `Commit` + `Welcome`, submits them to advance `mls_epoch`, and the new member joins at the new epoch. New members do **not** receive historical epoch keys.
- **Removing a member:** Removing a member evicts their sockets immediately and prevents future API/Socket access; an active member must submit a corresponding MLS `Remove` + `Commit` to rotate group secrets so future ciphertext is cryptographically inaccessible to the removed member.
- **Lost Device Recovery:** No server-side master recovery key exists. Revoking a lost device invalidates its sessions and unused KeyPackages; remaining trusted devices must commit an MLS `Remove` for the revoked device.

## Honest Limitations & Metadata Exposure
- **Visible Metadata:** The server observes user/device IDs, organization and conversation membership, timestamps, message ordering (`sequence`), ciphertext byte lengths, and attachment sizes/access times.
- **No Server-Side Search / Malware Scanning:** Plaintext search and server-side antivirus scanning are intentionally impossible without breaking E2EE. Clients may perform local indexed search on decrypted messages.
- **Server-Side MLS Wire Parsing:** In this release, the backend validates base64 framing, size bounds, epoch monotonicity, and sender authentication rather than running a full server-side MLS parser. Malformed ciphertext is rejected by receiving MLS clients.
