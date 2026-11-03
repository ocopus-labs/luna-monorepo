/**
 * Platform audit entries in words (UI-4g): the stored action names
 * (`system.billing_reconcile`, `billing.feature_grant`) become what
 * happened ("Billing check ran"). Unknown names fall back to a sentence
 * built from their parts, so a new action never shows raw dots. The raw
 * name stays in the row's detail for whoever debugs it.
 */

const ACTIONS: Readonly<Record<string, string>> = {
  'billing.feature_grant': 'Feature granted',
  'billing.feature_revoke': 'Feature grant revoked',
  'system.billing_reconcile': 'Billing check ran',
  'user.anonymized': 'Person’s data erased',
  'user.erasure_failed': 'Erasure failed',
  'user.deletion_requested': 'Account deletion requested',
  'user.deletion_cancelled': 'Account deletion cancelled',
  'user.analytics_erased': 'Analytics data erased',
  'user.analytics_erasure_failed': 'Analytics erasure failed',
  'account.data_export_requested': 'Data export requested',
  'account.data_export_downloaded': 'Data export downloaded',
  'business.offboarded': 'Closed business erased',
  'auth.native_sign_in': 'Signed in on the app',
  'auth.native_sign_in_code_issued': 'App sign-in code sent',
  'auth.native_sign_in_rejected': 'App sign-in refused',
  'device.revoked': 'Device removed',
  'security_incident.created': 'Incident logged',
  'security_incident.updated': 'Incident updated',
  'security_incident.tenants_notified': 'Owners notified of an incident',
  'privacy_request.logged': 'Privacy request logged',
  'privacy_request.updated': 'Privacy request updated',
  'subprocessor.change_notice': 'Subprocessor change announced',
  'plan.v3_sync': 'Plans updated',
  'admin.read.business': 'Opened a business’s data',
  'admin.read.subscription': 'Opened a subscription',
  'admin.read.user': 'Opened a person’s account',
  'admin.review.restore': 'Hidden review restored',
  'admin.storefront.reset': 'Guest page branding reset',
  'admin.announcement.create': 'Announcement created',
  'admin.announcement.update': 'Announcement changed',
  'admin.announcement.delete': 'Announcement deleted',
  'admin.announcement.toggle': 'Announcement published or unpublished',
  'admin.export.businesses': 'Businesses exported',
  'admin.export.users': 'Users exported',
  'admin.export.subscriptions': 'Subscriptions exported',
  'admin.export.platform_audit': 'Audit log exported',
  'admin.maintenance.on': 'Maintenance turned on',
  'admin.maintenance.off': 'Maintenance turned off',
  'admin.step_up': 'Code confirmed',
  'admin.impersonation.start': 'Support session started',
  'admin.impersonation.stop': 'Support session ended',
  'admin.billing.comp': 'Plan given free',
  'admin.billing.cancel': 'Subscription cancelled',
  'admin.billing.change_plan': 'Plan changed',
  'admin.billing.extend_trial': 'Trial extended',
  'admin.webhook.retry': 'Webhook retried',
  'admin.reveal': 'Customer detail revealed',
};

const TARGETS: Readonly<Record<string, string>> = {
  business: 'Business',
  user: 'Person',
  subscription: 'Subscription',
  billing_drift: 'Billing check',
  platform_settings: 'Platform',
  security_incident: 'Incident',
  privacy_request: 'Privacy request',
  impersonation: 'Support session',
  session: 'Sign-in',
  device: 'Device',
  plan: 'Plan',
  review: 'Review',
  announcement: 'Announcement',
  subprocessor: 'Subprocessor',
  webhook_event: 'Webhook',
};

function sentence(text: string): string {
  const t = text.trim().toLowerCase();
  return t.charAt(0).toUpperCase() + t.slice(1);
}

/** What happened, in words. */
export function auditActionWords(action: string): string {
  const known = ACTIONS[action];
  if (known) return known;
  const parts = action
    .replace(/^admin\./, '')
    .split('.')
    .map((p) => p.replace(/_/g, ' '));
  return parts.length ? sentence(parts.join(' ')) : action;
}

/** What it was done to, in words. */
export function auditTargetWords(targetType: string): string {
  return TARGETS[targetType] ?? sentence(targetType.replace(/_/g, ' '));
}
