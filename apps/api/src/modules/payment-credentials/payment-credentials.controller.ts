import {
  Controller,
  Get,
  Put,
  Delete,
  Post,
  Param,
  Body,
  Req,
  BadRequestException,
  UsePipes,
  ValidationPipe,
} from '@nestjs/common';
import { Session } from '@thallesp/nestjs-better-auth';
import { BusinessRoles, Sanitize, UserSession } from 'src/lib/common';
import { USER_ROLES } from 'src/lib/auth/roles.constants';
import { PaymentCredentialsService } from './payment-credentials.service';
import { ApiOkResponse } from '@nestjs/swagger';
import { PaymentsReadinessDto, UpdateCredentialDto } from './dto';
import type { PaymentProvider } from './interfaces/payment-credentials.interface';

const VALID_PROVIDERS: PaymentProvider[] = ['stripe', 'razorpay', 'dodo'];

function validateProvider(provider: string): PaymentProvider {
  if (!VALID_PROVIDERS.includes(provider as PaymentProvider)) {
    throw new BadRequestException(
      `Invalid provider. Must be one of: ${VALID_PROVIDERS.join(', ')}`,
    );
  }
  return provider as PaymentProvider;
}

@Controller('business/:businessId/payment-credentials')
@UsePipes(new ValidationPipe({ transform: true }))
@Sanitize()
export class PaymentCredentialsController {
  constructor(private readonly credentialsService: PaymentCredentialsService) {}

  @Get()
  @BusinessRoles(
    USER_ROLES.SUPER_ADMIN,
    USER_ROLES.FRANCHISE_OWNER,
    USER_ROLES.RESTAURANT_OWNER,
    USER_ROLES.MANAGER,
  )
  async getAll(@Param('businessId') businessId: string) {
    const credentials =
      await this.credentialsService.getMaskedCredentials(businessId);
    return { credentials };
  }

  /**
   * Payments readiness (BE-SET-03): which gateway can take online payments
   * now, what blocks the others, and whether UPI can collect. No secrets.
   */
  @Get('readiness')
  @BusinessRoles(
    USER_ROLES.SUPER_ADMIN,
    USER_ROLES.FRANCHISE_OWNER,
    USER_ROLES.RESTAURANT_OWNER,
    USER_ROLES.MANAGER,
  )
  @ApiOkResponse({ type: PaymentsReadinessDto })
  async readiness(
    @Param('businessId') businessId: string,
  ): Promise<PaymentsReadinessDto> {
    return this.credentialsService.getReadiness(businessId);
  }

  @Put(':provider')
  @BusinessRoles(
    USER_ROLES.SUPER_ADMIN,
    USER_ROLES.FRANCHISE_OWNER,
    USER_ROLES.RESTAURANT_OWNER,
  )
  async update(
    @Param('businessId') businessId: string,
    @Param('provider') providerParam: string,
    @Body() dto: UpdateCredentialDto,
    @Session() session: UserSession,
    @Req() req: any,
  ) {
    const provider = validateProvider(providerParam);
    const credential = await this.credentialsService.updateCredential(
      businessId,
      provider,
      dto,
      session.user.id,
      { ipAddress: req.ip, userAgent: req.headers['user-agent'] },
    );
    return { message: 'Payment credential updated', credential };
  }

  @Delete(':provider')
  @BusinessRoles(
    USER_ROLES.SUPER_ADMIN,
    USER_ROLES.FRANCHISE_OWNER,
    USER_ROLES.RESTAURANT_OWNER,
  )
  async delete(
    @Param('businessId') businessId: string,
    @Param('provider') providerParam: string,
    @Session() session: UserSession,
    @Req() req: any,
  ) {
    const provider = validateProvider(providerParam);
    await this.credentialsService.deleteCredential(
      businessId,
      provider,
      session.user.id,
      { ipAddress: req.ip, userAgent: req.headers['user-agent'] },
    );
    return { message: 'Payment credential deleted' };
  }

  @Post(':provider/verify')
  @BusinessRoles(
    USER_ROLES.SUPER_ADMIN,
    USER_ROLES.FRANCHISE_OWNER,
    USER_ROLES.RESTAURANT_OWNER,
    USER_ROLES.MANAGER,
  )
  async verify(
    @Param('businessId') businessId: string,
    @Param('provider') providerParam: string,
  ) {
    const provider = validateProvider(providerParam);
    const result = await this.credentialsService.verifyCredential(
      businessId,
      provider,
    );
    return result;
  }
}
