import { IsString, IsNotEmpty } from 'class-validator';

export class RegisterDeviceTokenDto {
  @IsString()
  @IsNotEmpty()
  token: string;

  @IsString()
  @IsNotEmpty()
  platform: string;
}

export class RemoveDeviceTokenDto {
  @IsString()
  @IsNotEmpty()
  token: string;
}
