# order-online pages

The online storefront for takeaway and delivery. It is anonymous at the route level: `hooks.server.ts` passes `/order*` through without a staff session or maintenance check. Customer identity is a **separate Better Auth instance** at `/api/customer-auth` (`lib/customer-auth.ts`: `customerAuthClient` with the `phoneNumberClient` plugin, plus `useCustomerSession`, `customerSignIn`, `customerSignOut` and `customerPhoneNumber.sendOtp/verify`). `[slug]/+layout.svelte` is a bare wrapper.

| Page | Route | One line |
|---|---|---|
| [[slug]](%5Bslug%5D/page.md) | `/order-online/:slug` | Storefront menu: order type (takeaway or delivery), modifiers, a cart in localStorage, a minimum-order check, and customer sign-in. |
| [[slug]/checkout](%5Bslug%5D/checkout/page.md) | `/order-online/:slug/checkout` | Optional sign-in-first gate and phone OTP gate, details and address, coupon preview, then Stripe, Razorpay or cash. Razorpay verify is persisted and retried. |
| [[slug]/account](%5Bslug%5D/account/page.md) | `/order-online/:slug/account` | Customer account: profile, addresses, loyalty, order history with reorder and reviews, sessions. **Data export and delete are missing.** |

**Storage keys (all scoped by slug):**

| Key | Storage | Written by | Read by | Purpose |
|---|---|---|---|---|
| `online-cart:${slug}` | localStorage | storefront, account reorder | storefront, checkout | Cart. Survives the Google OAuth redirect. |
| `online-order-type:${slug}` | localStorage | storefront | storefront, checkout | `takeaway` or `delivery` |
| `online-config:${slug}` | sessionStorage | storefront | checkout (fallback only) | Config cache |
| `online-pending-razorpay:${slug}` | sessionStorage | checkout | checkout | The Razorpay handler response, kept until verify succeeds or is definitively rejected |
| `online-pending-{order-id,tracking-token,order-number,prep-time,order-cart,order-type,payment-method}:${slug}` | sessionStorage | checkout | checkout | Lets the success screen resume after the Stripe 3DS redirect or a Razorpay reload |

Known customer-flow backend findings are in `docs/api-audit/flows/03-online-ordering-customers.md`, with status in `docs/api-audit/FIX-LOG.md`.
- **Fixed:** CUS-01 (C4), CUS-02 (C3), CUS-03 (C2), and the loyalty and coupon set CUS-10/11/12/18/22/23.
- **In the payments rework:** CUS-04/05/09 and the suspended storefront (M4).
- **Queued:** CUS-06/07/08/13/14/15/16.
