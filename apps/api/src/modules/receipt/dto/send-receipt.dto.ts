import { IsIn, IsNotEmpty, IsString, MaxLength } from 'class-validator';

export const RECEIPT_CHANNELS = ['email', 'whatsapp'] as const;
export type ReceiptChannel = (typeof RECEIPT_CHANNELS)[number];

/**
 * `POST …/orders/:orderId/send-receipt`. Lives in a `.dto.ts` file so the
 * swagger plugin documents it (it was empty in the contract when declared in
 * the controller file).
 */
export class SendReceiptDto {
  @IsString()
  @IsNotEmpty()
  @IsIn(RECEIPT_CHANNELS)
  channel: ReceiptChannel;

  /**
   * The email address. `whatsapp` is refused with 400
   * `RECEIPT_CHANNEL_UNAVAILABLE` until template receipts ship (WA-09/10).
   */
  @IsString()
  @IsNotEmpty()
  @MaxLength(320)
  recipient: string;
}
