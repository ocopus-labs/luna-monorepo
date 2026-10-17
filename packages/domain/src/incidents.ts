/**
 * Security incidents and their legal clocks (compliance PR-6,
 * docs/compliance/incident-runbook.md). The API stores the timestamps; the
 * admin screen and the API both derive deadlines from `incidentClocks`, so a
 * countdown on screen is the one the runbook states.
 *
 * Sources (runbook §9): CERT-In Directions No. 20(3)/2022 dir. (ii) "within
 * 6 hours of noticing such incidents or being brought to notice"; DPDP Rules
 * 2025 Rule 7(2) (Board: "without delay", then within 72 hours of becoming
 * aware), in force 18 months after 13 Nov 2025 (Rule 1(4)); GDPR Art. 33(2)
 * (processor → controller "without undue delay").
 */

export const INCIDENT_SEVERITIES = ['sev1', 'sev2', 'sev3', 'sev4'] as const;
export type IncidentSeverity = (typeof INCIDENT_SEVERITIES)[number];

export const INCIDENT_SEVERITY_LABELS: Readonly<Record<IncidentSeverity, string>> = {
  sev1: 'Sev 1 · Confirmed breach',
  sev2: 'Sev 2 · Likely breach',
  sev3: 'Sev 3 · Security incident, no personal data',
  sev4: 'Sev 4 · Suspicious, unconfirmed',
};

export const INCIDENT_STATUSES = ['open', 'contained', 'resolved', 'closed'] as const;
export type IncidentStatus = (typeof INCIDENT_STATUSES)[number];

export const INCIDENT_STATUS_LABELS: Readonly<Record<IncidentStatus, string>> = {
  open: 'Open',
  contained: 'Contained',
  resolved: 'Resolved',
  closed: 'Closed',
};

/** Luna's role for the data involved (compliance plan §1.2). */
export const INCIDENT_LUNA_ROLES = ['processor', 'fiduciary', 'both', 'none'] as const;
export type IncidentLunaRole = (typeof INCIDENT_LUNA_ROLES)[number];

export const INCIDENT_LUNA_ROLE_LABELS: Readonly<Record<IncidentLunaRole, string>> = {
  processor: "Processor: restaurants' guest data",
  fiduciary: 'Fiduciary: staff, owners, billing',
  both: 'Both',
  none: 'No personal data',
};

/** CERT-In Directions 2022, Annexure I (the 20 reportable types), plus other. */
export const INCIDENT_CATEGORIES = {
  targeted_scanning: 'Targeted scanning or probing of critical networks or systems',
  critical_compromise: 'Compromise of critical systems or information',
  unauthorised_access: 'Unauthorised access of IT systems or data',
  website_defacement: 'Website defacement, intrusion or unauthorised changes',
  malicious_code: 'Malicious code (virus, worm, ransomware, cryptominer…)',
  server_attack: 'Attack on servers (database, mail, DNS) or network devices',
  identity_theft_phishing: 'Identity theft, spoofing or phishing',
  dos_ddos: 'DoS or DDoS attack',
  critical_infrastructure: 'Attack on critical infrastructure, SCADA, OT or wireless networks',
  application_attack: 'Attack on applications (e-commerce and the like)',
  data_breach: 'Data breach',
  data_leak: 'Data leak',
  iot_attack: 'Attack on IoT devices',
  digital_payments: 'Attack or incident affecting digital payment systems',
  malicious_mobile_app: 'Attack through a malicious mobile app',
  fake_mobile_app: 'Fake mobile app',
  social_media_account: 'Unauthorised access to a social media account',
  cloud_systems: 'Attack or suspicious activity affecting cloud systems',
  emerging_tech: 'Attack affecting big data, blockchain, virtual assets, drones…',
  ai_ml: 'Attack affecting AI or ML systems',
  other: 'Other',
} as const;
export type IncidentCategory = keyof typeof INCIDENT_CATEGORIES;
export const INCIDENT_CATEGORY_KEYS = Object.keys(INCIDENT_CATEGORIES) as IncidentCategory[];

/** What kinds of personal data an incident touched. Categories, never values. */
export const INCIDENT_DATA_CATEGORIES = {
  guest_contact: 'Guest names and phone numbers',
  guest_address: 'Guest addresses',
  guest_orders: 'Guest order history',
  staff_identity: 'Staff and owner names and emails',
  credentials: 'Passwords, PINs, sessions or API keys',
  billing_identity: 'Billing identity (GSTIN, billing address)',
  payment_metadata: 'Payment metadata (no card data is stored)',
  device_data: 'Device identifiers and push tokens',
  assistant_transcripts: 'Assistant conversations',
  business_records: 'Business records (sales, stock, no personal data)',
} as const;
export type IncidentDataCategory = keyof typeof INCIDENT_DATA_CATEGORIES;
export const INCIDENT_DATA_CATEGORY_KEYS = Object.keys(
  INCIDENT_DATA_CATEGORIES,
) as IncidentDataCategory[];

/**
 * DPDP Rules 2025 Rule 1(4): Rule 7 commences eighteen months after
 * publication (13 Nov 2025). Some read 14 May; we plan for the earlier day.
 */
export const DPDP_BREACH_RULES_FROM = '2027-05-13T00:00:00+05:30';

const HOUR = 3_600_000;

/** Statutory or internal-target windows, in hours. */
export const INCIDENT_WINDOWS_H = {
  /** CERT-In dir. (ii): from noticing (our `detectedAt`). */
  certIn: 6,
  /** Processor → restaurants: "without undue delay" (GDPR 33(2)); internal target. */
  tenants: 24,
  /** DPDP Rule 7(2)(a) "without delay"; internal target. */
  boardIntimation: 24,
  /** DPDP Rule 7(2)(b): 72 h from becoming aware. */
  boardReport: 72,
  /** DPDP Rule 7(1) "without delay"; internal target. */
  users: 72,
} as const;

export type IncidentClockKey = keyof typeof INCIDENT_WINDOWS_H;

export interface IncidentClockInput {
  detectedAt: string | Date;
  awareAt: string | Date;
  lunaRole: IncidentLunaRole | string;
  personalData: boolean;
  certInReportedAt?: string | Date | null;
  tenantsNotifiedAt?: string | Date | null;
  boardIntimatedAt?: string | Date | null;
  boardReportAt?: string | Date | null;
  usersNotifiedAt?: string | Date | null;
}

export type IncidentClockState = 'done' | 'due' | 'overdue' | 'not_applicable';

export interface IncidentClock {
  key: IncidentClockKey;
  label: string;
  /** Why this clock exists, as the runbook cites it. */
  basis: string;
  /** True for a statutory limit, false for "without delay" internal targets. */
  statutory: boolean;
  dueAt: string | null;
  doneAt: string | null;
  state: IncidentClockState;
  /** Why it doesn't apply, when it doesn't. */
  note: string | null;
}

const iso = (v: string | Date | null | undefined): string | null =>
  v == null ? null : new Date(v).toISOString();

/**
 * Every clock for an incident at `now`. A clock that doesn't apply (no
 * personal data, wrong role, DPDP Rule 7 not yet in force when Luna became
 * aware) is `not_applicable` with a note, so the screen says why rather than
 * hiding it.
 */
export function incidentClocks(i: IncidentClockInput, now: Date = new Date()): IncidentClock[] {
  const detected = new Date(i.detectedAt).getTime();
  const aware = new Date(i.awareAt).getTime();
  const role = i.lunaRole;
  const processor = i.personalData && (role === 'processor' || role === 'both');
  const fiduciary = i.personalData && (role === 'fiduciary' || role === 'both');
  const dpdpInForce = aware >= new Date(DPDP_BREACH_RULES_FROM).getTime();

  const clock = (
    key: IncidentClockKey,
    label: string,
    basis: string,
    statutory: boolean,
    from: number,
    done: string | Date | null | undefined,
    na: string | null,
  ): IncidentClock => {
    const dueAt = new Date(from + INCIDENT_WINDOWS_H[key] * HOUR);
    const doneAt = iso(done);
    let state: IncidentClockState;
    if (na) state = 'not_applicable';
    else if (doneAt) state = 'done';
    else state = now.getTime() > dueAt.getTime() ? 'overdue' : 'due';
    return {
      key,
      label,
      basis,
      statutory,
      dueAt: na ? null : dueAt.toISOString(),
      doneAt,
      state,
      note: na,
    };
  };

  const dpdpNote = !i.personalData
    ? 'No personal data involved.'
    : !fiduciary
      ? 'Luna is the processor: the restaurant tells the Board and its guests; we give it the facts.'
      : !dpdpInForce
        ? 'DPDP Rule 7 applies to breaches Luna becomes aware of from 13 May 2027.'
        : null;

  return [
    clock(
      'certIn',
      'Report to CERT-In',
      'CERT-In Directions 2022 (ii): within 6 hours of noticing',
      true,
      detected,
      i.certInReportedAt,
      null,
    ),
    clock(
      'tenants',
      'Tell affected restaurants',
      'Processor duty: without undue delay (GDPR Art. 33(2), our DPA); target 24 h',
      false,
      aware,
      i.tenantsNotifiedAt,
      processor ? null : 'No restaurant guest data involved.',
    ),
    clock(
      'boardIntimation',
      'Intimate the Data Protection Board',
      'DPDP Rules 2025 Rule 7(2)(a): without delay; target 24 h',
      false,
      aware,
      i.boardIntimatedAt,
      dpdpNote,
    ),
    clock(
      'boardReport',
      'Detailed report to the Board',
      'DPDP Rules 2025 Rule 7(2)(b): within 72 hours of becoming aware',
      true,
      aware,
      i.boardReportAt,
      dpdpNote,
    ),
    clock(
      'users',
      'Tell affected users',
      'DPDP Rules 2025 Rule 7(1): without delay; target 72 h',
      false,
      aware,
      i.usersNotifiedAt,
      // Rule 7(1) isn't in force yet, but telling our own users promptly is
      // still owed (SPDI Rule 8, the privacy page), so only role gates it.
      fiduciary
        ? null
        : i.personalData
          ? 'Only restaurant guest data: the restaurant tells its guests.'
          : 'No personal data involved.',
    ),
  ];
}

/** `INC-YYYYMMDD-XXXX` from the awareness day (IST) and the row id. */
export function incidentReference(awareAt: Date, id: string): string {
  const ist = new Date(awareAt.getTime() + 5.5 * HOUR);
  const day = ist.toISOString().slice(0, 10).replace(/-/g, '');
  return `INC-${day}-${id.replace(/-/g, '').slice(0, 4).toUpperCase()}`;
}
