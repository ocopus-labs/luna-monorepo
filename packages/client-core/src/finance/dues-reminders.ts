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

export const duesReminderKeys = {
  settings: (businessId: string) =>
    ['biz', businessId, 'receivables', 'reminders', 'settings'] as const,
  log: (businessId: string, customerId: string) =>
    ['biz', businessId, 'receivables', 'reminders', 'log', customerId] as const,
} as const;

export async function fetchDuesReminderSettings(
  client: PolicyClient,
  businessId: string,
): Promise<DuesReminderSettingsResponse> {
  return unwrap(
    client.api.GET('/api/v1/business/{businessId}/receivables/reminders/settings', {
      params: { path: { businessId } },
    }),
  );
}

export async function updateDuesReminderSettings(
  client: PolicyClient,
  businessId: string,
  body: UpdateDuesReminderSettingsInput,
): Promise<DuesReminderSettingsResponse> {
  return unwrap(
    client.api.PUT('/api/v1/business/{businessId}/receivables/reminders/settings', {
      params: { path: { businessId } },
      body,
    }),
  );
}

export async function previewDuesReminders(
  client: PolicyClient,
  businessId: string,
  customerIds: readonly string[],
): Promise<DuesReminderPreview> {
  return unwrap(
    client.api.POST('/api/v1/business/{businessId}/receivables/reminders/preview', {
      params: { path: { businessId } },
      body: { customerIds: [...customerIds] },
    }),
  );
}

export async function sendDuesReminders(
  client: PolicyClient,
  businessId: string,
  customerIds: readonly string[],
): Promise<DuesReminderSendResult> {
  return unwrap(
    client.api.POST('/api/v1/business/{businessId}/receivables/reminders', {
      params: { path: { businessId } },
      body: { customerIds: [...customerIds] },
    }),
  );
}

export async function fetchDuesReminderLog(
  client: PolicyClient,
  businessId: string,
  customerId: string,
): Promise<DuesReminderLog> {
  return unwrap(
    client.api.GET('/api/v1/business/{businessId}/receivables/customers/{customerId}/reminders', {
      params: { path: { businessId, customerId } },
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
