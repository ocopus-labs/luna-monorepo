import { unwrap, type Schema } from '@ocopus/contract';
import type { PolicyClient } from '../http/clients';
import type { InvitationAccepted } from './api';

/**
 * CQ-22 (V-25): the account home's own view of invitations (by the signed-in
 * account's email, no link needed), beside the link holder's calls in `api.ts`.
 */

/** CQ-22 (V-25): invitations open for the signed-in account's verified email. */
export type MyInvitation = Schema<'MyInvitationDto'>;

export async function fetchMyInvitations(client: PolicyClient): Promise<MyInvitation[]> {
  const res = await unwrap(client.api.GET('/api/v1/invitations/mine'));
  return res.invitations ?? [];
}

/** CQ-22 (V-25): accept one of those from the account home (no link needed). */
export async function acceptMyInvitation(
  client: PolicyClient,
  invitationId: string,
): Promise<InvitationAccepted> {
  return unwrap(
    client.api.POST('/api/v1/invitations/mine/{id}/accept', {
      params: { path: { id: invitationId } },
    }),
  );
}
