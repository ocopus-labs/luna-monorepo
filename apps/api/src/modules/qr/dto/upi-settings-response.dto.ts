/** `settings.upi` as read and saved (`GET/PUT …/qr/settings`). */
export class UpiSettingsViewDto {
  enabled: boolean;
  /** UPI id (`merchant@bank`); empty when not set. */
  vpa: string;
  merchantName: string;
  /**
   * Save version of this section (BE-SET-02). Send it back as
   * `expectedVersion`; a stale one is 409 SETTINGS_CONFLICT.
   */
  version: number;
}

export class UpiSettingsResponseDto {
  settings: UpiSettingsViewDto;
}
