import { IsBoolean, IsOptional, IsString, IsIn } from 'class-validator';

export class UpdateCredentialDto {
  @IsBoolean()
  @IsOptional()
  enabled?: boolean;

  @IsString()
  @IsOptional()
  @IsIn(['test', 'live'])
  mode?: 'test' | 'live';

  @IsString()
  @IsOptional()
  publishableKey?: string;

  @IsString()
  @IsOptional()
  keyId?: string;

  @IsString()
  @IsOptional()
  secretKey?: string;

  @IsString()
  @IsOptional()
  webhookSecret?: string;
}
