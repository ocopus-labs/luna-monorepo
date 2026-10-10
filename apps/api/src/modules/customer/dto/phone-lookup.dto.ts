import { IsNotEmpty, IsString, MaxLength } from 'class-validator';

/** POS lookup: the phone travels in the body, never the URL (D9). */
export class PhoneLookupDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(20)
  phone: string;
}
