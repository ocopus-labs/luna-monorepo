/**
 * Central error-code registry: every machine-readable `code` the API emits.
 *
 * HTTP errors carry it in the body (`AllExceptionsFilter` passes `code`
 * through: `{ statusCode, message[], error, code }`); socket acks carry it as
 * `{ ok: false, code, message }`; a few status endpoints return it in a 200
 * body. Clients switch on `code`, never on `message`.
 *
 * `apps/api/src/lib/common/error-codes.spec.ts` greps the API source and fails
 * when a thrown code is missing here, so adding a code means adding a row.
 *
 * `httpStatus` is the status the code is sent with; `null` means it is not an
 * HTTP error (socket ack or a field in a successful response).
 */

export type ErrorArea =
  | "request"
  | "auth"
  | "account"
  | "business"
  | "team"
  | "franchise"
  | "access"
  | "billing"
  | "rate-limit"
  | "orders"
  | "catalog"
  | "tables"
  | "payments"
  | "refunds"
  | "finance"
  | "inventory"
  | "customer"
  | "assistant"
  | "notifications"
  | "devices"
  | "socket";

export interface ErrorCodeInfo {
  readonly httpStatus: number | null;
  readonly area: ErrorArea;
  readonly description: string;
}

export const ERROR_CODES = {
  // ── Request / auth ───────────────────────────────────────────────────
  BAD_REQUEST: {
    httpStatus: 400,
    area: "request",
    description: "Generic invalid request (assistant tool-approval payloads).",
  },
  INVALID_BUSINESS_ID: {
    httpStatus: 400,
    area: "request",
    description:
      "The businessId path parameter is not a valid id (also a socket ack).",
  },
  INVALID_DATE: {
    httpStatus: 400,
    area: "request",
    description:
      "A list date filter is not a YYYY-MM-DD calendar day, or asOf is not an instant.",
  },
  INVALID_DATE_RANGE: {
    httpStatus: 400,
    area: "request",
    description:
      "A list date range starts after it ends, or covers more days than the read allows (`details` = {maxDays}, platform admin daily charts).",
  },
  INVALID_SORT: {
    httpStatus: 400,
    area: "request",
    description: "A list sort key is not in that list’s allowlist.",
  },
  UNAUTHENTICATED: {
    httpStatus: 401,
    area: "auth",
    description:
      "No valid session on a business-scoped route (also a socket ack).",
  },
  FORBIDDEN: {
    httpStatus: 403,
    area: "auth",
    description:
      "Caller may not act on the resource (assistant session; socket room join).",
  },

  // ── Account (the signed-in user's own space) ─────────────────────────
  ACCOUNT_OWNS_BUSINESSES: {
    httpStatus: 409,
    area: "account",
    description:
      "Account deletion refused: the user owns a business that is not deleted, or founded an active franchise (BE-12). `details.businesses` and `details.franchises` list `{ id, name, slug }`; transfer or delete them first.",
  },
  DEFAULT_BUSINESS_NOT_ACCESSIBLE: {
    httpStatus: 400,
    area: "account",
    description:
      "Preferences `defaultBusinessId` is not a business the user can open (BE-36).",
  },
  IMAGE_REQUIRED: {
    httpStatus: 400,
    area: "account",
    description: "Image upload with no `file` part (BE-CAT-02).",
  },
  IMAGE_TOO_LARGE: {
    httpStatus: 413,
    area: "account",
    description: "Image upload over 5 MB (BE-CAT-02). `details.maxBytes`.",
  },
  IMAGE_TYPE_NOT_ALLOWED: {
    httpStatus: 415,
    area: "account",
    description:
      "Image upload that is not JPEG, PNG or WebP, judged by the file bytes, not the declared type (BE-CAT-02). `details.allowed`.",
  },

  // ── Business context ─────────────────────────────────────────────────
  BUSINESS_NOT_FOUND: {
    httpStatus: 404,
    area: "business",
    description: "The business does not exist (or was hard-deleted).",
  },
  BUSINESS_SUSPENDED: {
    httpStatus: 403,
    area: "business",
    description:
      "The business is suspended; only @AllowInactiveBusiness routes respond.",
  },
  BUSINESS_DELETED: {
    httpStatus: 403,
    area: "business",
    description:
      "The business is deleted (closing, or erased); only @AllowInactiveBusiness and, while closing, @AllowClosingBusiness routes respond.",
  },
  BUSINESS_NOT_CLOSING: {
    httpStatus: 409,
    area: "business",
    description:
      "Restore was asked for a business that is not being closed (compliance PR-3).",
  },
  BUSINESS_CLOSING_ENDED: {
    httpStatus: 409,
    area: "business",
    description:
      "The closing period has ended (guest data erased or due to be); the business cannot be restored.",
  },
  BUSINESS_CLOSED_BY_ADMIN: {
    httpStatus: 403,
    area: "business",
    description: "An admin closed the business; only an admin can restore it.",
  },
  BUSINESS_ACCESS_DENIED: {
    httpStatus: 403,
    area: "business",
    description:
      "The caller has no active membership in the business, or the slug matches no business (one code for both, so existence is not confirmed).",
  },
  ADMIN_IMPERSONATION_REQUIRED: {
    httpStatus: 403,
    area: "business",
    description:
      "A platform admin with no membership opened a business; admins open businesses through impersonation.",
  },
  ROLE_REQUIRED: {
    httpStatus: 403,
    area: "access",
    description:
      "The caller's business role is not allowed on this route (@BusinessRoles or a service role check). `details.requiredRoles` lists the allowed roles.",
  },
  PERMISSION_REQUIRED: {
    httpStatus: 403,
    area: "access",
    description:
      "The caller lacks a permission the route requires (@RequirePermission). `details.requiredPermissions` lists the missing ones.",
  },

  // ── Team ─────────────────────────────────────────────────────────────
  TEAM_SELF_EDIT: {
    httpStatus: 403,
    area: "team",
    description:
      "A member may not change their own role, status or permissions.",
  },
  TEAM_TARGET_SENIOR: {
    httpStatus: 403,
    area: "team",
    description: "The target member ranks at or above the caller.",
  },
  TEAM_OWNER_REQUIRED: {
    httpStatus: 403,
    area: "team",
    description: "Only an owner may change a manager or owner.",
  },
  TEAM_ROLE_ESCALATION: {
    httpStatus: 403,
    area: "team",
    description: "The caller tried to assign a role above their own.",
  },
  TEAM_PERMISSION_ESCALATION: {
    httpStatus: 403,
    area: "team",
    description:
      "Granted permissions exceed the caller's effective permissions.",
  },
  TEAM_FRANCHISE_OUTRANKS: {
    httpStatus: 403,
    area: "team",
    description: "The member's franchise role outranks a location-level edit.",
  },
  TEAM_OWNER_FIXED: {
    httpStatus: 403,
    area: "team",
    description:
      "An owner's permissions can't be narrowed; change their role instead.",
  },
  LAST_OWNER: {
    httpStatus: 403,
    area: "team",
    description:
      "The last active owner of a business cannot be demoted or removed.",
  },
  PLAN_LIMIT_REACHED: {
    httpStatus: 403,
    area: "billing",
    description:
      "A per-business plan limit is reached: team seats (invite or accept, BE-TEAM-01) or orders this IST month (counted in the order transaction, BE-PA-08). `details: {metric: teamMembers|ordersPerMonth, limit, used, businessId}`; online and QR orders get no details.",
  },
  TEAM_ALREADY_MEMBER: {
    httpStatus: 409,
    area: "team",
    description:
      "The invited email (or the accepting account) is already on this team.",
  },
  TEAM_INVITATION_EXISTS: {
    httpStatus: 409,
    area: "team",
    description:
      "A pending invitation for this email already exists here; resend it instead. `details.invitationId`.",
  },
  INVITATION_NOT_FOUND: {
    httpStatus: 404,
    area: "team",
    description:
      "No invitation for this link (wrong, superseded by a resend, or another business's).",
  },
  INVITATION_EXPIRED: {
    httpStatus: 410,
    area: "team",
    description:
      "The invitation is past its expiry (7 days); ask for a new one.",
  },
  INVITATION_CANCELLED: {
    httpStatus: 410,
    area: "team",
    description: "The invitation was cancelled by the business.",
  },
  INVITATION_ACCEPTED: {
    httpStatus: 409,
    area: "team",
    description: "The invitation was already accepted.",
  },
  INVITATION_NOT_PENDING: {
    httpStatus: 409,
    area: "team",
    description: "Resend or cancel on an invitation that is no longer pending.",
  },
  INVITATION_EMAIL_MISMATCH: {
    httpStatus: 403,
    area: "team",
    description: "The signed-in account's email is not the invited email.",
  },
  INVITATION_EMAIL_UNVERIFIED: {
    httpStatus: 403,
    area: "team",
    description:
      "The signed-in account's email is not verified yet; verify it, then accept.",
  },
  TEAM_NO_MEMBERSHIP: {
    httpStatus: 403,
    area: "team",
    description:
      "The caller has no direct membership here (franchise access only), so cannot leave or clock in.",
  },

  // ── Time clock ───────────────────────────────────────────────────────
  SHIFT_ALREADY_OPEN: {
    httpStatus: 409,
    area: "team",
    description:
      "Clock-in while a clock shift is already open (double tap; BE-TEAM-12).",
  },
  NO_OPEN_SHIFT: {
    httpStatus: 409,
    area: "team",
    description:
      "Clock-out with no open clock shift (already clocked out; BE-TEAM-12).",
  },
  CLOCK_SELF_CORRECTION: {
    httpStatus: 403,
    area: "team",
    description:
      "A manager may not correct their own clock entry (BE-TEAM-15).",
  },
  CLOCK_CORRECTION_INVALID: {
    httpStatus: 400,
    area: "team",
    description:
      "A corrected clock entry must end after it starts, not in the future, and within 24 hours (BE-TEAM-15).",
  },
  CLOCK_SHIFT_OPEN: {
    httpStatus: 409,
    area: "team",
    description:
      "Correcting an open clock shift needs a clock-out time (or the member clocks out themselves).",
  },
  // ── Rota and leave (scheduling) ──────────────────────────────────────
  SHIFT_MEMBER_INVALID: {
    httpStatus: 400,
    area: "team",
    description:
      "The rostered member is not an active member of this business (BE-TEAM-19; also per row in bulk).",
  },
  SHIFT_CONFLICT: {
    httpStatus: 409,
    area: "team",
    description:
      "The shift overlaps the member's other shifts (BE-TEAM-20). `details.conflicts: [{shiftId, date, startTime, endTime}]`.",
  },
  SHIFT_ZERO_LENGTH: {
    httpStatus: 400,
    area: "team",
    description:
      "A shift (or template) needs a start and an end: start equals end (BE-TEAM-21).",
  },
  SHIFT_BREAK_TOO_LONG: {
    httpStatus: 400,
    area: "team",
    description: "The break is not shorter than the shift (BE-TEAM-21).",
  },
  SHIFT_NOT_EDITABLE: {
    httpStatus: 409,
    area: "team",
    description:
      "The shift is cancelled and can no longer be changed (BE-TEAM-23).",
  },
  LEAVE_NOT_PENDING: {
    httpStatus: 409,
    area: "team",
    description:
      "Approve, reject or cancel on a leave request that is no longer pending (BE-TEAM-25).",
  },
  LEAVE_SELF_APPROVAL: {
    httpStatus: 403,
    area: "team",
    description:
      "Nobody approves or rejects their own leave request (BE-TEAM-25).",
  },
  MANAGER_PIN_WEAK: {
    httpStatus: 400,
    area: "team",
    description:
      "The PIN is too predictable (repeated or sequential digits; BE-TEAM-28).",
  },

  // ── Franchise ────────────────────────────────────────────────────────
  LAST_FRANCHISE_OWNER: {
    httpStatus: 403,
    area: "franchise",
    description:
      "The last active franchise owner cannot be demoted or removed.",
  },
  FOUNDING_OWNER_REQUIRED: {
    httpStatus: 403,
    area: "franchise",
    description: "Only the founding owner (Franchise.ownerId) may do this.",
  },
  FOUNDING_OWNER_PROTECTED: {
    httpStatus: 403,
    area: "franchise",
    description: "The founding owner cannot be removed or demoted.",
  },
  FRANCHISE_ACCESS_DENIED: {
    httpStatus: 403,
    area: "franchise",
    description: "The caller has no active membership in the franchise.",
  },
  FRANCHISE_INACTIVE: {
    httpStatus: 403,
    area: "franchise",
    description: "The franchise is not active.",
  },
  FRANCHISE_OUTLET_SCOPE_INVALID: {
    httpStatus: 400,
    area: "franchise",
    description:
      "An area manager's outlets must be live outlets of the franchise, and only an area manager has an outlet scope (RX-34).",
  },
  FEATURE_UNAVAILABLE: {
    httpStatus: 409,
    area: "franchise",
    description:
      "The feature is switched off until it is rebuilt (franchise menu and settings pushes until the central-menu PR F7). `details.feature` names it.",
  },

  // ── Platform billing (per business, platform-admin brief §12.1) ──────
  ALREADY_SUBSCRIBED: {
    httpStatus: 409,
    area: "billing",
    description:
      "The business already has a paid (Dodo or Razorpay) plan, or an approved AutoPay that starts later: change the plan instead of a second checkout (BE-PA-09).",
  },
  CHECKOUT_IN_PROGRESS: {
    httpStatus: 409,
    area: "billing",
    description:
      "A checkout for this business started in the last 30 minutes for another plan (or is being confirmed); finish it or wait.",
  },
  PLAN_NOT_PURCHASABLE: {
    httpStatus: 400,
    area: "billing",
    description:
      "The plan is Free, archived, private, has no payment product (Dodo product or Razorpay plan id) for the interval, or the interval is yearly while yearly billing is off.",
  },
  NO_PAID_SUBSCRIPTION: {
    httpStatus: 409,
    area: "billing",
    description:
      "The action needs a paid (Dodo) subscription the business does not have; start a checkout instead.",
  },
  PAYMENT_PAST_DUE: {
    httpStatus: 409,
    area: "billing",
    description:
      "Plan changes are paused while a payment is past due or on hold; update the payment method first.",
  },
  CANCEL_SCHEDULED: {
    httpStatus: 409,
    area: "billing",
    description: "The plan is set to cancel; resume it before changing it.",
  },
  SAME_PLAN: {
    httpStatus: 400,
    area: "billing",
    description:
      "The business is already on (or already scheduled for) that plan (BE-PA-41).",
  },
  NO_SCHEDULED_CHANGE: {
    httpStatus: 400,
    area: "billing",
    description: "There is no scheduled downgrade or cancellation to undo.",
  },
  NO_BILLING_ACCOUNT: {
    httpStatus: 400,
    area: "billing",
    description:
      "No Dodo customer exists yet, so the billing portal cannot open.",
  },
  BILLING_PROVIDER_ERROR: {
    httpStatus: 502,
    area: "billing",
    description:
      "The billing gateway (Dodo or Razorpay) refused or failed the call; nothing changed locally. Safe to retry.",
  },
  BILLING_DETAILS_INVALID: {
    httpStatus: 400,
    area: "billing",
    description:
      "GSTIN, billing state, address or pincode failed validation (state required; with a GSTIN the state must match it and the address is required). `details.field` names it.",
  },
  NOT_BILLING_PAYER: {
    httpStatus: 403,
    area: "billing",
    description:
      "The paid plan is billed to another account (previous owner, franchisee); only that payer can change it or open its portal.",
  },
  PLAN_ALREADY_MOVED: {
    httpStatus: 409,
    area: "billing",
    description:
      "The migrated plan has already been moved to another business once.",
  },
  CHECKOUT_NOT_FOUND: {
    httpStatus: 404,
    area: "billing",
    description:
      "The Razorpay subscription in a checkout confirmation is not one this business started (billing-razorpay BE-RZP-06).",
  },
  CHECKOUT_SIGNATURE_INVALID: {
    httpStatus: 400,
    area: "billing",
    description:
      "The Checkout.js handler signature didn't verify. Nothing changes: billing state moves only on Razorpay's webhook or our own fetch (BE-RZP-06).",
  },
  BILLING_CHANGE_UNAVAILABLE: {
    httpStatus: 409,
    area: "billing",
    description:
      "Plan changes, cancel and resume for Razorpay (AutoPay) plans open in billing phase C; until then they go through support. `details.gateway` names the gateway.",
  },
  METRICS_AT_INVALID: {
    httpStatus: 400,
    area: "billing",
    description: "A platform metrics `at` that is not an ISO date-time.",
  },
  BILLING_DRIFT_NOT_FOUND: {
    httpStatus: 404,
    area: "billing",
    description: "No reconcile finding with that id.",
  },
  BILLING_DRIFT_CLOSED: {
    httpStatus: 409,
    area: "billing",
    description:
      "The reconcile finding is already closed (cleared by a later run or acknowledged).",
  },
  RECONCILE_RUNNING: {
    httpStatus: 409,
    area: "billing",
    description: "A Dodo reconcile run is already in progress.",
  },
  REASON_HAS_CONTACT_DETAILS: {
    httpStatus: 400,
    area: "request",
    description:
      "An admin reason that carries an email or phone number; reasons go on the audit trail.",
  },
  PLAN_YEARLY_PRICE_INVALID: {
    httpStatus: 400,
    area: "billing",
    description:
      "A yearly price must be above zero and at most twelve monthly prices (BE-PA-37).",
  },
  ANNOUNCEMENT_TARGET_INVALID: {
    httpStatus: 400,
    area: "request",
    description:
      "An announcement target that needs plans names none, or names a plan that does not exist (BE-PA-33).",
  },
  ENDPOINT_RETIRED: {
    httpStatus: 410,
    area: "request",
    description:
      "The route is retired. `details.replacement` names the route to use.",
  },

  // ── Platform admin (platform-admin brief §8) ─────────────────────────
  ROLE_CHANGE_SELF: {
    httpStatus: 400,
    area: "account",
    description: "An admin cannot change their own platform role (BE-PA-03).",
  },
  LAST_SUPER_ADMIN: {
    httpStatus: 409,
    area: "account",
    description: "Demoting the last super admin is refused (BE-PA-03).",
  },
  NEW_OWNER_INVALID: {
    httpStatus: 400,
    area: "business",
    description:
      "The ownership-transfer target does not exist or is banned (BE-PA-25).",
  },
  EMAIL_TAKEN: {
    httpStatus: 409,
    area: "account",
    description:
      "Another account already uses that email (admin profile edit).",
  },
  WEBHOOK_IN_FLIGHT: {
    httpStatus: 409,
    area: "billing",
    description:
      "The webhook event is being processed right now; retry it in a moment.",
  },
  ADMIN_TWO_FACTOR_REQUIRED: {
    httpStatus: 403,
    area: "auth",
    description:
      "A super admin must turn on two-step verification before using the admin console (D15).",
  },
  STEP_UP_REQUIRED: {
    httpStatus: 403,
    area: "auth",
    description:
      "The action needs a 2FA code entered in the last 15 minutes (step-up, D15): `POST /admin/step-up`, then retry. RX-35: joining a brand or accepting an outlet transfer takes the code in its own body (`twoFactorCode`) when the caller has 2FA on.",
  },
  STEP_UP_INVALID: {
    httpStatus: 400,
    area: "auth",
    description: "The step-up 2FA or backup code was wrong or already used.",
  },
  INCIDENT_INVALID: {
    httpStatus: 400,
    area: "request",
    description:
      "A breach-register change was refused (compliance PR-6): confirmed before detected, an unknown business id, closing without closure notes, clearing a required time, or notifying owners with no affected business.",
  },
  PRIVACY_REQUEST_NOT_FOUND: {
    httpStatus: 404,
    area: "request",
    description:
      "No privacy request with that id (compliance PR-4), or none open for this business when a guest export or erase names one.",
  },
  PRIVACY_REQUEST_INVALID: {
    httpStatus: 400,
    area: "request",
    description:
      "A privacy-request change was refused: an unknown status or resolution, closing without a resolution, or reopening a closed request.",
  },
  PRIVACY_REQUEST_LIMIT: {
    httpStatus: 429,
    area: "rate-limit",
    description:
      "Too many privacy requests from this email address today; try again tomorrow or write to the grievance officer.",
  },
  PRIVACY_CODE_INVALID: {
    httpStatus: 400,
    area: "request",
    description:
      "The email code for a privacy request is wrong. The body says how many tries are left.",
  },
  PRIVACY_CODE_EXPIRED: {
    httpStatus: 410,
    area: "request",
    description:
      "The email code for a privacy request expired or ran out of tries; send the form again.",
  },
  DATA_EXPORT_NOT_FOUND: {
    httpStatus: 404,
    area: "account",
    description:
      "No data export with that id for the signed-in user, or the link token is wrong.",
  },
  DATA_EXPORT_EXPIRED: {
    httpStatus: 410,
    area: "account",
    description:
      "The data export link expired and the file was deleted; request a new export.",
  },
  DATA_EXPORT_NOT_READY: {
    httpStatus: 409,
    area: "account",
    description:
      "The data export is still being prepared (or failed); the body carries its status.",
  },
  LEGAL_HOLD_INVALID: {
    httpStatus: 400,
    area: "request",
    description:
      "A legal hold must end in the future and within ten years, with a reason code.",
  },
  IMPERSONATION_READ_ONLY: {
    httpStatus: 403,
    area: "access",
    description:
      "A read-only support session can only read: every write is refused (D16).",
  },
  IMPERSONATION_BLOCKED: {
    httpStatus: 403,
    area: "access",
    description:
      "Money and credential routes (billing, payment credentials, refunds, API keys, password/2FA/sessions, account deletion) are never open to a support session (D16).",
  },
  IMPERSONATION_EXPIRED: {
    httpStatus: 403,
    area: "access",
    description:
      "The support session has run out; only stop and status still answer.",
  },
  IMPERSONATION_TARGET_INVALID: {
    httpStatus: 400,
    area: "access",
    description:
      "The user cannot be impersonated: a super admin, banned, pending deletion, or yourself.",
  },
  IMPERSONATION_ACTIVE: {
    httpStatus: 409,
    area: "access",
    description:
      "The admin already has an open support session; stop it first.",
  },
  NOT_IMPERSONATING: {
    httpStatus: 400,
    area: "access",
    description:
      "The current session is not a support (impersonation) session.",
  },
  MAINTENANCE: {
    httpStatus: 503,
    area: "request",
    description:
      "The platform is in maintenance (D17). The body carries `message` and `until`; super admins pass. Sockets are refused at the handshake with `connect_error` message `MAINTENANCE`.",
  },
  PLAN_FROZEN: {
    httpStatus: 409,
    area: "billing",
    description:
      "The plan has live or scheduled subscribers: price, currency, product and limits are frozen; create a new version instead (D22). `details.fields` lists them.",
  },
  PLAN_PRODUCT_INVALID: {
    httpStatus: 400,
    area: "billing",
    description:
      "The Dodo product id does not exist at Dodo, or is already used by another plan.",
  },
  PLAN_PROTECTED: {
    httpStatus: 409,
    area: "billing",
    description: "The Free plan and the trial plan cannot be archived.",
  },
  TRIAL_EXTENSION_INVALID: {
    httpStatus: 409,
    area: "billing",
    description:
      "A trial can be extended once, while trialing, to at most 30 days in total (§4 step 15). `details.reason` says which rule.",
  },
  COMP_INVALID: {
    httpStatus: 400,
    area: "billing",
    description:
      "An admin comp needs a plan and an end date in the future, at most a year away.",
  },
  FEATURE_GRANT_INVALID: {
    httpStatus: 400,
    area: "billing",
    description:
      "A feature grant needs a registry slug or a paid tier (`tier:PRO`), a source (grandfather, comp, addon) and, unless it is an add-on, an end date in the future at most two years away. `details.field` names the field (pricing v3 §2.2).",
  },
  FEATURE_GRANT_NOT_FOUND: {
    httpStatus: 404,
    area: "billing",
    description: "No feature grant with that id on this business.",
  },
  FEATURE_GRANT_ENDED: {
    httpStatus: 409,
    area: "billing",
    description: "The feature grant was already revoked or has expired.",
  },
  USER_DELETE_BLOCKED: {
    httpStatus: 409,
    area: "account",
    description:
      "The user owns businesses or pays for a live plan; transfer or cancel first (BE-PA-24). `details` counts them.",
  },

  // ── Feature and plan access ──────────────────────────────────────────
  FEATURE_DISABLED: {
    httpStatus: 403,
    area: "access",
    description:
      "The route's business feature (@RequireBusinessFeature) is not enabled.",
  },
  FEATURE_GRACE_READONLY: {
    httpStatus: 403,
    area: "access",
    description:
      "The feature is in its grace period: reads allowed, writes refused.",
  },
  PLAN_FEATURE_REQUIRED: {
    httpStatus: 403,
    area: "access",
    description:
      "The business's plan lacks API access (API keys). `feature` names it.",
  },
  FEATURE_NOT_IN_PLAN: {
    httpStatus: 403,
    area: "access",
    description:
      "The feature is on but this business's plan doesn't grant it (a plan grants, a toggle enables, D7). `details` = {feature, requiredTier}; owners link to billing.",
  },
  FEATURE_SLOTS_EXHAUSTED: {
    httpStatus: 403,
    area: "access",
    description:
      "Enabling the feature needs more extra-feature slots than the plan has. `details` carries `needed` and `available`.",
  },
  FEATURE_UNKNOWN: {
    httpStatus: 400,
    area: "access",
    description: "The feature slug is not in the feature registry.",
  },
  FEATURE_UNAVAILABLE_FOR_TYPE: {
    httpStatus: 400,
    area: "access",
    description:
      "The feature is not offered for this business type. `details` = {feature, businessType}.",
  },
  FEATURE_ALREADY_ENABLED: {
    httpStatus: 400,
    area: "access",
    description: "The feature is already on. Reload the features list.",
  },
  FEATURE_NOT_ENABLED: {
    httpStatus: 400,
    area: "access",
    description: "The feature is already off. Reload the features list.",
  },
  FEATURE_CORE: {
    httpStatus: 400,
    area: "access",
    description:
      "Core features of the business type are always on and cannot be turned off.",
  },
  FEATURE_SWAP_INVALID: {
    httpStatus: 400,
    area: "access",
    description:
      "A feature swap needs two different extra (non-core) features: one on, one off. `details.reason` says which rule failed.",
  },
  // `API_KEY_ROLE_REQUIRED` is retired (BE-KEY-11): the route guard always
  // answered first with `ROLE_REQUIRED`, and the service now throws that too.
  API_KEY_LIMIT_REACHED: {
    httpStatus: 409,
    area: "access",
    description:
      "The business already holds its limit of usable API keys (expired keys do not count, BE-KEY-04). `details.limit` is the cap.",
  },
  API_KEY_SCOPE_NOT_GRANTABLE: {
    httpStatus: 400,
    area: "access",
    description:
      "The key asks for scopes or permissions the caller cannot grant (their effective permissions; `destructive` is owners only). `details.refused` lists them.",
  },
  API_KEY_EXPIRY_INVALID: {
    httpStatus: 400,
    area: "access",
    description:
      "The key expiry is in the past, more than a year away, or (when changing an existing key) later than its current expiry (BE-KEY-14). `details` = {reason: past | too_far | later_than_current, maxDays}.",
  },
  API_KEY_NOT_FOUND: {
    httpStatus: 404,
    area: "access",
    description:
      "No usable key with that id here for this caller: another business, a manager asking about someone else's key, or a key already revoked.",
  },

  // ── Rate limiting ────────────────────────────────────────────────────
  RATE_LIMITED: {
    httpStatus: 429,
    area: "rate-limit",
    description:
      "Throttled; honour Retry-After (HTTP throttler and MCP limiter). Also a socket ack: socket message limits, and more than 10 `join:display` attempts a minute from one socket (BE-PUB-04).",
  },
  OTP_RATE_LIMITED: {
    httpStatus: 429,
    area: "rate-limit",
    description: "Too many customer OTP requests for this phone or IP.",
  },

  // ── Orders ───────────────────────────────────────────────────────────
  PAID_ORDER_EDIT_REQUIRES_MANAGER: {
    httpStatus: 403,
    area: "orders",
    description: "Editing an order that has payments needs a manager or above.",
  },
  DISCOUNT_REQUIRES_MANAGER: {
    httpStatus: 403,
    area: "orders",
    description: "Applying this discount needs a manager or above.",
  },
  MANAGER_PIN_INVALID: {
    httpStatus: 403,
    area: "orders",
    description:
      "Wrong manager PIN (also returned for an approver who has no PIN or is not a manager, so the route reveals nothing).",
  },
  MANAGER_PIN_LOCKED: {
    httpStatus: 403,
    area: "orders",
    description:
      "Too many wrong PINs; the PIN is locked. `details.lockedUntil` (ISO time).",
  },
  MANAGER_PIN_NOT_ALLOWED: {
    httpStatus: 403,
    area: "orders",
    description:
      "Only a manager or owner with a membership at this location can set a till PIN.",
  },
  MANAGER_APPROVAL_EXPIRED: {
    httpStatus: 403,
    area: "orders",
    description:
      "The managerApprovalToken is expired, already used, issued to another cashier, or for a different discount, action or order.",
  },
  MANAGER_APPROVAL_REQUIRED: {
    httpStatus: 403,
    area: "orders",
    description:
      "Below MANAGER, voiding a line the kitchen already has (`details.action: void_after_kot`) or cancelling an order the kitchen has or that has a payment (`cancel_order`) needs a manager’s approval (QA P1-7, `orderActionApproval`). Get a token from `POST …/manager-approvals` with that `action` and the `orderId`, then resend with `managerApprovalToken`.",
  },
  SPLIT_NOT_AVAILABLE: {
    httpStatus: 409,
    area: "payments",
    description:
      "Split bill (QA P2-1): the order already has a payment that is not part of a split, so the rest is paid as a normal payment.",
  },
  SPLIT_MODE_MISMATCH: {
    httpStatus: 409,
    area: "payments",
    description:
      "Split bill: an earlier split on this order used the other mode (equal / by item) or another number of equal parts.",
  },
  SPLIT_ALREADY_PAID: {
    httpStatus: 409,
    area: "payments",
    description:
      "Split bill: every part (equal) or every item (by item) of this order is already paid.",
  },
  SPLIT_LINES_INVALID: {
    httpStatus: 422,
    area: "payments",
    description:
      "Split bill by item: no line chosen, a line not on the order (or cancelled), or more of a line than is left to pay.",
  },
  INSTANT_SALE_TOTAL_MISMATCH: {
    httpStatus: 409,
    area: "payments",
    description:
      "ORD-3: an instant sale (`POST …/orders` with `settle`) whose payments don't add up to the server's bill exactly. Nothing was created. `details.expected` is the bill's total, `details.tendered` what was sent; re-price the cart and take the total.",
  },
  INSTANT_SALE_NOT_AVAILABLE: {
    httpStatus: 400,
    area: "payments",
    description:
      "ORD-3: `settle` on an order that can't be paid as it is created: a kitchen-flow type (dine-in, takeaway, delivery, online), an app order or an appointment checkout. Send the order, then take the payment.",
  },
  COUNTER_SALE_NEEDS_PAYMENT: {
    httpStatus: 400,
    area: "payments",
    description:
      "ORD-3: a `counter` order without `settle` in a food business (restaurant, cafe, bar, food truck), where a counter sale is only ever an instant sale (it skips the kitchen). Add the payment, or choose takeaway.",
  },
  SPLIT_BALANCE_MISMATCH: {
    httpStatus: 409,
    area: "payments",
    description:
      "Split bill: the amount sent is not this split’s share (`details.expected`), or the bill changed (a refund, a new round) so the shares no longer meet the balance due. Re-read the split and pay again, or pay the balance normally.",
  },
  MANAGER_APPROVAL_REQUEST_NOT_FOUND: {
    httpStatus: 404,
    area: "orders",
    description:
      "No remote approval request with that id at this business (or, on the till routes, it is not the caller’s own).",
  },
  MANAGER_APPROVAL_REQUEST_CLOSED: {
    httpStatus: 409,
    area: "orders",
    description:
      "The remote approval request was already decided, cancelled, claimed or has expired. `details.status` is where it stands.",
  },
  MANAGER_APPROVAL_REQUEST_LIMIT: {
    httpStatus: 429,
    area: "orders",
    description:
      "Too many open remote approval requests from this cashier, or this approver reached the daily cap of remote approvals.",
  },
  MANAGER_APPROVAL_SELF: {
    httpStatus: 403,
    area: "orders",
    description: "An approver cannot decide their own remote approval request.",
  },
  MANAGER_APPROVAL_ORDER_CLOSED: {
    httpStatus: 409,
    area: "orders",
    description:
      "The order a remote approval request is bound to is no longer open (paid, cancelled or deleted).",
  },
  MANAGER_APPROVAL_AMOUNT_EXCEEDED: {
    httpStatus: 403,
    area: "orders",
    description:
      "A remote approval carries the most it may take off (what the approver saw); the discount on this order is now worth more. Ask again.",
  },
  MANAGER_APPROVAL_NOT_MEMBER: {
    httpStatus: 403,
    area: "orders",
    description:
      "Remote approval needs an active manager or owner membership at this location (to approve, and still at claim time).",
  },
  REAUTH_REQUIRED: {
    httpStatus: 403,
    area: "auth",
    description:
      "Approving needs fresh re-authentication: a biometric-unlocked request from your own device, your password, or a sign-in within the last 5 minutes. `details.methods` lists what this request can use.",
  },
  REAUTH_FAILED: {
    httpStatus: 403,
    area: "auth",
    description: "The password given for re-authentication is not right.",
  },
  ORDER_APPROVAL_REQUIRES_MANAGER: {
    httpStatus: 403,
    area: "orders",
    description:
      "Accepting or rejecting a pending_approval order (accept/reject, or PATCH …/status from pending_approval) needs STAFF or above for a table-QR dine-in order and a manager or above for an online one (BE-29, BE-QR-04, `canDecidePendingOrder`). ACCOUNTANT never decides. The name is historical.",
  },
  ORDER_CHANGED: {
    httpStatus: 409,
    area: "orders",
    description:
      "The order changed since the client read it (`expectedUpdatedAt`, or a price that moved inside the transaction). Refresh and retry.",
  },
  ORDER_NUMBER_UNAVAILABLE: {
    httpStatus: 503,
    area: "orders",
    description:
      "Every try at a random order or payment number hit one already taken (CH-6b: the create retries a few times first; in practice never). Nothing was written; send the same request again. The offline sync path answers it `retry`.",
  },
  ORDER_ALREADY_DECIDED: {
    httpStatus: 409,
    area: "orders",
    description:
      "Accept/reject on an order that is no longer pending_approval: another manager decided first. `details.status` is its current status; refetch and drop it from the queue.",
  },
  ORDER_RECALL_REQUIRES_MANAGER: {
    httpStatus: 403,
    area: "orders",
    description:
      'Recalling a completed order (BE-ORD-08) needs a manager, or STAFF on the kitchen display (`source: "kds"`) of a business with the KDS on.',
  },
  ORDER_INVOICE_ISSUED: {
    httpStatus: 409,
    area: "orders",
    description:
      "The order's tax invoice is already issued (it was paid in full), so its lines, quantities, discounts and promotions can't change (GST: an issued invoice is never edited). More items go on a new order; money back goes through a refund (credit note). `details.invoiceNumber`.",
  },
  ORDER_RECALL_NOT_ALLOWED: {
    httpStatus: 409,
    area: "orders",
    description:
      "Only a completed order (with a completion time), or a kitchen-done (`serving`) one within the window of going out, can be recalled; a recalled completed order is completed again, never cancelled, item-cancelled or split. `details.status` is its current status; refetch.",
  },
  ORDER_MERGE_CURRENCY_MISMATCH: {
    httpStatus: 400,
    area: "orders",
    description:
      "The two orders are charged in different currencies, so they can't be merged. `details.sourceCurrency` / `details.targetCurrency`.",
  },
  ORDER_SPLIT_NOTHING_TO_MOVE: {
    httpStatus: 400,
    area: "orders",
    description:
      "Every line named in a split is cancelled: pick at least one line still on the bill.",
  },
  ORDER_UNPAID: {
    httpStatus: 409,
    area: "orders",
    description:
      'QA P0-1: closing (`completed`) a kitchen-done (`serving`) order that still has money due. Take the payment (paying it in full closes it), or a MANAGER+ closes it unpaid with `closeUnpaid: true`. A close request on an unpaid order still in the kitchen is not refused: it means "kitchen done" and moves it to `serving`.',
  },
  ORDER_CLOSE_UNPAID_REQUIRES_MANAGER: {
    httpStatus: 403,
    area: "orders",
    description:
      "QA P0-1: `closeUnpaid: true` (close an order with money still due) needs a MANAGER or above (offline: a manager’s own capture; a device-PIN approval does not cover it).",
  },
  ORDER_RECALL_WINDOW_PASSED: {
    httpStatus: 409,
    area: "orders",
    description:
      "The order was completed more than 10 minutes ago, so it can no longer be recalled. `details.completedAt`.",
  },
  ORDER_HAS_PAYMENTS: {
    httpStatus: 400,
    area: "orders",
    description: "The order has payments; refund or void them first.",
  },
  AGGREGATOR_ORDER_DUPLICATE: {
    httpStatus: 409,
    area: "orders",
    description:
      "An order with this app and app order id is already on the books (unique per business and channel). `details` = {channel, externalOrderId, orderId, orderNumber}; open that order instead of keying it in again.",
  },
  AGGREGATOR_CHANNEL_DISABLED: {
    httpStatus: 400,
    area: "orders",
    description:
      "That delivery app is switched off in Settings › Online apps. `details.channel`.",
  },
  AGGREGATOR_ORDER_INVALID: {
    httpStatus: 400,
    area: "orders",
    description:
      "An app (Swiggy/Zomato) order is missing its channel or app order id, or asks for something app orders never take: a table, a coupon, loyalty points, or a customer. `details.reason`.",
  },
  AGGREGATOR_ORDER_LOCKED: {
    httpStatus: 409,
    area: "orders",
    description:
      "App orders are paid to the app when they are placed, so their lines, discount and table cannot be changed afterwards (add items, quantity, discount, coupon, points, merge, split, transfer). Cancel a line or the order instead.",
  },
  AGGREGATOR_PAYMENT_NOT_MANUAL: {
    httpStatus: 400,
    area: "payments",
    description:
      '"Paid to the app" is recorded only by the order create of an app order, and an app order is refunded only back to the app (never cash, card or a gateway).',
  },
  REFUND_REQUIRED: {
    httpStatus: 400,
    area: "orders",
    description:
      "The change would leave the order overpaid; refund the excess first.",
  },
  ORDER_ITEM_INVALID: {
    httpStatus: 400,
    area: "orders",
    description:
      "A cart line breaks the order-item contract (unknown/unavailable item or option, stale price, combo component unavailable, modifier-group min/max, CAT-9 `variant_required` / `variant_unknown` / `variant_unavailable`). `details` = {reason, lineIndex, menuItemId, optionId?, groupId?, variantId?}; re-resolve that line against the current menu.",
  },

  IDEMPOTENCY_KEY_REQUIRED: {
    httpStatus: 400,
    area: "request",
    description:
      "ORD-3: an instant sale (`POST …/orders` with `settle`) sent without an `idempotencyKey`. Money moves with this request, so a retry must be recognisable: mint a key (a UUID) once per sale and resend it unchanged.",
  },
  IDEMPOTENCY_KEY_REUSED: {
    httpStatus: 409,
    area: "orders",
    description:
      "The idempotency key was already used for a different request (order create, refund). Mint a new key for a new action; resend the original body to retry.",
  },

  DELIVERY_LOCATION_REQUIRED: {
    httpStatus: 400,
    area: "orders",
    description:
      "A delivery order needs a map pin (deliveryLocation) because the business uses delivery zones.",
  },
  DELIVERY_OUT_OF_ZONE: {
    httpStatus: 400,
    area: "orders",
    description: "The delivery pin is outside every active delivery zone.",
  },
  DELIVERY_BELOW_MINIMUM: {
    httpStatus: 400,
    area: "orders",
    description:
      "The order subtotal is below the matched zone minimum. `details.minOrderAmount` and `details.zoneName`.",
  },
  ONLINE_ORDERING_DISABLED: {
    httpStatus: 400,
    area: "orders",
    description:
      "The business has online ordering switched off (storefront config, menu, quote, checkout).",
  },
  ONLINE_ORDERING_UNAVAILABLE: {
    httpStatus: 409,
    area: "orders",
    description:
      "Guest-safe plan refusal (pricing v3 §3.1): the business's plan doesn't include `online-ordering` (or its toggle is off), so the guest page is view-only. Quote, coupon preview, delivery check, checkout and payment starts. Never plan language.",
  },
  ONLINE_BOOKINGS_UNAVAILABLE: {
    httpStatus: 409,
    area: "orders",
    description:
      "Guest-safe plan refusal (pricing v3 §3.3): the business's plan doesn't include `online-bookings`; the booking page says the outlet takes bookings by phone.",
  },
  REVIEWS_UNAVAILABLE: {
    httpStatus: 404,
    area: "customer",
    description:
      "Guest-safe plan refusal (pricing v3 §3.4): the business's plan doesn't include `reviews`, so a new or edited review is refused (deleting one's own review still works).",
  },
  SELF_ORDER_DISABLED: {
    httpStatus: 400,
    area: "orders",
    description:
      "QR self-ordering is off for this business: the ordering toggle or the `qr-ordering` feature (CUS-34).",
  },
  STORE_CLOSED: {
    httpStatus: 400,
    area: "orders",
    description:
      "The store is outside its opening hours. `details.nextOpenAt` (ISO, or null) and `details.timezone`. Also a public-quote blocker.",
  },
  ORDER_TYPE_NOT_ACCEPTED: {
    httpStatus: 400,
    area: "orders",
    description:
      "The business does not accept this online order type (`details.orderType`). Also a public-quote blocker.",
  },
  PAYMENT_METHOD_NOT_ACCEPTED: {
    httpStatus: 400,
    area: "orders",
    description:
      "The online checkout payment method is not accepted by the business (`details.accepted`).",
  },
  BELOW_MINIMUM_ORDER: {
    httpStatus: 400,
    area: "orders",
    description:
      "The subtotal is below the business minimum for online orders. `details.minOrderAmount`, `details.shortBy`. Also a public-quote blocker.",
  },
  ORDER_NOT_CANCELLABLE: {
    httpStatus: 409,
    area: "orders",
    description:
      "A customer cancel from the tracker was refused: the order was accepted, paid, has a pending self-report, or is already cancelled.",
  },
  REVIEW_NOT_ELIGIBLE: {
    httpStatus: 400,
    area: "orders",
    description:
      "A review is taken only once the order reached the guest (ready, served or completed) (CX8).",
  },
  REVIEW_WINDOW_CLOSED: {
    httpStatus: 409,
    area: "orders",
    description:
      "The 30-day window to review, edit or delete a review of this order has closed (CX8, `REVIEW_WINDOW_DAYS`).",
  },
  REVIEW_CONFLICT_OF_INTEREST: {
    httpStatus: 403,
    area: "orders",
    description:
      "The reviewer is a member of the business's team; insiders can't review their own business (CX8, plan §7.3).",
  },
  REVIEW_NOT_FOUND: {
    httpStatus: 404,
    area: "orders",
    description: "No review with this id (or for this order) in this business (CX8).",
  },
  REVIEW_DISH_NOT_IN_ORDER: {
    httpStatus: 400,
    area: "orders",
    description:
      "A dish rating named a menu item that isn't on this order (CX8). `details.menuItemId`.",
  },
  REVIEW_NAME_NOT_ALLOWED: {
    httpStatus: 400,
    area: "orders",
    description:
      "A public review name that reads as the business itself (its own name, or words like official/owner/management) is refused (QA-8 P2-3, `reviewNameImpersonates`).",
  },
  INVALID_RETURN_URL: {
    httpStatus: 400,
    area: "payments",
    description:
      "A payment return URL that is not on a configured frontend origin (open-redirect guard).",
  },
  DELIVERY_ALREADY_ASSIGNED: {
    httpStatus: 409,
    area: "orders",
    description:
      "The delivery for this order already has a driver (or has moved past pending); refresh the board.",
  },
  DELIVERY_INVALID_TRANSITION: {
    httpStatus: 409,
    area: "orders",
    description:
      "The delivery isn't in a status that allows this move (it changed meanwhile, or the move isn't in DELIVERY_TRANSITIONS). `details {from, to}`; refresh the board.",
  },
  DELIVERY_NOT_REASSIGNABLE: {
    httpStatus: 409,
    area: "orders",
    description:
      "Only an assigned or picked-up delivery can be given to another driver (BE-DLV-03).",
  },
  DRIVER_BUSY: {
    httpStatus: 409,
    area: "orders",
    description:
      "The chosen driver is on another delivery or inactive; refetch the available drivers.",
  },
  DRIVER_PHONE_INVALID: {
    httpStatus: 400,
    area: "orders",
    description:
      "The driver's phone isn't a valid number (stored as E.164, default region IN; BE-DLV-11).",
  },
  DELIVERY_ZONE_INVALID_POLYGON: {
    httpStatus: 400,
    area: "orders",
    description:
      "A zone outline needs 3–200 `[lat, lng]` points in range and must not cross itself (BE-DLV-04). `details.problem`.",
  },
  DELIVERY_ZONE_OVERLAP: {
    httpStatus: 400,
    area: "orders",
    description:
      "The zone overlaps another active zone (touching edges are allowed; BE-DLV-05). `details {zoneId, zoneName}`.",
  },
  DELIVERY_BANDS_INVALID: {
    httpStatus: 400,
    area: "orders",
    description:
      "Distance bands: at most 6, each reaching more than 0 and at most 50 km, each farther than the one before. `details.problem`.",
  },
  DELIVERY_OUTLET_PIN_REQUIRED: {
    httpStatus: 400,
    area: "orders",
    description:
      "Distance bands are measured from the business's map pin; set the address pin in Settings first.",
  },
  DELIVERY_CLOSED: {
    httpStatus: 400,
    area: "orders",
    description:
      "Outside the business's delivery hours (Settings › Online store › Delivery). `details.nextOpenAt` when known; pickup may still be open.",
  },
  DELIVERY_FEE_OVERRIDE_FORBIDDEN: {
    httpStatus: 403,
    area: "orders",
    description:
      "Only a manager or owner can override the delivery fee on a till order (BE-DLV-07).",
  },
  RIDER_LINK_UNAVAILABLE: {
    httpStatus: 409,
    area: "orders",
    description:
      "A rider link is only issued for a delivery with a driver that hasn't ended.",
  },
  RIDER_LINK_NOT_FOUND: {
    httpStatus: 404,
    area: "orders",
    description:
      "No delivery has this rider link (a new share rotated it, the driver was changed, or it never existed). Ask the restaurant for a new link (CX7).",
  },
  RIDER_LINK_EXPIRED: {
    httpStatus: 410,
    area: "orders",
    description:
      "The rider link has expired: 2 h after the delivery ended, or 24 h after it was shared (plan §4.9). `details.business` = {name}.",
  },
  DELIVERY_ORDER_NOT_ACCEPTED: {
    httpStatus: 409,
    area: "orders",
    description:
      "QA-5: a driver can't be assigned, given a rider link or move the delivery on while the order still waits for the restaurant to accept it (the kitchen hasn't seen it). Accept the order first.",
  },
  DELIVERY_AWAITING_ONLINE_PAYMENT: {
    httpStatus: 409,
    area: "orders",
    description:
      "QA-5: the guest chose to pay online and hasn't paid, so the delivery can't go out (a rider would be told to collect money the guest meant to pay online). A manager can switch it to cash on delivery (`convertToCod: true` on assign). `details.balanceDue`.",
  },
  DELIVERY_COLLECTION_REQUIRED: {
    httpStatus: 409,
    area: "orders",
    description:
      "QA-5: a rider marking a cash-on-delivery order delivered must record what they collected (cash or UPI). `details {amount, currency}` = the balance due.",
  },
  DELIVERY_COLLECTION_MISMATCH: {
    httpStatus: 409,
    area: "orders",
    description:
      "QA-5: the amount a rider recorded isn't the order's balance due (no partial or extra collection on the rider link; the restaurant settles any difference at the till). `details {expected, currency}`.",
  },
  DELIVERY_ALREADY_PAID: {
    httpStatus: 409,
    area: "orders",
    description:
      "QA-5: the order was paid meanwhile (at the till or online), so there is nothing for the rider to collect. Refresh the rider page and mark it delivered.",
  },
  DELIVERY_NOT_FAILED: {
    httpStatus: 409,
    area: "orders",
    description:
      "QA-5: sending a delivery again or switching it to pickup is only for a failed delivery that hasn't been decided yet (refresh the board).",
  },
  COD_NOT_AVAILABLE: {
    httpStatus: 400,
    area: "orders",
    description:
      "Pay on delivery / pickup is switched off for this order type (Settings › Online store › Delivery).",
  },
  COD_ABOVE_CAP: {
    httpStatus: 400,
    area: "orders",
    description:
      "The delivery order total is above the business's cash-on-delivery cap. `details.codCap`.",
  },
  COD_NEEDS_VERIFIED_PHONE: {
    httpStatus: 400,
    area: "orders",
    description:
      "Cash on delivery needs a signed-in account whose verified phone is the checkout phone.",
  },
  COD_FIRST_ORDER_PREPAID: {
    httpStatus: 400,
    area: "orders",
    description:
      "The business asks a guest's first delivery order to be paid online.",
  },

  // ── Tables, reservations and waitlist (PRD 05) ───────────────────────
  RESERVATION_INVALID_TRANSITION: {
    httpStatus: 400,
    area: "tables",
    description:
      "The reservation cannot move to that status from its current one (`RESERVATION_TRANSITIONS`). `details` = {from, to}; refetch and offer only the allowed actions.",
  },
  RESERVATION_STATUS_CONFLICT: {
    httpStatus: 409,
    area: "tables",
    description:
      "Another device changed the reservation first (the conditional write found a different status). Refetch it.",
  },
  WAITLIST_INVALID_TRANSITION: {
    httpStatus: 400,
    area: "tables",
    description:
      "The waitlist entry cannot move to that status from its current one (`WAITLIST_TRANSITIONS`). `details` = {from, to}.",
  },
  WAITLIST_STATUS_CONFLICT: {
    httpStatus: 409,
    area: "tables",
    description:
      "Another device acted on the waitlist entry first. Refetch the queue.",
  },
  WAITLIST_ENTRY_NOT_FOUND: {
    httpStatus: 404,
    area: "tables",
    description:
      "No waitlist spot for this tracking link (wrong or mistyped token), or the business has the waitlist (`reservations` feature) off. Public waitlist tracker.",
  },
  TRACKING_EXPIRED: {
    httpStatus: 410,
    area: "tables",
    description:
      'A public tracker link has expired: the waitlist spot ended over 24 h ago (D11; `details.business` = {name}), or the order ended over 30 days ago (BE-PUB-08, D10; every order token route; `details.business` = {name, slug} for "Order again"). Nothing about the guest or the order.',
  },
  // ── Online table bookings (CX11, consumer-pages-plan v2 §8) ──────────
  BOOKING_NOT_AVAILABLE: {
    httpStatus: 404,
    area: "tables",
    description:
      "The business takes no online table bookings: `settings.onlineBooking.enabled` is off, or the `reservations` feature is off. Hide the booking entry.",
  },
  BOOKING_DATE_INVALID: {
    httpStatus: 400,
    area: "tables",
    description:
      "The booking date is not a real `YYYY-MM-DD`, is before today in the outlet's time zone, or is past the business's `maxDaysAhead`. `details.reason` = `invalid_date` | `past` | `too_far`.",
  },
  BOOKING_PARTY_SIZE: {
    httpStatus: 400,
    area: "tables",
    description:
      "The party size is outside the business's online range. `details` = {min, max}; a bigger party should call the business.",
  },
  BOOKING_SLOT_UNAVAILABLE: {
    httpStatus: 409,
    area: "tables",
    description:
      "The chosen time can't be booked: not on the slot grid (closed, past the last seating), inside the lead time, or full (per-slot booking or cover cap, checked under the date's lock). `details.reason` = `not_offered` | `too_soon` | `full`; reload the slots.",
  },
  BOOKING_PHONE_LIMIT: {
    httpStatus: 429,
    area: "tables",
    description:
      "This phone already holds the business's maximum of live online bookings for that date (`maxPerPhonePerDay`). `details.max`.",
  },
  BOOKING_BLOCKED: {
    httpStatus: 403,
    area: "tables",
    description:
      "The business can't take an online booking from this phone or device right now (an earlier request was marked as spam). Say so calmly and suggest calling.",
  },
  BOOKING_NOT_FOUND: {
    httpStatus: 404,
    area: "tables",
    description:
      "No booking for this tracker link (wrong token, expired and cleared, or the business is gone). Always the same 404.",
  },
  BOOKING_CANCEL_CLOSED: {
    httpStatus: 409,
    area: "tables",
    description:
      "The guest can no longer cancel online: past the cut-off before the slot, or the booking is already seated, finished or cancelled. `details.reason` = `cutoff` | `status`; `details.cancelBy` (ISO) for `cutoff`. Suggest calling.",
  },
  RESERVATION_SPAM_REQUIRES_MANAGER: {
    httpStatus: 403,
    area: "tables",
    description:
      "Reject as spam blocks the guest's phone and device from booking and ordering here for 30 days, so it needs a MANAGER or above (as for an online order). STAFF can reject without `spam`.",
  },
  RESERVATION_NOT_ONLINE: {
    httpStatus: 400,
    area: "tables",
    description:
      "Reject as spam is for online booking requests only (it blocks the requesting phone and device). Cancel the reservation instead.",
  },
  TABLE_NUMBER_RESERVED: {
    httpStatus: 400,
    area: "tables",
    description:
      "The table number is a guest page word (`GUEST_BUSINESS_PAGES`: menu, checkout, account, …), so its short guest link `/<slug>/<table>` would open that page instead. Pick another number. `details.tableNumber`.",
  },
  MENU_ITEM_NOT_FOUND: {
    httpStatus: 404,
    area: "orders",
    description:
      "Public dish page (`GET public/business/:slug/item/:id`): no such item on this business's menu, or its category is hidden.",
  },
  CATALOG_VERSION_CONFLICT: {
    httpStatus: 409,
    area: "catalog",
    description:
      "CAT-3: an item, category, modifier group or quick group was edited with an `expectedVersion` older than the stored row (someone else saved it first). Nothing was written. `details` = `{ kind, id, currentVersion }`; reload the row and reapply, or resend without `expectedVersion` to overwrite.",
  },
  MENU_SIZE_BASE_MISSING: {
    httpStatus: 400,
    area: "catalog",
    description:
      "CQ-1: an item's sizes are extras on top of its price, and none of them has an extra of 0, so no size costs the item's price (the tile's \"from\" price would be wrong). Nothing was written. Set the cheapest size's extra to 0 and make the item's price that size's price, or send a full price for each size from the editor's \"Price for each size\" mode.",
  },
  ITEM_NEEDS_PRICE: {
    httpStatus: 400,
    area: "catalog",
    description:
      "RX-71: the write would show on the till an item that still needs a price (₹0 and hidden, as the starter library creates an unpriced item: `catalogItemNeedsPrice`). Nothing was written. Give it a price above zero (which shows it) instead. `details.itemIds`.",
  },
  CATALOG_CODE_TAKEN: {
    httpStatus: 409,
    area: "catalog",
    description:
      "A barcode or SKU in this write is already carried by another live item or variant of the catalog (codes are unique per catalog: `catalog_codes` and the partial UNIQUE indexes), or, for an outlet, by an item of its brand menu. Nothing was written. `details` (when the write knows them) = `{ codes }`; an item save also names the field and the item that has it: `{ field: 'barcode' | 'sku', code, item }`.",
  },
  CATALOG_STYLE_CODE_TAKEN: {
    httpStatus: 409,
    area: "catalog",
    description:
      "CQ-29: the write gives an item a style code another live item of the same catalog (the outlet's own, or the brand's) already has, compared without case or spaces (`MFFK 01` = `mffk01`). Checked only when the write sets or changes the item's style code, so two items that already share one (there is no unique index) don't block unrelated edits; the owner gives one of them a new code on its next edit. Nothing was written. `details` = `{ field: 'styleCode', code, item }`.",
  },
  CATALOG_ID_COLLISION: {
    httpStatus: 409,
    area: "catalog",
    description:
      "LOC-1: a catalog write would create a row (item, category, modifier group or quick group) whose id the business's brand (franchise) catalog already uses; the menu carries no catalog, so the id would be ambiguous. Nothing was written. `details` = `{ items, categories, modifierGroups, groups }` (the colliding ids). CAT-8: also a brand write whose new ids, or new barcodes/SKUs (`details.codes`), a member outlet's own items already use. CAT-8b: also an outlet edit bringing back an item adopted into the brand (`details.items`; its id is grouped under the brand item in reports).",
  },
  CATALOG_OVERRIDE_LOCKED: {
    httpStatus: 409,
    area: "catalog",
    description:
      "CAT-8: an outlet override of a brand item or option sets a field the brand locks (`price` under a `locked` price policy or with `price` in `locked_fields`, `hidden`, `sortOrder`). Nothing was written. `details.field`. Clearing the field (null / hidden false) is always allowed; availability is always the outlet's.",
  },
  CATALOG_PRICE_OUT_OF_BAND: {
    httpStatus: 400,
    area: "catalog",
    description:
      "CAT-8: an outlet override price is outside the brand's price band (± `price_band_pct` % of the brand price, edges allowed). Nothing was written. `details` = `{ brandPrice, bandPct, min, max }` (decimal strings).",
  },
  CATALOG_PRICE_ABOVE_MRP: {
    httpStatus: 400,
    area: "catalog",
    description:
      "RX-39: an outlet override price is above the brand item's or variant's MRP (an MRP is a ceiling, TAX-2: the till would refuse every sale at it). Nothing was written. `details` = `{ mrp }` (decimal string).",
  },
  CATALOG_ADOPT_REFUSED: {
    httpStatus: 409,
    area: "catalog",
    description:
      "CAT-8b: franchise HQ asked to adopt an outlet's own item into a brand item, and something refuses it (nothing was written). `details.blockers` = [{ code, message, details? }], codes: `no_brand_catalog`, `currency_mismatch`, `local_item_not_found`, `local_item_in_combo`, `brand_item_out_of_scope`, `brand_item_archived`, `brand_item_hidden`, `already_adopted`, `recipe_conflict`, `option_recipe_unmapped` (`details.options`), `option_map_invalid`. `POST …/catalog/adopt/preview` returns the same list without writing.",
  },
  CATALOG_SHARE_REFUSED: {
    httpStatus: 409,
    area: "catalog",
    description:
      "ML-5: franchise HQ asked to share outlet items with all locations (or to link outlet items to brand items), and something refuses it; nothing was written. `details.blockers` = [{ code, message, businessId?, itemId?, details? }], codes: `no_access`, `currency_mismatch`, `local_item_not_found`, `already_shared`, `combo_item`, `local_item_in_combo`, `code_in_brand`, `style_code_in_brand`, `ambiguous_match`, `match_claimed_twice`, `code_held_elsewhere`, `option_recipe_unmapped`, `variant_unmatched`, `library_option_shared`, `recipe_conflict`, `option_map_invalid`. `POST …/catalog/share/preview` and `…/match/preview` return the same list without writing.",
  },
  CATALOG_SHARE_PLAN_CHANGED: {
    httpStatus: 409,
    area: "catalog",
    description:
      "ML-5 (review H4): a share or match apply named a `planHash` that is no longer the plan (a price, policy, item or blocker changed since the preview); nothing was written. `details.planHash` = the plan's fingerprint now; preview again and confirm.",
  },
  TABLE_NOT_AVAILABLE: {
    httpStatus: 409,
    area: "tables",
    description:
      "The table cannot be seated: it is occupied, under maintenance, out of service, or another device seated it first. `details.status` is its current status; refetch the floor.",
  },
  TABLE_SESSION_UNPAID: {
    httpStatus: 409,
    area: "tables",
    description:
      "QA P1-4: ending a table session while an accepted open order on it has money due. A MANAGER+ confirms with `confirmUnpaid: true` (the bills stay open on the till). `details.unpaidOrders` = [{id, orderNumber, dailyNumber}].",
  },
  TABLE_SESSION_UNPAID_REQUIRES_MANAGER: {
    httpStatus: 403,
    area: "tables",
    description:
      "QA P1-4: a table with an unpaid open order can only be ended by a MANAGER or above. Take the payment first. `details.unpaidOrderCount` = how many. Also refused on `PATCH …/tables/:id/status` away from `occupied`.",
  },
  TABLE_RESERVED_NOW: {
    httpStatus: 409,
    area: "tables",
    description:
      "QA P1-6: a dine-in order on a table reserved for a booking due now (within the hour, or late). Ask staff and resend with `tableChoice`: `seat_booking` (seat that booking) or `walk_in` (seat a walk-in, the booking keeps waiting). `details.reservation` = {id, customerName, time, partySize}; `details.tableId`.",
  },
  TABLE_QR_INVALID: {
    httpStatus: 403,
    area: "tables",
    description:
      "The table QR code was rotated (or the link is incomplete): the `tableToken` does not match the table. Scan the code on the table again.",
  },
  QR_CODE_NOT_FOUND: {
    httpStatus: 404,
    area: "tables",
    description:
      'A printed short link (`/t/<code>`, `GET /public/qr/:code`, PR D1) names no live table: malformed, unknown, a table whose code was never generated, or a deleted business. Always the same 404, so codes can not be enumerated. Show "This QR code is not in use" and suggest asking the staff.',
  },
  // ── QR anti-abuse (BE-OO-25..30) ──────────────────────────────────────
  TABLE_NOT_SEATED: {
    httpStatus: 409,
    area: "tables",
    description:
      'QR place refused: the table has no open session (nobody seated it and no order is open on it) while `ordering.qrRequireSeated` is on (BE-OO-25; off by default, the owner opted in). Show "Ask a staff member to seat you", keep the cart and offer "Try again".',
  },
  TABLE_PIN_REQUIRED: {
    httpStatus: 400,
    area: "tables",
    description:
      "QR place needs the table PIN (`tablePin`): `ordering.qrTablePin` is on and this device has not entered it for the current table session (BE-OO-26).",
  },
  TABLE_PIN_INVALID: {
    httpStatus: 400,
    area: "tables",
    description:
      "The table PIN is wrong (BE-OO-26). `details.attemptsLeft` is how many tries remain before `TABLE_PIN_LOCKED`.",
  },
  TABLE_PIN_LOCKED: {
    httpStatus: 429,
    area: "rate-limit",
    description:
      "Too many wrong table PINs from this device for this table: 5 in 10 minutes (BE-OO-26). Ask staff, or try again later.",
  },
  TABLE_PENDING_LIMIT: {
    httpStatus: 409,
    area: "orders",
    description:
      "The table already has 2 QR orders waiting for the restaurant to accept them (BE-OO-27). Wait for staff to accept one.",
  },
  QR_DEVICE_LIMIT: {
    httpStatus: 429,
    area: "rate-limit",
    description:
      "This device has placed too many QR orders at this business in the last hour (6; BE-OO-27).",
  },
  QR_PHONE_LIMIT: {
    httpStatus: 429,
    area: "rate-limit",
    description:
      "This phone number has placed too many QR orders at this business: 3 in 10 minutes or 6 in an hour (BE-OO-27, QA P2-11). `Retry-After` says when to try again.",
  },
  ORDER_PHONE_LIMIT: {
    httpStatus: 429,
    area: "rate-limit",
    description:
      "Online checkout: this phone number placed 3 orders at this business in the last 10 minutes (QA P2-11). `Retry-After` says when to try again.",
  },
  QR_ORDERING_BLOCKED: {
    httpStatus: 403,
    area: "orders",
    description:
      'QR ordering is unavailable to this device or phone: staff rejected an order from it as spam in the last 30 days (BE-OO-29). Generic message; show "Ordering is unavailable, please ask staff".',
  },
  TABLE_QR_PAUSED: {
    httpStatus: 409,
    area: "tables",
    description:
      "QR ordering is paused for this table (three spam rejects within an hour, BE-OO-29) until staff resume it. Generic message; ask staff.",
  },
  // Call staff from the table QR (restroiq-gaps-brief §2, WC-01/02).
  SERVICE_REQUESTS_OFF: {
    httpStatus: 409,
    area: "tables",
    description:
      'The business has turned off "Guests can call staff from the table QR", or table QR ordering is off. The guest page hides the call button.',
  },
  TABLE_CALLS_MUTED: {
    httpStatus: 409,
    area: "tables",
    description:
      'A manager muted calls from this table for a while (30 min by default). Generic message; show "Please ask a staff member".',
  },
  SERVICE_REQUEST_COOLDOWN: {
    httpStatus: 429,
    area: "rate-limit",
    description:
      "The same request was answered (or expired) at this table under a minute ago. `retryAfter` (seconds) is in the body.",
  },
  SERVICE_REQUEST_LIMIT: {
    httpStatus: 429,
    area: "rate-limit",
    description:
      "Too many calls from this device (10 an hour) or this table (20 an hour). Ask a staff member.",
  },
  SERVICE_REQUEST_ALREADY_TAKEN: {
    httpStatus: 409,
    area: "tables",
    description:
      'Someone else tapped "On my way" first. `details.ackByName` says who; the list refreshes.',
  },
  SERVICE_REQUEST_CLOSED: {
    httpStatus: 409,
    area: "tables",
    description:
      "The call was already cancelled by the guest or expired; there is nothing to acknowledge or resolve.",
  },
  SERVICE_REQUEST_NOT_FOUND: {
    httpStatus: 404,
    area: "tables",
    description:
      "No such call at this business (or, on the guest route, at this table from this device).",
  },
  // The owner's daily summary on WhatsApp / email (restroiq-gaps-brief §1, WA-03..WA-06).
  RECIPIENT_ROLE_NOT_ALLOWED: {
    httpStatus: 403,
    area: "notifications",
    description:
      "The member is not an owner, manager or accountant (or is no longer an active member), so they cannot receive the daily summary. STAFF never receive money figures.",
  },
  RECIPIENT_LIMIT_REACHED: {
    httpStatus: 409,
    area: "notifications",
    description:
      "The plan's recipient cap (Free 2 by email, Starter 2, Growth 5, Pro 10) or the 5 waiting-for-code limit is reached. `details` = {limit, kind: plan|pending, tier}.",
  },
  RECIPIENT_EXISTS: {
    httpStatus: 409,
    area: "notifications",
    description:
      "That number (or that member's email) already receives the daily summary for this business.",
  },
  RECIPIENT_NOT_FOUND: {
    httpStatus: 404,
    area: "notifications",
    description:
      "No such summary recipient at this business (or, on the account route, for this user).",
  },
  // Push notifications (pwa-brief §6.5, native-apps-brief §6.2).
  PUSH_ENDPOINT_NOT_ALLOWED: {
    httpStatus: 400,
    area: "notifications",
    description:
      "The Web Push endpoint is not on a known push service (FCM, Mozilla, Windows, Apple). The allow-list guards against server-side request forgery.",
  },
  PUSH_EVENT_NOT_ALLOWED: {
    httpStatus: 400,
    area: "notifications",
    description:
      "An alert key that doesn't exist, isn't offered yet, or that the caller's role can't receive here (STAFF never get stock variance or the daily summary). `details.events` lists them.",
  },
  PUSH_SUBSCRIPTION_NOT_FOUND: {
    httpStatus: 404,
    area: "notifications",
    description:
      "No such alert subscription for the signed-in user (another user's id answers the same).",
  },
  PUSH_DEVICE_NOT_ALLOWED: {
    httpStatus: 403,
    area: "notifications",
    description:
      "The subscription's app runs on a shared device paired to another business (or a revoked one), so it can't take this business's alerts.",
  },
  PUSH_CHANNEL_UNAVAILABLE: {
    httpStatus: 503,
    area: "notifications",
    description:
      "The server has no credentials for this push channel (VAPID, FCM service account or APNs key), so it would never deliver. Clients hide push when `GET /push/config` says so.",
  },
  // Guest notifications (CX10, consumer-pages-plan v2 §10).
  GUEST_PUSH_UNAVAILABLE: {
    httpStatus: 503,
    area: "notifications",
    description:
      "Browser notifications for guests aren't set up on this server (no VAPID keys). The tracker and the account hide the switch when `GET /public/push/config` says so.",
  },
  GUEST_PUSH_NOT_FOUND: {
    httpStatus: 404,
    area: "notifications",
    description:
      "No such guest notification subscription for this account or this order link (another guest's id answers the same).",
  },
  GUEST_PUSH_ORDER_CLOSED: {
    httpStatus: 409,
    area: "notifications",
    description:
      "The order behind this link has ended (or was never an order a guest follows), so there is nothing left to notify about.",
  },
  GUEST_PUSH_SCOPE_REQUIRED: {
    httpStatus: 400,
    area: "notifications",
    description:
      "Turning on browser notifications needs an order tracking link or a signed-in guest account.",
  },
  RECIPIENT_PHONE_INVALID: {
    httpStatus: 400,
    area: "notifications",
    description:
      "The WhatsApp number is not a valid phone number (with country code, +91 by default).",
  },
  RECIPIENT_CODE_INVALID: {
    httpStatus: 400,
    area: "notifications",
    description:
      "The 6-digit code is wrong. `details.attemptsLeft` says how many tries remain (5 in all).",
  },
  RECIPIENT_CODE_EXPIRED: {
    httpStatus: 400,
    area: "notifications",
    description:
      "The code is older than 10 minutes, was tried 5 times, or none was sent. Send a new code.",
  },
  RECIPIENT_VERIFY_SELF_ONLY: {
    httpStatus: 403,
    area: "notifications",
    description:
      "A WhatsApp number is verified only by the member it is filed under, signed in as themselves (Account › Notifications). Whoever added them cannot enter or resend the code.",
  },
  RECIPIENT_RESEND_LIMIT: {
    httpStatus: 429,
    area: "rate-limit",
    description:
      "Three codes were sent to this number in the last hour. `retryAfter` (seconds) is in the body.",
  },
  RECIPIENT_STOPPED: {
    httpStatus: 409,
    area: "notifications",
    description:
      "The recipient stopped the summaries (STOP on WhatsApp or Stop in their account). Remove and add them again to send a new code.",
  },
  WHATSAPP_UNAVAILABLE: {
    httpStatus: 503,
    area: "notifications",
    description:
      "WhatsApp sending is not set up on this server yet (WA-01). Email recipients still work.",
  },
  WHATSAPP_SEND_FAILED: {
    httpStatus: 502,
    area: "notifications",
    description:
      "WhatsApp refused or failed the message (`details.reason`: invalid_recipient, rate_limited, template, auth, transient). Nothing was charged to the business.",
  },
  DAILY_SUMMARY_NO_RECIPIENT: {
    httpStatus: 409,
    area: "notifications",
    description:
      "'Send me a test' needs you to be an active recipient of this business's summary first.",
  },
  DAILY_SUMMARY_TEST_LIMIT: {
    httpStatus: 429,
    area: "rate-limit",
    description:
      "Three test summaries were sent today. `retryAfter` (seconds) is in the body.",
  },
  // WA-09: the Twilio WhatsApp receipt path is retired; receipts go by email until phase B.
  RECEIPT_CHANNEL_UNAVAILABLE: {
    httpStatus: 400,
    area: "orders",
    description:
      "Receipts on WhatsApp are not available yet; send the receipt by email.",
  },
  // `PREPAYMENT_PENDING` is retired with BE-OO-30 (qr-ordering-simple-brief
  // BE-QR-01): a table-QR order is paid at the end, and payment never gates
  // an accept.
  QR_ORDER_NOT_ACCEPTED: {
    httpStatus: 409,
    area: "orders",
    description:
      "No payment starts on a table-QR order before staff accept it (UPI QR by tracking token, Dodo, Razorpay or Stripe): it is paid at the end, and money on a rejected order would need a refund (BE-QR-03). Show the message; the tracker offers pay buttons once it is accepted.",
  },
  SELF_REPORT_NOT_AVAILABLE: {
    httpStatus: 409,
    area: "orders",
    description:
      "A table-QR order is paid at the end, to staff (UPI on the bill, card or the counter), so the guest’s “I’ve paid” self-report is not offered on it (BE-QR-03). Online orders keep it. Show the message.",
  },

  FLOOR_LAYOUT_CONFLICT: {
    httpStatus: 409,
    area: "tables",
    description:
      "The floor area layout changed since you loaded it (`expectedVersion` is stale). `details` = {areaId, currentVersion}. Refetch the area and reapply your changes.",
  },
  FLOOR_LAYOUT_INVALID: {
    httpStatus: 400,
    area: "tables",
    description:
      "The layout cannot be saved: a table or fixture id is unknown or repeated, an item lies outside the canvas, or a seat layout does not match the table. `details` = {reason, ids?}.",
  },
  FLOOR_AREA_NOT_EMPTY: {
    httpStatus: 409,
    area: "tables",
    description:
      "The floor area still has tables. Move them to another area first. `details.tableCount` is how many.",
  },
  FLOOR_AREA_LIMIT: {
    httpStatus: 409,
    area: "tables",
    description:
      "The business already has the most floor areas allowed (`FLOOR_LIMITS.areasMax`).",
  },
  FLOOR_AREA_NAME_TAKEN: {
    httpStatus: 409,
    area: "tables",
    description: "Another floor area of this business already has that name.",
  },

  // ── Settings ─────────────────────────────────────────────────────────
  SETTINGS_CONFLICT: {
    httpStatus: 409,
    area: "business",
    description:
      "Someone else saved this settings section since you loaded it (`expectedVersion` is stale). `details` = {section, currentVersion}. Reload the section, then reapply your changes.",
  },
  STOREFRONT_LINK_INVALID: {
    httpStatus: 400,
    area: "business",
    description:
      "Settings › Guest pages: a social or extra link is not a usable https URL for its platform (scheme, userinfo, port, IP or local host, path, length). `details` = {field}.",
  },
  STOREFRONT_LINK_HOST_NOT_ALLOWED: {
    httpStatus: 400,
    area: "business",
    description:
      "Settings › Guest pages: the link's host isn't allowed there: not the platform's own host for a social link, or an aggregator (Zomato/Swiggy) or the staff app's own host. `details` = {field}.",
  },
  STOREFRONT_IMAGE_NOT_OURS: {
    httpStatus: 400,
    area: "business",
    description:
      "Settings › Guest pages: the cover isn't a versioned image on our own cloud in THIS business's `storefront-covers/<businessId>/` folder (upload it with `POST …/storefront/cover`). `details` = {field}.",
  },
  STOREFRONT_ACCENT_INVALID: {
    httpStatus: 400,
    area: "business",
    description:
      "Settings › Guest pages: the accent is not a `#rrggbb` colour. `details` = {field}.",
  },
  STOREFRONT_FEATURED_UNKNOWN_ITEM: {
    httpStatus: 400,
    area: "business",
    description:
      "Settings › Guest pages: a featured item id isn't on this business's menu. `details` = {itemIds} (the unknown ones).",
  },
  BUSINESS_HOURS_INVALID: {
    httpStatus: 400,
    area: "business",
    description:
      "`settings.businessHours` is malformed: an unknown weekday key, a time that is not HH:mm, or an open day whose opening and closing times are equal. `details` = {day, reason}.",
  },
  TAX_REGISTRATION_INVALID: {
    httpStatus: 400,
    area: "business",
    description:
      "The tax registration number (GSTIN for `gst_india`) does not pass the regime check on save. `details.error` is the validator message.",
  },
  INVOICE_PREFIX_INVALID: {
    httpStatus: 400,
    area: "business",
    description:
      "A new `invoicePrefix` must be 1–4 letters or digits, not starting with 0, so every invoice number fits the 16-character GST limit (CGST Rule 46(b)). `details` = {maxLength, pattern}.",
  },
  ONLINE_ORDERING_INVALID: {
    httpStatus: 400,
    area: "business",
    description:
      "The online ordering settings cannot be saved: the store is enabled without an order type or a payment method, or phone verification was turned on (SMS is not available at launch). `details.reason` names the rule.",
  },

  // ── Payments ─────────────────────────────────────────────────────────
  PAYMENT_NOT_APPLIED: {
    httpStatus: 409,
    area: "payments",
    description: "A gateway payment could not be applied to the order.",
  },
  PAYMENTS_UNAVAILABLE: {
    httpStatus: 503,
    area: "payments",
    description: "Online payment is not available for this storefront.",
  },
  GATEWAY_METHOD_NOT_MANUAL: {
    httpStatus: 400,
    area: "payments",
    description:
      "This method must be paid through its gateway, not recorded manually.",
  },
  GATEWAY_ATTEMPT_PENDING: {
    httpStatus: 409,
    area: "payments",
    description:
      'A gateway charge on this order may have taken money and is not settled yet (BE-POS-06). No other payment or gateway charge is taken until it settles, definitively fails, or a manager clears it; show the guard with "Check again".',
  },
  PAYMENT_GATEWAY_NOT_READY: {
    httpStatus: 409,
    area: "payments",
    description:
      "Online payment cannot be offered: no Razorpay or Stripe credential is enabled with its secret and webhook secret, and the platform does not collect for the business. `details.status` is the readiness status (`GET …/payment-credentials/readiness`).",
  },
  CREDENTIAL_KEY_INVALID: {
    httpStatus: 400,
    area: "payments",
    description:
      "A gateway key does not have the prefix its field needs (`pk_`/`sk_`/`rk_`/`whsec_` for Stripe, `rzp_` for Razorpay): pasted into the wrong field or for the wrong provider. `details` = {field, provider}.",
  },
  CREDENTIAL_MODE_MISMATCH: {
    httpStatus: 400,
    area: "payments",
    description:
      "The selected mode disagrees with the keys (test keys saved as live or the reverse). The mode is taken from the key prefix. `details` = {provider, keyMode, mode}.",
  },
  // `PAYMENT_PATH_REQUIRED` is retired (BE-QR-02): it guarded the QR prepay
  // settings, which were removed.
  GATEWAY_NOT_CONFIGURED: {
    httpStatus: 400,
    area: "payments",
    description:
      "The business hasn't connected its own credentials for the gateway. There is no platform-key fallback (BE-RZP-20): hide the online method; owners connect it in Settings > Payment gateways.",
  },
  PAYMENT_CHANGED: {
    httpStatus: 409,
    area: "payments",
    description:
      "The payment changed under the request (a refund, payment or delete committed first; CH-FX3 delete re-check under the order lock). Refresh and retry.",
  },

  // ── Refunds ──────────────────────────────────────────────────────────
  REFUND_IN_PROGRESS: {
    httpStatus: 409,
    area: "refunds",
    description: "Another refund on this payment is running.",
  },
  GATEWAY_REFUND_PENDING: {
    httpStatus: 503,
    area: "refunds",
    description:
      "Gateway outcome unknown; the refund stays pending and is resumed, never re-submitted.",
  },
  GATEWAY_REFUND_FAILED: {
    httpStatus: 422,
    area: "refunds",
    description: "The gateway refused the refund.",
  },
  REFUND_CASH_REASON_REQUIRED: {
    httpStatus: 400,
    area: "refunds",
    description:
      "QA P2-13: a payment that took no cash (card, UPI, wallet, gateway) is being refunded in cash; a `reason` is required. `details.paidBy` is how it was paid.",
  },
  REFUND_CASH_FOR_NON_CASH: {
    httpStatus: null,
    area: "refunds",
    description:
      "Not an error: `refundWarning.code` on a successful cash refund of a non-cash payment (QA P2-13). The cash left the drawer; the client shows it as a warning.",
  },
  REFUND_EXCEEDS_REFUNDABLE: {
    httpStatus: 400,
    area: "refunds",
    description:
      "ORD-4 (R13): the refund's amount is more than the payment still holds (its amount less refunds and pending gateway refunds, as the server computes it). `details`: `requested`, `refundable`. The only way a refund fails on its amount.",
  },
  RETURN_ORDER_NOT_RETURNABLE: {
    httpStatus: 409,
    area: "refunds",
    description:
      "ORD-4: this order can't take a return: it is not paid (`paid` / `partially_refunded`), it was cancelled, or it is an app (aggregator) order. `details`: `status`, `paymentStatus`.",
  },
  RETURN_LINE_INVALID: {
    httpStatus: 422,
    area: "refunds",
    description:
      "ORD-4: a returned line isn't on the bill (or was cancelled), is named twice, or asks for more units than are left to return (earlier returns included). `details`: `orderLineId`, `returnableQty`.",
  },
  RETURN_EXCEEDS_REFUNDABLE: {
    httpStatus: 409,
    area: "refunds",
    description:
      "ORD-4: the returned lines are worth more than the bill's payments still hold (part of it was refunded already). `details`: `value`, `refundable`.",
  },
  RETURN_GATEWAY_REFUND_UNSUPPORTED: {
    httpStatus: 422,
    area: "refunds",
    description:
      "ORD-4: part of the bill was paid through an online gateway (Razorpay / Stripe), which a return can't refund in its transaction. Return with `refundMethod: cash` or `other`, or refund that payment on its own. `details`: `paymentId`, `paidBy`.",
  },
  RETAIL_TILL_STAFF_RETURN_LIMIT: {
    httpStatus: 403,
    area: "refunds",
    description:
      "RX-19: a STAFF member's return would take what the bill has given back past the business's staff return limit (`settings.staffReturnLimit`, Settings › General; per bill, earlier returns on it included; 0 = STAFF make no returns). Priced by the server under the order lock. A manager or owner makes it instead. `details`: `value`, `returnedBefore`, `limit`.",
  },
  RETAIL_TILL_STAFF_REFUND_METHOD: {
    httpStatus: 403,
    area: "refunds",
    description:
      "RX-19: a STAFF member's return may give money back only to the original payment or as exchange credit; `cash` and `other` need a manager. `details`: `refundMethod`.",
  },
  LINE_DISCOUNT_INVALID: {
    httpStatus: 400,
    area: "orders",
    description:
      "RX-20: a line's discount is out of range: a percentage above 100, an amount above the line (unit price + options × quantity) or a negative value. Priced by the server from the menu; a sale synced from offline is clamped, never refused. `details`: `lineIndex`, `reason` (`above_100` | `above_line` | `value` | `type`).",
  },
  LINE_DISCOUNT_CREATE_ONLY: {
    httpStatus: 400,
    area: "orders",
    description:
      "RX-20: line discounts and a line's salesperson (`items[].discount`, `items[].soldBy`) are given when the sale is rung up (create or quote), not on a round added to an open order. A round synced from offline drops them instead. `details`: `lineIndex`.",
  },
  SALESPERSON_INVALID: {
    httpStatus: 400,
    area: "orders",
    description:
      "RX-20: the sale's `salesStaffId` or a line's `soldBy` is not an active team member of this business (a user id). A sale synced from offline keeps going without that salesperson (no commission), noted on the order's audit trail (`salespeopleDropped`). `details`: `userId`.",
  },
  COMMISSION_RATE_INVALID: {
    httpStatus: 400,
    area: "orders",
    description:
      "RX-20: a category's commission rate is incomplete or out of range: a type needs a value, a percentage can't exceed 100, and a value is never negative. Send `commissionType: null` to remove it.",
  },
  PROMOTION_INVALID: {
    httpStatus: 400,
    area: "orders",
    description:
      "RX-21: a scheme can't be saved as sent: a missing name, an unknown kind, a figure out of range for its kind (a percentage above 100, buy/get quantities that aren't whole numbers, N for ₹X with fewer than 2 units, a bill tier above its threshold or twice the same threshold), or a bad date/time window. A target id the catalog doesn't have simply never matches. `details`: `field`, `reason` (`promotionRuleProblem`).",
  },
  PROMOTION_NOT_FOUND: {
    httpStatus: 404,
    area: "orders",
    description:
      "RX-21: no scheme with that id in this business (outlet schemes) or this brand (HQ schemes). Archived schemes are gone for good.",
  },
  PROMOTION_LIMIT_REACHED: {
    httpStatus: 409,
    area: "orders",
    description:
      "RX-21: an outlet (or a brand) already has 200 schemes that aren't archived, the most the till prices. Archive old ones first. `details`: `limit`.",
  },
  PROMOTION_BRAND_OWNED: {
    httpStatus: 403,
    area: "orders",
    description:
      "RX-21: the scheme belongs to the outlet's brand: only franchise HQ changes it (`/franchise/:franchiseId/promotions`). The outlet sees it in its list, read-only.",
  },
  RETURN_CREDIT_NOT_FOUND: {
    httpStatus: 404,
    area: "refunds",
    description:
      "ORD-5: no return credit with that id in this business (a `return_credit` payment's `returnCreditId`, or `GET …/returns/credits/:id`). Credits are tied to the business that issued them.",
  },
  RETURN_CREDIT_AMBIGUOUS: {
    httpStatus: 409,
    area: "refunds",
    description:
      "QA-F2: `GET …/returns/credits/:id` was given the slip's short credit number (8 hex digits) and two of this business's credits start with it. The full number or the slip's QR still finds it.",
  },
  RETURN_CREDIT_INSUFFICIENT: {
    httpStatus: 409,
    area: "refunds",
    description:
      "ORD-5: the payment asks for more than the credit's balance (read under the credit's row lock), or the credit is used up. `details`: `balance`, `requested`.",
  },
  RETURN_CREDIT_EXPIRED: {
    httpStatus: 409,
    area: "refunds",
    description:
      "ORD-5: the return credit is past its `credit_expires_at` (credits never expire by default). `details`: `expiresAt`.",
  },
  RETURN_CREDIT_CURRENCY_MISMATCH: {
    httpStatus: 422,
    area: "refunds",
    description:
      "ORD-5: the credit was issued in another currency than the bill's. `details`: `creditCurrency`, `currency`.",
  },
  RETURN_CREDIT_SAME_ORDER: {
    httpStatus: 422,
    area: "refunds",
    description:
      "ORD-5: a return credit can't pay for the bill it was returned from.",
  },
  RETURN_FIND_TERM_REQUIRED: {
    httpStatus: 400,
    area: "refunds",
    description:
      "CQ-14: `POST …/returns/find` needs a `phone`, a `customerId` or a `barcode`.",
  },
  RETURN_CREDIT_OTHER_CUSTOMER: {
    httpStatus: 422,
    area: "refunds",
    description:
      "CQ-14: the credit was returned from another customer's bill than the one attached to this sale (both bills name a customer).",
  },
  RETURN_CREDIT_ID_REQUIRED: {
    httpStatus: 400,
    area: "payments",
    description:
      "ORD-5: a `return_credit` payment must name its credit (`returnCreditId`).",
  },
  RETURN_CREDIT_TENDER_INVALID: {
    httpStatus: 400,
    area: "payments",
    description:
      "ORD-5: a `return_credit` payment carried a tip or cash, was part of a split payment, or `returnCreditId` came with another method.",
  },
  RETURN_CREDIT_REFUND_AS_CREDIT: {
    httpStatus: 422,
    area: "refunds",
    description:
      "ORD-5: return credit is never turned into money. A payment made with return credit comes back only as credit: a return with `refundMethod: original` or `exchange_credit` (not `cash`/`other`), or `POST payments/:id/refund` with `refundMethod: return_credit`, which puts it back on the credit it was spent from (and only a return-credit payment can be refunded that way).",
  },
  OFFLINE_RETURN_CREDIT_NOT_ALLOWED: {
    httpStatus: null,
    area: "devices",
    description:
      "ORD-5: a synced command (`payment.record` or an instant sale's `settle`) spends return credit. Credits are held by the server, so the command is `rejected`; take the payment again once the device is online. Also a 400 on the payment path for a sync-built payment.",
  },

  // ── Finance: cash drawer, payment reports (PRD 13) ───────────────────
  DRAWER_ALREADY_OPEN: {
    httpStatus: 409,
    area: "finance",
    description:
      "A cash drawer session is already open for this business (one drawer per business). `details.sessionId` is the open session.",
  },
  DRAWER_NOT_OPEN: {
    httpStatus: 409,
    area: "finance",
    description:
      "No cash drawer session is open, or the one the client meant (`sessionId`) was closed by someone else first.",
  },
  CASH_NOT_IN_DRAWER: {
    httpStatus: null,
    area: "finance",
    description:
      "Not an error: `drawerWarning.code` on a successful cash refund response (and on a synced offline cash payment). The money was recorded, but no cash drawer was open, so it is in no drawer's count. Not sent when the owner opted out of drawers (`cashDrawerRequired: false`, CQ-3). Online cash payments are refused instead (`CASH_DRAWER_CLOSED`, QA P0-3).",
  },
  CASH_DRAWER_CLOSED: {
    httpStatus: 409,
    area: "finance",
    description:
      "QA P0-3 / CQ-3: a cash payment (or a split with a cash part) taken online while no cash drawer is open and the business needs one for cash (`cashDrawerRequired`, required unless the owner opted out; a brand-new business too). Nothing was recorded. Open the drawer and retry with the same idempotency key; `details.canRecordLate` is true for MANAGER+ of a business with a drawer session to land in, who may resend with `lateCash: true` to record it as late cash in the most recent session.",
  },
  LATE_CASH_REQUIRES_MANAGER: {
    httpStatus: 403,
    area: "finance",
    description:
      "QA P0-3: `lateCash: true` (record cash into the most recent, closed drawer session) is MANAGER+ only.",
  },
  DRAWER_CLOSE_NOT_OPENER: {
    httpStatus: 403,
    area: "finance",
    description:
      "QA P2-7: the drawer was opened by someone else. Only its opener or a MANAGER+ may close it; the variance stays the opener's (`varianceOwner`).",
  },
  DRAWER_COUNT_MISMATCH: {
    httpStatus: 400,
    area: "finance",
    description:
      "The close count is invalid: an unknown denomination, a negative or fractional count, or notes and coins that do not add up to `actualAmount`.",
  },
  DRAWER_NOTE_REQUIRED: {
    httpStatus: 400,
    area: "finance",
    description:
      "The counted cash differs from the expected amount by at least the variance threshold and no close note was given. `details` = {threshold, difference}.",
  },
  FINANCE_RANGE_INVALID: {
    httpStatus: 400,
    area: "finance",
    description:
      "A finance date range is not two `YYYY-MM-DD` dates with `from <= to` spanning at most 366 days.",
  },
  ANALYTICS_COMPARE_INVALID: {
    httpStatus: 400,
    area: "finance",
    description:
      "An analytics `compare` is not `prev` or `week`, or `week` was asked for a range longer than 7 days (analytics-brief an09).",
  },
  EXPORT_TOO_LARGE: {
    httpStatus: 413,
    area: "finance",
    description:
      "The export would exceed the row limit. `details` = {limit, rows}; narrow the range.",
  },

  // ── Finance: GST and exports (PRD 13 §5.4–5.5, finance-brief phase C) ─
  TAX_NOT_ENABLED: {
    httpStatus: 409,
    area: "finance",
    description:
      "The business has tax turned off, so there is no tax return to export. An owner or manager turns it on in Settings → Tax.",
  },
  EINVOICE_IRN_INVALID: {
    httpStatus: 400,
    area: "finance",
    description:
      "TAX-3: an IRN is the 64-character hexadecimal hash the e-invoice portal returns. Record the one the portal issued for this invoice.",
  },
  EINVOICE_NOT_B2B_INVOICE: {
    httpStatus: 409,
    area: "finance",
    description:
      "TAX-3: an IRN can only be recorded on an issued invoice that is waiting for one (`einvoiceStatus` pending or failed); this order is not invoiced, already has an IRN, or needs no e-invoice.",
  },
  GST_NOT_ENABLED: {
    httpStatus: 409,
    area: "finance",
    description:
      "The GST summary is for a GST-registered business: tax is off or the regime is not `gst_india`. `details.regime` is the current regime.",
  },
  ACCOUNTING_PROVIDER_UNSUPPORTED: {
    httpStatus: 400,
    area: "finance",
    description:
      "The accounting export provider is not one of `ACCOUNTING_PROVIDER_IDS`. `details.supported` lists them.",
  },
  ACCOUNTING_EXPORT_NOT_READY: {
    httpStatus: 409,
    area: "finance",
    description:
      "The accounting export is still generating or has failed, so there is no file yet. `details.status` is its state.",
  },
  ACCOUNTING_EXPORT_FAILED: {
    httpStatus: 500,
    area: "finance",
    description:
      "Building the accounting export file failed; the export row is kept as `failed` with the reason. `details.exportId` is the row.",
  },
  PDF_RENDER_FAILED: {
    httpStatus: 500,
    area: "finance",
    description:
      "Rendering a PDF (invoice or report) failed. The request fails; the API keeps running.",
  },

  // ── Finance: expenses (PRD 13 §5.3, finance-brief phase B) ───────────
  EXPENSE_SELF_APPROVAL: {
    httpStatus: 403,
    area: "finance",
    description:
      "Someone else has to approve or reject this expense: the caller added or edited it (D8). Owners never hit this: their own expenses are saved approved.",
  },
  EXPENSE_APPROVER_REQUIRED: {
    httpStatus: 403,
    area: "finance",
    description:
      "A manager’s expense is approved or rejected by an owner (D8). `details.pendingApprover` says who.",
  },
  EXPENSE_STATUS_CHANGED: {
    httpStatus: 409,
    area: "finance",
    description:
      "The expense changed since it was read (its status moved on, or it was edited after `expectedUpdatedAt`). Re-read it before acting. `details.status` is the current status.",
  },
  EXPENSE_NOT_DELETABLE: {
    httpStatus: 409,
    area: "finance",
    description:
      "Only pending or rejected expenses can be deleted; approved and paid ones are in the books (D8). `details.status` is the current status.",
  },
  EXPENSE_RECURRING_INVALID: {
    httpStatus: 400,
    area: "finance",
    description:
      "The repeat settings are invalid: a repeating expense needs a frequency, its end date must be on or after the expense date, and only a repeating, non-rejected expense can have its repeat changed.",
  },
  EXPENSE_PAID_NOT_ALLOWED: {
    httpStatus: 403,
    area: "finance",
    description:
      "Only an owner may add an expense as already paid (`paid: true`), the same people who may mark one paid (CQ-30). Add it without `paid` and an owner marks it paid.",
  },
  EXPENSE_PAYMENT_METHOD_REQUIRED: {
    httpStatus: 400,
    area: "finance",
    description:
      "An expense added as already paid needs its payment method (where the money came from: cash, UPI, …), which the books credit (CQ-30).",
  },
  EXPENSE_CATEGORY_INACTIVE: {
    httpStatus: 400,
    area: "finance",
    description:
      "The expense category is hidden (deleted while in use). Pick an active category.",
  },

  // ── Customer storefront ──────────────────────────────────────────────
  PHONE_VERIFICATION_REQUIRED: {
    httpStatus: 403,
    area: "customer",
    description: "Checkout needs a verified phone (requirePhoneVerification).",
  },
  AGE_CONFIRMATION_REQUIRED: {
    httpStatus: 403,
    area: "customer",
    description:
      "The storefront account has not accepted the notice and confirmed the holder is 18 or older (compliance PR-5).",
  },
  UNDER_MINIMUM_AGE: {
    httpStatus: 403,
    area: "customer",
    description:
      "The holder said they are under 18; storefront accounts are refused and the account is erased (DPDP s.9).",
  },
  INVALID_ORIGIN: {
    httpStatus: 403,
    area: "customer",
    description: "Customer-auth request from an origin that is not allowed.",
  },

  // ── Customers phase A: core, consent, merge, DSR (customers-brief §7) ──
  CUSTOMER_PHONE_INVALID: {
    httpStatus: 400,
    area: "customer",
    description:
      "The phone is not a valid mobile number (normalised to E.164 in the business region).",
  },
  CUSTOMER_PHONE_EXISTS: {
    httpStatus: 409,
    area: "customer",
    description:
      "Another customer of this business already has this phone. The body carries `customerId`.",
  },
  CUSTOMER_NOT_FOUND: {
    httpStatus: 404,
    area: "customer",
    description: "No such customer in this business.",
  },
  CUSTOMER_MERGED: {
    httpStatus: 410,
    area: "customer",
    description:
      "The customer was merged into another; the body carries `mergedInto`.",
  },
  CUSTOMER_ERASED: {
    httpStatus: 409,
    area: "customer",
    description:
      "The customer was erased; its record can no longer be edited, merged or exported.",
  },
  CUSTOMER_HAS_ACTIVITY: {
    httpStatus: 409,
    area: "customer",
    description:
      "Delete refused: the customer has orders, campaign recipients or referrals. Erase instead.",
  },
  CUSTOMER_MERGE_INVALID: {
    httpStatus: 409,
    area: "customer",
    description:
      "Merge refused: same customer, or one side is erased or already merged.",
  },
  CUSTOMER_MERGE_REFERRAL_CONFLICT: {
    httpStatus: 409,
    area: "customer",
    description: "Merge refused: one customer referred the other.",
  },
  CUSTOMER_HAS_OPEN_ORDERS: {
    httpStatus: 409,
    area: "customer",
    description:
      "Merge refused: the duplicate has an order that is not completed or cancelled yet.",
  },
  CONSENT_ATTESTATION_REQUIRED: {
    httpStatus: 422,
    area: "customer",
    description:
      "Recording consent needs `attestation: true` (the customer agreed to the notice shown).",
  },
  CONSENT_REGRANT_REQUIRES_ATTESTATION: {
    httpStatus: 422,
    area: "customer",
    description:
      "The customer unsubscribed; only a fresh staff attestation (not an import) can grant again.",
  },
  CONSENT_CHANNEL_UNAVAILABLE: {
    httpStatus: 422,
    area: "customer",
    description: "Only email marketing consent is collected at launch.",
  },
  CONSENT_EMAIL_REQUIRED: {
    httpStatus: 422,
    area: "customer",
    description:
      "Email marketing consent needs an email address on the customer.",
  },
  ERASE_CONFIRMATION_MISMATCH: {
    httpStatus: 422,
    area: "customer",
    description: "Erase needs the customer's name typed exactly.",
  },

  // ── Assistant ────────────────────────────────────────────────────────
  NO_PROVIDER: {
    httpStatus: 503,
    area: "assistant",
    description: "No AI provider is enabled (also a ready:false status field).",
  },
  ASSISTANT_NOT_AVAILABLE: {
    httpStatus: 503,
    area: "assistant",
    description:
      "The assistant is switched off for this business on the server (AI_TENANT_ENABLE kill switch, compliance PR-1) or no enabled provider is named in the privacy notice (AI_PROVIDERS_DISCLOSED); also a ready:false status field.",
  },
  NO_APPROVAL_SECRET: {
    httpStatus: 503,
    area: "assistant",
    description:
      "AI_TOOL_APPROVAL_SECRET is not set (also a ready:false status field).",
  },
  NO_TOOLS: {
    httpStatus: 403,
    area: "assistant",
    description:
      "The caller's role grants no assistant tools (also a ready:false status field).",
  },
  QUOTA_EXCEEDED: {
    httpStatus: 429,
    area: "assistant",
    description:
      "Assistant allowance used up: details.scope 'business' (this period's business allowance) or 'person' (the caller's daily limit), with details.resetsAt.",
  },
  TURN_TOO_LARGE: {
    httpStatus: 422,
    area: "assistant",
    description:
      "A turn reached the per-turn token ceiling (BE-AI-07) and was ended; arrives as a mid-stream error part and is counted once.",
  },
  SESSION_NOT_FOUND: {
    httpStatus: 404,
    area: "assistant",
    description: "Assistant session not found for this user and business.",
  },
  MESSAGE_NOT_FOUND: {
    httpStatus: 404,
    area: "assistant",
    description: "Assistant message not found in the session.",
  },
  NOTHING_TO_RESUME: {
    httpStatus: 409,
    area: "assistant",
    description:
      "No pending action to answer: already answered (here or on another device), superseded, or a branched copy.",
  },
  NOTHING_TO_REGENERATE: {
    httpStatus: 409,
    area: "assistant",
    description: "There is no assistant reply to regenerate.",
  },
  INVALID_CURSOR: {
    httpStatus: 400,
    area: "assistant",
    description: "Malformed pagination cursor.",
  },
  INVALID_RANGE: {
    httpStatus: 400,
    area: "assistant",
    description: "Invalid usage date range.",
  },
  NOTICE_VERSION_STALE: {
    httpStatus: 409,
    area: "account",
    description:
      "The privacy-notice version acknowledged is not the current one; re-read the notice status and acknowledge again.",
  },
  CONSENT_REQUIRED: {
    httpStatus: 403,
    area: "assistant",
    description:
      "The user has not acknowledged the current assistant data disclosure for this business (BE-AI-03).",
  },
  CONSENT_VERSION_MISMATCH: {
    httpStatus: 409,
    area: "assistant",
    description:
      "The acknowledged disclosure version or provider list is not the current one; re-read status and ask again.",
  },
  INVALID_MESSAGE_PARTS: {
    httpStatus: 400,
    area: "assistant",
    description:
      "A chat message may only carry user text parts within the size limit; approvals go in `approvals` (BE-AI-02).",
  },
  APPROVAL_INCOMPLETE: {
    httpStatus: 400,
    area: "assistant",
    description:
      "An approval continuation must answer every pending action in the turn, once each.",
  },
  PROVIDER_ERROR: {
    httpStatus: null,
    area: "assistant",
    description:
      "The AI provider failed mid-answer (stream error part only; the partial turn is saved).",
  },
  MODEL_UNAVAILABLE: {
    httpStatus: null,
    area: "assistant",
    description:
      "Every enabled AI model refused the request before answering (data policy, key, credits, rate limit); stream error part only, the question is saved. Admin › AI shows each model's reason.",
  },
  MODEL_NOT_ZDR: {
    httpStatus: 400,
    area: "assistant",
    description:
      "Admin › AI: the model has no zero-data-retention endpoint on OpenRouter, so it can't be switched on (compliance PR-1 routing).",
  },
  MODEL_NOT_DEFAULTABLE: {
    httpStatus: 400,
    area: "assistant",
    description:
      "Admin › AI: only a switched-on, tool-capable text model can be a provider's default.",
  },
  INVALID_FEEDBACK_TARGET: {
    httpStatus: 400,
    area: "assistant",
    description: "Feedback can only target an assistant message.",
  },

  // ── Inventory (inventory-brief §7) ───────────────────────────────────
  ITEM_OUT_OF_STOCK: {
    httpStatus: 409,
    area: "inventory",
    description:
      "A line is out of stock by its recipe: QR/online when the channel blocks; POS unless the line carries `stockOverride` (details: lineIndex, menuItemId, optionId, overridable — true on POS, where resending with stockOverride sells it; limitingItemId on POS only).",
  },
  UNIT_INCOMPATIBLE: {
    httpStatus: 422,
    area: "inventory",
    description:
      "A quantity's unit is not in the ingredient's unit family or its custom units.",
  },
  UNIT_FAMILY_LOCKED: {
    httpStatus: 422,
    area: "inventory",
    description:
      "The base unit family of an item with stock or recipe lines cannot change.",
  },
  RECIPE_INGREDIENT_INVALID: {
    httpStatus: 422,
    area: "inventory",
    description:
      "A recipe line names an ingredient that is unknown, archived or another business’s (details: lineIndex).",
  },
  RECIPE_OPTION_INVALID: {
    httpStatus: 422,
    area: "inventory",
    description:
      "An option recipe names an option the item (or modifier group) does not have, or a mode that needs lines has none.",
  },
  INVENTORY_ITEM_INVALID: {
    httpStatus: 422,
    area: "inventory",
    description:
      "A purchase-order line names an unknown, archived or foreign inventory item (details: index).",
  },
  STOCK_ACTION_NOT_ALLOWED: {
    httpStatus: 403,
    area: "inventory",
    description:
      "The caller’s role may not post this movement kind (STAFF: add and waste only) or set a cost.",
  },
  REASON_REQUIRED: {
    httpStatus: 422,
    area: "inventory",
    description:
      "Waste, remove and adjust need a reason code; `other` needs a note.",
  },
  STOCK_WOULD_GO_NEGATIVE: {
    httpStatus: 422,
    area: "inventory",
    description:
      "A manual waste or remove would take on-hand below zero (details: onHandBase).",
  },
  STOCK_UNTRACKED: {
    httpStatus: 422,
    area: "inventory",
    description:
      "The item does not track stock (`trackStock: false`), so it takes no movements.",
  },
  RECEIVE_DUPLICATE_LINE: {
    httpStatus: 422,
    area: "inventory",
    description: "A receive body names the same purchase-order line twice.",
  },
  PO_STATUS_CHANGED: {
    httpStatus: 409,
    area: "inventory",
    description:
      "The purchase order changed status under the write; reload it.",
  },
  COUNT_SCOPE_EMPTY: {
    httpStatus: 422,
    area: "inventory",
    description:
      "A new stock count would hold no lines: no active, stock-tracked item matches its scope.",
  },
  COUNT_SCOPE_INVALID: {
    httpStatus: 422,
    area: "inventory",
    description:
      "A count scope is missing what its type needs (cycle: categories or notCountedDays; spot: itemIds), or names an unknown item (details: field).",
  },
  COUNT_STATUS_CHANGED: {
    httpStatus: 409,
    area: "inventory",
    description:
      "The stock count is no longer in a status that allows this (already submitted, posted or cancelled); reload it (details: status).",
  },
  COUNT_LINE_INVALID: {
    httpStatus: 422,
    area: "inventory",
    description:
      "A count line names an item that is not in this count, or its entry has a bad unit or quantity (details: inventoryItemId, field).",
  },
  COUNT_LINE_REASON_REQUIRED: {
    httpStatus: 422,
    area: "inventory",
    description:
      "A counted line outside its tolerance band has no reason (or `other` without a note); nothing was posted (details: inventoryItemIds).",
  },
  COUNT_SELF_APPROVAL: {
    httpStatus: 403,
    area: "inventory",
    description:
      "The poster entered every out-of-band line of this count themselves and another manager or owner exists to approve it (D13).",
  },
  COUNT_NOTHING_COUNTED: {
    httpStatus: 422,
    area: "inventory",
    description: "The count has no counted lines to submit or post.",
  },
  RESTOCK_LINE_INVALID: {
    httpStatus: 422,
    area: "refunds",
    description:
      "A refund restock names an order line that is not on the order, has no stock items, or more than is left to return (details: orderLineId, maxQty).",
  },

  // ── Inventory phase C: suppliers, purchasing, prep (inventory-brief §5.7–5.8) ─
  SUPPLIER_NAME_TAKEN: {
    httpStatus: 409,
    area: "inventory",
    description:
      "Another supplier of this business already has that name (case and spacing ignored).",
  },
  SUPPLIER_HAS_PURCHASE_ORDERS: {
    httpStatus: 409,
    area: "inventory",
    description:
      "The supplier is named on purchase orders or reorder rules, so it can only be archived (details: purchaseOrders).",
  },
  SUPPLIER_INVALID: {
    httpStatus: 400,
    area: "inventory",
    description:
      "A purchase order or reorder rule names a supplier that is unknown, archived or another business’s.",
  },
  // Supplier v2 (RX-02, lane A).
  SUPPLIER_CODE_TAKEN: {
    httpStatus: 409,
    area: "inventory",
    description:
      "Another supplier of this business already has that supplier code (case ignored; details: field, code).",
  },
  SUPPLIER_PAN_MISMATCH: {
    httpStatus: 400,
    area: "inventory",
    description:
      "The PAN given is not the one inside the supplier's GSTIN (characters 3–12). Leave PAN empty to take it from the GSTIN.",
  },
  SUPPLIER_STATE_MISMATCH: {
    httpStatus: 400,
    area: "inventory",
    description:
      "The state given is not the one the supplier's GSTIN starts with. Leave it empty to take it from the GSTIN.",
  },
  SUPPLIER_STATE_INVALID: {
    httpStatus: 400,
    area: "inventory",
    description: "The state is not a GST state code (`27` for Maharashtra).",
  },
  PO_SUPPLIER_REQUIRED: {
    httpStatus: 422,
    area: "inventory",
    description:
      "A purchase order can’t be sent without a supplier (auto-reorder drafts start without one).",
  },
  PO_DATES_INVALID: {
    httpStatus: 422,
    area: "inventory",
    description:
      "The expected date is before the order date, or a date is not a calendar date.",
  },
  PO_NOT_RECEIVABLE: {
    httpStatus: 409,
    area: "inventory",
    description:
      "Only a sent or partly received purchase order can be received (details: status).",
  },
  // ── Lane A: PO v2 (RX-03) ──
  PO_CATALOG_ITEM_INVALID: {
    httpStatus: 422,
    area: "inventory",
    description:
      "A purchase-order line names a catalog item or variant that is unknown, archived or another business's, or an item with variants without naming one (details: index, reason).",
  },
  PO_VARIANT_NO_STOCK_LINK: {
    httpStatus: 422,
    area: "inventory",
    description:
      "A purchase-order line names a catalog variant (or item) that is not linked to exactly one stock item of this outlet. Link it in the item's stock settings first (details: index, catalogItemId, variantId).",
  },
  PO_TAX_INVALID: {
    httpStatus: 422,
    area: "inventory",
    description:
      "A purchase-order line's GST rate is not a GST rate, its HSN is not 4, 6 or 8 digits, or GST was given for a business that is not on GST (details: index, field).",
  },
  PO_NOT_SHAREABLE: {
    httpStatus: 409,
    area: "inventory",
    description:
      "Only a sent, partly received or received purchase order can be shared with the supplier (details: status).",
  },
  PO_EMAIL_REQUIRED: {
    httpStatus: 422,
    area: "inventory",
    description:
      "Emailing a purchase order needs an address: the supplier has none on file and none was given.",
  },
  PO_EMAIL_FAILED: {
    httpStatus: 502,
    area: "inventory",
    description:
      "The purchase order could not be emailed just now (the mail provider refused or is paused). Try again, or download the PDF and send it yourself.",
  },
  // ── Lane A: GRN v2 (RX-04) ──
  GRN_COST_ABOVE_PO: {
    httpStatus: 422,
    area: "inventory",
    description:
      "A receipt line on an owner-approved purchase order is billed above the approved price plus the receipt-cost tolerance. Only an owner can accept it, with costOverride and a note (details: purchaseOrderItemId, poPrice, maxPrice).",
  },
  GRN_OVERRIDE_NOTE_REQUIRED: {
    httpStatus: 422,
    area: "inventory",
    description:
      "An owner accepting a receipt price above the approved PO price must say why (costOverrideNote).",
  },
  GRN_LANDED_NO_LINES: {
    httpStatus: 422,
    area: "inventory",
    description:
      "Freight or other charges were entered on a receipt where nothing is received into stock to carry them.",
  },
  GRN_CODE_NOT_FOUND: {
    httpStatus: 404,
    area: "inventory",
    description:
      "A scanned barcode or SKU matches no catalog item, variant or stock item of this outlet (details: code).",
  },
  GRN_LINE_INVALID: {
    httpStatus: 422,
    area: "inventory",
    description:
      "A direct goods-receipt line names neither or both of a stock item and a catalog product, an unknown or inactive stock item, the same item twice, or receives nothing (details: index, reason).",
  },
  GRN_APPROVAL_REQUIRED: {
    httpStatus: 403,
    area: "inventory",
    description:
      "A direct goods receipt (no purchase order) whose value with charges is above the PO approval threshold needs an owner (details: threshold).",
  },
  GRN_INVOICE_INVALID: {
    httpStatus: 422,
    area: "inventory",
    description:
      "The supplier invoice date is not a calendar date or is in the future (details: field).",
  },
  // ── Lane A: purchase bills (RX-05) ──
  PURCHASE_BILL_NOT_FOUND: {
    httpStatus: 404,
    area: "inventory",
    description: "RX-05: no purchase bill with that id in this business.",
  },
  PURCHASE_BILL_DUPLICATE_INVOICE: {
    httpStatus: 409,
    area: "inventory",
    description:
      "RX-05: this supplier's invoice number is already on a bill (held or posted) in the same April–March financial year. Numbers compare trimmed, upper-cased, without spaces (details: billId, billNumber, financialYear).",
  },
  PURCHASE_BILL_LINE_INVALID: {
    httpStatus: 422,
    area: "inventory",
    description:
      "RX-05: a bill line names a receipt line of another business or supplier, the same receipt line or receipt charges twice, charges already billed, a receipt with no charges, bills nothing, or the bill is too large for one document (details: index, reason).",
  },
  PURCHASE_BILL_INVOICE_INVALID: {
    httpStatus: 422,
    area: "inventory",
    description:
      "RX-05: the supplier invoice number is missing, or its date is not a calendar date or is in the future in the business's time zone (details: field).",
  },
  PURCHASE_BILL_ITC_REASON_REQUIRED: {
    httpStatus: 422,
    area: "inventory",
    description:
      "RX-05: a line marked not eligible for input tax credit needs a reason (an s.17(5) blocked credit or `other`) (details: index).",
  },
  PURCHASE_BILL_NOT_HELD: {
    httpStatus: 409,
    area: "inventory",
    description:
      "RX-05: only a held bill can be released or cancelled; this one is already posted or cancelled (details: status).",
  },
  PURCHASE_BILL_RELEASE_NOTE_REQUIRED: {
    httpStatus: 422,
    area: "inventory",
    description: "RX-05: an owner releasing a held bill must say why (note).",
  },
  PURCHASE_BILL_RANGE_INVALID: {
    httpStatus: 422,
    area: "inventory",
    description:
      "RX-05: the purchase register range is not `from` ≤ `to` as `YYYY-MM-DD`, or spans more than `PURCHASE_REGISTER_MAX_DAYS` (details: maxDays).",
  },
  // ── Lane A: purchase returns / debit notes (RX-06) ──
  PURCHASE_RETURN_NOT_FOUND: {
    httpStatus: 404,
    area: "inventory",
    description: "RX-06: no purchase return (debit note) with that id in this business.",
  },
  PURCHASE_RETURN_BILL_INVALID: {
    httpStatus: 422,
    area: "inventory",
    description:
      "RX-06: the bill to return against is not this business's, not this supplier's, or not posted (held and cancelled bills have nothing to return) (details: field, status?).",
  },
  PURCHASE_RETURN_LINE_INVALID: {
    httpStatus: 422,
    area: "inventory",
    description:
      "RX-06: a return line names a bill line of another bill, the same source twice, an item not on this business, a quantity of zero, or the return is empty or too large (details: index, reason).",
  },
  PURCHASE_RETURN_QTY_EXCEEDED: {
    httpStatus: 422,
    area: "inventory",
    description:
      "RX-06: a line returns more than is left: from stock, the bill line's received (matched) quantity less what was already returned; damaged, the receipt's damaged quantity the bill charged for less what was already returned. Checked under the row locks (details: index, source, returnable).",
  },
  PURCHASE_RETURN_REASON_REQUIRED: {
    httpStatus: 422,
    area: "inventory",
    description:
      "RX-06: a purchase return needs a reason; `other` and a return without a bill also need a note (details: field).",
  },
  // ── Lane A: vendor payments and payables (RX-07) ──
  VENDOR_PAYMENT_NOT_FOUND: {
    httpStatus: 404,
    area: "inventory",
    description: "RX-07: no vendor payment with that id in this business.",
  },
  VENDOR_PAYMENT_INVALID: {
    httpStatus: 422,
    area: "inventory",
    description:
      "RX-07: the payment can't be recorded as sent: the money account doesn't suit the method (cash from the drawer or cash in hand, the rest from the bank), a cheque has no number, the date is in the future, or a drawer payment isn't dated today (details: field).",
  },
  VENDOR_PAYMENT_ALLOCATION_INVALID: {
    httpStatus: 422,
    area: "inventory",
    description:
      "RX-07: an allocation names a bill that isn't this supplier's posted bill, the opening payable when there is none to pay, the same bill twice, or the allocations add up to more than the payment (or what is left of it) (details: index?, reason).",
  },
  VENDOR_PAYMENT_OVER_ALLOCATED: {
    httpStatus: 422,
    area: "inventory",
    description:
      "RX-07: an allocation is more than the bill (or the opening payable) still owes: total less debit notes less earlier payments, checked under the bill's row lock (details: index, outstanding).",
  },
  VENDOR_PAYMENT_DRAWER_CLOSED: {
    httpStatus: 409,
    area: "inventory",
    description:
      "RX-07: a payment from the cash drawer needs an open drawer session; open the drawer or pay from cash in hand.",
  },
  VENDOR_PAYMENT_ALREADY_VOIDED: {
    httpStatus: 409,
    area: "inventory",
    description:
      "RX-07b: the payment is already voided (voiding it again changes nothing; details: voidedAt).",
  },
  VENDOR_PAYMENT_VOID_REASON_REQUIRED: {
    httpStatus: 422,
    area: "inventory",
    description: "RX-07b: voiding a payment needs a reason (details: field).",
  },
  VENDOR_PAYMENT_VOID_DRAWER_CLOSED: {
    httpStatus: 409,
    area: "inventory",
    description:
      "RX-07b: the payment was a payout from a cash drawer session that has since closed (its count is final), so it can't be voided; record the money coming back another way.",
  },
  PAYABLE_OPENING_LOCKED: {
    httpStatus: 409,
    area: "inventory",
    description:
      "RX-07: the supplier's opening payable (and its date) can't change once a bill, a debit note or a payment exists for them.",
  },
  PAYABLE_RANGE_INVALID: {
    httpStatus: 422,
    area: "inventory",
    description:
      "RX-07: the statement range is not `from` ≤ `to` as `YYYY-MM-DD`, or spans more than `SUPPLIER_STATEMENT_MAX_DAYS` (details: maxDays).",
  },
  // ── Lane A: brand supplier master + central PO allocation (RX-51) ──
  SUPPLIER_BRAND_MANAGED: {
    httpStatus: 409,
    area: "inventory",
    description:
      "RX-51: this supplier is linked to the brand's supplier master, so its name, code, GSTIN, PAN, address, contact, terms, categories and bank details are set by head office (HQ › Suppliers). The outlet keeps its own notes, status and opening balance. `details` = {fields}.",
  },
  SUPPLIER_BRAND_NOT_FOUND: {
    httpStatus: 404,
    area: "inventory",
    description: "RX-51: no brand supplier with that id in this franchise.",
  },
  PO_ALLOCATION_NOT_WAREHOUSE: {
    httpStatus: 409,
    area: "inventory",
    description:
      "RX-51: only a warehouse business allocates a purchase order to branches (central buying, retail-erp-plan §8 Q4). A store orders for itself.",
  },
  PO_ALLOCATION_CLOSED: {
    httpStatus: 409,
    area: "inventory",
    description:
      "RX-51: the purchase order is cancelled, so its branch allocation can't change and nothing can be sent from it. `details` = {status}.",
  },
  PO_ALLOCATION_INVALID: {
    httpStatus: 422,
    area: "inventory",
    description:
      "RX-51: an allocation names a line not on this order, a branch the warehouse can't transfer to (another brand, a franchisee, closed, or itself), the same branch twice on a line, a quantity below zero, or more than the line ordered in total. `details` = {index?, purchaseOrderItemId?, businessId?, reason}.",
  },
  PO_ALLOCATION_BELOW_SENT: {
    httpStatus: 409,
    area: "inventory",
    description:
      "RX-51: a branch's allocation can't go below what has already been dispatched to it from this order (a transfer that left the warehouse). Quantities on transfers not yet dispatched are released by cancelling those transfers. `details` = {purchaseOrderItemId, businessId, sentBase}.",
  },
  PO_ALLOCATION_NOTHING_TO_SEND: {
    httpStatus: 409,
    area: "inventory",
    description:
      "RX-51: nothing on this order is received and still allocated to a branch, so no transfer would be created. Receive the goods (GRN) or allocate them first.",
  },
  PO_ALLOCATION_BUSY: {
    httpStatus: 409,
    area: "inventory",
    description:
      "RX-51: transfers are already being created from this order (another request holds it for up to two minutes). Wait and refresh.",
  },
  PO_ALLOCATION_STOCK_LINK_CHANGED: {
    httpStatus: 409,
    area: "inventory",
    description:
      "RX-51: a line's product is now linked to another stock item at the warehouse than the one the order received into, so the transfer would move the wrong stock. Nothing was created. `details` = {purchaseOrderItemId}.",
  },
  RECEIVE_LINE_CLOSED: {
    httpStatus: 409,
    area: "inventory",
    description:
      "A receive names a purchase-order line that is already closed (received or closed short).",
  },
  RECEIVE_LINE_INVALID: {
    httpStatus: 422,
    area: "inventory",
    description:
      "A receive line is not on this purchase order, or receives nothing without closing the line short.",
  },
  RECEIVE_OVER_TOLERANCE: {
    httpStatus: 422,
    area: "inventory",
    description:
      "A line would be received above the over-delivery limit (default +10 %). Raise the PO quantity first (details: purchaseOrderItemId, variancePct, maxPct).",
  },
  RECEIVE_REASON_REQUIRED: {
    httpStatus: 422,
    area: "inventory",
    description:
      "An over-delivery, or closing a line short, needs a reason; `other` needs a note (details: purchaseOrderItemId, verdict).",
  },
  RECEIVE_USE_PO: {
    httpStatus: 409,
    area: "inventory",
    description:
      "STAFF scanned an item that is on an open purchase order: receive it against the PO instead (details: purchaseOrderId).",
  },
  PREP_RECIPE_MISSING: {
    httpStatus: 422,
    area: "inventory",
    description:
      "A prep item has no recipe (or no batch yield), so it can’t be produced.",
  },
  RECIPE_CYCLE: {
    httpStatus: 422,
    area: "inventory",
    description:
      "A prep recipe uses itself, directly or through other prep items, or nests deeper than the limit.",
  },
  PRODUCTION_NOTE_REQUIRED: {
    httpStatus: 422,
    area: "inventory",
    description:
      "The actual yield of a prep batch is outside the prep-yield tolerance (default ±5 %), so it needs a note.",
  },

  // ── Customers phase A: security hardening (customers-brief §7) ──
  CUSTOMER_PHONE_OTP_DISABLED: {
    httpStatus: 403,
    area: "customer",
    description:
      "Customer phone-OTP sign-in is switched off on this deployment (CUSTOMER_PHONE_OTP=off); use another sign-in method.",
  },

  // ── Customers phase B: loyalty and coupons (customers-brief §7, §8, §9) ──
  LOYALTY_DISABLED: {
    httpStatus: 422,
    area: "customer",
    description:
      "Loyalty is off for this business (feature or programme switch), or redemption at the till is switched off.",
  },
  LOYALTY_INSUFFICIENT_POINTS: {
    httpStatus: 409,
    area: "customer",
    description:
      "The customer doesn't have that many points. The body carries `available`.",
  },
  LOYALTY_BELOW_MINIMUM_REDEMPTION: {
    httpStatus: 422,
    area: "customer",
    description:
      "Fewer points than the programme's minimum redemption. The body carries `minimum`.",
  },
  LOYALTY_REDEMPTION_CAP: {
    httpStatus: 422,
    area: "customer",
    description:
      "More than the redemption cap (a % of the bill after discount). The body carries `maxPoints`, `maxValue` and `maxPctOfBill`.",
  },
  LOYALTY_ONCE_PER_DAY: {
    httpStatus: 409,
    area: "customer",
    description:
      "The customer already redeemed points today (business timezone) and the programme allows one redemption a day.",
  },
  LOYALTY_CUSTOMER_REQUIRED: {
    httpStatus: 422,
    area: "customer",
    description:
      "Points can only be redeemed on an order with a customer attached.",
  },
  LOYALTY_REDEMPTION_LOCKED: {
    httpStatus: 409,
    area: "customer",
    description:
      "The order is paid or closed; its points redemption can no longer change.",
  },
  LOYALTY_ORDER_NOT_ELIGIBLE: {
    httpStatus: 422,
    area: "customer",
    description:
      "Points are earned only on a completed order, by the order's own customer.",
  },
  LOYALTY_TIER_ORDER: {
    httpStatus: 422,
    area: "customer",
    description:
      "Tier thresholds must start at 0 and strictly increase, with unique names and multipliers between 0.01 and 10.",
  },
  LOYALTY_ADJUST_NEGATIVE: {
    httpStatus: 409,
    area: "customer",
    description: "The adjustment would take the balance below zero.",
  },
  ENDPOINT_REMOVED: {
    httpStatus: 410,
    area: "customer",
    description:
      "The endpoint was removed. The body says what replaces it (standalone redeem → the order's loyalty-redemption; `analytics/{dashboard,payments,hourly,daily/*}` → `home` + `analytics/overview`, analytics-brief D14).",
  },
  REPORT_QUERY_INVALID: {
    httpStatus: 400,
    area: "finance",
    description:
      "A report-builder query names an unknown or incompatible dimension, metric, filter or sort (item dimensions take item metrics only; item figures cannot be split by payment method). The message says which.",
  },
  REPORT_NOT_FOUND: {
    httpStatus: 404,
    area: "finance",
    description:
      "The saved report does not exist in this business, or it is a colleague’s private report (run: yours or shared; delete: yours only).",
  },
  HOME_LINE_FAILED: {
    httpStatus: null,
    area: "business",
    description:
      "One live line of `GET …/home` (orders, tables, drawer, approvals, low stock, reservations, on duty) failed to load; it is null and listed in `errors[]` with this code. The rest of the response is valid.",
  },
  COUPON_INVALID: {
    httpStatus: 422,
    area: "customer",
    description:
      "The code doesn't exist, is inactive or archived, or can't be used here. The only coupon code shown to the public.",
  },
  COUPON_EXPIRED: {
    httpStatus: 422,
    area: "customer",
    description: "Staff only: the coupon's window has ended.",
  },
  COUPON_NOT_STARTED: {
    httpStatus: 422,
    area: "customer",
    description: "Staff only: the coupon's window hasn't started.",
  },
  COUPON_LIMIT_REACHED: {
    httpStatus: 422,
    area: "customer",
    description: "Staff only: the coupon has reached its total uses.",
  },
  COUPON_ALREADY_USED: {
    httpStatus: 422,
    area: "customer",
    description:
      "Staff only: this customer has used the coupon as many times as allowed.",
  },
  COUPON_FIRST_ORDER_ONLY: {
    httpStatus: 422,
    area: "customer",
    description: "Staff only: the coupon is for a customer's first order.",
  },
  COUPON_DELIVERY_ONLY: {
    httpStatus: 422,
    area: "customer",
    description:
      "Staff only: a free-delivery coupon on an order that isn't delivery.",
  },
  COUPON_MIN_ORDER_NOT_MET: {
    httpStatus: 422,
    area: "customer",
    description:
      "Staff only: the order is below the coupon's minimum. The body carries `minOrderValue`.",
  },
  COUPON_CHANNEL_UNAVAILABLE: {
    httpStatus: 422,
    area: "customer",
    description:
      "Staff only: the coupon isn't accepted on this channel (POS, QR or online).",
  },
  COUPON_CUSTOMER_REQUIRED: {
    httpStatus: 422,
    area: "customer",
    description:
      "The coupon has a per-customer or first-order rule: attach a customer to the order first.",
  },
  COUPON_SIGN_IN_REQUIRED: {
    httpStatus: 422,
    area: "customer",
    description:
      "The coupon has a per-customer or first-order rule: the customer must sign in to use it.",
  },
  COUPON_PHONE_VERIFICATION_REQUIRED: {
    httpStatus: 422,
    area: "customer",
    description:
      "The coupon has a per-customer or first-order rule and the signed-in guest's phone isn't verified (sign-in at checkout off, QA-6): verify a phone to use it.",
  },
  COUPON_CHANGED: {
    httpStatus: 409,
    area: "customer",
    description: "The coupon changed since it was previewed; re-apply it.",
  },
  COUPON_ONE_PER_ORDER: {
    httpStatus: 409,
    area: "customer",
    description: "The order already has a coupon. Remove it first.",
  },
  COUPON_CODE_EXISTS: {
    httpStatus: 409,
    area: "customer",
    description: "Another coupon of this business has this code.",
  },
  COUPON_IN_USE: {
    httpStatus: 409,
    area: "customer",
    description: "A coupon with uses can't be deleted. Archive it instead.",
  },
  COUPON_DISCOUNT_LOCKED: {
    httpStatus: 409,
    area: "customer",
    description:
      "A coupon is applied to the order: remove the coupon before adding a manual discount (no stacking).",
  },
  COUPON_NOT_APPLICABLE: {
    httpStatus: 409,
    area: "customer",
    description:
      "The order is paid or closed; its coupon can no longer change.",
  },

  // ── Customers phase C: campaigns and segments (customers-brief §5.6-5.8, §7) ──
  CAMPAIGN_NOT_FOUND: {
    httpStatus: 404,
    area: "customer",
    description: "No campaign with this id in the business.",
  },
  CAMPAIGN_ALREADY_SENDING: {
    httpStatus: 409,
    area: "customer",
    description:
      "The campaign left draft/scheduled already (another send won, or it was sent). Refresh its status; no error to show.",
  },
  CAMPAIGN_NO_RECIPIENTS: {
    httpStatus: 422,
    area: "customer",
    description:
      "Nobody in the audience can receive it (no consent, unsubscribed, no email, contacted recently, or its segment was deleted). `details.excluded` has the counts.",
  },
  CAMPAIGN_SENDER_INCOMPLETE: {
    httpStatus: 422,
    area: "customer",
    description:
      "The sender details are incomplete: a postal address (and a valid reply-to, when set) is required before the first send.",
  },
  CAMPAIGN_CHANNEL_UNAVAILABLE: {
    httpStatus: 422,
    area: "customer",
    description: "Only email campaigns are available at launch.",
  },
  CAMPAIGN_OUTSIDE_SEND_WINDOW: {
    httpStatus: 422,
    area: "customer",
    description:
      "Marketing goes out only inside the business-time send window (default 10:00-21:00). `details` = {window, nextWindowStart}.",
  },
  CAMPAIGN_SCHEDULE_INVALID: {
    httpStatus: 422,
    area: "customer",
    description:
      "The schedule time is not a valid future business-time wall clock (`YYYY-MM-DDTHH:mm`, at most 90 days ahead).",
  },
  CAMPAIGN_ALLOWANCE_EXHAUSTED: {
    httpStatus: null,
    area: "customer",
    description:
      "Pause reason (pricing v3 §3.14): the plan's campaign emails for this business-local month are used up; sending resumes when the next month starts.",
  },
  CAMPAIGN_DAILY_CAP_REACHED: {
    httpStatus: null,
    area: "customer",
    description:
      "Pause reason: today's email cap for the business is used up; sending resumes at the next window start.",
  },
  CAMPAIGN_NOT_EDITABLE: {
    httpStatus: 409,
    area: "customer",
    description:
      "The action does not apply in the campaign's current status (e.g. resume a campaign that is not paused, delete one that is sending). `details.status` has the status.",
  },
  CAMPAIGN_SETTINGS_INVALID: {
    httpStatus: 422,
    area: "customer",
    description:
      "Campaign settings out of bounds: the window must sit inside 08:00-22:00 with start before end; the frequency cap can only tighten (≤ 2 per ≥ 7 days); the daily cap is 1-2,000.",
  },
  MAIL_QUOTA_PAUSED: {
    httpStatus: null,
    area: "customer",
    description:
      "Recipient/campaign state: the mail provider reported its quota exhausted, so the recipient was deferred (not sent) and the campaign paused until the quota resets.",
  },
  SEGMENT_NOT_FOUND: {
    httpStatus: 404,
    area: "customer",
    description: "No segment with this id in the business.",
  },
  SEGMENT_IN_USE: {
    httpStatus: 409,
    area: "customer",
    description:
      "A scheduled, sending or paused campaign uses this segment; finish or cancel it first. `details.campaigns` has the count.",
  },
  SEGMENT_RULE_INVALID: {
    httpStatus: 400,
    area: "customer",
    description:
      "A segment rule is out of bounds or unknown (`details.field`). Rules: minOrders ≥ 0, minSpend ≥ 0, lastVisitDays 1-3650, tags, status, tierId (loyalty on).",
  },
  UNSUBSCRIBE_TOKEN_INVALID: {
    httpStatus: 404,
    area: "customer",
    description:
      "The unsubscribe link is malformed or its signature does not verify.",
  },

  // ── POS change feed (OFF-02a) ────────────────────────────────────────
  CHANGES_CURSOR_INVALID: {
    httpStatus: 400,
    area: "devices",
    description:
      "`GET …/pos/changes` without a `since` cursor, or with one that is not a cursor this API issued. Take a fresh one from `sync-state.changes.cursor`.",
  },
  CHANGES_CURSOR_EXPIRED: {
    httpStatus: 410,
    area: "devices",
    description:
      "The `since` cursor is older than the oldest kept change (7 days), so changes may be missing. Refetch every family, then continue from `sync-state.changes.cursor`.",
  },

  // ── Devices (TAURI-03: pairing, device-bound bearer sessions) ────────
  DEVICE_SIGNATURE_INVALID: {
    httpStatus: 401,
    area: "devices",
    description:
      "The device headers are missing, malformed, too old (more than 5 minutes off the server clock) or the signature does not verify against the registered key.",
  },
  DEVICE_REVOKED: {
    httpStatus: 401,
    area: "devices",
    description:
      "The device was removed in Settings › Devices. `details.wipe` says whether to wipe local data (after syncing). Sign-in on it is refused until it is paired again.",
  },
  DEVICE_NOT_FOUND: {
    httpStatus: 404,
    area: "devices",
    description: "No such device in this business (or among your own devices).",
  },
  DEVICE_KEY_INVALID: {
    httpStatus: 400,
    area: "devices",
    description:
      "The public key is not a base64 SPKI key of the stated algorithm (`ed25519` or `p256`).",
  },
  DEVICE_LIMIT: {
    httpStatus: 409,
    area: "devices",
    description:
      "The business is at its plan's paired-device limit (pricing v3 §3.12: Free 1, Starter 3, Growth+ unlimited). `details.used`, `details.limit`. Existing devices are never revoked; remove one or upgrade.",
  },
  KDS_SCREEN_LIMIT: {
    httpStatus: 409,
    area: "devices",
    description:
      "The business is at its plan's kitchen screen limit (pricing v4: Starter 1 active kitchen station, Growth+ unlimited). `details.used`, `details.limit`. Existing stations are never switched off; switch one off or upgrade.",
  },
  DEVICE_LIMIT_REACHED: {
    httpStatus: 409,
    area: "devices",
    description:
      "The business has the most devices it can register (50), or you have 10 personal devices. Remove one first.",
  },
  DEVICE_BUSINESS_MISMATCH: {
    httpStatus: 403,
    area: "devices",
    description:
      "A shared device only reaches the business it was paired to. Sign in on the web or on your own phone for other businesses.",
  },
  DEVICE_SIGN_IN_FORBIDDEN: {
    httpStatus: 403,
    area: "devices",
    description:
      "This account cannot sign in on this device: not a member of the business it is paired to, a support session, or the device belongs to someone else.",
  },
  // ── Offline grant (OFF-02b) ──────────────────────────────────────────
  OFFLINE_GRANT_DEVICE_INELIGIBLE: {
    httpStatus: 403,
    area: "devices",
    description:
      "Offline grants and device PINs are only for shared (paired) devices. A personal phone never works offline.",
  },
  OFFLINE_GRANT_DISABLED: {
    httpStatus: 403,
    area: "devices",
    description:
      "The owner turned offline selling off in Settings › Offline, so no grant is issued and the device stays read-only offline.",
  },
  OFFLINE_ROLE_INELIGIBLE: {
    httpStatus: 403,
    area: "devices",
    description:
      "Your role can’t work offline (accountants and support sessions never do), so you can’t fetch a grant or set a device PIN.",
  },
  OFFLINE_GRANT_UNAVAILABLE: {
    httpStatus: 503,
    area: "devices",
    description:
      "The server has no offline grant signing key configured (`OFFLINE_GRANT_SIGNING_KEY`). Online use is unaffected.",
  },
  // ── Offline sync (OFF-03a): per-command codes in a 200 batch answer ───
  OFFLINE_SYNC_DEVICE_INELIGIBLE: {
    httpStatus: 403,
    area: "devices",
    description:
      "Only a shared device paired to this business, signed in on that device, can upload offline commands (not a personal phone, a browser or a support session).",
  },
  // ── LAN hub (LAN-01, offline-write-brief §10) ─────────────────────────
  HUB_DEVICE_INELIGIBLE: {
    httpStatus: 409,
    area: "devices",
    description:
      "Only an active shared Windows device of this business can be the outlet hub (not a phone, a personal device or a removed one).",
  },
  HUB_DESIGNATION_CONFLICT: {
    httpStatus: 409,
    area: "devices",
    description:
      "Another hub was designated for this business at the same moment. Reload Settings › Devices and try again.",
  },
  HUB_NOT_DESIGNATED: {
    httpStatus: 403,
    area: "devices",
    description:
      "A sync batch said it came `via` a hub, but the uploading device is not this business’s designated hub (or `via` names another device). Nothing in the batch was applied.",
  },
  HUB_RUNTIME_OUTDATED: {
    httpStatus: 403,
    area: "devices",
    description:
      "CAT-9: the hub relaying this batch runs an app version older than item variants (`x-ocopus-app-version` below 2) and this business sells by variant, so it may have priced variant lines at the item price. Nothing in the batch was applied; the tills send their commands directly. Update the desktop app on the hub PC.",
  },
  OFFLINE_BATCH_INVALID: {
    httpStatus: 400,
    area: "devices",
    description:
      "The sync batch is malformed: `commands` must be a list of 1–50 commands, at most 1 MB.",
  },
  OFFLINE_COMMAND_INVALID: {
    httpStatus: null,
    area: "devices",
    description:
      "A command’s envelope or payload is malformed (wrong version, ids, seq, time, kind or DTO). Rejected; the device puts it in review.",
  },
  OFFLINE_SIGNATURE_INVALID: {
    httpStatus: null,
    area: "devices",
    description:
      "The command’s capture signature does not verify with the device’s registered key, or it names another device or business. Rejected and not stored.",
  },
  OFFLINE_SEQ_REPLAYED: {
    httpStatus: null,
    area: "devices",
    description:
      "Another command already used this device sequence number. Rejected: a device never reuses a `seq`.",
  },
  OFFLINE_ID_CONFLICT: {
    httpStatus: null,
    area: "devices",
    description:
      "A client-minted order, line or payment id is already taken. Rejected; deliberately says nothing about whose.",
  },
  OFFLINE_GRANT_UNKNOWN: {
    httpStatus: null,
    area: "devices",
    description:
      "The command cites an offline grant that was never issued to this device and business.",
  },
  OFFLINE_GRANT_EXPIRED: {
    httpStatus: null,
    area: "devices",
    description:
      "The command was captured after its grant expired (10 minutes’ grace). New orders stop when a grant expires.",
  },
  OFFLINE_ACTOR_NOT_MEMBER: {
    httpStatus: null,
    area: "devices",
    description:
      "The person who captured the command was not an active member with that role at capture time, or is not in the cited grant (or, online, is not the person signed in). A manager can adopt it in review.",
  },
  OFFLINE_ACTION_NOT_ALLOWED: {
    httpStatus: null,
    area: "devices",
    description:
      "The grant does not let this person do this offline (for example a void after the KOT without a manager or an offline approval, or cancelling a printed order as STAFF).",
  },
  OFFLINE_TENDER_UNAVAILABLE: {
    httpStatus: null,
    area: "devices",
    description:
      "This tender can’t be recorded offline: only cash, a card on a standalone terminal (last 4 + approval code) and UPI on a static QR (OFF-06), and only tenders in the person’s grant.",
  },
  OFFLINE_RETURN_NOT_ALLOWED: {
    httpStatus: null,
    area: "devices",
    description:
      "ORD-4: a sync command of kind `order.return` or `payment.refund` (`OFFLINE_REFUSED_COMMAND_KINDS`): returns and refunds are online only, so the command is `rejected`. Make it again once the device is online.",
  },
  REFUND_NOT_ALLOWED: {
    httpStatus: 409,
    area: "refunds",
    description:
      "OFF-06: this payment can’t be refunded, because it is a UPI payment a manager marked not received (no money arrived to give back).",
  },
  UPI_VERIFICATION_NOT_PENDING: {
    httpStatus: 409,
    area: "payments",
    description:
      "Payments › UPI to verify (OFF-06, BE-OFF-11): this payment is not an unverified UPI payment any more (another manager confirmed or disputed it, or it was never one). Refresh the list.",
  },
  OFFLINE_COMMAND_UNSUPPORTED: {
    httpStatus: null,
    area: "devices",
    description:
      "This action can’t be replayed from a device: coupons, points, customers, delivery and app orders are online only.",
  },
  DEPENDENCY_PENDING: {
    httpStatus: null,
    area: "devices",
    description:
      "A command this one depends on is not applied yet. Deferred: send it again after its dependency.",
  },
  DEPENDENCY_REJECTED: {
    httpStatus: null,
    area: "devices",
    description:
      "A command this one depends on was rejected, so this one can’t apply. Rejected with it; fix or discard the parent in review.",
  },
  OFFLINE_COMMAND_REJECTED: {
    httpStatus: null,
    area: "devices",
    description:
      'A business rule refused the command (the online route would answer 4xx without a specific code, for example "Order not found" or "Cannot modify a non-active order"); `message` says why. The device puts it in review.',
  },
  OFFLINE_COMMAND_FAILED: {
    httpStatus: null,
    area: "devices",
    description:
      "The server failed to apply the command (not a business rule). Retry with backoff; after 3 failures while others succeed it is reported `stuck`.",
  },
  OFFLINE_REVIEW_NOT_FOUND: {
    httpStatus: 404,
    area: "devices",
    description:
      "Orders › Offline review (OFF-04): the order is not in this business, or the offline sync flagged nothing on it.",
  },
  DEVICE_PIN_USER_LIMIT: {
    httpStatus: 409,
    area: "devices",
    description:
      "This device already has the most people with a device PIN (50). Someone must remove theirs first.",
  },
  PAIRING_CODE_INVALID: {
    httpStatus: 400,
    area: "devices",
    description:
      "The pairing code is wrong, expired or already used (deliberately one answer for all three). Ask a manager for a new code.",
  },
  PAIRING_CODE_LIMIT: {
    httpStatus: 429,
    area: "devices",
    description:
      "The business already has 5 pairing codes waiting. Use one or wait for them to expire (10 minutes).",
  },

  // ── Native sign-in (TAURI-07 / NAT: Google through the system browser) ──
  NATIVE_SIGN_IN_DEVICE_REQUIRED: {
    httpStatus: 403,
    area: "devices",
    description:
      "App sign-in through the system browser starts and finishes only on a request the app signed with its device key.",
  },
  NATIVE_SIGN_IN_REDIRECT_INVALID: {
    httpStatus: 400,
    area: "devices",
    description:
      "The app asked to return to an address that is not one of its registered callbacks (the app scheme or its App Link).",
  },
  NATIVE_SIGN_IN_INVALID: {
    httpStatus: 401,
    area: "devices",
    description:
      "The one-time sign-in code is wrong, expired (60 seconds), already used, or was issued to another device (deliberately one answer for all). Start the sign-in again.",
  },
  NATIVE_SIGN_IN_RATE_LIMITED: {
    httpStatus: 429,
    area: "devices",
    description:
      "Too many app sign-in attempts from this device. Wait a minute and try again.",
  },

  // ── Lane S: stock movement and multi-location (RX-08) ───────────────
  WAREHOUSE_NO_SALES: {
    httpStatus: 409,
    area: "inventory",
    description:
      "RX-08: this business is a warehouse. It holds and moves stock but sells nothing, so orders, payments, the cash drawer, returns and customers are closed here. Sell from a store; move stock with a transfer.",
  },
  WAREHOUSE_NEEDS_FRANCHISE: {
    httpStatus: 400,
    area: "inventory",
    description:
      "RX-08: a warehouse is created by the franchise owner from the franchise (POST /franchises/:id/businesses/create), so it belongs to the brand it supplies. `POST /business` creates stores only.",
  },
  WAREHOUSE_STAYS_IN_BRAND: {
    httpStatus: 409,
    area: "inventory",
    description:
      "RX-08: a warehouse belongs to the brand it supplies. It cannot leave or be removed from its franchise, and it can only be handed to an owner of that franchise (as a company outlet), never to a franchisee.",
  },

  // ── Lane S: stock transfers (RX-09) ─────────────────────────────────
  TRANSFER_NOT_FOUND: {
    httpStatus: 404,
    area: "inventory",
    description:
      "RX-09: no transfer with this id has this outlet as its source or destination.",
  },
  TRANSFER_PARTNER_NOT_FOUND: {
    httpStatus: 404,
    area: "inventory",
    description:
      "RX-09: the other outlet is not one this business can move stock with (not found, another owner, or another brand). Deliberately the same answer for all, so it never confirms another business exists.",
  },
  TRANSFER_SAME_OUTLET: {
    httpStatus: 400,
    area: "inventory",
    description: "RX-09: the source and the destination are the same outlet.",
  },
  TRANSFER_NEEDS_SALE: {
    httpStatus: 409,
    area: "inventory",
    description:
      "RX-09: the two outlets are different businesses (franchisee and company, or two owners' franchisee outlets). Moving stock between them is a sale on a tax invoice, not a transfer.",
  },
  TRANSFER_NEEDS_GSTIN: {
    httpStatus: 409,
    area: "inventory",
    description:
      "RX-11: only one of the two outlets is GST registered. Two registrations move stock on a transfer invoice and one registration on a delivery challan, but an unregistered outlet can neither issue nor claim a transfer invoice: add its GSTIN in Settings › Tax first.",
  },
  TRANSFER_INVOICE_LINE_INCOMPLETE: {
    httpStatus: 422,
    area: "inventory",
    description:
      "RX-11: a line of an inter-GSTIN transfer has no valid HSN code (4, 6 or 8 digits), which a tax invoice to a registered person must carry (Rule 46). Add it to the product, or send it on the dispatch line. `details` = {lineId, item}.",
  },
  TRANSFER_PARTNER_INACTIVE: {
    httpStatus: 409,
    area: "inventory",
    description:
      "RX-09: the other outlet is closed, closing or suspended, so it can't send or receive stock.",
  },
  TRANSFER_WRONG_STATUS: {
    httpStatus: 409,
    area: "inventory",
    description:
      "RX-09: the transfer is not in a state that allows this (approve only `requested`, dispatch only `approved`, receive only `in_transit`/`partially_received`, cancel only before dispatch). `details` = {status}.",
  },
  TRANSFER_WRONG_SIDE: {
    httpStatus: 403,
    area: "inventory",
    description:
      "RX-09: only the source approves and dispatches; only the destination receives. `details` = {side}.",
  },
  TRANSFER_LINE_INVALID: {
    httpStatus: 422,
    area: "inventory",
    description:
      "RX-09: a line is not valid: unknown or inactive stock item, a duplicate, a quantity that is not above zero (or below zero on receive), a line that is not on this transfer, or more than `STOCK_TRANSFER_MAX_LINES` lines. `details` = {index?, lineId?, reason}.",
  },
  TRANSFER_ITEM_NOT_TRACKED: {
    httpStatus: 422,
    area: "inventory",
    description:
      "RX-09: the stock item does not track stock (`trackStock` off), so it can't be moved. `details` = {index, item}.",
  },
  TRANSFER_LINE_NO_STOCK_LINK: {
    httpStatus: 422,
    area: "inventory",
    description:
      "RX-09: the destination has no stock item for a line: the product/variant isn't linked to one stock item there, and no stock item has the line's SKU. Link it (or create the stock item with that SKU) and receive again, or (CQ-24) receive with `createMissing`. `details` = {lineId, sku, item, canCreate}.",
  },
  TRANSFER_DEST_UNPLACEABLE: {
    httpStatus: 422,
    area: "inventory",
    description:
      "CQ-24: a dispatch would strand goods in transit: lines the destination has no usable stock item for (no link, no SKU match; or another unit / untracked). Send with `createAtDestination` (the receiver creates the item on receipt; `missing` lines only) or fix it there. `details` = {outlet, lines: [{lineId, name, sku, reason}], canCreate}.",
  },
  TRANSFER_PARTNER_BLOCKED: {
    httpStatus: 422,
    area: "inventory",
    description:
      "CQ-24: create/dispatch refused: the other outlet is listed as blocked by `GET …/transfers/partners` for a plan or toggle reason (`feature_off`: stock transfers switched off there, so it couldn't receive; `uncovered`). `details` = {outlet, reason}.",
  },
  TRANSFER_SOURCE_NO_ITEM: {
    httpStatus: 422,
    area: "inventory",
    description:
      "CQ-24: asking for stock, the sending outlet carries the product neither in its catalog nor as an active stock item with its SKU. `details` = {index, item, sku, outlet}.",
  },
  TRANSFER_UNIT_MISMATCH: {
    httpStatus: 422,
    area: "inventory",
    description:
      "RX-09: the destination's stock item counts in another base unit (g/ml/pc) than the source's, so the quantity can't be carried over. `details` = {lineId, sourceUnit, destinationUnit}.",
  },

  // ── Lane S: scan stock audit (RX-12) ────────────────────────────────
  STOCK_AUDIT_CODE_NOT_FOUND: {
    httpStatus: 404,
    area: "inventory",
    description:
      "RX-12: a scanned barcode or typed SKU matches no catalog variant and no active stock item of this business. `details` = {code}.",
  },
  STOCK_AUDIT_NO_STOCK_LINK: {
    httpStatus: 422,
    area: "inventory",
    description:
      "RX-12: the scanned variant isn't linked to exactly one stock item (its option recipe has no line, or more than one), so there is nothing to count it against. `details` = {code, item}.",
  },
  STOCK_AUDIT_NOT_ON_COUNT: {
    httpStatus: 422,
    area: "inventory",
    description:
      "RX-12: the scanned item resolves to a stock item that isn't on this count (outside its categories/styles, untracked, or added after the count started). `details` = {code, inventoryItemId, item}.",
  },
  STOCK_AUDIT_NOT_PIECES: {
    httpStatus: 422,
    area: "inventory",
    description:
      "RX-12: the item is weighed or measured (g/ml) and has no count unit, so a scan can't say how much one is. Type its count instead. `details` = {inventoryItemId, item}.",
  },
  STOCK_AUDIT_BELOW_ZERO: {
    httpStatus: 422,
    area: "inventory",
    description:
      "RX-12: taking back more than was scanned for this item in this zone. `details` = {inventoryItemId, zone, scannedBase}.",
  },
  STOCK_AUDIT_APPROVAL_REQUIRED: {
    httpStatus: 403,
    area: "inventory",
    description:
      "RX-12: the count's gross variance value (Σ |line value| at the weighted average cost) is above the business's `countApprovalThreshold`; only an owner can post it. Nothing was posted. `details` = {threshold}.",
  },

  // ── Lane S: replenishment (RX-47) ───────────────────────────────────
  REPLENISH_RULE_INVALID: {
    httpStatus: 422,
    area: "inventory",
    description:
      "RX-47: a reorder rule's settings don't hold together (a max below the reorder point, a velocity window that isn't 7/14/28/56/90, no order quantity on a fixed rule without a max, a stock item that doesn't track stock). `details` = {field}.",
  },
  REPLENISH_WAREHOUSE_UNAVAILABLE: {
    httpStatus: 409,
    area: "inventory",
    description:
      "RX-47: the warehouse named on a rule is not one this outlet can take stock from by challan (not a warehouse of the same entity and GSTIN, closed, or stock transfers aren't on for this business).",
  },
  REPLENISH_RULE_MISSING: {
    httpStatus: 422,
    area: "inventory",
    description:
      "RX-47: a line sent to “create drafts” names a stock item with no reorder rule here, so there is no source to draft it from. `details` = {index}.",
  },
  REPLENISH_LINE_INVALID: {
    httpStatus: 422,
    area: "inventory",
    description:
      "RX-47: a line sent to “create drafts” is on the list twice or has no quantity above zero. `details` = {index, reason}.",
  },

  // ── Lane C: catalog, labels and import (RX-13) ──────────────────────
  VARIANT_GEN_AXES_INVALID: {
    httpStatus: 400,
    area: "catalog",
    description:
      "RX-13: the variant generator needs 1–3 distinct axes, each with 1–40 values of 1–60 characters (duplicates ignored).",
  },
  VARIANT_GEN_AXES_CHANGED: {
    httpStatus: 400,
    area: "catalog",
    description:
      "RX-13: the item already has variants told apart by other axes. The generator only adds values to the same axes; change the axes in the variants list (`PUT …/variants`). `details` = {axes}.",
  },
  VARIANT_GEN_TOO_MANY: {
    httpStatus: 400,
    area: "catalog",
    description:
      "RX-13: the item would have more than 200 variants. `details` = {total, max}.",
  },
  VARIANT_GEN_PRICE_ABOVE_MRP: {
    httpStatus: 400,
    area: "catalog",
    description:
      "RX-13: the generator's price is above its MRP (an MRP is a ceiling, TAX-2). `details` = {price, mrp}.",
  },
  VARIANT_GEN_STYLE_REQUIRED: {
    httpStatus: 400,
    area: "catalog",
    description:
      "RX-13: the SKU pattern uses {style} but neither the body nor the item has a style code.",
  },
  VARIANT_GEN_SKU_PATTERN: {
    httpStatus: 400,
    area: "catalog",
    description:
      "RX-13: the SKU pattern names a token that isn't {style} or an axis key, has a stray brace, or gives an empty or over-64-character SKU. `details` = {token?}.",
  },
  VARIANT_GEN_SKU_NOT_UNIQUE: {
    httpStatus: 400,
    area: "catalog",
    description:
      "RX-13: the SKU pattern gives two combinations the same SKU (it leaves an axis out). `details` = {sku}.",
  },
  VARIANT_GEN_CODE_CLASH: {
    httpStatus: 409,
    area: "catalog",
    description:
      "RX-13: a SKU the generator makes is already a barcode or SKU of another item or variant of the catalog (`catalog_codes` namespace). Nothing was written. `details` = {codes}.",
  },
  VARIANT_GEN_BARCODES_EXHAUSTED: {
    httpStatus: 400,
    area: "catalog",
    description:
      "RX-13: the catalog's in-store EAN-13 sequence (`20` + 10 digits) is used up.",
  },
  VARIANT_GEN_INVENTORY_OFF: {
    httpStatus: 409,
    area: "catalog",
    description:
      "RX-13: `stockLink` asks for a stock item per variant but the `inventory` feature is off for this business. Nothing was written.",
  },
  VARIANT_GEN_STOCK_SKU_TAKEN: {
    httpStatus: 409,
    area: "catalog",
    description:
      "RX-13: a variant's SKU is already used by a stock item that is archived, not counted in pieces or not `kind: retail`, so it can't be its stock link. Nothing was written. `details` = {skus}.",
  },
  IMPORT_UNREADABLE: {
    httpStatus: 400,
    area: "catalog",
    description:
      "RX-16: the uploaded file is not a spreadsheet Luna can read (XLSX or CSV), has no header row, or has no data rows. `details` = {reason}.",
  },
  IMPORT_TOO_LARGE: {
    httpStatus: 413,
    area: "catalog",
    description:
      "RX-16: the uploaded file is larger than `IMPORT_LIMITS.maxBytes`, or has more than `IMPORT_LIMITS.maxRows` data rows. `details` = {maxBytes} or {maxRows}.",
  },
  IMPORT_MAPPING_INVALID: {
    httpStatus: 400,
    area: "catalog",
    description:
      "RX-16: the column mapping names an unknown field or a column the file doesn't have, or leaves a required field unmapped. `details` = {missing?, field?}.",
  },
  IMPORT_FEATURE_OFF: {
    httpStatus: 403,
    area: "catalog",
    description:
      "RX-16: this kind of import needs a feature the business hasn't turned on (items: catalog; stock and suppliers: inventory; customer balances: books). `details` = {feature}.",
  },
  IMPORT_RUN_NOT_FOUND: {
    httpStatus: 404,
    area: "catalog",
    description: "RX-16: no import run with this id in this business.",
  },
  IMPORT_FILE_CHANGED: {
    httpStatus: 409,
    area: "catalog",
    description:
      "RX-16: the file sent with an apply batch is not the file (or mapping) the run started with. Start a new import. Nothing was written.",
  },
  IMPORT_OUT_OF_STEP: {
    httpStatus: 409,
    area: "catalog",
    description:
      "RX-16: the batch doesn't start where the run stopped, or another batch of the run is being written right now. `details` = {nextRow}: continue from there.",
  },
  IMPORT_TEMPLATE_LIMIT: {
    httpStatus: 409,
    area: "catalog",
    description:
      "RX-16: the business already has `IMPORT_LIMITS.maxTemplates` saved mappings for this kind. Delete one first.",
  },
  LABEL_SIZE_CHART_INVALID: {
    httpStatus: 400,
    area: "catalog",
    description:
      "RX-14: `labels.sizeChart` on `PATCH …/settings` must map at most 60 size values (≤ 20 characters) to a measurement (≤ 40 characters), each a non-empty string. Nothing was saved.",
  },

  // ── Lane D: tax and compliance (RX-23) ──────────────────────────────
  SERIES_PREFIX_TAKEN: {
    httpStatus: 409,
    area: "finance",
    description:
      "RX-23: another outlet on the same GSTIN (same owner, or the same franchise company) already uses this invoice prefix this financial year, as its current prefix or on a number it issued, so invoice, credit note, debit note and challan numbers would repeat across the registration. `details` = {prefix, financialYear, outlet?}; `outlet` is named only to a caller who owns or belongs to it. Another owner's outlets are never compared.",
  },

  // ── Lane D: GSTR-1 per GSTIN (RX-26) ────────────────────────────────
  GSTR1_NO_GSTIN: {
    httpStatus: 409,
    area: "finance",
    description:
      "RX-26: GSTR-1 needs GST turned on (regime `gst_india`) with a valid GSTIN in Settings › Tax.",
  },
  GSTR1_PERIOD_INVALID: {
    httpStatus: 400,
    area: "finance",
    description: "RX-26: the GSTR-1 period must be a month written as `YYYY-MM`.",
  },

  // ── Lane D: e-invoice by manual bulk upload (RX-24) ─────────────────
  EINVOICE_NO_GSTIN: {
    httpStatus: 409,
    area: "finance",
    description:
      "RX-24: e-invoice files need a GST-registered business with a valid GSTIN (Settings › Tax, regime `gst_india`, tax on) and e-invoicing switched on.",
  },
  EINVOICE_RANGE_INVALID: {
    httpStatus: 400,
    area: "finance",
    description:
      "RX-24: the e-invoice date range is not `from` ≤ `to` as `YYYY-MM-DD`, or spans more than `EINVOICE_RANGE_MAX_DAYS`. `details` = {maxDays}.",
  },
  EINVOICE_NOTHING_TO_EXPORT: {
    httpStatus: 409,
    area: "finance",
    description:
      "RX-24: no B2B document in this range is ready for the IRP bulk file (none pending, or every one needs a fix first). `details` = {blocked}.",
  },
  EINVOICE_IMPORT_UNREADABLE: {
    httpStatus: 400,
    area: "finance",
    description:
      "RX-24: the uploaded file is not an IRP response Luna can read (JSON, CSV or XLSX with IRN rows), or has no IRN rows.",
  },
  EINVOICE_IMPORT_TOO_LARGE: {
    httpStatus: 413,
    area: "finance",
    description:
      "RX-24: the uploaded IRP response file is larger than `EINVOICE_IMPORT_MAX_BYTES`. `details` = {maxBytes}.",
  },
  EINVOICE_DOCUMENT_NOT_FOUND: {
    httpStatus: 404,
    area: "finance",
    description:
      "RX-24: no e-invoice document with this id in this business.",
  },
  EINVOICE_NOT_CANCELLABLE: {
    httpStatus: 409,
    area: "finance",
    description:
      "RX-24: only a document whose IRN was generated (and not cancelled) can be marked for cancellation.",
  },
  EINVOICE_QR_MISMATCH: {
    httpStatus: 400,
    area: "finance",
    description:
      "RX-24: the signed QR pasted with an IRN is not the portal's QR for this invoice (its IRN, document number, type or value differ, or it is not a signed QR at all).",
  },
  EINVOICE_CANCEL_WINDOW_CLOSED: {
    httpStatus: 409,
    area: "finance",
    description:
      "RX-24: the IRP lets an IRN be cancelled only within 24 hours of its acknowledgement; past that, issue a credit note. `details` = {ackDate}.",
  },

  // ── Lane D: e-way bill by manual bulk upload (RX-25) ────────────────
  EWAY_BILL_NO_GSTIN: {
    httpStatus: 409,
    area: "finance",
    description:
      "RX-25: e-way bill files need a GST-registered business with a valid GSTIN (Settings › Tax, regime `gst_india`, tax on).",
  },
  EWAY_BILL_RANGE_INVALID: {
    httpStatus: 400,
    area: "finance",
    description:
      "RX-25: the e-way bill date range is not `from` ≤ `to` as `YYYY-MM-DD`, or spans more than `EWAY_BILL_RANGE_MAX_DAYS`. `details` = {maxDays}.",
  },
  EWAY_BILL_NOTHING_TO_EXPORT: {
    httpStatus: 409,
    area: "finance",
    description:
      "RX-25: no document in this range is ready for the e-way bill bulk file (or, for the Part-B file, no e-way bill has a vehicle change waiting). `details` = {blocked}.",
  },
  EWAY_BILL_IMPORT_UNREADABLE: {
    httpStatus: 400,
    area: "finance",
    description:
      "RX-25: the uploaded file is not an e-way bill portal result Luna can read (JSON, CSV or XLSX with e-way bill numbers), or has no rows.",
  },
  EWAY_BILL_IMPORT_TOO_LARGE: {
    httpStatus: 413,
    area: "finance",
    description:
      "RX-25: the uploaded e-way bill result file is larger than `EWAY_BILL_IMPORT_MAX_BYTES`. `details` = {maxBytes}.",
  },
  EWAY_BILL_DOCUMENT_NOT_FOUND: {
    httpStatus: 404,
    area: "finance",
    description:
      "RX-25: no e-way bill document (or no invoice that moves goods on this GSTIN) with this id in this business.",
  },
  EWAY_BILL_TRANSPORT_INVALID: {
    httpStatus: 400,
    area: "finance",
    description:
      "RX-25: the transport details break the portal's rules (distance 0–4,000 km, a valid vehicle number or transporter GSTIN/TRANSIN, a transport document for rail and air). `details` = {problems}.",
  },
  EWAY_BILL_LOCKED: {
    httpStatus: 409,
    area: "finance",
    description:
      "RX-25: this e-way bill can't be changed now: it is cancelled or being cancelled, or a vehicle change was asked for before it had a number.",
  },
  EWAY_BILL_NUMBER_INVALID: {
    httpStatus: 400,
    area: "finance",
    description:
      "RX-25: an e-way bill number is the 12-digit number the portal issues.",
  },
  EWAY_BILL_NUMBER_TAKEN: {
    httpStatus: 409,
    area: "finance",
    description:
      "RX-25: this e-way bill number is already recorded on another document of this GSTIN, or this document already has another number.",
  },
  EWAY_BILL_NOT_CANCELLABLE: {
    httpStatus: 409,
    area: "finance",
    description:
      "RX-25: only an e-way bill with a number (and not cancelled) can be marked for cancellation, and only one marked can be confirmed cancelled.",
  },
  EWAY_BILL_CANCEL_WINDOW_CLOSED: {
    httpStatus: 409,
    area: "finance",
    description:
      "RX-25: the portal cancels an e-way bill only within 24 hours of its generation. `details` = {ewbDate}.",
  },

  // ── Lane D: GSTR-2B import + ITC reconciliation (RX-50) ────────────
  GSTR_2B_IMPORT_UNREADABLE: {
    httpStatus: 400,
    area: "finance",
    description:
      "RX-50: the uploaded file is not a GSTR-2B JSON Luna can read (no `rtnprd`/`gstin`/`docdata`, broken JSON, too many documents, or parts of different statements). `details` = {reason}.",
  },
  GSTR_2B_IMPORT_TOO_LARGE: {
    httpStatus: 413,
    area: "finance",
    description:
      "RX-50: a GSTR-2B file is larger than `GSTR2B_IMPORT_MAX_BYTES`, or more than `GSTR2B_IMPORT_MAX_FILES` files were sent. `details` = {maxBytes, maxFiles}.",
  },
  GSTR_2B_GSTIN_MISMATCH: {
    httpStatus: 409,
    area: "finance",
    description:
      "RX-50: the GSTR-2B file is for another GSTIN than the business's (Settings › Tax). `details` = {expectedLast4, fileLast4}.",
  },
  GSTR_2B_PERIOD_MISMATCH: {
    httpStatus: 409,
    area: "finance",
    description:
      "RX-50: the GSTR-2B file is for another month than the one picked. `details` = {expected, file}.",
  },

  // ── Lane E: books (RX-28) ───────────────────────────────────────────
  LEDGER_RANGE_INVALID: {
    httpStatus: 400,
    area: "finance",
    description:
      "RX-28: a books read needs `from` ≤ `to` (or `asOf`) as real `YYYY-MM-DD` dates, and a day-book `cursor` from the previous page. `details` echoes the bad value.",
  },
  LEDGER_ACCOUNT_NOT_FOUND: {
    httpStatus: 404,
    area: "finance",
    description: "RX-28: no ledger account with this id in this business's chart of accounts.",
  },
  PERIOD_LOCK_INVALID: {
    httpStatus: 400,
    area: "finance",
    description:
      "RX-28: the books can be closed through yesterday at the latest (business calendar), as a real `YYYY-MM-DD` date. `details` = {lockedThrough, latest}.",
  },
  LEDGER_POSTING_FAILED: {
    httpStatus: 409,
    area: "finance",
    description:
      "RX-32: a document keeps failing to post to the books (the projector backs off on it), so a Tally file would be incomplete and is refused. `details` = {failing}.",
  },
  LEDGER_POSTING_PENDING: {
    httpStatus: 409,
    area: "finance",
    description:
      "RX-32: documents are still waiting to be posted to the books after the export posted what it could, so a Tally file would miss them; try again in a minute. `details` = {pending}.",
  },
  // RX-45: balance sheet, opening balances, period close (hard lock).
  PERIOD_CLOSED: {
    httpStatus: 409,
    area: "finance",
    description:
      "RX-45: the books are closed through `lockedThrough` and this back-office document is dated on or before it (or an existing one dated there would change). Pick a later date, or the owner reopens the month. Sales, payments and returns at the till are never refused: they post on the first open day. `details` = {lockedThrough, date}.",
  },
  PERIOD_REOPEN_REQUIRED: {
    httpStatus: 409,
    area: "finance",
    description:
      "RX-45: the period lock can't move back: a closed month is reopened only by the owner with a reason (`POST …/ledger/period-close/reopen`). `details` = {lockedThrough}.",
  },
  PERIOD_CLOSE_INVALID: {
    httpStatus: 400,
    area: "finance",
    description:
      "RX-45: close a whole month (`YYYY-MM`) that has ended (business calendar) and isn't closed yet. `details` = {month, lockedThrough, reason}.",
  },
  PERIOD_CLOSE_BLOCKED: {
    httpStatus: 409,
    area: "finance",
    description:
      "RX-45: the month-end checklist fails (documents still waiting to post, the ledger rebuild found a difference, or GST returns not generated and not confirmed). `details` = {month, blocking: string[]}.",
  },
  PERIOD_REOPEN_INVALID: {
    httpStatus: 400,
    area: "finance",
    description:
      "RX-45: reopen a month that is closed, with a reason of at least 10 characters. `details` = {month, lockedThrough, reason}.",
  },
  LEDGER_OPENING_INVALID: {
    httpStatus: 422,
    area: "finance",
    description:
      "RX-45: the opening balances are not valid (go-live date, an amount, a customer that isn't this business's, a customer twice). `details` = {reason, index?}.",
  },
  LEDGER_OPENING_STOCK_MISMATCH: {
    httpStatus: 422,
    area: "finance",
    description:
      "RX-45: the stock value from the old system differs from the stock on hand at average cost on the go-live date; fix the stock (count or adjust) or confirm the difference. `details` = {declared, onHand, difference}.",
  },
  LEDGER_OPENING_BELOW_PAID: {
    httpStatus: 409,
    area: "finance",
    description:
      "RX-45: a customer's opening balance can't go below what receipts already paid against it. `details` = {customerId, paid}.",
  },
  TALLY_CURRENCY_UNSUPPORTED: {
    httpStatus: 400,
    area: "finance",
    description:
      "RX-32: Tally exports are in rupees only; the business keeps its books in another currency, or the period holds entries in one. `details` = {currencies}.",
  },

  // ── Lane E: receivables on account (RX-31) ─────────────────────────
  ON_ACCOUNT_CUSTOMER_REQUIRED: {
    httpStatus: 422,
    area: "payments",
    description:
      "RX-31: an `on_account` tender needs a customer on the bill (the receivable is theirs). Add the customer, then put it on account.",
  },
  ON_ACCOUNT_NOT_ENABLED: {
    httpStatus: 422,
    area: "payments",
    description:
      "RX-31: this customer has no credit limit (or is inactive), so nothing can be put on their account. A manager sets one on the customer's page.",
  },
  ON_ACCOUNT_LIMIT_EXCEEDED: {
    httpStatus: 409,
    area: "payments",
    description:
      "RX-31: the bill would take the customer's receivable over their credit limit, checked under the customer's row lock. `details` = {available} for MANAGER+, else {}.",
  },
  ON_ACCOUNT_OFFLINE_NOT_ALLOWED: {
    httpStatus: 422,
    area: "payments",
    description:
      "RX-31: putting a bill on account and recording a customer receipt are online only (the credit limit and the account are checked by the server). A sync command carrying them is `rejected`; take it again once the device is online.",
  },
  ON_ACCOUNT_TENDER_INVALID: {
    httpStatus: 400,
    area: "payments",
    description:
      "RX-31: an `on_account` tender carries no tip, cash handed over or split share, and is taken on its own (not inside a split payment).",
  },
  ON_ACCOUNT_REFUND_TO_ACCOUNT: {
    httpStatus: 400,
    area: "refunds",
    description:
      "RX-31: an `on_account` payment is refunded only back onto the customer's account (refund method `on_account`, a credit note that lowers the receivable), and only such a payment can be.",
  },
  ON_ACCOUNT_CUSTOMER_LOCKED: {
    httpStatus: 409,
    area: "payments",
    description:
      "RX-31: part of this bill is on a customer's account, so its customer can't be changed or removed, and its on-account payment can't be deleted once receipts were allocated to it.",
  },
  CUSTOMER_RECEIPT_INVALID: {
    httpStatus: 422,
    area: "finance",
    description:
      "RX-31: a customer receipt field is wrong: cash names `cash_drawer` or `cash_in_hand` (other methods none), a cheque needs its number, the date is real and not in the future, drawer cash is dated today. `details` = {field}.",
  },
  CUSTOMER_RECEIPT_NOT_FOUND: {
    httpStatus: 404,
    area: "finance",
    description: "RX-31: no customer receipt with this id in this business.",
  },
  CUSTOMER_RECEIPT_DRAWER_CLOSED: {
    httpStatus: 409,
    area: "finance",
    description:
      "RX-31: a receipt into the cash drawer needs an open drawer session; open the drawer or record it into cash in hand.",
  },
  CUSTOMER_RECEIPT_ALREADY_VOIDED: {
    httpStatus: 409,
    area: "finance",
    description:
      "RX-31b: the customer receipt is already voided (voiding it again changes nothing, and a voided receipt has no advance to apply; details: voidedAt).",
  },
  CUSTOMER_RECEIPT_VOID_REASON_REQUIRED: {
    httpStatus: 422,
    area: "finance",
    description: "RX-31b: voiding a customer receipt needs a reason (details: field).",
  },
  CUSTOMER_RECEIPT_VOID_DRAWER_CLOSED: {
    httpStatus: 409,
    area: "finance",
    description:
      "RX-31b: the receipt's cash went into a cash drawer session that has since closed (its count is final), so it can't be voided; record the cash going back another way.",
  },
  RECEIVABLE_ALLOCATION_INVALID: {
    httpStatus: 422,
    area: "finance",
    description:
      "RX-31: an allocation names a bill that isn't this customer's on-account invoice, the same bill twice, an amount of zero, or the allocations add up to more than the receipt (or what is left of it) (details: index?, reason).",
  },
  RECEIVABLE_OVER_ALLOCATED: {
    httpStatus: 422,
    area: "finance",
    description:
      "RX-31: an allocation is more than the invoice still owes on account (its on-account charge less refunds onto the account and earlier receipts), checked under the customer's row lock (details: index, outstanding).",
  },
  RECEIVABLE_RANGE_INVALID: {
    httpStatus: 400,
    area: "finance",
    description:
      "RX-31: a statement range needs `from` ≤ `to` as real `YYYY-MM-DD` dates.",
  },
  RECEIVABLE_STATEMENT_EMAIL_REQUIRED: {
    httpStatus: 422,
    area: "finance",
    description:
      "QA ACC-5: emailing a customer statement needs an address: the customer has none on file and none was given (details: field).",
  },
  DUES_REMINDER_SELECTION_INVALID: {
    httpStatus: 400,
    area: "finance",
    description:
      "RX-69: a reminder send or preview names no customer, or more than DUES_REMINDER_BULK_MAX (details: max).",
  },
  STATEMENT_LINK_NOT_FOUND: {
    httpStatus: 404,
    area: "finance",
    description:
      "RX-69: the public statement link is wrong, expired, replaced by a newer one, or the balance was cleared (one answer for all, so a link can't be probed).",
  },

  // ── Lane T: store credit wallet and gift vouchers (RX-48) ────────────
  WALLET_CUSTOMER_REQUIRED: {
    httpStatus: 422,
    area: "payments",
    description:
      "RX-48: paying from store credit, or settling a return to the wallet, needs a customer on the bill (the wallet is theirs). Add the customer first.",
  },
  WALLET_NOT_FOUND: {
    httpStatus: 404,
    area: "payments",
    description:
      "RX-48: no customer with this id in this business, so no wallet to read or top up.",
  },
  WALLET_INSUFFICIENT: {
    httpStatus: 409,
    area: "payments",
    description:
      "RX-48: the customer's wallet holds less than this payment, read under the wallet's row lock (a wallet never goes below zero). `details` = {balance, requested}.",
  },
  WALLET_TENDER_INVALID: {
    httpStatus: 400,
    area: "payments",
    description:
      "RX-48: a `store_credit` tender is whole paise and carries no tip, cash handed over or split share; one per sale, and taken on its own (not inside a split payment).",
  },
  WALLET_OFFLINE_NOT_ALLOWED: {
    httpStatus: 422,
    area: "payments",
    description:
      "RX-48: store credit is held by the server, so a `store_credit` tender, a wallet top-up and a return to the wallet are online only. A sync command carrying one is `rejected`; take it again once the device is online.",
  },
  WALLET_TOP_UP_INVALID: {
    httpStatus: 422,
    area: "finance",
    description:
      "RX-48: a wallet top-up field is wrong: the amount is between 1 and 2,00,000 in whole paise, the method is cash, card or UPI. `details` = {field}.",
  },
  WALLET_DRAWER_CLOSED: {
    httpStatus: 409,
    area: "finance",
    description:
      "RX-48: a cash top-up or a cash voucher sale goes into the open cash drawer; open the drawer first (or take card or UPI).",
  },
  WALLET_CURRENCY_MISMATCH: {
    httpStatus: 422,
    area: "payments",
    description:
      "RX-48: the wallet is kept in the business currency and the bill is in another one. `details` = {walletCurrency, currency}.",
  },
  WALLET_REFUND_TO_WALLET: {
    httpStatus: 400,
    area: "refunds",
    description:
      "RX-48: a `store_credit` payment is refunded only back onto the wallet (refund method `store_credit`), never as money, and only such a payment (or a return) can be.",
  },
  VOUCHER_CODE_INVALID: {
    httpStatus: 400,
    area: "payments",
    description:
      "RX-48: what was typed isn't a voucher code (15 letters and digits with a check symbol): a typo, caught before any lookup.",
  },
  VOUCHER_NOT_FOUND: {
    httpStatus: 404,
    area: "payments",
    description:
      "RX-48: no gift voucher of this business has that code (or id). The same answer for a code of another business.",
  },
  VOUCHER_EXPIRED: {
    httpStatus: 409,
    area: "payments",
    description:
      "RX-48: the gift voucher's expiry has passed; it can't be spent. `details` = {expiresAt}.",
  },
  VOUCHER_NOT_ACTIVE: {
    httpStatus: 409,
    area: "payments",
    description:
      "RX-48: the gift voucher was voided or replaced (a new code carries its balance), so it can't be spent, voided or replaced again. `details` = {status}.",
  },
  VOUCHER_INSUFFICIENT: {
    httpStatus: 409,
    area: "payments",
    description:
      "RX-48: the gift voucher holds less than this payment, read under its row lock. `details` = {balance, requested}.",
  },
  VOUCHER_TENDER_INVALID: {
    httpStatus: 400,
    area: "payments",
    description:
      "RX-48: a `gift_voucher` tender names its voucher by `voucherCode` (and nothing else may), is whole paise and carries no tip, cash or split share; one per sale, and taken on its own (not inside a split payment).",
  },
  VOUCHER_OFFLINE_NOT_ALLOWED: {
    httpStatus: 422,
    area: "payments",
    description:
      "RX-48: gift vouchers are held by the server, so a `gift_voucher` tender, selling a voucher and voiding one are online only. A sync command carrying one is `rejected`.",
  },
  VOUCHER_ISSUE_INVALID: {
    httpStatus: 422,
    area: "finance",
    description:
      "RX-48: a voucher sale field is wrong: the value is between 1 and 2,00,000 in whole paise, the method is cash, card or UPI, the expiry is a future date within 5 years. `details` = {field}.",
  },
  VOUCHER_CURRENCY_MISMATCH: {
    httpStatus: 422,
    area: "payments",
    description:
      "RX-48: the voucher is in another currency than the bill. `details` = {voucherCurrency, currency}.",
  },
  VOUCHER_REFUND_TO_VOUCHER: {
    httpStatus: 400,
    area: "refunds",
    description:
      "RX-48: a `gift_voucher` payment is refunded only back onto its voucher (refund method `gift_voucher`), never as money, and only such a payment can be.",
  },
  VOUCHER_VOID_INVALID: {
    httpStatus: 422,
    area: "finance",
    description:
      "RX-48: a void needs a reason and a settlement (`cash`, `card`, `upi` paid back, or `forfeit`); cash back needs an open drawer. `details` = {field}.",
  },

  // ── Lane T: alterations (RX-49) ─────────────────────────────────────
  ALTERATION_NOT_FOUND: {
    httpStatus: 404,
    area: "orders",
    description:
      "RX-49: no alteration ticket of this business has that id. The same answer for another business's ticket.",
  },
  ALTERATION_INVALID: {
    httpStatus: 422,
    area: "orders",
    description:
      "RX-49: the ticket can't be saved as sent: no work picked, `other` without a description, a due date in the past or more than 180 days ahead, both or neither of a tailor member and an outside tailor's name, a tailor who isn't an active team member, or too many measurements. `details` = {field}.",
  },
  ALTERATION_LINE_INVALID: {
    httpStatus: 422,
    area: "orders",
    description:
      "RX-49: the garment line isn't a line of that order (or was cancelled), or the order is cancelled, refunded or another business's. `details` = {field: 'orderItemId' | 'orderId'}.",
  },
  ALTERATION_CHARGE_INVALID: {
    httpStatus: 422,
    area: "orders",
    description:
      "RX-49: the charge isn't usable: a `line` charge must be another, live line of the same order whose item is a tailoring/repair service (SAC 9987/9988) not already charged on another ticket; a `separate` charge must name an available service item of the catalog. `details` = {field}.",
  },
  ALTERATION_STATUS_INVALID: {
    httpStatus: 409,
    area: "orders",
    description:
      "RX-49: the ticket can't move from its status to the one asked (collected and cancelled are final; collect only a ready ticket). `details` = {status, to}.",
  },
  ALTERATION_BALANCE_DUE: {
    httpStatus: 409,
    area: "orders",
    description:
      "RX-49: the alteration charge is still unpaid, so the garment can't be marked collected; take the payment on the charge's bill first (the normal payment flow). `details` = {orderId, balanceDue}.",
  },
  ALTERATION_CHARGE_VOID: {
    httpStatus: 409,
    area: "orders",
    description:
      "RX-49: the ticket's charge no longer stands (its service line was cancelled or returned, or its bill cancelled or refunded), so the garment can't be marked collected; a manager may hand it back with `waiveCharge: true` (audited `alteration.charge_waived`). `details` = {orderId}.",
  },
  ALTERATION_OFFLINE_NOT_ALLOWED: {
    httpStatus: 422,
    area: "orders",
    description:
      "RX-49: alteration tickets are online only (a ticket number, a separate bill and a customer notice come from the server). A sync command `alteration.create` is `rejected`; add the ticket once the device is online.",
  },

  ORDER_CUSTOMER_OFFLINE_NOT_ALLOWED: {
    httpStatus: 422,
    area: "orders",
    description:
      "CQ-26: putting a customer on an existing bill is online only (the customer and the open bill are checked on the server, under the order's lock). A sync command `order.attachCustomer` is `rejected`; attach the customer once the device is online.",
  },
  ORDER_CUSTOMER_LOCKED: {
    httpStatus: 409,
    area: "orders",
    description:
      "CQ-26: `PUT …/orders/:id/customer` on an order that is paid (in part or in full), cancelled or refunded: its customer can no longer change.",
  },
  ORDER_CUSTOMER_ALREADY_SET: {
    httpStatus: 409,
    area: "orders",
    description:
      "CQ-26: `PUT …/orders/:id/customer` on an order that already has a different customer. Attaching the same customer again is a no-op.",
  },

  // ── Lane T: estimates / quotations (RX-70) ─────────────────────────
  ESTIMATE_NOT_FOUND: {
    httpStatus: 404,
    area: "orders",
    description:
      "RX-70: no estimate of this business has that id (or, for STAFF, none of theirs). The same answer for another business's estimate.",
  },
  ESTIMATE_INVALID: {
    httpStatus: 400,
    area: "orders",
    description:
      "RX-70: the estimate can't be saved as sent: no lines, a line both catalog and hand-typed, a hand-typed line without a name or price, a validity date before the estimate date or more than a year out, or both a customer and a walk-in name.",
  },
  ESTIMATE_LINE_INVALID: {
    httpStatus: 400,
    area: "orders",
    description:
      "RX-70: a hand-typed line's quantity, price, GST rate or discount is out of range (details: lineIndex).",
  },
  ESTIMATE_STATUS_INVALID: {
    httpStatus: 409,
    area: "orders",
    description:
      "RX-70: the estimate can't move that way from where it is (details: from, to), or can't be edited, converted or deleted in its status.",
  },
  ESTIMATE_STAFF_DISABLED: {
    httpStatus: 403,
    area: "orders",
    description:
      "RX-70: STAFF may make estimates only when Settings › Estimates allows it; a manager can turn it on.",
  },
  ESTIMATE_PREFIX_INVALID: {
    httpStatus: 400,
    area: "orders",
    description:
      "RX-70: an estimate prefix is 1–4 letters or digits, not starting with 0, and never the business's invoice prefix (an estimate must never look like an invoice).",
  },
  ESTIMATE_MANUAL_LINES: {
    httpStatus: 409,
    area: "orders",
    description:
      "RX-70: the estimate has hand-typed lines, which are not on the catalog and can't become order lines. Convert again with `dropManualLines: true` (they are left off the order), or add them to the catalog and edit the estimate.",
  },
  ESTIMATE_REPRICED: {
    httpStatus: 409,
    area: "orders",
    description:
      "RX-70: today's prices differ from the conversion preview the manager confirmed (details: total, the server's figure now). Show the new preview and confirm again.",
  },
  ESTIMATE_ALREADY_CONVERTED: {
    httpStatus: 409,
    area: "orders",
    description:
      "RX-70: the estimate was converted to an order already, or edited while it was being converted (the claim checks its version): the second conversion rolls its order back. Reload and convert again.",
  },
  ESTIMATE_NOTHING_TO_CONVERT: {
    httpStatus: 409,
    area: "orders",
    description:
      "RX-70: the estimate has no catalog lines left to put on an order (every line is hand-typed or no longer on the catalog).",
  },
  ESTIMATE_LINK_NOT_FOUND: {
    httpStatus: 404,
    area: "orders",
    description:
      "RX-70: the public estimate link (`/e/<token>`) is wrong, expired or replaced, or the estimate was deleted. One answer for every miss.",
  },

  // ── Lane B: franchise HQ (RX-35) ────────────────────────────────────
  FRANCHISE_JOIN_CODE_INVALID: {
    httpStatus: 400,
    area: "franchise",
    description:
      "RX-35: the join code is wrong, already used, expired, revoked or burned after too many looks, or its brand isn't active. Deliberately one answer for all, so a guess learns nothing.",
  },
  FRANCHISE_JOIN_CODES_LIMIT: {
    httpStatus: 409,
    area: "franchise",
    description:
      "RX-35: the brand already has the most open join codes allowed (50); revoke one or wait for one to expire.",
  },
  FRANCHISE_NO_OUTLETS: {
    httpStatus: 409,
    area: "franchise",
    description:
      "RX-35: a draft brand can only be finished once it has at least one outlet.",
  },
  OUTLET_OWNER_REQUIRED: {
    httpStatus: 403,
    area: "franchise",
    description:
      "RX-35: only the outlet's own owner (the business's owner, not a franchise owner reaching it through the brand) may join a brand with it, leave, change HQ access or transfer it.",
  },
  OUTLET_IN_FRANCHISE: {
    httpStatus: 409,
    area: "franchise",
    description:
      "RX-35: the business already belongs to a brand; it has to leave that one first.",
  },
  OUTLET_NOT_IN_FRANCHISE: {
    httpStatus: 409,
    area: "franchise",
    description: "RX-35: the business doesn't belong to a brand.",
  },
  OUTLET_NOT_ELIGIBLE: {
    httpStatus: 409,
    area: "franchise",
    description:
      "RX-35: a deleted, closing or suspended business can't join a brand or change owner.",
  },
  HQ_RANGE_TOO_LONG: {
    httpStatus: 400,
    area: "franchise",
    description:
      "RX-37: HQ sales by size and colour are read from the invoices themselves, so the range is at most 92 days.",
  },
  OUTLET_HQ_ACCESS_FIXED: {
    httpStatus: 409,
    area: "franchise",
    description:
      "RX-35: a company outlet's HQ access is always manager; only a franchisee chooses console or manager.",
  },
  OUTLET_HISTORY_FIXED: {
    httpStatus: 409,
    area: "franchise",
    description:
      "ML-1: only the brand owner's own business (with a past before it joined) can show HQ its history from before the join; a franchisee's outlet is always clipped at its join.",
  },
  OUTLET_TRANSFER_INVALID: {
    httpStatus: 400,
    area: "franchise",
    description:
      "RX-35: the transfer code is wrong, already used, expired or cancelled, was issued to another account, or the outlet has left the brand since. Deliberately one answer for all.",
  },

  // ── Lane B: franchise HQ team (RX-42) ───────────────────────────────
  FRANCHISE_INVITE_INVALID: {
    httpStatus: 400,
    area: "franchise",
    description:
      "RX-42: the HQ invite code is wrong, already used, expired or revoked, was issued to another account, or its brand isn't active. Deliberately one answer for all.",
  },
  FRANCHISE_INVITE_EXISTS: {
    httpStatus: 409,
    area: "franchise",
    description:
      "RX-42: that address already has an open HQ invite for this brand; revoke it first to send a new one.",
  },
  FRANCHISE_ALREADY_MEMBER: {
    httpStatus: 409,
    area: "franchise",
    description:
      "RX-42: the signed-in account is already a member of this brand's HQ.",
  },

  // ── Socket acks only ─────────────────────────────────────────────────
  INVALID_SLUG: {
    httpStatus: null,
    area: "socket",
    description: "Display-board join with a malformed slug.",
  },
  NOT_FOUND: {
    httpStatus: null,
    area: "socket",
    description:
      "Display-board join for a business that does not exist, or whose public board is off for a caller who is not a member (BE-PUB-01: indistinguishable on purpose).",
  },
} as const satisfies Record<string, ErrorCodeInfo>;

export type ErrorCode = keyof typeof ERROR_CODES;

/**
 * Reserved error-code blocks for the retail + ERP lanes (retail-erp-plan §6,
 * RX-01). Codes here are names, not numbers, so a "block" is a set of name
 * prefixes: a lane adds its codes to `ERROR_CODES` above, in its own section
 * (header `// ── Lane X: … (RX-nn) ──`), and every new code it adds starts
 * with one of its prefixes. That keeps parallel PRs from colliding on a name
 * or a section. `test/rx01-scaffolding.test.ts` checks no prefix belongs to two
 * lanes. Some prefixes already have codes from earlier work (`SUPPLIER_`,
 * `PO_`, `EINVOICE_`, `ACCOUNTING_`, `FRANCHISE_`); the owning lane extends
 * them. Shared codes (`FEATURE_*`, `INVALID_*`, `ROLE_REQUIRED`) stay
 * shared.
 */
export interface ErrorCodeLaneBlock {
  readonly lane: "A" | "S" | "C" | "T" | "D" | "E" | "B";
  readonly title: string;
  /** The `ErrorArea` new codes in this block use. */
  readonly area: ErrorArea;
  readonly prefixes: readonly string[];
}

export const ERROR_CODE_LANE_BLOCKS: readonly ErrorCodeLaneBlock[] = [
  {
    // RX-02..07, RX-51: suppliers, POs, GRN, bills, debit notes, payables.
    lane: "A",
    title: "Purchasing and payables",
    area: "inventory",
    prefixes: [
      "SUPPLIER_",
      "PO_",
      "GRN_",
      "PURCHASE_BILL_",
      "PURCHASE_RETURN_",
      "DEBIT_NOTE_",
      "VENDOR_PAYMENT_",
      "PAYABLE_",
    ],
  },
  {
    // RX-08..12, RX-47: warehouse kind, transfers, challans, scan audits, replenishment.
    lane: "S",
    title: "Stock movement and multi-location",
    area: "inventory",
    prefixes: ["TRANSFER_", "CHALLAN_", "WAREHOUSE_", "STOCK_AUDIT_", "REPLENISH_"],
  },
  {
    // RX-13..18: variant generator, labels, seed, Vasy import, delta catalog.
    lane: "C",
    title: "Catalog, labels and import",
    area: "catalog",
    prefixes: ["VARIANT_GEN_", "LABEL_", "IMPORT_", "CATALOG_DELTA_"],
  },
  {
    // RX-19..22, RX-48/49: retail till, line discounts, salesperson,
    // commission, schemes, wallet, alterations.
    lane: "T",
    title: "Retail till and pricing",
    area: "orders",
    prefixes: [
      "RETAIL_TILL_",
      "LINE_DISCOUNT_",
      "SALESPERSON_",
      "COMMISSION_",
      "PROMOTION_",
      "WALLET_",
      "VOUCHER_",
      "ALTERATION_",
      "ESTIMATE_",
    ],
  },
  {
    // RX-23..27, RX-50: GSTIN registry and series guard, e-invoice and
    // e-way bill uploads, GSTR-1/3B, GSTR-2B.
    lane: "D",
    title: "Tax and compliance",
    area: "finance",
    prefixes: ["GSTIN_", "SERIES_", "EINVOICE_", "EWAY_BILL_", "GSTR_", "ITC_"],
  },
  {
    // RX-28..33, RX-44..46: ledger, journal, books, receivables, Tally, reports.
    lane: "E",
    title: "Books, receivables and reports",
    area: "finance",
    prefixes: [
      "LEDGER_",
      "JOURNAL_",
      "PERIOD_",
      "ON_ACCOUNT_",
      "RECEIVABLE_",
      "CUSTOMER_RECEIPT_",
      "TALLY_",
      "ACCOUNTING_",
    ],
  },
  {
    // RX-34..40, RX-42/43, RX-52: franchise HQ, invites, outlets, brand catalog web.
    lane: "B",
    title: "Franchise HQ",
    area: "franchise",
    prefixes: ["HQ_", "FRANCHISE_", "OUTLET_", "BRAND_"],
  },
];

/** The lane that owns `code`'s prefix, or null for a shared or older code. */
export function errorCodeLane(code: string): ErrorCodeLaneBlock["lane"] | null {
  for (const block of ERROR_CODE_LANE_BLOCKS) {
    if (block.prefixes.some((p) => code.startsWith(p))) return block.lane;
  }
  return null;
}

export const ERROR_CODE_LIST = Object.keys(ERROR_CODES) as ErrorCode[];

export function isErrorCode(value: unknown): value is ErrorCode {
  return typeof value === "string" && Object.hasOwn(ERROR_CODES, value);
}
