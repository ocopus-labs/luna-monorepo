import { toApiError } from '@ocopus/contract';
import { DEFAULT_TIMEOUT_MS, apiUrl } from '../http/clients';

/**
 * Staff authentication against Better Auth at `/api/auth` (PRD 00 §5,
 * PRD 01). Better Auth is mounted on Express outside the Nest pipeline, so
 * these endpoints are not in the OpenAPI contract; this is a thin, typed REST
 * wrapper over the handful of endpoints the shell needs. Errors are thrown as
 * the contract's `ApiError` (Better Auth bodies carry `code` and `message`).
 *
 * The customer identity (`/api/customer-auth`) is a separate system and gets
 * its own wrapper in PRD 06; nothing here may be used on storefront routes.
 */

export const STAFF_AUTH_BASE_PATH = '/api/auth';

export interface StaffUser {
  readonly id: string;
  readonly email: string;
  readonly name: string;
  readonly image?: string | null;
  readonly emailVerified: boolean;
  /** Platform role (`user`, `super_admin`, …), from the admin plugin. */
  readonly role?: string | null;
  readonly banned?: boolean | null;
  readonly twoFactorEnabled?: boolean | null;
}

export interface StaffSessionInfo {
  readonly id: string;
  readonly expiresAt: string;
  /** Set while an admin impersonates this user (admin plugin). */
  readonly impersonatedBy?: string | null;
}

export interface StaffSession {
  readonly user: StaffUser;
  readonly session: StaffSessionInfo;
}

export type EmailSignInResult =
  | { readonly kind: 'signed-in'; readonly user: StaffUser }
  /** Better Auth `twoFactorRedirect: true`: show the second-factor step (`FND-FR-24`). */
  | { readonly kind: 'two-factor' };

export interface StaffAuthOptions {
  /** API origin (`PUBLIC_API_BASE`); `''` = same origin. */
  baseUrl: string;
  fetch?: typeof fetch;
  /** Extra headers, e.g. the forwarded `cookie` during SSR. */
  headers?: Record<string, string>;
}

export interface StaffAuth {
  getSession(): Promise<StaffSession | null>;
  signInEmail(input: {
    email: string;
    password: string;
    rememberMe?: boolean;
    callbackURL?: string;
  }): Promise<EmailSignInResult>;
  /** Returns the provider URL to navigate to. */
  signInSocial(input: {
    provider: 'google';
    callbackURL: string;
    errorCallbackURL?: string;
  }): Promise<{ url: string }>;
  /** Second factor after `two-factor` (Better Auth `twoFactor` plugin, TOTP). */
  verifyTotp(input: { code: string; trustDevice?: boolean }): Promise<{ user: StaffUser }>;
  /** Second factor with a single-use backup code (`AUTH-FR-02`). */
  verifyBackupCode(input: { code: string; trustDevice?: boolean }): Promise<{ user: StaffUser }>;
  /**
   * Create an account (`AUTH-FR-08`). Email verification is required, so no
   * session is created; the API also answers a duplicate email the same way
   * (no enumeration) unless it reports `USER_ALREADY_EXISTS*`.
   */
  signUpEmail(input: { name: string; email: string; password: string }): Promise<void>;
  /** Email a 6-digit code (`type` per Better Auth emailOTP). */
  sendVerificationOtp(input: {
    email: string;
    type: 'email-verification' | 'forget-password';
  }): Promise<void>;
  /**
   * Verify an email address with its code (`AUTH-FR-05`, `-11`). The API
   * signs the user in on success; the signed-in user is returned (null if
   * the server didn't start a session).
   */
  verifyEmailOtp(input: { email: string; otp: string }): Promise<StaffUser | null>;
  /**
   * Where an old emailed verification link (`?token=`) is completed: the
   * API's `GET /api/auth/verify-email`, which redirects to `callbackURL`.
   */
  verifyEmailLinkUrl(token: string, callbackURL: string): string;
  /** Step 1 of the email-OTP reset (`AUTH-FR-12`). */
  requestPasswordReset(input: { email: string }): Promise<void>;
  /** Step 2 of the email-OTP reset (`AUTH-FR-12`). */
  resetPassword(input: { email: string; otp: string; password: string }): Promise<void>;
  signOut(): Promise<void>;
}

export function createStaffAuth(options: StaffAuthOptions): StaffAuth {
  const doFetch = options.fetch ?? fetch;
  const url = (path: string) => apiUrl(options.baseUrl, `${STAFF_AUTH_BASE_PATH}${path}`);

  async function call<T>(method: 'GET' | 'POST', path: string, body?: unknown): Promise<T> {
    const response = await doFetch(url(path), {
      method,
      credentials: 'include',
      cache: 'no-store',
      signal: AbortSignal.timeout(DEFAULT_TIMEOUT_MS),
      headers: {
        accept: 'application/json',
        ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
        ...options.headers,
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    const text = await response.text();
    let parsed: unknown = null;
    if (text) {
      try {
        parsed = JSON.parse(text);
      } catch {
        parsed = text;
      }
    }
    if (!response.ok) throw toApiError(response, parsed);
    return parsed as T;
  }

  return {
    async getSession() {
      const result = await call<StaffSession | null>('GET', '/get-session');
      return result && typeof result === 'object' && 'user' in result ? result : null;
    },
    async signInEmail(input) {
      const result = await call<{ twoFactorRedirect?: boolean; user?: StaffUser }>(
        'POST',
        '/sign-in/email',
        input,
      );
      if (result?.twoFactorRedirect) return { kind: 'two-factor' };
      if (!result?.user) throw new Error('Sign-in returned no user');
      return { kind: 'signed-in', user: result.user };
    },
    async signInSocial(input) {
      const result = await call<{ url?: string }>('POST', '/sign-in/social', input);
      if (!result?.url) throw new Error('Sign-in returned no provider URL');
      return { url: result.url };
    },
    async verifyTotp(input) {
      const result = await call<{ user?: StaffUser }>('POST', '/two-factor/verify-totp', input);
      if (!result?.user) throw new Error('Verification returned no user');
      return { user: result.user };
    },
    async verifyBackupCode(input) {
      const result = await call<{ user?: StaffUser }>(
        'POST',
        '/two-factor/verify-backup-code',
        input,
      );
      if (!result?.user) throw new Error('Verification returned no user');
      return { user: result.user };
    },
    async signUpEmail(input) {
      await call('POST', '/sign-up/email', input);
    },
    async sendVerificationOtp(input) {
      await call('POST', '/email-otp/send-verification-otp', input);
    },
    async verifyEmailOtp(input) {
      const result = await call<{ token?: string | null; user?: StaffUser } | null>(
        'POST',
        '/email-otp/verify-email',
        input,
      );
      return result?.token && result.user ? result.user : null;
    },
    verifyEmailLinkUrl(token, callbackURL) {
      const params = new URLSearchParams({ token, callbackURL });
      return `${url('/verify-email')}?${params.toString()}`;
    },
    async requestPasswordReset(input) {
      await call('POST', '/forget-password/email-otp', input);
    },
    async resetPassword(input) {
      await call('POST', '/email-otp/reset-password', input);
    },
    async signOut() {
      await call('POST', '/sign-out', {});
    },
  };
}
