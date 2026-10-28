import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  NotFoundException,
  Param,
  Patch,
  Post,
  Put,
  Query,
  Req,
  UseInterceptors,
  UsePipes,
  ValidationPipe,
} from '@nestjs/common';
import { ApiOkResponse } from '@nestjs/swagger';
import type { Request } from 'express';
import { Session } from '@thallesp/nestjs-better-auth';
import {
  APP_VERSION_HEADER,
  clientSupportsVariants,
  menuItemForRole,
  withoutMenuItemCost,
} from '@ocopus/domain';
import {
  BusinessRoles,
  CurrentBusinessUser,
  RequireBusinessFeature,
  Sanitize,
  UserSession,
} from 'src/lib/common';
import { LegacyBusinessIdInterceptor } from 'src/lib/common/interceptors/legacy-business-id.interceptor';
import type { RequestBusinessUser } from 'src/lib/common/types/business-user.type';
import { USER_ROLES } from 'src/lib/auth/roles.constants';
import {
  CatalogLookupQueryDto,
  CatalogLookupResponseDto,
  GenerateVariantsDto,
  GenerateVariantsResponseDto,
  ItemSalesQueryDto,
  ItemSalesResponseDto,
  ItemStockSummaryResponseDto,
  MenuItemMutationResponseDto,
  StockSummaryQueryDto,
  VariantStockResponseDto,
  SetItemVariantsDto,
  UpdateVariantDto,
} from './dto';
import { MenuVariantService } from './menu-variant.service';
import { MenuVariantGenerateService } from './menu-variant-generate.service';
import { MenuStockReadService } from './menu-stock-reads.service';

const MANAGERS = [
  USER_ROLES.SUPER_ADMIN,
  USER_ROLES.FRANCHISE_OWNER,
  USER_ROLES.RESTAURANT_OWNER,
  USER_ROLES.MANAGER,
] as const;
/** Who reads variant on-hand (quantities, never cost). */
export const VARIANT_STOCK_READERS = [
  ...MANAGERS,
  USER_ROLES.STAFF,
  USER_ROLES.ACCOUNTANT,
] as const;

/**
 * CAT-9 variants (foundations plan §3.8 "CAT-9"):
 *
 * - `PUT|PATCH|DELETE …/menu/items/:itemId/variants…`: an item's variant set,
 *   gated like the rest of catalog management (`menu` or `services`,
 *   MANAGER+); `expectedVersion` → 409 `CATALOG_VERSION_CONFLICT`.
 * - `GET …/catalog/lookup?code=`: the unified scan lookup (item barcode,
 *   variant barcode or SKU). Like the legacy barcode lookup it isn't
 *   feature-gated (the till needs it) and every member may call it; the
 *   item is projected for the caller's role. A client below the variants
 *   wire never gets a variant item (404): it couldn't sell it.
 */
@Controller('business/:businessId')
@UsePipes(new ValidationPipe({ transform: true, whitelist: true }))
@Sanitize()
@UseInterceptors(LegacyBusinessIdInterceptor)
export class MenuVariantController {
  constructor(
    private readonly variants: MenuVariantService,
    private readonly generator: MenuVariantGenerateService,
    private readonly stockReads: MenuStockReadService,
  ) {}

  private static ctx(req: Request) {
    return { ipAddress: req.ip, userAgent: req.headers['user-agent'] };
  }

  @Put('menu/items/:itemId/variants')
  @RequireBusinessFeature('menu', 'services')
  @BusinessRoles(...MANAGERS)
  @ApiOkResponse({ type: MenuItemMutationResponseDto })
  async setItemVariants(
    @Param('businessId') businessId: string,
    @Param('itemId') itemId: string,
    @Body() dto: SetItemVariantsDto,
    @Session() session: UserSession,
    @Req() req: Request,
  ) {
    const item = await this.variants.setItemVariants(
      businessId,
      itemId,
      dto,
      session.user.id,
      MenuVariantController.ctx(req),
    );
    return { message: 'Variants saved', item: withoutMenuItemCost(item) };
  }

  /**
   * RX-13: add every missing size × colour combination, with SKUs from a
   * pattern, internal EAN-13s and (optionally) a stock item + link each.
   * Existing variants are kept as they are. 409 `VARIANT_GEN_CODE_CLASH`
   * when a generated SKU is taken.
   */
  @Post('menu/items/:itemId/variants/generate')
  @HttpCode(HttpStatus.OK)
  @RequireBusinessFeature('menu', 'services')
  @BusinessRoles(...MANAGERS)
  @ApiOkResponse({ type: GenerateVariantsResponseDto })
  async generateVariants(
    @Param('businessId') businessId: string,
    @Param('itemId') itemId: string,
    @Body() dto: GenerateVariantsDto,
    @Session() session: UserSession,
    @Req() req: Request,
  ): Promise<GenerateVariantsResponseDto> {
    const out = await this.generator.generate(
      businessId,
      itemId,
      dto,
      session.user.id,
      MenuVariantController.ctx(req),
    );
    return {
      message: out.addedIds.length
        ? `${out.addedIds.length} variants added`
        : 'No new combinations',
      item: withoutMenuItemCost(out.item),
      addedIds: out.addedIds,
      stockLinked: out.stockLinked,
    };
  }

  /**
   * RX-13: each stock-linked variant's on-hand (the matrix grid, read-only).
   * UI-0: quantities only (no cost or value), so every member of this outlet
   * reads it, as they read the item and the stock list: STAFF see what is on
   * the shelf, the accountant reads stock. Writes stay MANAGER+.
   */
  @Get('menu/items/:itemId/variants/stock')
  @RequireBusinessFeature('menu', 'services')
  @BusinessRoles(...VARIANT_STOCK_READERS)
  @ApiOkResponse({ type: VariantStockResponseDto })
  async variantStock(
    @Param('businessId') businessId: string,
    @Param('itemId') itemId: string,
  ): Promise<VariantStockResponseDto> {
    return { variants: await this.generator.variantStock(businessId, itemId) };
  }

  /**
   * UI-4b: stock per item for one Products list page ("81 pcs · 3 of 20
   * sold out"). Quantities only, so the same readers as `variants/stock`.
   */
  @Get('menu/stock-summary')
  @RequireBusinessFeature('menu', 'services')
  @BusinessRoles(...VARIANT_STOCK_READERS)
  @ApiOkResponse({ type: ItemStockSummaryResponseDto })
  async stockSummary(
    @Param('businessId') businessId: string,
    @Query() query: StockSummaryQueryDto,
  ): Promise<ItemStockSummaryResponseDto> {
    return {
      items: await this.stockReads.stockSummary(businessId, query.ids),
    };
  }

  /**
   * UI-4b: one item's sales over the last `days` business days, per
   * variant (the product page's facts and its size × colour grid). Pieces
   * for every reader; the net amount only for MANAGER+ and ACCOUNTANT
   * (STAFF never see money).
   */
  @Get('menu/items/:itemId/variants/sales')
  @RequireBusinessFeature('menu', 'services')
  @BusinessRoles(...VARIANT_STOCK_READERS)
  @ApiOkResponse({ type: ItemSalesResponseDto })
  async itemSales(
    @Param('businessId') businessId: string,
    @Param('itemId') itemId: string,
    @Query() query: ItemSalesQueryDto,
    @CurrentBusinessUser() member: RequestBusinessUser,
  ): Promise<ItemSalesResponseDto> {
    return this.stockReads.itemSales(
      businessId,
      itemId,
      member?.role,
      query.days ?? 30,
    );
  }

  @Patch('menu/items/:itemId/variants/:variantId')
  @RequireBusinessFeature('menu', 'services')
  @BusinessRoles(...MANAGERS)
  @ApiOkResponse({ type: MenuItemMutationResponseDto })
  async updateVariant(
    @Param('businessId') businessId: string,
    @Param('itemId') itemId: string,
    @Param('variantId') variantId: string,
    @Body() dto: UpdateVariantDto,
    @Session() session: UserSession,
    @Req() req: Request,
  ) {
    const item = await this.variants.updateVariant(
      businessId,
      itemId,
      variantId,
      dto,
      session.user.id,
      MenuVariantController.ctx(req),
    );
    return { message: 'Variant updated', item: withoutMenuItemCost(item) };
  }

  @Delete('menu/items/:itemId/variants/:variantId')
  @HttpCode(HttpStatus.OK)
  @RequireBusinessFeature('menu', 'services')
  @BusinessRoles(...MANAGERS)
  @ApiOkResponse({ type: MenuItemMutationResponseDto })
  async deleteVariant(
    @Param('businessId') businessId: string,
    @Param('itemId') itemId: string,
    @Param('variantId') variantId: string,
    @Session() session: UserSession,
    @Req() req: Request,
  ) {
    const item = await this.variants.deleteVariant(
      businessId,
      itemId,
      variantId,
      session.user.id,
      MenuVariantController.ctx(req),
    );
    return { message: 'Variant removed', item: withoutMenuItemCost(item) };
  }

  @Get('catalog/lookup')
  @ApiOkResponse({ type: CatalogLookupResponseDto })
  async lookup(
    @Param('businessId') businessId: string,
    @Query() query: CatalogLookupQueryDto,
    @CurrentBusinessUser() member: RequestBusinessUser,
    @Req() req: Request,
  ): Promise<CatalogLookupResponseDto> {
    const found = await this.variants.lookupCode(businessId, query.code);
    if (
      found.item.variants?.length &&
      !clientSupportsVariants(req.headers[APP_VERSION_HEADER])
    ) {
      throw new NotFoundException(`Nothing carries the code ${query.code}`);
    }
    return {
      item: menuItemForRole(found.item, member?.role),
      ...(found.variantId && { variantId: found.variantId }),
    };
  }
}
