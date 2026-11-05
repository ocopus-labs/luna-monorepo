import { m } from '@ocopus/i18n/messages';

/**
 * RX-69: words for dues reminder channels, statuses and skip reasons. Call
 * from markup or a `$derived` (the messages follow the language).
 */
export function channelLabel(channel: string): string {
  switch (channel) {
    case 'email':
      return m.finance_dues_channel_email();
    case 'sms':
      return m.finance_dues_channel_sms();
    case 'whatsapp':
      return m.finance_dues_channel_whatsapp();
    default:
      return channel;
  }
}

export function skipLabel(skip: string | null | undefined): string {
  switch (skip) {
    case 'nothing_owed':
      return m.finance_dues_skip_nothing_owed();
    case 'no_contact':
      return m.finance_dues_skip_no_contact();
    case 'opted_out':
      return m.finance_dues_skip_opted_out();
    case 'recent':
      return m.finance_dues_skip_recent();
    default:
      return m.finance_dues_skip_other();
  }
}

export type DuesStatusTone = 'success' | 'warning' | 'destructive' | 'neutral';

export function statusLabel(status: string): { label: string; tone: DuesStatusTone } {
  switch (status) {
    case 'sent':
      return { label: m.finance_dues_status_sent(), tone: 'success' };
    case 'suppressed':
      return { label: m.finance_dues_status_suppressed(), tone: 'neutral' };
    case 'failed':
      return { label: m.finance_dues_status_failed(), tone: 'destructive' };
    case 'no_contact':
      return { label: m.finance_dues_skip_no_contact(), tone: 'warning' };
    case 'opted_out':
      return { label: m.finance_dues_skip_opted_out(), tone: 'warning' };
    default:
      return { label: m.finance_dues_status_pending(), tone: 'neutral' };
  }
}
