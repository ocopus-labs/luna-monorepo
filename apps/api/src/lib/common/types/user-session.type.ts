export interface UserSession {
  user: {
    id: string;
    email: string;
    name?: string;
    role?: string;
  };
  /** Better Auth's session row; present on every authenticated request. */
  session?: {
    id: string;
    expiresAt?: Date | string;
  };
}
