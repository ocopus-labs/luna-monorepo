/**
 * Better Auth endpoints that must not be reachable over HTTP.
 *
 * The admin plugin stays installed because its session hook is what refuses a
 * banned user at sign-in (and lifts a ban whose `banExpires` has passed). Its
 * own HTTP endpoints are a second, unaudited admin surface that skips
 * everything `/api/v1/admin/*` does — session revocation, access-cache
 * invalidation (`invalidateUserAccess`), audit rows — so a ban through
 * `/api/auth/admin/ban-user` left the user's cached business access working
 * (R2-L2). They are disabled; platform admin goes through `AdminController`.
 *
 * Paths are relative to the auth `basePath` (`/api/auth`), which is how
 * Better Auth's `disabledPaths` matches them (it answers 404). The frontend
 * does not use the admin client.
 */
export const DISABLED_AUTH_PATHS: string[] = [
  '/admin/ban-user',
  '/admin/unban-user',
  '/admin/set-role',
  '/admin/create-user',
  '/admin/update-user',
  '/admin/remove-user',
  '/admin/get-user',
  '/admin/list-users',
  '/admin/list-user-sessions',
  '/admin/revoke-user-session',
  '/admin/revoke-user-sessions',
  '/admin/set-user-password',
  '/admin/impersonate-user',
  '/admin/stop-impersonating',
  '/admin/has-permission',
];
