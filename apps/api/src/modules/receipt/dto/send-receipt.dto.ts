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

  /** An email address (`email`) or a phone number with country code (`whatsapp`). */
  @IsString()
  @IsNotEmpty()
  @MaxLength(320)
  recipient: string;
}
