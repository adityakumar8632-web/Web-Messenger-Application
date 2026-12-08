
  /**
   * Atomically claims a single one-time MLS KeyPackage for a target user/device.
   * The claimant and target must share an active organization membership.
   * SELECT ... FOR UPDATE SKIP LOCKED prevents double-claiming under concurrency.
   */
  public async claimKeyPackage(input: {
    claimantUserId: string;
    claimantDeviceId: string;
    targetUserId: string;
    targetDeviceId?: string;
    requestId: string;
  }) {
    const claimed = await this.db.transaction(async (tx) => {
      // Enforce tenant isolation before accessing the target user's packages.
      const membershipResult = await tx.execute(sql`
        SELECT EXISTS (
          SELECT 1
          FROM organization_members claimant_members
          INNER JOIN organization_members target_members
            ON target_members.organization_id = claimant_members.organization_id
          WHERE claimant_members.user_id = ${input.claimantUserId}
            AND target_members.user_id = ${input.targetUserId}
            AND claimant_members.status = 'active'
            AND target_members.status = 'active'
        ) AS is_authorized
      `);

      const isAuthorized = (
        membershipResult.rows[0] as { is_authorized: boolean } | undefined
      )?.is_authorized ?? false;

      if (!isAuthorized) {
        throw new AppError({
          code: ErrorCodes.FORBIDDEN,
          statusCode: 403,
          message: 'You are not authorized to claim KeyPackages for this user.',
        });
      }

      const deviceCondition = input.targetDeviceId
        ? sql`AND kp.device_id = ${input.targetDeviceId}`
        : sql``;

      // Recheck organization membership in the package query to prevent
      // a membership-removal race between authorization and package selection.
      const result = await tx.execute(sql`
        SELECT
          kp.id,
          kp.user_id,
          kp.device_id,
          kp.key_package_ref,
          kp.cipher_suite,
          kp.key_package_blob,
          kp.expires_at
        FROM mls_key_packages kp
        INNER JOIN devices d ON d.id = kp.device_id
        WHERE kp.user_id = ${input.targetUserId}
          ${deviceCondition}
          AND kp.status = 'available'
          AND kp.expires_at > NOW()
          AND d.revoked_at IS NULL
          AND EXISTS (
            SELECT 1
            FROM organization_members claimant_members
            INNER JOIN organization_members target_members
              ON target_members.organization_id = claimant_members.organization_id
            WHERE claimant_members.user_id = ${input.claimantUserId}
              AND target_members.user_id = kp.user_id
              AND claimant_members.status = 'active'
              AND target_members.status = 'active'
          )
        ORDER BY kp.created_at ASC
        LIMIT 1
        FOR UPDATE OF kp SKIP LOCKED
      `);

      const row = result.rows[0] as
        | {
            id: string;
            user_id: string;
            device_id: string;
            key_package_ref: string;
            cipher_suite: string;
            key_package_blob: string;
            expires_at: string;
          }
        | undefined;

      if (!row) {
        throw new AppError({
          code: ErrorCodes.KEY_PACKAGE_UNAVAILABLE,
          statusCode: 404,
          message: 'No available one-time MLS KeyPackage found for the target user/device.',
        });
      }

      await tx
        .update(mlsKeyPackages)
        .set({
          status: 'claimed',
          claimedByUserId: input.claimantUserId,
          claimedAt: new Date(),
        })
        .where(eq(mlsKeyPackages.id, row.id));

      return {
        id: row.id,
        userId: row.user_id,
        deviceId: row.device_id,
        keyPackageRef: row.key_package_ref,
        cipherSuite: row.cipher_suite,
        keyPackageBlob: row.key_package_blob,
        expiresAt: row.expires_at,
      };
    });

    await this.auditService.record({
      actorUserId: input.claimantUserId,
      actorDeviceId: input.claimantDeviceId,
      action: 'encryption.key_package_claimed',
      targetType: 'mls_key_package',
      targetId: claimed.id,
      metadata: { targetUserId: claimed.userId, targetDeviceId: claimed.deviceId },
      requestId: input.requestId,
    });

    return claimed;
  }
