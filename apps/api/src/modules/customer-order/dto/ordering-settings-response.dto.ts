import { ApiProperty } from '@nestjs/swagger';
import {
  ONLINE_PAYMENT_METHODS,
  type OnlinePaymentMethod,
} from '@ocopus/domain';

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
  qrRequireSeated: boolean;
  qrTablePin: boolean;
  /** QA P2-10: later rounds from an accepted table skip approval (default true). */
  qrSkipApprovalAfterAccept: boolean;
  /** Guests can call staff from the table QR (default true). */
  serviceRequestsEnabled: boolean;
  onlineOrdering?: OnlineOrderingConfigDto;
  /**
   * Save version of this section (BE-SET-02). Send it back as
   * `expectedVersion`; a stale one is 409 SETTINGS_CONFLICT.
   */
  version: number;
}

export class OrderingSettingsResponseDto {
  settings: OrderingSettingsViewDto;
  /** CQ-22: table QR codes created by this save (QR ordering turned on). */
  qrCodesCreated?: number;
}
