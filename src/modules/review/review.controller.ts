import {
  Controller,
  Get,
  Post,
  Delete,
  Param,
  Body,
  Query,
  Req,
  UseGuards,
  UsePipes,
  ValidationPipe,
} from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { AllowAnonymous, BusinessRoles } from 'src/lib/common';
import { USER_ROLES } from 'src/lib/auth/roles.constants';
import { CustomerAuthGuard } from 'src/lib/common/guards/customer-auth.guard';
import { ReviewService } from './review.service';
import { SubmitReviewDto } from './dto/review.dto';

const MANAGE_ROLES = [
  USER_ROLES.SUPER_ADMIN,
  USER_ROLES.FRANCHISE_OWNER,
  USER_ROLES.RESTAURANT_OWNER,
  USER_ROLES.MANAGER,
] as const;

@Controller()
@UsePipes(new ValidationPipe({ transform: true, whitelist: true }))
export class ReviewController {
  constructor(private readonly reviews: ReviewService) {}

  // ==================== Customer (signed in) ====================
  //
  // @AllowAnonymous only bypasses the global *staff* AuthGuard, which would
  // otherwise 401 every shopper. CustomerAuthGuard still requires a customer
  // session.

  @Post('order-online/:slug/reviews')
  @UseGuards(CustomerAuthGuard)
  @AllowAnonymous()
  @Throttle({
    short: { ttl: 2000, limit: 3 },
    medium: { ttl: 60000, limit: 15 },
  })
  async submit(
    @Param('slug') slug: string,
    @Body() dto: SubmitReviewDto,
    @Req() req: { endCustomer?: { id?: string } },
  ) {
    const restaurantId = await this.reviews.getRestaurantIdBySlug(slug);
    return this.reviews.submitReview(restaurantId, req.endCustomer.id, dto);
  }

  @Get('order-online/:slug/me/reviews')
  @UseGuards(CustomerAuthGuard)
  @AllowAnonymous()
  async mine(
    @Param('slug') slug: string,
    @Req() req: { endCustomer?: { id?: string } },
  ) {
    const restaurantId = await this.reviews.getRestaurantIdBySlug(slug);
    const reviews = await this.reviews.myReviews(
      restaurantId,
      req.endCustomer.id,
    );
    return { reviews };
  }

  // ==================== Public ====================

  @Get('order-online/:slug/items/:menuItemId/reviews')
  @AllowAnonymous()
  @Throttle({
    short: { ttl: 2000, limit: 10 },
    medium: { ttl: 60000, limit: 60 },
  })
  async itemReviews(
    @Param('slug') slug: string,
    @Param('menuItemId') menuItemId: string,
  ) {
    const restaurantId = await this.reviews.getRestaurantIdBySlug(slug);
    return this.reviews.listItemReviews(restaurantId, menuItemId);
  }

  // ==================== Admin ====================

  @Get('business/:businessId/reviews')
  @BusinessRoles(...MANAGE_ROLES)
  adminList(
    @Param('businessId') businessId: string,
    @Query('skip') skip?: string,
    @Query('take') take?: string,
  ) {
    return this.reviews.adminList(businessId, {
      skip: skip ? parseInt(skip, 10) : undefined,
      take: take ? parseInt(take, 10) : undefined,
    });
  }

  @Delete('business/:businessId/reviews/:id')
  @BusinessRoles(...MANAGE_ROLES)
  adminDelete(
    @Param('businessId') businessId: string,
    @Param('id') id: string,
  ) {
    return this.reviews.adminDelete(businessId, id);
  }
}
