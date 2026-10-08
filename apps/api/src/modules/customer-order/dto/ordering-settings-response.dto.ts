import { ApiProperty } from '@nestjs/swagger';
import { ONLINE_PAYMENT_METHODS, type OnlinePaymentMethod } from '@ocopus/domain';

/** `settings.ordering.onlineOrdering` (the storefront). */
export class OnlineOrderingConfigDto {
  enabled: boolean;
  acceptsDelivery: boolean;
  acceptsTakeaway: boolean;
  minOrderAmount: number;
  @ApiProperty({ enum: ONLINE_PAYMENT_METHODS, isArray: true })
  acceptedPaymentMethods: OnlinePaymentMethod[];
  /** Minutes. */
  estimatedPrepTime: number;
  authEnabled: boolean;
  requirePhoneVerification: boolean;
}

/** `GET/PUT …/online-ordering/settings`. */
export class OnlineOrderingSettingsViewDto extends OnlineOrderingConfigDto {
  /**
   * Save version of this section (BE-SET-02). Send it back as
   * `expectedVersion`; a stale one is 409 SETTINGS_CONFLICT.
   */
  version: number;
}

export class OnlineOrderingSettingsResponseDto {
  settings: OnlineOrderingSettingsViewDto;
}

/** `settings.ordering` QR self-ordering keys (`GET/PUT …/ordering/settings`). */
export class OrderingSettingsViewDto {
  selfOrderEnabled: boolean;
  requirePrepayment: boolean;
  qrRequireSeated: boolean;
  qrTablePin: boolean;
  /** QR orders above this total are prepaid; null = off, 0 = every order. */
  qrPrepayAbove: number | null;
  onlineOrdering?: OnlineOrderingConfigDto;
  /**
   * Save version of this section (BE-SET-02). Send it back as
   * `expectedVersion`; a stale one is 409 SETTINGS_CONFLICT.
   */
  version: number;
}

export class OrderingSettingsResponseDto {
  settings: OrderingSettingsViewDto;
}
