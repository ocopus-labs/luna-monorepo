# (auth) pages

Staff (Better Auth) sign-in and account recovery. The group layout (`(auth)/+layout.server.ts`) redirects a signed-in, non-banned user to `/admin` (super admin) or `/dashboard`. In practice `hooks.server.ts` does this first. The group `+error.svelte` shows the status and message with a "Back to Login" action.

| Page | Route | One line |
|---|---|---|
| [login](login/page.md) | `/login` | Email/password sign-in, with a TOTP 2FA challenge, an inline email-OTP verification fallback, and Google. |
| [register](register/page.md) | `/register` | Create a staff account (name, email, password) or continue with Google. Goes on to `/verify-email`. |
| [forget-password](forget-password/page.md) | `/forget-password` | Request a password-reset link. **Broken: it calls a Better Auth endpoint that doesn't exist.** |
| [reset-password](reset-password/page.md) | `/reset-password?token=` | Set a new password from a reset token. |
| [verify-email](verify-email/page.md) | `/verify-email?email=` | Enter the 6-digit email-verification OTP, with a resend that has a 60s cooldown. |

`/forgot-password` has no page. `(auth)/forgot-password/+page.server.ts` only issues a **301 to `/forget-password`**, so it is an alias, not a duplicate. The rebuild should keep one canonical spelling (`/forgot-password`) and redirect the other.

Session handling, Better Auth client setup and route guards: see [global/](../../global/).
