import type { ConfigService } from '@nestjs/config';
import { PLACEHOLDER_SUPPORT_EMAIL } from 'src/lib/branding/brand';

/**
 * Where privacy requests go (compliance PR-4). The Grievance Officer is a
 * named person the DPDP Rules require Luna to publish (Rule 9); until one is
 * appointed, GRIEVANCE_OFFICER_EMAIL falls back to SUPPORT_EMAIL and then to
 * the placeholder support address.
 */
export function grievanceOfficerEmail(config: ConfigService): string {
  return (
    config.get<string>('GRIEVANCE_OFFICER_EMAIL')?.trim() ||
    config.get<string>('SUPPORT_EMAIL')?.trim() ||
    PLACEHOLDER_SUPPORT_EMAIL
  );
}

/** Who gets every 75 % deadline alert: PRIVACY_ADMIN_EMAIL, else the Grievance Officer. */
export function privacyAdminEmail(config: ConfigService): string {
  return (
    config.get<string>('PRIVACY_ADMIN_EMAIL')?.trim() ||
    grievanceOfficerEmail(config)
  );
}
