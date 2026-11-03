import { formatDate, formatDateTime, type PrivacyRequestDetail } from '@ocopus/client-core';
import { m } from '@ocopus/i18n/messages';
import type { Fact } from '@ocopus/ui';
import {
  channelLabel,
  daysRemainingLabel,
  kindLabel,
  regimeLabel,
  resolutionLabel,
  statusLabel,
  subjectKindLabel,
} from './labels';

/**
 * One privacy request as the shared `FactList` (UI-4g; it replaces the old
 * `PrivacyRequestPanel` key/value grid): what is asked and by whom, how it
 * came in, the deadline and the status. Ids never show: the person is their
 * kind, and Luna's admin also sees the business. The same facts serve the
 * admin page and the business's Settings sheet.
 */
export function requestFacts(
  request: PrivacyRequestDetail,
  options: { admin?: boolean } = {},
): Fact[] {
  const clock = request.clock;
  const due: Fact = {
    id: 'due',
    label: m.privacy_panel_due(),
    value:
      clock.state === 'not_started'
        ? '—'
        : clock.state === 'closed'
          ? m.privacy_clock_closed()
          : daysRemainingLabel(clock.daysRemaining),
    sub: request.dueAt ? formatDate(request.dueAt) : null,
    tone: clock.state === 'overdue' ? 'destructive' : clock.state === 'alert' ? 'warning' : 'default',
  };
  const facts: Fact[] = [
    {
      id: 'kind',
      label: m.privacy_panel_asks_for(),
      value: kindLabel(request.kind),
      sub: request.reference,
    },
    {
      id: 'who',
      label: m.privacy_panel_who(),
      value: subjectKindLabel(request.subjectKind),
      sub: options.admin && request.businessName ? request.businessName : null,
    },
    {
      id: 'received',
      label: m.privacy_head_received(),
      value: request.receivedAt
        ? formatDateTime(request.receivedAt)
        : m.privacy_panel_waiting_check(),
      sub: channelLabel(request.channel),
    },
    due,
    {
      id: 'status',
      label: m.privacy_head_status(),
      value: statusLabel(request.status),
      sub: request.resolution
        ? resolutionLabel(request.resolution)
        : `${m.privacy_panel_law()}: ${regimeLabel(request.regime)}`,
    },
  ];
  // The row that did the work (`audit_logs:<id>`, `data_export_jobs:<id>`): evidence, so
  // its id stays, short on the value line and whole on the sub-line.
  if (request.auditRef) {
    const id = request.auditRef.split(':').pop() ?? request.auditRef;
    facts.push({
      id: 'done-by',
      label: m.privacy_panel_done_by(),
      value: `#${id.slice(0, 8)}`,
      sub: request.auditRef,
    });
  }
  return facts;
}

/** What the person wrote on the public form (reading it is audited). */
export function contactFacts(request: PrivacyRequestDetail): Fact[] {
  const c = request.contact;
  if (!c) return [];
  return [
    // The email rides on the sub-line, which wraps: a long address never widens a sheet.
    {
      id: 'name',
      label: m.common_name(),
      value: c.name ?? '—',
      sub: c.email ? `${m.privacy_panel_email()}: ${c.email}` : null,
    },
    ...(c.restaurantHint
      ? [{ id: 'hint', label: m.privacy_panel_restaurant_named(), value: c.restaurantHint }]
      : []),
  ];
}

/** The note above the contact facts: when the email was checked. */
export function contactNote(request: PrivacyRequestDetail): string {
  return request.contact?.verifiedAt
    ? m.privacy_panel_contact_note({ date: formatDateTime(request.contact.verifiedAt) })
    : m.privacy_panel_contact_note_unchecked();
}
