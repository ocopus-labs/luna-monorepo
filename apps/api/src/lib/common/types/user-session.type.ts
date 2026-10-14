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
    /** When this session was created (sign-in time; remote-approval re-auth). */
    createdAt?: Date | string;
    /** The device a native session is bound to (TAURI-03); null for a browser. */
    deviceId?: string | null;
  };
}
