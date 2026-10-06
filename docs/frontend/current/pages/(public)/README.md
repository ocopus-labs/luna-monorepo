# (public) pages

Marketing pages plus anonymous-facing tracking and display screens. The group layout wraps pages in the public header and footer, and passes `data.user` (`locals.user ?? null`) to the header, which shows a dashboard/account menu or sign-in links. The `display/` sub-layout renders children bare, without the header and footer.

**Cross-cutting bug (`hooks.server.ts`):** only `/`, `/pricing`, `/about` and `/order*` are treated as anonymous. Every other page here falls through to the protected branch and **redirects anonymous visitors to `/login?returnTo=…`**: `/blog`, `/contact`, `/integrations`, `/privacy`, `/terms`, `/display/[slug]`, `/delivery/track/[token]` and `/waitlist/track/[token]`. That makes the public display board, delivery tracking and waitlist tracking unusable for customers. Signed-in non-admins on these pages are also bounced to `/maintenance` during maintenance. In the rebuild, all of these must be anonymous routes. Route guards are covered in [global/](../../global/).

| Page | Route | One line |
|---|---|---|
| [landing](page.md) | `/` | Static marketing home with register, pricing and contact CTAs. Signed-in users are redirected to `/dashboard` or `/admin`. |
| [about](about/page.md) | `/about` | Static company story, milestones and values. |
| [blog](blog/page.md) | `/blog` | Static list of 3 placeholder posts (no post pages). |
| [contact](contact/page.md) | `/contact` | Contact form. **Fake submit: nothing is sent.** |
| [integrations](integrations/page.md) | `/integrations` | Static catalogue of integrations with live/coming badges. |
| [pricing](pricing/page.md) | `/pricing` | Tier cards from `GET /subscription/plans` merged with `lib/config/pricing.ts`, plus modules, a comparison table and FAQ. |
| [privacy](privacy/page.md) | `/privacy` | Static privacy policy. |
| [terms](terms/page.md) | `/terms` | Static terms of service. |
| [delivery/track/[token]](delivery/track/[token]/page.md) | `/delivery/track/:token` | Customer delivery tracker (status steps, driver, address). Manual refresh only. |
| [display/[slug]](display/[slug]/page.md) | `/display/:slug` | Public "preparing / ready" order board (socket `join:display` + `display:changed`, with a 10s poll fallback). |
| [waitlist/track/[token]](waitlist/track/[token]/page.md) | `/waitlist/track/:token` | Customer waitlist position, polled every 15s. |
