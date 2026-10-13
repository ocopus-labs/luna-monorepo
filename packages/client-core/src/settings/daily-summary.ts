import { unwrap, type Schema } from '@ocopus/contract';
import type { PolicyClient } from '../http/clients';

/**
 * Settings › Notifications › Daily summary and Account › Notifications
 * (restroiq-gaps-brief §1.8, WA-08): typed calls over the generated
 * contract. Server views are used as is; every figure in a preview comes
 * from the server.
 */

export type DailySummarySettings = Schema<'DailySummarySettingsResponseDto'>;
export type DailySummarySettingsPatch = Schema<'UpdateDailySummarySettingsDto'>;
export type SummaryRecipient = Schema<'NotificationRecipientViewDto'>;
export type SummaryRecipients = Schema<'NotificationRecipientsResponseDto'>;
export type SummaryRecipientMember = Schema<'EligibleRecipientMemberDto'>;
export type SummaryRecipientInput = Schema<'CreateNotificationRecipientDto'>;
export type DailySummaryPreview = Schema<'DailySummaryPreviewResponseDto'>;
export type DailySummaryTestResult = Schema<'DailySummaryTestResponseDto'>;
export type AccountSummarySubscription = Schema<'AccountSummarySubscriptionDto'>;

/** Query keys (`biz:<id>:…` so a business switch drops them). */
export const dailySummaryKeys = {
  settings: (businessId: string) => ['biz', businessId, 'daily-summary'] as const,
  recipients: (businessId: string) => ['biz', businessId, 'daily-summary-recipients'] as const,
  members: (businessId: string) => ['biz', businessId, 'daily-summary-members'] as const,
  preview: (businessId: string, day: string | null) =>
    ['biz', businessId, 'daily-summary-preview', day ?? 'yesterday'] as const,
  mine: () => ['account', 'daily-summaries'] as const,
} as const;

const biz = (businessId: string) => ({ params: { path: { businessId } } });
const rec = (businessId: string, recipientId: string) => ({
  params: { path: { businessId, recipientId } },
});

export function fetchDailySummarySettings(
  client: PolicyClient,
  businessId: string,
): Promise<DailySummarySettings> {
  return unwrap(
    client.api.GET('/api/v1/business/{businessId}/notifications/daily-summary', biz(businessId)),
  );
}

export function saveDailySummarySettings(
  client: PolicyClient,
  businessId: string,
  body: DailySummarySettingsPatch,
): Promise<DailySummarySettings> {
  return unwrap(
    client.api.PUT('/api/v1/business/{businessId}/notifications/daily-summary', {
      ...biz(businessId),
      body,
    }),
  );
}

export function fetchSummaryRecipients(
  client: PolicyClient,
  businessId: string,
): Promise<SummaryRecipients> {
  return unwrap(
    client.api.GET('/api/v1/business/{businessId}/notifications/recipients', biz(businessId)),
  );
}

export async function fetchSummaryRecipientMembers(
  client: PolicyClient,
  businessId: string,
): Promise<SummaryRecipientMember[]> {
  const r = await unwrap(
    client.api.GET(
      '/api/v1/business/{businessId}/notifications/recipients/members',
      biz(businessId),
    ),
  );
  return r.members;
}

export async function addSummaryRecipient(
  client: PolicyClient,
  businessId: string,
  body: SummaryRecipientInput,
): Promise<SummaryRecipient> {
  const r = await unwrap(
    client.api.POST('/api/v1/business/{businessId}/notifications/recipients', {
      ...biz(businessId),
      body,
    }),
  );
  return r.recipient;
}

export async function verifySummaryRecipient(
  client: PolicyClient,
  businessId: string,
  recipientId: string,
  code: string,
): Promise<SummaryRecipient> {
  const r = await unwrap(
    client.api.POST(
      '/api/v1/business/{businessId}/notifications/recipients/{recipientId}/verify',
      { ...rec(businessId, recipientId), body: { code } },
    ),
  );
  return r.recipient;
}

export async function resendSummaryRecipientCode(
  client: PolicyClient,
  businessId: string,
  recipientId: string,
): Promise<SummaryRecipient> {
  const r = await unwrap(
    client.api.POST(
      '/api/v1/business/{businessId}/notifications/recipients/{recipientId}/resend',
      rec(businessId, recipientId),
    ),
  );
  return r.recipient;
}

export async function removeSummaryRecipient(
  client: PolicyClient,
  businessId: string,
  recipientId: string,
): Promise<void> {
  await unwrap(
    client.api.DELETE(
      '/api/v1/business/{businessId}/notifications/recipients/{recipientId}',
      rec(businessId, recipientId),
    ),
  );
}

export function fetchDailySummaryPreview(
  client: PolicyClient,
  businessId: string,
  day?: string | null,
): Promise<DailySummaryPreview> {
  return unwrap(
    client.api.GET('/api/v1/business/{businessId}/notifications/daily-summary/preview', {
      params: { path: { businessId }, query: day ? { day } : {} },
    }),
  );
}

export function sendDailySummaryTest(
  client: PolicyClient,
  businessId: string,
): Promise<DailySummaryTestResult> {
  return unwrap(
    client.api.POST(
      '/api/v1/business/{businessId}/notifications/daily-summary/test',
      biz(businessId),
    ),
  );
}

export async function fetchMySummarySubscriptions(
  client: PolicyClient,
): Promise<AccountSummarySubscription[]> {
  const r = await unwrap(client.api.GET('/api/v1/account/notifications/daily-summaries'));
  return r.subscriptions;
}

export function stopMySummarySubscription(
  client: PolicyClient,
  recipientId: string,
): Promise<AccountSummarySubscription> {
  return unwrap(
    client.api.POST('/api/v1/account/notifications/daily-summaries/{recipientId}/stop', {
      params: { path: { recipientId } },
    }),
  );
}

/** Account: the member adds their own WhatsApp number; a code goes to it. */
export function addMySummaryNumber(
  client: PolicyClient,
  recipientId: string,
  address: string,
): Promise<AccountSummarySubscription> {
  return unwrap(
    client.api.POST('/api/v1/account/notifications/daily-summaries/{recipientId}/number', {
      params: { path: { recipientId } },
      body: { address },
    }),
  );
}

/** Account: the member confirms the code from their own session. */
export function verifyMySummaryNumber(
  client: PolicyClient,
  recipientId: string,
  code: string,
): Promise<AccountSummarySubscription> {
  return unwrap(
    client.api.POST('/api/v1/account/notifications/daily-summaries/{recipientId}/verify', {
      params: { path: { recipientId } },
      body: { code },
    }),
  );
}

export function resendMySummaryCode(
  client: PolicyClient,
  recipientId: string,
): Promise<AccountSummarySubscription> {
  return unwrap(
    client.api.POST('/api/v1/account/notifications/daily-summaries/{recipientId}/resend', {
      params: { path: { recipientId } },
    }),
  );
}
