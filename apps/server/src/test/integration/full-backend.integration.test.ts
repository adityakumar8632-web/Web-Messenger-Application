import crypto from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { eq } from 'drizzle-orm';
import { sessions, verificationTokens } from '../../infrastructure/database/schema/index.js';
import { io as createSocketClient } from 'socket.io-client';
import { buildApp, type BuiltApp } from '../../app.js';
import { parseEnv } from '../../config/env.js';
import { createDatabaseClient, type DatabaseClient } from '../../infrastructure/database/client.js';

const testDatabaseUrl = process.env['TEST_DATABASE_URL'];
const describeWithDb = testDatabaseUrl ? describe : describe.skip;

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

describeWithDb('Full Backend Integration, Concurrency & Security Suite (PostgreSQL)', () => {
  let database: DatabaseClient;
  let runtime: BuiltApp;
  let baseUrl: string;

  beforeAll(async () => {
    const env = parseEnv({
      NODE_ENV: 'test',
      HOST: '127.0.0.1',
      PORT: '3001',
      LOG_LEVEL: 'silent',
      DATABASE_URL: testDatabaseUrl,
      APP_ORIGIN: 'http://localhost:3000',
      CORS_ALLOWED_ORIGINS: 'http://localhost:3000',
      JWT_ACCESS_SECRET: 'integration_jwt_secret_must_be_at_least_32_chars_long',
      COOKIE_SECRET: 'integration_cookie_secret_must_be_at_least_32_chars',
      STORAGE_PROVIDER: 'memory',
      EMAIL_PROVIDER: 'noop',
      RATE_LIMIT_MAX: '1000',
      AUTH_RATE_LIMIT_MAX: '1000',
      METRICS_AUTH_TOKEN: 'integration_metrics_token_1234567890_abcdef',
    });

    database = createDatabaseClient(env);
    const migrationsFolder = path.resolve(__dirname, '../../infrastructure/database/migrations');
    await migrate(database.db, { migrationsFolder });

    runtime = await buildApp({
      env,
      database,
      enableRealtime: true,
      enableOutboxWorker: false,
    });

    const address = await runtime.app.listen({ host: '127.0.0.1', port: 0 });
    baseUrl = address;
  });

  afterAll(async () => {
    await runtime.close();
    await database.close();
  });

  async function registerUser(prefix: string) {
    const email = `${prefix}.${crypto.randomUUID()}@example.com`;
    const res = await runtime.app.inject({
      method: 'POST',
      url: '/api/v1/auth/register',
      payload: {
        email,
        displayName: `User ${prefix}`,
        password: 'CorrectHorseBatteryStaple!2026',
        deviceLabel: 'Test Browser',
        identityPublicKey: Buffer.alloc(32, 7).toString('base64'),
      },
    });
    expect(res.statusCode).toBe(201);
    return { body: res.json(), cookies: res.cookies };
  }

  
  it('allows only one concurrent refresh-token rotation and revokes the token family on reuse', async () => {
    const reg = await registerUser('concurrent-refresh');
    const originalCookie = reg.cookies.find((c) => c.name === 'gc_refresh_token');

    expect(originalCookie).toBeDefined();

    const refreshRequest = () =>
      runtime.app.inject({
        method: 'POST',
        url: '/api/v1/auth/refresh',
        headers: { 'x-csrf-protected': '1' },
        cookies: { gc_refresh_token: originalCookie!.value },
      });

    // Both requests deliberately use the same original refresh token.
    const results = await Promise.all([
      refreshRequest(),
      refreshRequest(),
    ]);

    const successes = results.filter((result) => result.statusCode === 200);
    const failures = results.filter((result) => result.statusCode === 401);

    expect(successes).toHaveLength(1);
    expect(failures).toHaveLength(1);
    expect(failures[0]!.json().error.code).toBe('REFRESH_TOKEN_REUSE_DETECTED');

    // The losing request must have revoked the entire token family,
    // including the replacement created by the winning request.
    const replacementCookie = successes[0]!.cookies.find(
      (cookie) => cookie.name === 'gc_refresh_token'
    );

    expect(replacementCookie).toBeDefined();

    const revokedFamilyCheck = await runtime.app.inject({
      method: 'POST',
      url: '/api/v1/auth/refresh',
      headers: { 'x-csrf-protected': '1' },
      cookies: { gc_refresh_token: replacementCookie!.value },
    });

    expect(revokedFamilyCheck.statusCode).toBe(401);
  });

  it('rejects authenticated requests when the associated session has expired', async () => {
    const reg = await registerUser('expired-session');

    // Confirm the newly registered session initially works.
    const validRequest = await runtime.app.inject({
      method: 'GET',
      url: '/api/v1/auth/sessions',
      headers: {
        authorization: `Bearer ${reg.body.accessToken}`,
      },
    });

    expect(validRequest.statusCode).toBe(200);

    // Expire the session directly in the test database.
    await database.db
      .update(sessions)
      .set({
        expiresAt: new Date(Date.now() - 60_000),
      })
      .where(eq(sessions.id, reg.body.sessionId));

    // The JWT itself is still valid, but its associated session is expired.
    const expiredRequest = await runtime.app.inject({
      method: 'GET',
      url: '/api/v1/auth/sessions',
      headers: {
        authorization: `Bearer ${reg.body.accessToken}`,
      },
    });

    expect(expiredRequest.statusCode).toBe(401);
    expect(expiredRequest.json().error.code).toBe('SESSION_REVOKED');

    it('allows only one concurrent email-verification token consumption', async () => {
      const reg = await registerUser('email-token-race');

      const rawToken = crypto.randomBytes(32).toString('hex');
      const tokenHash = crypto.createHash('sha256').update(rawToken).digest('hex');

      await database.db.insert(verificationTokens).values({
        userId: reg.body.user.id,
        purpose: 'email_verify',
        tokenHash,
        expiresAt: new Date(Date.now() + 60_000),
      });

      const verifyRequest = () =>
        runtime.app.inject({
          method: 'POST',
          url: '/api/v1/auth/verify-email',
          payload: { token: rawToken },
        });

      const results = await Promise.all([
        verifyRequest(),
        verifyRequest(),
      ]);

      expect(results.filter((r) => r.statusCode === 200)).toHaveLength(1);
      expect(results.filter((r) => r.statusCode === 400)).toHaveLength(1);
    });

    it('allows only one concurrent password-reset token consumption', async () => {
      const reg = await registerUser('password-token-race');

      const rawToken = crypto.randomBytes(32).toString('hex');
      const tokenHash = crypto.createHash('sha256').update(rawToken).digest('hex');

      await database.db.insert(verificationTokens).values({
        userId: reg.body.user.id,
        purpose: 'password_reset',
        tokenHash,
        expiresAt: new Date(Date.now() + 60_000),
      });

      const passwords = [
        'NewPassword-A-2026!',
        'NewPassword-B-2026!',
      ];

      const resetResults = await Promise.all(
        passwords.map((newPassword) =>
          runtime.app.inject({
            method: 'POST',
            url: '/api/v1/auth/password-reset/complete',
            payload: {
              token: rawToken,
              newPassword,
            },
          })
        )
      );

      expect(resetResults.filter((r) => r.statusCode === 200)).toHaveLength(1);
      expect(resetResults.filter((r) => r.statusCode === 400)).toHaveLength(1);

      // Confirm that only the password from the successful request works.
      const successfulIndex = resetResults.findIndex((r) => r.statusCode === 200);
      expect(successfulIndex).not.toBe(-1);

      const winningPassword = passwords[successfulIndex]!;
      const losingPassword = passwords[1 - successfulIndex]!;

      const winningLogin = await runtime.app.inject({
        method: 'POST',
        url: '/api/v1/auth/login',
        payload: {
          email: reg.body.user.email,
          password: winningPassword,
          deviceId: reg.body.device.id,
        },
      });

      expect(winningLogin.statusCode).toBe(200);

      const losingLogin = await runtime.app.inject({
        method: 'POST',
        url: '/api/v1/auth/login',
        payload: {
          email: reg.body.user.email,
          password: losingPassword,
          deviceId: reg.body.device.id,
        },
      });

      expect(losingLogin.statusCode).toBe(401);
    });

  });

  it('prevents cross-organization IDOR and enforces atomic MLS KeyPackage claims & idempotent messaging', async () => {
    const alice = await registerUser('alice');
    const bob = await registerUser('bob');
    const eve = await registerUser('eve');

    // Alice creates Org
    const orgRes = await runtime.app.inject({
      method: 'POST',
      url: '/api/v1/organizations',
      headers: { authorization: `Bearer ${alice.body.accessToken}` },
      payload: { name: 'Acme Corp', slug: `acme-${crypto.randomUUID().slice(0, 8)}` },
    });
    expect(orgRes.statusCode).toBe(201);
    const orgId = orgRes.json().organization.id;

    // Eve (not in org) cannot view Org (IDOR prevention)
    const idorOrg = await runtime.app.inject({
      method: 'GET',
      url: `/api/v1/organizations/${orgId}`,
      headers: { authorization: `Bearer ${eve.body.accessToken}` },
    });
    expect(idorOrg.statusCode).toBe(404);

    // Invite & add Bob to Org
    const invRes = await runtime.app.inject({
      method: 'POST',
      url: `/api/v1/organizations/${orgId}/invitations`,
      headers: { authorization: `Bearer ${alice.body.accessToken}` },
      payload: { email: bob.body.user.email, role: 'member' },
    });
    expect(invRes.statusCode).toBe(201);
    const invId = invRes.json().invitation.id;

    const acceptOrg = await runtime.app.inject({
      method: 'POST',
      url: `/api/v1/organizations/invitations/${invId}/respond`,
      headers: { authorization: `Bearer ${bob.body.accessToken}` },
      payload: { accept: true },
    });
    expect(acceptOrg.statusCode).toBe(200);

    // Bob publishes 2 MLS KeyPackages
    const future = new Date(Date.now() + 86_400_000).toISOString();
    const kpBlob = Buffer.alloc(64, 0xcd).toString('base64');
    const kpRes = await runtime.app.inject({
      method: 'POST',
      url: '/api/v1/encryption/key-packages',
      headers: { authorization: `Bearer ${bob.body.accessToken}` },
      payload: {
        packages: [
          {
            keyPackageRef: crypto.randomBytes(16).toString('hex'),
            cipherSuite: 'MLS_128_DHKEMX25519_AES128GCM_SHA256_Ed25519',
            keyPackageBlob: kpBlob,
            expiresAt: future,
          },
          {
            keyPackageRef: crypto.randomBytes(16).toString('hex'),
            cipherSuite: 'MLS_128_DHKEMX25519_AES128GCM_SHA256_Ed25519',
            keyPackageBlob: kpBlob,
            expiresAt: future,
          },
        ],
      },
    });
    expect(kpRes.statusCode).toBe(201);

    // Eve is outside Bob's organization and must not consume his KeyPackages.
    const unauthorizedClaim = await runtime.app.inject({
      method: 'POST',
      url: '/api/v1/encryption/key-packages/claim',
      headers: { authorization: `Bearer ${eve.body.accessToken}` },
      payload: { targetUserId: bob.body.user.id },
    });

    expect(unauthorizedClaim.statusCode).toBe(403);
    expect(unauthorizedClaim.json().error.code).toBe('FORBIDDEN');

    // 3 concurrent claims against 2 KeyPackages -> exactly 2 succeed, 1 gets 404
    const claimResults = await Promise.all(
      [1, 2, 3].map(() =>
        runtime.app.inject({
          method: 'POST',
          url: '/api/v1/encryption/key-packages/claim',
          headers: { authorization: `Bearer ${alice.body.accessToken}` },
          payload: { targetUserId: bob.body.user.id },
        })
      )
    );
    const claimSuccesses = claimResults.filter((r) => r.statusCode === 200);
    const claimFailures = claimResults.filter((r) => r.statusCode === 404);
    expect(claimSuccesses.length).toBe(2);
    expect(claimFailures.length).toBe(1);

    // Create group conversation
    const convRes = await runtime.app.inject({
      method: 'POST',
      url: '/api/v1/conversations',
      headers: { authorization: `Bearer ${alice.body.accessToken}` },
      payload: {
        organizationId: orgId,
        type: 'group',
        title: 'Engineering',
        initialMemberUserIds: [bob.body.user.id],
      },
    });
    expect(convRes.statusCode).toBe(201);
    const conversationId = convRes.json().conversation.id;

    // Send encrypted message twice with same clientMessageId -> idempotent
    const clientMessageId = crypto.randomUUID();
    const ciphertextBlob = Buffer.alloc(48, 0xee).toString('base64');

    const msg1 = await runtime.app.inject({
      method: 'POST',
      url: `/api/v1/conversations/${conversationId}/messages`,
      headers: { authorization: `Bearer ${alice.body.accessToken}` },
      payload: { clientMessageId, mlsEpoch: 0, ciphertextBlob },
    });
    expect(msg1.statusCode).toBe(201);

    const msg2 = await runtime.app.inject({
      method: 'POST',
      url: `/api/v1/conversations/${conversationId}/messages`,
      headers: { authorization: `Bearer ${alice.body.accessToken}` },
      payload: { clientMessageId, mlsEpoch: 0, ciphertextBlob },
    });
    expect(msg2.statusCode).toBe(200);
    expect(msg2.json().deduplicated).toBe(true);
    expect(msg2.json().message.id).toBe(msg1.json().message.id);

    // Reconnect sync recovers message
    const syncRes = await runtime.app.inject({
      method: 'GET',
      url: `/api/v1/conversations/${conversationId}/messages/sync?afterSequence=0`,
      headers: { authorization: `Bearer ${bob.body.accessToken}` },
    });
    expect(syncRes.statusCode).toBe(200);
    expect(syncRes.json().messages).toHaveLength(1);


    // Create another conversation shared by Alice and Bob.
    const secondConvRes = await runtime.app.inject({
      method: 'POST',
      url: '/api/v1/conversations',
      headers: { authorization: `Bearer ${alice.body.accessToken}` },
      payload: {
        organizationId: orgId,
        type: 'group',
        title: 'Another Conversation',
        initialMemberUserIds: [bob.body.user.id],
      },
    });

    expect(secondConvRes.statusCode).toBe(201);
    const secondConversationId = secondConvRes.json().conversation.id;

    // Bob must not submit a receipt for a message from a different conversation.
    const mismatchedReceipt = await runtime.app.inject({
      method: 'POST',
      url: `/api/v1/conversations/${secondConversationId}/messages/${msg1.json().message.id}/receipt`,
      headers: { authorization: `Bearer ${bob.body.accessToken}` },
      payload: { status: 'read' },
    });

    expect(mismatchedReceipt.statusCode).toBe(404);
    expect(mismatchedReceipt.json().error.code).toBe('RESOURCE_NOT_FOUND');

    // A legitimate receipt for the original conversation must still succeed.
    const validReceipt = await runtime.app.inject({
      method: 'POST',
      url: `/api/v1/conversations/${conversationId}/messages/${msg1.json().message.id}/receipt`,
      headers: { authorization: `Bearer ${bob.body.accessToken}` },
      payload: { status: 'read' },
    });

    expect(validReceipt.statusCode).toBe(200);
    expect(validReceipt.json().updated).toBe(true);


    // Realtime auth & unauthorized room join rejection
    const unauthSocket = createSocketClient(baseUrl, { transports: ['websocket'], autoConnect: true });
    await new Promise<void>((resolve) => {
      unauthSocket.on('connect_error', () => {
        unauthSocket.close();
        resolve();
      });
    });

    const eveSocket = createSocketClient(baseUrl, {
      transports: ['websocket'],
      auth: { token: eve.body.accessToken },
    });
    await new Promise<void>((resolve, reject) => {
      eveSocket.on('connect', () => {
        eveSocket.emit('conversation:join', { conversationId }, (ack: { ok: boolean }) => {
          expect(ack.ok).toBe(false);
          eveSocket.close();
          resolve();
        });
      });
      eveSocket.on('connect_error', reject);
    });
  });
});
