/**
 * The "write, export, erase" triad, mechanically (compliance PR-4): every
 * Prisma model that holds personal data (a person-identifying field or a key
 * to a person) is listed here, in the export map, the erase map, or the
 * allowlist with the reason it is in neither. `pii-coverage.spec.ts` parses
 * `prisma/schema.prisma`, finds those models itself and fails when one is
 * missing, when an entry names a model that no longer exists, or when the
 * cited source file doesn't actually touch the model.
 *
 * Paths are relative to `apps/api/src`. `evidence` is the text that proves
 * the file reads or writes the model; it defaults to the Prisma accessor
 * (`.customerConsent.`). Use a raw-SQL table name or a relation key when the
 * model is reached that way.
 */

export interface CoverageRef {
  file: string;
  evidence?: string;
}

/** Export paths: the three DSR exports. */
const STAFF_EXPORT = 'modules/auth/data-export.service.ts';
const GUEST_EXPORT = 'modules/customer/customer-dsr.service.ts';
const END_CUSTOMER_EXPORT =
  'modules/customer-auth/end-customer-data-export.service.ts';

/** Erase paths: staff anonymisation, the guest erase (and its shared helpers), end-customer erasure, retention. */
const STAFF_ERASE = 'modules/auth/anonymization.service.ts';
const GUEST_ERASE = 'modules/customer/customer-dsr.service.ts';
const GUEST_COPIES = 'lib/crypto/customer-copies.ts';
const GUEST_PII = 'lib/crypto/customer-pii.ts';
const CONSENTS = 'modules/customer/customer-consent.service.ts';
const END_CUSTOMER_ERASE =
  'modules/customer-auth/end-customer-anonymization.service.ts';
const RETENTION = 'modules/retention/retention-sweeps.ts';

const r = (file: string, evidence?: string): CoverageRef =>
  evidence ? { file, evidence } : { file };

export const DSR_EXPORT_MAP: Readonly<Record<string, readonly CoverageRef[]>> =
  {
    User: [r(STAFF_EXPORT)],
    ConsentRecord: [r(STAFF_EXPORT)],
    TeamInvitation: [r(STAFF_EXPORT)],
    // RX-34: HQ member invites to the person's address; RX-35: outlet
    // ownership transfers named to it.
    FranchiseInvite: [r(STAFF_EXPORT)],
    // RX-34: what they did in a franchise HQ (ids only). Append-only, kept
    // a year (DPDP Rule 8(3)) like audit_logs; the actor id points at the
    // erased tombstone. Its one-year purge sweep is a follow-up (the guard
    // already allows deleting sealed rows past the term).
    FranchiseAuditLog: [r(STAFF_EXPORT)],
    BusinessUser: [r(STAFF_EXPORT)],
    FranchiseUser: [r(STAFF_EXPORT)],
    Session: [r(STAFF_EXPORT)],
    Device: [r(STAFF_EXPORT)],
    PushSubscription: [r(STAFF_EXPORT)],
    NotificationRecipient: [r(STAFF_EXPORT)],
    DailySummaryDelivery: [r(STAFF_EXPORT, 'deliveries: {')],
    AgentSession: [r(STAFF_EXPORT)],
    AgentMessage: [r(STAFF_EXPORT, 'messages: {')],
    AgentConsent: [r(STAFF_EXPORT)],
    StaffShift: [r(STAFF_EXPORT)],
    Shift: [r(STAFF_EXPORT)],
    LeaveRequest: [r(STAFF_EXPORT)],
    OvertimeLog: [r(STAFF_EXPORT)],
    StaffCommission: [r(STAFF_EXPORT)],
    StaffFavorite: [r(STAFF_EXPORT)],
    ManagerApproval: [r(STAFF_EXPORT)],
    ApiKey: [r(STAFF_EXPORT)],
    Subscription: [r(STAFF_EXPORT)],
    PlatformInvoice: [r(STAFF_EXPORT)],
    PlatformAuditLog: [r(STAFF_EXPORT)],
    AuditLog: [r(STAFF_EXPORT)],
    Order: [r(STAFF_EXPORT), r(GUEST_EXPORT), r(END_CUSTOMER_EXPORT)],
    Payment: [r(STAFF_EXPORT)],

    Customer: [r(GUEST_EXPORT), r(END_CUSTOMER_EXPORT)],
    CustomerConsent: [r(GUEST_EXPORT, 'this.consents.list'), r(CONSENTS)],
    CustomerConsentEvent: [r(CONSENTS)],
    LoyaltyAccount: [r(GUEST_EXPORT)],
    CouponRedemption: [r(GUEST_EXPORT), r(END_CUSTOMER_EXPORT)],
    CampaignRecipient: [r(GUEST_EXPORT)],
    Appointment: [r(GUEST_EXPORT)],
    // CX11: online bookings are also the account's (by end_customer_id).
    Reservation: [r(GUEST_EXPORT), r(END_CUSTOMER_EXPORT)],
    WaitlistEntry: [r(GUEST_EXPORT)],
    Delivery: [r(GUEST_EXPORT)],
    ReceiptDelivery: [r(GUEST_EXPORT)],
    // RX-31: payments against the customer's account (ids, amounts and
    // scrubbed free text: the note, RX-31b's void reason). Accounting records:
    // kept for the statutory term, so not erased (the customer's PII lives
    // only on the encrypted Customer row).
    CustomerReceipt: [r(GUEST_EXPORT)],
    CustomerReceiptAllocation: [
      r(
        GUEST_EXPORT,
        'allocations: { select: { orderId: true, amount: true } }',
      ),
    ],
    // RX-48: the customer's store credit and its statement (ids and amounts;
    // no contact details). Stored value the business owes: kept, not erased.
    CustomerWallet: [r(GUEST_EXPORT)],
    // RX-45: the customer's opening balance from the old system (ids and
    // amounts). An accounting record: kept, not erased.
    CustomerOpeningBalance: [r(GUEST_EXPORT)],
    WalletEntry: [r(GUEST_EXPORT)],
    // RX-49: alteration tickets (work, dates, sealed measurements and notes).
    AlterationTicket: [r(GUEST_EXPORT)],
    // RX-69: dues reminders sent to the customer (ids, channels, amounts).
    ReceivableReminder: [r(GUEST_EXPORT, 'exportDuesReminders')],
    // RX-69: their statement links' dates and opens (never the token hash).
    CustomerStatementLink: [r(GUEST_EXPORT, 'exportDuesReminders')],
    // RX-70: their estimates (number, dates, lines, total, notes).
    Estimate: [r(GUEST_EXPORT, 'exportEstimates')],

    EndCustomer: [r(END_CUSTOMER_EXPORT)],
    EndCustomerSession: [r(END_CUSTOMER_EXPORT)],
    EndCustomerAddress: [r(END_CUSTOMER_EXPORT)],
    MenuItemReview: [r(END_CUSTOMER_EXPORT), r(GUEST_EXPORT)],
    // CX8: visit reviews (text, the name shown) and private delivery
    // ratings (no person data; exported by order).
    BusinessReview: [r(END_CUSTOMER_EXPORT), r(GUEST_EXPORT)],
    DeliveryFeedback: [r(END_CUSTOMER_EXPORT), r(GUEST_EXPORT)],
    // CX10: guest push browsers (label and dates; the sealed endpoint never).
    GuestPushSubscription: [r(END_CUSTOMER_EXPORT), r(GUEST_EXPORT)],
  };

export const DSR_ERASE_MAP: Readonly<Record<string, readonly CoverageRef[]>> = {
  // RX-31: the receipt's free-text note (and RX-31b's void reason) is
  // cleared at a customer's erase, the inactive-guest sweep and offboarding.
  CustomerReceipt: [
    r(GUEST_ERASE, '.customerReceipt.updateMany'),
    r('lib/retention/erase-guests.ts', '.customerReceipt.updateMany'),
  ],
  // RX-49: measurements and notes cleared at the erase and a year after
  // collection (the ticket itself stays with the sale, by ids).
  AlterationTicket: [
    r(GUEST_ERASE, '.alterationTicket.updateMany'),
    r(RETENTION, 'alteration_tickets'),
  ],
  // RX-70: an estimate's notes and link go at the erase (walk-in names at
  // offboarding) and a year after its validity date.
  Estimate: [
    r(GUEST_ERASE, 'eraseEstimateDetails'),
    r(END_CUSTOMER_ERASE, 'eraseEstimateDetails'),
    r(STAFF_ERASE, 'eraseEstimateDetails'),
    r(RETENTION, '"estimates"'),
  ],
  // RX-69: a statement link (token hash only) is revoked at the erase.
  CustomerStatementLink: [
    r(GUEST_ERASE, 'revokeStatementLinks'),
    r(RETENTION, 'customer_statement_links'),
  ],
  User: [r(STAFF_ERASE)],
  ConsentRecord: [r(STAFF_ERASE), r(RETENTION, 'consent_records')],
  TeamInvitation: [r(STAFF_ERASE)],
  FranchiseInvite: [
    r(STAFF_ERASE),
    r('modules/auth/data-retention.service.ts', '.franchiseInvite.deleteMany'),
  ],
  BusinessUser: [r(STAFF_ERASE)],
  FranchiseUser: [r(STAFF_ERASE)],
  ManagerPin: [r(STAFF_ERASE)],
  Session: [r(STAFF_ERASE), r(RETENTION, 'FROM "session"')],
  Account: [r(STAFF_ERASE)],
  Verification: [r(STAFF_ERASE)],
  TwoFactor: [r(STAFF_ERASE)],
  Device: [r(STAFF_ERASE)],
  DevicePinUser: [r(STAFF_ERASE)],
  PushSubscription: [r(STAFF_ERASE)],
  DeviceToken: [r(STAFF_ERASE)],
  NotificationLog: [r(STAFF_ERASE), r(RETENTION, 'notification_logs')],
  NotificationRecipient: [r(STAFF_ERASE)],
  DailySummaryDelivery: [r(STAFF_ERASE, '.notificationRecipient.deleteMany')],
  ApiKey: [r(STAFF_ERASE)],
  AgentSession: [r(STAFF_ERASE)],
  AgentMessage: [r(STAFF_ERASE, '.agentSession.deleteMany')],
  AgentToolCall: [r(STAFF_ERASE)],
  AgentFeedback: [r(STAFF_ERASE)],
  AgentConsent: [r(STAFF_ERASE)],
  AiAllowanceLedger: [r(STAFF_ERASE)],
  DataExportJob: [r(STAFF_ERASE)],
  AuditLog: [r(RETENTION, 'audit_logs')],
  Order: [r(GUEST_COPIES), r(STAFF_ERASE, '"orders"')],
  Payment: [r(GUEST_COPIES)],

  Customer: [r(GUEST_PII, '"customers"'), r(END_CUSTOMER_ERASE)],
  CustomerConsent: [r(CONSENTS), r(GUEST_COPIES, 'customer_consents')],
  CustomerConsentEvent: [
    r(CONSENTS),
    r(GUEST_COPIES, 'customer_consent_events'),
  ],
  LoyaltyAccount: [r(GUEST_ERASE), r(GUEST_COPIES, 'loyalty_accounts')],
  CouponRedemption: [r(GUEST_ERASE)],
  CampaignRecipient: [r(GUEST_ERASE)],
  Reservation: [r(GUEST_COPIES)],
  WaitlistEntry: [r(GUEST_COPIES)],
  Delivery: [r(GUEST_COPIES)],
  ReceiptDelivery: [r(GUEST_COPIES), r(RETENTION, 'receipt_deliveries')],

  EndCustomer: [r(END_CUSTOMER_ERASE)],
  EndCustomerSession: [r(END_CUSTOMER_ERASE)],
  EndCustomerAccount: [r(END_CUSTOMER_ERASE)],
  EndCustomerAddress: [r(END_CUSTOMER_ERASE)],
  EndCustomerVerification: [r(END_CUSTOMER_ERASE)],
  MenuItemReview: [
    r(END_CUSTOMER_ERASE),
    r(GUEST_ERASE),
    r(RETENTION, 'menu_item_reviews'),
  ],
  BusinessReview: [
    r(END_CUSTOMER_ERASE),
    r(GUEST_ERASE),
    r(RETENTION, 'business_reviews'),
  ],
  DeliveryFeedback: [
    r(END_CUSTOMER_ERASE),
    r(GUEST_ERASE),
    r(RETENTION, 'delivery_feedback'),
  ],
  GuestPushSubscription: [
    r(END_CUSTOMER_ERASE),
    r(GUEST_ERASE),
    r(RETENTION, 'guest_push_subscriptions'),
  ],
};

/**
 * Models with personal data deliberately in neither map. Each reason says
 * why: not a data subject's record, ids and codes only, or kept by law and
 * reached another way. Adding a model here is a review decision.
 */
export const PII_COVERAGE_ALLOWLIST: Readonly<Record<string, string>> = {
  // The business's own address and contact data, not a person's; erased by
  // tenant offboarding (compliance PR-3).
  Business: "the business's own address; offboarding handles it",
  // A supplier's business contact, the restaurant's own records. RX-02: bank
  // details are sealed (encryptField, ENCRYPTED_COLUMNS); tenant offboarding
  // clears the contact and bank details (business-offboarding.service.ts).
  Supplier:
    "a supplier's business contact and sealed bank details, entered and deleted by the business; cleared at offboarding",
  // RX-51: the brand's supplier master, kept by franchise HQ: the same
  // business contact and sealed bank details, edited or deleted by HQ
  // (DELETE /franchise/:id/suppliers/:id) and deleted when the franchise is
  // (FranchiseService.delete). Linked outlet copies are Supplier rows.
  BrandSupplier:
    "the brand's supplier master: a supplier's business contact and sealed bank details, kept by franchise HQ; HQ deletes them, and deleting the franchise deletes them (FranchiseService.delete)",
  // A rider record the restaurant keeps as employer (name, phone); not a
  // Luna account. The restaurant edits or deletes it in Delivery.
  DeliveryDriver: "the restaurant's own rider record; edited or deleted there",
  // The public request form's sealed contact details: the request itself,
  // kept with the ledger row as proof of handling.
  PrivacyRequestIntake:
    'the request itself (sealed): unverified ones deleted after 48 h, details removed a year after closing (PrivacyRequestService.purgeIntakes)',
  // The ledger: ids and codes only, no PII; kept as proof.
  DataSubjectRequest: 'the DSR ledger itself; ids and codes only',
  // Ids and amounts of a pending approval, expiring in minutes.
  ManagerApprovalRequest:
    'a pending approval (ids, amounts), expires in minutes',
  // Signed offline sale commands: the business's sales record (ids only for
  // the actor), kept for audit like the orders they made.
  SyncCommand: "the business's signed sale commands; actor is an id only",
  // That Luna sent an owner a sub-processor notice: ids and status.
  NoticeDelivery: 'a sent-notice record (ids, status)',
  // Which announcements a user dismissed: ids only.
  AnnouncementDismissal: 'dismissed announcement ids',
  // A short-lived admin step-up mark, deleted with its session.
  PlatformStepUp: 'short-lived, deleted with the session',
  // Assistant message counts per day (no content), for the allowance.
  AgentUsageDaily: 'daily message counts, no content',
  // That a breach notice went to an owner: user id and status only.
  SecurityIncidentNotice: 'a sent breach-notice record (user id, status)',
  // Which outlet members perform a catalog service (CAT-1): a membership id
  // and an item id, catalog configuration; no personal data of its own.
  CatalogItemServiceStaff:
    'which members perform a service (membership + item ids only)',
};
