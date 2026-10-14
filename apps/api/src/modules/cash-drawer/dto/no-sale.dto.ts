import { IsOptional, IsString, MaxLength } from 'class-validator';

/**
 * A manager opening the cash drawer without a sale (tauri-offline-brief
 * §3.10: "Open drawer", audited). The till sends the pulse to its own
 * printer; this only records who opened it, when, and why.
 */
export class NoSaleDto {
  /** Why the drawer was opened ("change for a 2000 note"). */
  @IsOptional()
  @IsString()
  @MaxLength(200)
  reason?: string;

  /** The printer the pulse went to, as named on the device (not an id). */
  @IsOptional()
  @IsString()
  @MaxLength(80)
  printerName?: string;
}

export class NoSaleResponseDto {
  /** When the audit row was written (ISO). */
  recordedAt: string;
  /** The open drawer session at the time, if any. */
  sessionId: string | null;
}
