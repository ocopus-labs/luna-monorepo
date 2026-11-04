import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Query,
  UsePipes,
  ValidationPipe,
} from '@nestjs/common';
import { ApiOkResponse } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { BusinessRoles, RequireBusinessFeature } from 'src/lib/common';
import { USER_ROLES } from 'src/lib/auth/roles.constants';
import {
  ProductSuggestionCodeDto,
  ProductSuggestionPhotoResponseDto,
  ProductSuggestionResponseDto,
} from './dto';
import { ProductSuggestionService } from './product-suggestion.service';

/** Who may ask: the people who add products (MANAGER+, `PosAccess.addProducts`). */
export const PRODUCT_SUGGESTION_ROLES = [
  USER_ROLES.SUPER_ADMIN,
  USER_ROLES.FRANCHISE_OWNER,
  USER_ROLES.RESTAURANT_OWNER,
  USER_ROLES.MANAGER,
] as const;

/**
 * Product details on scan (scan-product-suggestion): a new product started
 * from an unknown barcode asks the public product databases for its name,
 * brand, size, category and photo. Gated like adding a catalog item
 * (`menu` or `services`, MANAGER+). Nothing is saved here: the editor
 * prefills, the person checks and saves.
 */
@Controller('business/:businessId/catalog/product-suggestion')
@UsePipes(new ValidationPipe({ transform: true, whitelist: true }))
@RequireBusinessFeature('menu', 'services')
@BusinessRoles(...PRODUCT_SUGGESTION_ROLES)
export class ProductSuggestionController {
  constructor(private readonly suggestions: ProductSuggestionService) {}

  @Get()
  @ApiOkResponse({ type: ProductSuggestionResponseDto })
  async suggest(
    @Param('businessId') businessId: string,
    @Query() query: ProductSuggestionCodeDto,
  ): Promise<ProductSuggestionResponseDto> {
    return {
      suggestion: await this.suggestions.suggest({
        businessId,
        code: query.code,
      }),
    };
  }

  /**
   * The item is being saved with the suggested photo: copy it into our
   * storage (the catalog upload path) and return its URL and credit.
   */
  @Post('photo')
  @HttpCode(HttpStatus.OK)
  // Each copy is a paid round trip to the image host, like `POST /uploads/images`.
  @Throttle({ long: { ttl: 60000, limit: 10 } })
  @ApiOkResponse({ type: ProductSuggestionPhotoResponseDto })
  async copyPhoto(
    @Param('businessId') businessId: string,
    @Body() body: ProductSuggestionCodeDto,
  ): Promise<ProductSuggestionPhotoResponseDto> {
    return this.suggestions.copyPhoto({ businessId, code: body.code });
  }
}
