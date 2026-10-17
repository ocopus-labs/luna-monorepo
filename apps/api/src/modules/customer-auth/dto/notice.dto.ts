import { IsBoolean, IsString, MaxLength } from 'class-validator';

/**
 * `POST /customer-auth/me/notice` (compliance PR-5): the storefront customer
 * accepts the notice version they were shown and says whether they are 18 or
 * older. `adult: false` refuses the account (DPDP s.9) and erases it.
 */
export class EndCustomerNoticeDto {
  /** `END_CUSTOMER_NOTICE_VERSION` the screen showed. */
  @IsString()
  @MaxLength(20)
  noticeVersion: string;

  @IsBoolean()
  adult: boolean;
}

/** The accepted notice, echoed back. */
export class EndCustomerNoticeResponseDto {
  ageConfirmedAt: string;
  noticeVersion: string;
}

/** `GET /customer-auth/me`: the storefront account (compliance PR-5 adds the notice fields). */
export class EndCustomerProfileResponseDto {
  id: string;
  email: string | null;
  name: string | null;
  image: string | null;
  phoneNumber: string | null;
  phoneNumberVerified: boolean;
  createdAt: Date;
  /** Set while an account deletion is pending. */
  deletionRequestedAt: Date | null;
  /** When the holder accepted the notice and declared 18+; null = not yet. */
  ageConfirmedAt: Date | null;
  noticeVersion: string | null;
  /** True until the current notice is accepted: checkout and loyalty ask first. */
  noticeRequired: boolean;
}
