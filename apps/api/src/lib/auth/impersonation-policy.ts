/**
 * What a support (impersonation) session may do (platform-admin brief §9,
 * D16). Pure: `ImpersonationGuard` (Nest routes) and the Better Auth
 * middleware in `main.ts` (`/api/auth/*`) both ask it, so the two can't
 * disagree.
 *
 * - read mode: every write is refused (`IMPERSONATION_READ_ONLY`);
 * - both modes: money and credential routes are always refused
 *   (`IMPERSONATION_BLOCKED`) — billing changes and the portal, payment
 *   credentials and gateway connections, refunds and payouts, deleting a
 *   payment, API keys, the account's deletion and data export, and every
 *   Better Auth write (password, 2FA, sessions, email);
 * - stop and status always answer, even after expiry.
 */
export type ImpersonationMode = 'read' | 'write';

export type ImpersonationDecision =
  | { allow: true }
  | {
      allow: false;
      code: 'IMPERSONATION_READ_ONLY' | 'IMPERSONATION_BLOCKED';
      message: string;
    };

const READS = new Set(['GET', 'HEAD', 'OPTIONS']);

/** Always answer for an impersonated session (even an expired one). */
const CONTROL_PATHS = [
  /^\/api\/v1\/admin\/impersonate\/stop\/?$/,
  /^\/api\/v1\/account\/impersonation\/?$/,
];

interface Rule {
  pattern: RegExp;
  /** `writes` = non-GET methods; `all` = reads too (secrets); `delete` = DELETE only. */
  methods: 'writes' | 'all' | 'delete';
}

const B = String.raw`^/api/v1/business/[^/]+`;

const ALWAYS_BLOCKED: Rule[] = [
  // Platform billing: checkout, change, cancel, resume, details, portal.
  { pattern: new RegExp(`${B}/billing(/|$)`), methods: 'writes' },
  { pattern: /^\/api\/v1\/subscription(\/|$)/, methods: 'writes' },
  // Payment credentials and gateway connections: secrets, read or write.
  { pattern: new RegExp(`${B}/payment-credentials(/|$)`), methods: 'all' },
  { pattern: new RegExp(`${B}/razorpay(/|$)`), methods: 'writes' },
  { pattern: new RegExp(`${B}/payments/stripe(/|$)`), methods: 'writes' },
  // Refunds and payouts anywhere, and deleting a payment.
  { pattern: /\/refunds?(\/|$)/, methods: 'writes' },
  { pattern: /\/payouts?(\/|$)/, methods: 'writes' },
  { pattern: new RegExp(`${B}/payments/[^/]+/?$`), methods: 'delete' },
  // Manager approvals change prices: a support session never asks for,
  // grants or claims one (BE-NAT-01; the PIN path needs the PIN anyway).
  { pattern: new RegExp(`${B}/manager-approvals(/|$)`), methods: 'writes' },
  // API keys are credentials.
  { pattern: new RegExp(`${B}/api-keys(/|$)`), methods: 'all' },
  // Access that would outlive the support session: deleting the business,
  // inviting members, changing roles or permissions, franchise membership.
  { pattern: new RegExp(`${B}/?$`), methods: 'delete' },
  { pattern: new RegExp(`${B}/team/invite(/|$)`), methods: 'writes' },
  { pattern: new RegExp(`${B}/team/invitations(/|$)`), methods: 'writes' },
  {
    pattern: new RegExp(`${B}/team/[^/]+/(role|permissions|reactivate)(/|$)`),
    methods: 'writes',
  },
  { pattern: new RegExp(`${B}/team/[^/]+/?$`), methods: 'delete' },
  { pattern: /^\/api\/v1\/franchises?(\/|$)/, methods: 'writes' },
  // RX-35: an outlet's brand membership (join, leave, HQ access, ownership
  // transfer) is the owner's own decision, never a support session's.
  { pattern: new RegExp(`${B}/brand(/|$)`), methods: 'writes' },
  { pattern: /^\/api\/v1\/invitations(\/|$)/, methods: 'writes' },
  // The account itself: deletion, cancel-deletion, data export.
  { pattern: /^\/api\/v1\/users\/me\/?$/, methods: 'writes' },
  {
    pattern: /^\/api\/v1\/users\/me\/(cancel-deletion|export)(\/|$)/,
    methods: 'writes',
  },
  // Better Auth: password, 2FA, sessions, email, sign-in methods.
  { pattern: /^\/api\/auth(\/|$)/, methods: 'writes' },
  // The admin console is never reached through a support session.
  { pattern: /^\/api\/v1\/admin(\/|$)/, methods: 'all' },
];

/**
 * The URL path as the router sees it, normalised so a rule can't be dodged:
 * an absolute-form target (`http://host/api/...`) is reduced to its path;
 * query and fragment dropped; percent-escapes of unreserved characters
 * decoded (`%41` is `A`); lower-cased (Express matches routes
 * case-insensitively); repeated slashes collapsed; no trailing slash.
 */
export function requestPath(url: string): string {
  let path = url;
  const absolute = /^[a-z][a-z0-9+.-]*:\/\/[^/]*/i.exec(path);
  if (absolute) path = path.slice(absolute[0].length);
  path = path.split('?')[0].split('#')[0];
  path = path.replace(/%([0-9a-f]{2})/gi, (m, hex: string) => {
    const c = String.fromCharCode(parseInt(hex, 16));
    return /[A-Za-z0-9._~-]/.test(c) ? c : m;
  });
  path = path.toLowerCase().replace(/\/{2,}/g, '/');
  if (!path.startsWith('/')) path = `/${path}`;
  if (path.length > 1) path = path.replace(/\/+$/, '');
  return path || '/';
}

export function isImpersonationControlPath(url: string): boolean {
  const path = requestPath(url);
  return CONTROL_PATHS.some((p) => p.test(path));
}

export function impersonationDecision(
  method: string,
  url: string,
  mode: ImpersonationMode,
): ImpersonationDecision {
  const path = requestPath(url);
  if (CONTROL_PATHS.some((p) => p.test(path))) return { allow: true };
  const isRead = READS.has(method.toUpperCase());
  for (const rule of ALWAYS_BLOCKED) {
    if (rule.methods === 'writes' && isRead) continue;
    if (rule.methods === 'delete' && method.toUpperCase() !== 'DELETE')
      continue;
    if (rule.pattern.test(path)) {
      return {
        allow: false,
        code: 'IMPERSONATION_BLOCKED',
        message:
          'Support sessions can’t change billing, payment credentials, refunds, API keys or sign-in settings. Ask the owner to do it.',
      };
    }
  }
  if (!isRead && mode !== 'write') {
    return {
      allow: false,
      code: 'IMPERSONATION_READ_ONLY',
      message:
        'This support session is read-only. Start one that allows changes to do this.',
    };
  }
  return { allow: true };
}
