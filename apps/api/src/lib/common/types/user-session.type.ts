export interface UserSession {
  user: {
    id: string;
    email: string;
    name?: string;
    role?: string;
    twoFactorEnabled?: boolean | null;
  };
  /** Better Auth's session row; present on every authenticated request. */
  session?: {
    id: string;
    expiresAt?: Date | string;
    /** Set on a support (impersonation) session: the admin's user id. */
    impersonatedBy?: string | null;
  };
}
