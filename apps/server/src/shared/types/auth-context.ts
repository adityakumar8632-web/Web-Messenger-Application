export interface AuthenticatedActor {
  userId: string;
  deviceId: string;
  sessionId: string;
  emailVerified: boolean;
}
