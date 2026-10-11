import { ApiProperty } from '@nestjs/swagger';
import { IsIn, IsString, MaxLength } from 'class-validator';
import {
  FAKE_RZP_ADVANCES,
  type FakeRzpAdvance,
} from '../fake-razorpay-gateway';

/** e2e time travel for the fake Razorpay gateway (§13.3). */
export class FakeAdvanceDto {
  @IsString()
  @MaxLength(64)
  businessId: string;

  @ApiProperty({ enum: FAKE_RZP_ADVANCES })
  @IsIn(FAKE_RZP_ADVANCES)
  to: FakeRzpAdvance;
}

export class FakeAdvanceResultDto {
  subscriptionId: string;
  /** The fake subscription's Razorpay state after the step. */
  status: string;
}
