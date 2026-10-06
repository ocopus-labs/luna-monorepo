import { IsString, IsNotEmpty, IsIn, IsDateString } from 'class-validator';

export class CreateExportDto {
  @IsString()
  @IsNotEmpty()
  @IsIn(['generic', 'quickbooks', 'tally', 'xero', 'zoho'])
  provider: string;

  @IsDateString()
  @IsNotEmpty()
  startDate: string;

  @IsDateString()
  @IsNotEmpty()
  endDate: string;
}
