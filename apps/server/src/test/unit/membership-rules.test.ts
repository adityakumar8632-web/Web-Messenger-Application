import { describe, expect, it } from 'vitest';
import {
  assertCapacityAvailable,
  canManageConversationMembers,
} from '../../modules/conversations/conversation-membership.service.js';
import { canManageOrgMembers } from '../../modules/organizations/organizations.service.js';
import { ErrorCodes } from '../../shared/errors/error-codes.js';

describe('Conversation & organization membership rules', () => {
  it('allows adding up to the 100th active member and rejects the 101st', () => {
    expect(() => assertCapacityAvailable(99, 100)).not.toThrow();
    expect(() => assertCapacityAvailable(100, 100)).toThrowError(
      expect.objectContaining({ code: ErrorCodes.CONVERSATION_MEMBER_LIMIT_REACHED })
    );
    // Even if maxMembers > 100 were passed, product hard limit 100 still applies
    expect(() => assertCapacityAvailable(100, 250)).toThrowError(
      expect.objectContaining({ code: ErrorCodes.CONVERSATION_MEMBER_LIMIT_REACHED })
    );
  });

  it('enforces role management permissions', () => {
    expect(canManageConversationMembers('owner')).toBe(true);
    expect(canManageConversationMembers('admin')).toBe(true);
    expect(canManageConversationMembers('member')).toBe(false);
    expect(canManageOrgMembers('owner')).toBe(true);
    expect(canManageOrgMembers('admin')).toBe(true);
    expect(canManageOrgMembers('member')).toBe(false);
  });
});
