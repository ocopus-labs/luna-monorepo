import { ApiProperty, PartialType } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import {
  IsEmpty,
  IsInt,
  IsOptional,
  IsString,
  Matches,
  Min,
  ValidateIf,
} from 'class-validator';
import { FSSAI_NUMBER_PATTERN } from '@ocopus/domain';
import { CreateBusinessDto } from './create-business.dto';

export enum BusinessStatus {
  ACTIVE = 'active',
  INACTIVE = 'inactive',
  SUSPENDED = 'suspended',
}

export class UpdateBusinessDto extends PartialType(CreateBusinessDto) {
  /**
   * Not writable here. `Restaurant.status` is platform state — admin
   * suspension and soft deletion — and an owner setting it was able to undo
   * their own suspension (IDT-03). Declared (rather than just removed) so a
   * request that sends it gets a 400 instead of having it silently stripped
   * by the whitelist; admins use `PATCH /admin/businesses/:id/status`.
   * Documented as readOnly in OpenAPI: it is never a valid input.
   */
  @ApiProperty({
    required: false,
    readOnly: true,
    type: String,
    description: 'Not writable by the business; sending it returns 400.',
  })
  @IsEmpty({
    message:
      'status cannot be changed by the business. Contact support to suspend or restore a business.',
  })
  status?: never;

  /**
   * Not writable (RX-08): the kind is fixed when the business is created. A
   * warehouse turned store would inherit stock and transfers it never sold
   * from; a store turned warehouse would strand its open orders.
   */
  @ApiProperty({
    required: false,
    readOnly: true,
    type: String,
    description: 'Set at creation only; sending it returns 400.',
  })
  @IsEmpty({
    message: 'businessKind cannot be changed after the business is created.',
  })
  businessKind?: never;

  /**
   * CQ-16: the 14-digit FSSAI licence or registration number, printed on a
   * food business's bills (FSSAI order of 8 June 2021). Spaces and dashes are
   * removed; `null` or `''` clears it. Stored in `businessInfo.fssaiNumber`;
   * part of the `identity` section.
   */
  @ApiProperty({
    required: false,
    nullable: true,
    type: String,
    example: '10021022000123',
  })
  @IsOptional()
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.replace(/[\s-]/g, '') : value,
  )
  @IsString()
  @ValidateIf((_o, v) => v !== '')
  @Matches(FSSAI_NUMBER_PATTERN, {
    message: 'Enter the 14-digit FSSAI licence or registration number.',
  })
  fssaiNumber?: string | null;

  /**
   * The `identity` section version the form loaded (BE-SET-02). When the
   * name, description, address or contact changed since, 409
   * SETTINGS_CONFLICT.
   */
  @IsOptional()
  @IsInt()
  @Min(0)
  expectedVersion?: number;
}
