import { ApiProperty } from '@nestjs/swagger';
import {
  BUSINESS_GATEWAYS,
  GATEWAY_ISSUES,
  PAYMENTS_READINESS_STATUSES,
  type BusinessGateway,
  type GatewayIssue,
  type PaymentsReadinessStatus,
} from '@ocopus/domain';

/** One gateway's readiness (BE-SET-03). Never carries a secret or a part of one. */
export class GatewayReadinessDto {
  @ApiProperty({ enum: BUSINESS_GATEWAYS })
  provider: BusinessGateway;
  /** Where the keys come from: the business's own, the platform's (platform collect), or none. */
  @ApiProperty({ enum: ['business', 'platform', 'none'] })
  source: 'business' | 'platform' | 'none';
  enabled: boolean;
  @ApiProperty({ enum: ['test', 'live'] })
  mode: 'test' | 'live';
  hasSecretKey: boolean;
  hasWebhookSecret: boolean;
  /** ISO time of the last successful Verify (business keys only). */
  lastVerifiedAt?: string | null;
  /** Payments settle through this gateway now (no blocking issue). */
  ready: boolean;
  /**
   * Everything worth telling the owner, blocking first. `test_mode` and
   * `not_verified` are warnings; the rest stop payments settling.
   */
  @ApiProperty({ enum: GATEWAY_ISSUES, isArray: true })
  issues: GatewayIssue[];
}

export class UpiReadinessDto {
  enabled: boolean;
  /** A VPA is saved. */
  hasVpa: boolean;
  /** UPI can collect: enabled with a VPA. */
  ready: boolean;
}

/**
 * `GET /business/:businessId/payment-credentials/readiness`: whether this
 * business can take online payments, and why not (PRD 16 SET-FR-20/41,
 * FND-FR-52). The same evaluator gates online ordering's `online` method and
 * QR prepayment on save.
 */
export class PaymentsReadinessDto {
  /** A gateway is ready: online payment can be offered. */
  ready: boolean;
  /** The best gateway's state (`ready` when any is). */
  @ApiProperty({ enum: PAYMENTS_READINESS_STATUSES })
  status: PaymentsReadinessStatus;
  /** The gateway online payments use, when one is ready. */
  @ApiProperty({ enum: BUSINESS_GATEWAYS, nullable: true })
  activeProvider: BusinessGateway | null;
  /** The deployment lets businesses without keys collect on the platform account. */
  platformCollect: boolean;
  @ApiProperty({ type: [GatewayReadinessDto] })
  gateways: GatewayReadinessDto[];
  upi: UpiReadinessDto;
  /** Production without `PAYMENTS_ALLOW_TEST_MODE`: test keys don't make a gateway ready. */
  testModeBlocks: boolean;
  /** The platform order checkout QR customers can pay through is configured. */
  qrCheckout: boolean;
  /**
   * QR prepayment can be paid: UPI is ready or the platform order checkout is
   * configured (the business's own gateway isn't offered on QR).
   */
  qrPaymentPath: boolean;
}
