import { unwrap, type Schema } from '@ocopus/contract';
import type { PolicyClient } from '../http/clients';

/**
 * RX-69: dues reminders. From Finance › Receivables a bookkeeper previews and
 * sends a customer their statement link (email now; SMS/WhatsApp only where
 * this deployment's templates are approved), reads the reminder log on the
 * customer's account, and a manager sets the schedule (off by default). The
 * customer opens the link on the guest domain (`/s/<token>`) without a login.
 * Every figure is the server's (the Receivables figures); keys sit under
 * `receivables` (class C: never persisted on a device).
 */

export type DuesReminderSettingsResponse = Schema<'DuesReminderSettingsResponseDto'>;
export type DuesReminderSettings = Schema<'DuesReminderSettingsDto'>;
export type UpdateDuesReminderSettingsInput = Schema<'UpdateDuesReminderSettingsDto'>;
export type DuesReminderPreview = Schema<'DuesReminderPreviewDto'>;
export type DuesReminderRecipient = Schema<'DuesReminderRecipientDto'>;
export type DuesReminderSendResult = Schema<'DuesReminderSendResponseDto'>;
export type DuesReminderLog = Schema<'DuesReminderLogDto'>;
export type DuesReminderLogEntry = Schema<'DuesReminderLogEntryDto'>;
export type PublicStatement = Schema<'PublicStatementDto'>;

/** The business a reminders call is for. */
export interface DuesBusinessRef {
  readonly businessId: string;
}

/** One customer's account at a business. */
export interface DuesCustomerRef extends DuesBusinessRef {
  readonly customerId: string;
}

export const duesReminderKeys = {
  settings: (ref: DuesBusinessRef) =>
    ['biz', ref.businessId, 'receivables', 'reminders', 'settings'] as const,
  log: (ref: DuesCustomerRef) =>
    ['biz', ref.businessId, 'receivables', 'reminders', 'log', ref.customerId] as const,
} as const;

const businessPath = (ref: DuesBusinessRef) => ({
  params: { path: { businessId: ref.businessId } },
});

/** The schedule's one URL, read and written. */
function settingsCalls(client: PolicyClient, ref: DuesBusinessRef) {
  const path = '/api/v1/business/{businessId}/receivables/reminders/settings' as const;
  return {
    get: () => unwrap(client.api.GET(path, businessPath(ref))),
    put: (body: UpdateDuesReminderSettingsInput) =>
      unwrap(client.api.PUT(path, { ...businessPath(ref), body })),
  };
}

/** Preview and send take the same body: the customers to remind. */
function reminderCalls(client: PolicyClient, ref: DuesBusinessRef, customerIds: readonly string[]) {
  const init = { ...businessPath(ref), body: { customerIds: [...customerIds] } };
  return {
    preview: () =>
      unwrap(client.api.POST('/api/v1/business/{businessId}/receivables/reminders/preview', init)),
    send: () =>
      unwrap(client.api.POST('/api/v1/business/{businessId}/receivables/reminders', init)),
  };
}

export async function fetchDuesReminderSettings(
  client: PolicyClient,
  ref: DuesBusinessRef,
): Promise<DuesReminderSettingsResponse> {
  return settingsCalls(client, ref).get();
}

export async function updateDuesReminderSettings(
  client: PolicyClient,
  ref: DuesBusinessRef,
  body: UpdateDuesReminderSettingsInput,
): Promise<DuesReminderSettingsResponse> {
  return settingsCalls(client, ref).put(body);
}

/** What a send to these customers would go out as, without sending. */
export async function previewDuesReminders(
  client: PolicyClient,
  ref: DuesBusinessRef,
  customerIds: readonly string[],
): Promise<DuesReminderPreview> {
  return reminderCalls(client, ref, customerIds).preview();
}

export async function sendDuesReminders(
  client: PolicyClient,
  ref: DuesBusinessRef,
  customerIds: readonly string[],
): Promise<DuesReminderSendResult> {
  return reminderCalls(client, ref, customerIds).send();
}

export async function fetchDuesReminderLog(
  client: PolicyClient,
  ref: DuesCustomerRef,
): Promise<DuesReminderLog> {
  const path = { businessId: ref.businessId, customerId: ref.customerId };
  return unwrap(
    client.api.GET('/api/v1/business/{businessId}/receivables/customers/{customerId}/reminders', {
      params: { path },
    }),
  );
}

/** The customer's statement behind its link (guest domain, no session). */
export async function fetchPublicStatement(
  client: PolicyClient,
  token: string,
): Promise<PublicStatement> {
  return unwrap(
    client.api.GET('/api/v1/public/statement/{token}', { params: { path: { token } } }),
  );
}
