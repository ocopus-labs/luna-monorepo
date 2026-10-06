# Auth and session

There are two separate identity systems: staff (Better Auth at `/api/auth`) and end customers (a second Better Auth instance at `/api/customer-auth`). Paths are relative to `frontend/src/`.

## 1. Auth clients

| Client | File | Base | Plugins | Exports |
|---|---|---|---|---|
| Staff | `lib/auth.ts:6-10` | `PUBLIC_API_BASE` with `/api(/vN)` stripped (default `http://localhost:3000`), so it calls `{origin}/api/auth/*` with `credentials: 'include'` | `emailOTPClient`, `dodopaymentsClient` (Dodo billing), `twoFactorClient()` **with no options** | `signIn`, `signUp`, `signOut`, `useSession`, `emailOtp`, `dodopayments`, `changePassword`, `listSessions`, `revokeSessions`, `revokeOtherSessions`, `twoFactor` |
| Customer | `lib/customer-auth.ts:5-16` | `PUBLIC_CUSTOMER_AUTH_BASE` without its `/api/customer-auth` suffix, falling back to the `PUBLIC_API_BASE` origin. `basePath: '/api/customer-auth'` | `phoneNumberClient` | `customerSignIn` (incl. `.social`), `customerSignOut`, `useCustomerSession`, `customerPhoneNumber.sendOtp/verify` (`:28-34`, an untyped cast) |

Both `useSession` atoms are Svelte-coupled (`better-auth/svelte`).

## 2. SSR session

| Piece | Behaviour |
|---|---|
| `lib/auth.server.ts:17-44` `getSession(headers)` | `GET {origin}/api/auth/get-session`, forwarding only the `cookie` header. Returns `null` on non-2xx, on a body with no `session`, or on a network error, so **an API outage looks like "logged out"** and redirects to `/login`. |
| `hooks.server.ts:70-95` | Calls it once per non-anonymous request and fills `locals.session` and `locals.user` (`user.role` is the platform role: `super_admin`, `franchise_owner`, `user`…). See [app-shell.md](app-shell.md) §1 for routing. |
| `hooks.server.ts:120-128` `handleFetch` | Forwards the browser cookie to `PUBLIC_API_BASE` requests during SSR. |
| Customer SSR | Only `order-online/[slug]/account/+layout.server.ts:5-29` checks a customer session (`/api/customer-auth/get-session`). No session → 302 to checkout. |

## 3. 401 handling and `returnTo`

| Source | Behaviour |
|---|---|
| Server navigation without a session | 307 `/login?returnTo=<path+query>` (`hooks.server.ts:89-91`, `(protected)/+layout.server.ts:6`). `/franchise*` redirects to `/login` **without** `returnTo` (`franchise/+layout.server.ts:9`). The admin and dashboard layouts drop the query string (`url.pathname` only). |
| Client API 401 (`lib/api/client.ts:34-38`) | Clears the GET cache, then `location.href = /login?returnTo=<path+query>&reason=session-expired`. **This applies to every client, including customer calls.** A customer endpoint that returns 401 (for example `listAddresses()` from `order-online/[slug]/checkout/+page.svelte:233` for a guest, or the account components) sends the shopper to the **staff** login page. |
| `reason=session-expired` | Set but **never read** by `(auth)/login/+page.svelte`, so no message is shown. |
| Login `returnTo` | `redirectTo = searchParams.get('returnTo') \|\| '/dashboard'` (`login/+page.svelte:19`). It is **not validated** as same-origin. It's passed to `goto()`, as `callbackURL`, and concatenated into the Google `callbackURL` as `${PUBLIC_FRONTEND_URL}${redirectTo}` (`:346-349`). The rebuild must allow only relative paths. |

## 4. Login, registration and email verification (global aspects)

| Flow | Behaviour (pages are documented under `pages/(auth)/`) |
|---|---|
| Email/password | `signIn.email({email,password,callbackURL})`. On success: `super_admin` → `/admin`, otherwise `goto(redirectTo)` (`login/+page.svelte:96-101`). An error whose message contains "email" and "verified" switches to the inline OTP flow (`emailOtp.sendVerificationOtp` / `verifyEmail`). |
| Google | `authClient.signIn.social({provider:'google'})`, on both login and register. |
| Register | `signUp.email({..., callbackURL:'/dashboard'})` → `goto('/verify-email?email=')` (`register/+page.svelte:46-59`). |
| Banned | `(auth)/+layout.server.ts:7` doesn't redirect a banned user away from the auth pages. Beyond that, banning is server-side. |

## 5. Two-factor authentication

| Aspect | Behaviour |
|---|---|
| Challenge detection | `login/+page.svelte:75-86` shows the TOTP screen only when `result.error` has code `TWO_FACTOR_REQUIRED` or a message about "two factor"/"2fa". |
| **Bug** | Better Auth 1.6.23 does **not** return an error for a 2FA user. Sign-in **succeeds** with `data.twoFactorRedirect: true` (`node_modules/better-auth/dist/plugins/two-factor/index.mjs:271`). The client plugin only acts on that when `onTwoFactorRedirect` or `twoFactorPage` is configured (`.../two-factor/client.mjs:27-34`), and `lib/auth.ts:9` configures neither. The page then toasts "Login successful", calls `goto(redirectTo)`, hooks finds no session, and the user lands back on `/login`. **2FA users can't sign in.** |
| Verify | `twoFactor.verifyTotp({code})` with a 6-digit code (`login/+page.svelte:113-126`). There's no backup-code or OTP path at login. |
| Enrol / disable | `dashboard/security/+page.svelte:165-215`: `twoFactor.enable({password})` → QR → `verifyTotp`; `twoFactor.disable({password})`. |

## 6. Session listing and revocation (staff)

From `dashboard/security/+page.svelte`:

| Action | Call |
|---|---|
| Current session id | `authClient.getSession()` (`:65`) |
| List sessions | `listSessions()` (`:115`) |
| Revoke one | `authClient.revokeSession({ token })` (`:129`) |
| Revoke all others | `revokeOtherSessions()` (`:146`) |
| Change password | `changePassword({..., revokeOtherSessions: bool})` (`:87-90`) |

Customer sessions: `GET /customer-auth/me/sessions` and `POST /customer-auth/me/sessions/:id/revoke` (`lib/api/customer-me.ts:125-130`, `SessionList.svelte`).

## 7. Logout

| Where | Steps |
|---|---|
| Staff (`nav-user.svelte:61-77`) | Remove sessionStorage `business-setup-progress` (never written anywhere, so dead), `clearApiCache()`, `caches.delete('api-cache')` (the SW runtime cache), `signOut()`, toast, `goto('/login')`. **Not cleared:** the SW `sveltekit-data-cache` (1 h of server-load JSON), the IndexedDB `restaurantpro-offline` (queued orders and menu snapshots), the assistant store, or the per-business localStorage and sessionStorage keys ([client-storage.md](client-storage.md)). |
| Public header (`public-header.svelte:38`) | `signOut()` only. The GET cache isn't cleared. |
| Customer (`order-online/[slug]/account/+page.svelte:106-110`) | `customerSignOut()` |

## 8. Impersonation

| Step | Behaviour |
|---|---|
| Start | Admin user list, admin user detail and admin business detail call `impersonateUser(id)` → `POST /admin/users/:id/impersonate` (`lib/api/admin.ts:808-813`). Then a hard `location.href = '/dashboard'` (`admin/users/+page.svelte:104-107`). The backend saves the admin token in the `admin_session_token` cookie and swaps the session cookie, both `httpOnly`, 1 h (`backend/src/modules/admin/admin.controller.ts:718-733`). |
| Banner | `components/global/impersonation-banner.svelte`, mounted in the `[business]`, dashboard, franchise and admin layouts. It detects impersonation with `document.cookie.includes('admin_session_token')` (`:14`). **That cookie is `httpOnly` and lives on the API origin, so the check is always false and the banner never shows.** The rebuild needs a server-provided flag, such as the session's `impersonatedBy` or a field in the context. |
| Stop | `stopImpersonation()` → `POST /admin/impersonate/stop`. This endpoint is anonymous and authenticated by the `admin_session_token` cookie (`admin.controller.ts:748-790`). On success: toast, then hard `location.href = '/admin/users'`. |
| Cache hygiene | Neither start nor stop clears the GET cache. Both rely on the full page reload instead. |

## Must fix in the rebuild

| ID | Priority | Problem today | Required behaviour | Source |
|---|---|---|---|---|
| `GLOBAL-AUTH-AND-SESSION-MF-01` | P0 | Every API 401, including customer endpoints, redirects to the staff `/login` | Separate 401 policy per client: staff calls go to `/login?returnTo=`; customer calls go to the storefront sign-in or stay in a guest state | `client.ts:34-38`; `order-online/[slug]/checkout/+page.svelte:233` |
| `GLOBAL-AUTH-AND-SESSION-MF-02` | P0 | `returnTo` is not validated and feeds `goto`, `callbackURL` and the Google callback (open redirect) | Accept only same-origin relative paths starting with a single `/`; otherwise `/dashboard` | `login/+page.svelte:19,346-349` |
| `GLOBAL-AUTH-AND-SESSION-MF-03` | P0 | 2FA users cannot sign in: sign-in returns `twoFactorRedirect: true`, `twoFactorClient()` has no `onTwoFactorRedirect`, the page reports success and hooks bounce back to `/login` | Handle `data.twoFactorRedirect` and show the TOTP step; add a backup-code path | `lib/auth.ts:9`; `login/+page.svelte:75-86` |
| `GLOBAL-AUTH-AND-SESSION-MF-04` | P0 | Impersonation banner sniffs an `httpOnly` cookie on the API origin, so it never shows | Impersonation state comes from the server (session `impersonatedBy` or a context field); banner and stop action always visible | `impersonation-banner.svelte:15` |
| `GLOBAL-AUTH-AND-SESSION-MF-05` | P0 | Logout leaves IndexedDB (queued orders, priced menu), `sveltekit-data-cache`, per-business keys and the assistant store | Logout clears the GET cache, every SW cache, IndexedDB `restaurantpro-offline` (after warning about unsynced orders), per-user storage keys and in-memory stores | `nav-user.svelte:61-77` |
| `GLOBAL-AUTH-AND-SESSION-MF-06` | P1 | Public-header logout only calls `signOut()` | One logout routine everywhere | `public-header.svelte:38` |
| `GLOBAL-AUTH-AND-SESSION-MF-07` | P1 | `reason=session-expired` is never read | Login explains the expired session | `login/+page.svelte` |
| `GLOBAL-AUTH-AND-SESSION-MF-08` | P1 | Impersonation start and stop clear no caches | Clear every client cache on identity switch | `admin/users/+page.svelte:104-107` |

## Should add

| ID | Priority | Capability | Backend support | Source |
|---|---|---|---|---|
| `GLOBAL-AUTH-AND-SESSION-SA-01` | P1 | Customer sessions list and revoke in the storefront account | existing `GET /customer-auth/me/sessions`, `POST /customer-auth/me/sessions/:id/revoke` | §6 |
| `GLOBAL-AUTH-AND-SESSION-SA-02` | P1 | Banned-account state on auth pages | existing (Better Auth `banned`) | `(auth)/+layout.server.ts:7` |
