import {
  Controller,
  Get,
  Param,
  Query,
  Logger,
  UsePipes,
  ValidationPipe,
} from '@nestjs/common';
import { Session } from '@thallesp/nestjs-better-auth';
import { PredictionService } from './prediction.service';
import {
  BusinessRoles,
  HttpCacheTTL,
  RequireBusinessFeature,
  UserSession,
} from 'src/lib/common';
import { USER_ROLES } from 'src/lib/auth/roles.constants';

/**
 * Forecasts, demand and reorder suggestions: `inventory-automation`
 * (pricing v3 §3.11, PRO, plan-only). Every query is keyed on the route's
 * `businessId`, which BusinessAccessGuard has checked against the caller.
 */
@Controller('business/:businessId/analytics/predictions')
@RequireBusinessFeature('inventory-automation')
@UsePipes(new ValidationPipe({ transform: true }))
export class PredictionController {
  private readonly logger = new Logger(PredictionController.name);

  constructor(private predictionService: PredictionService) {}

  @Get('forecast')
  @HttpCacheTTL(300) // Forecast data changes daily, cache 5 minutes
  @BusinessRoles(
    USER_ROLES.RESTAURANT_OWNER,
    USER_ROLES.FRANCHISE_OWNER,
    USER_ROLES.MANAGER,
  )
  async getForecast(
    @Param('businessId') businessId: string,
    @Query('days') daysStr: string | undefined,
    @Session() session: UserSession,
  ) {
    const days = daysStr ? parseInt(daysStr, 10) : 7;
    const clampedDays = Math.min(Math.max(1, days), 30);

    // First check for stored forecasts
    const startDate = new Date();
    startDate.setDate(startDate.getDate() + 1);
    startDate.setHours(0, 0, 0, 0);

    const endDate = new Date();
    endDate.setDate(endDate.getDate() + clampedDays);
    endDate.setHours(23, 59, 59, 999);

    let forecasts = await this.predictionService.getStoredForecasts(
      businessId,
      startDate,
      endDate,
    );

    // If no stored forecasts or insufficient, generate fresh
    if (forecasts.length < clampedDays) {
      forecasts = await this.predictionService.generateForecast(
        businessId,
        clampedDays,
      );
      // Save in background (don't block response)
      this.predictionService
        .saveForecast(businessId, forecasts)
        .catch((err) =>
          this.logger.warn(`Failed to persist forecast: ${err.message}`),
        );
    }

    return { forecasts, days: clampedDays };
  }

  @Get('demand')
  @HttpCacheTTL(300)
  @BusinessRoles(
    USER_ROLES.RESTAURANT_OWNER,
    USER_ROLES.FRANCHISE_OWNER,
    USER_ROLES.MANAGER,
  )
  async getDemandPrediction(
    @Param('businessId') businessId: string,
    @Query('date') dateStr: string | undefined,
    @Session() session: UserSession,
  ) {
    const date = dateStr ? new Date(dateStr) : new Date();
    const predictions = await this.predictionService.getDemandPrediction(
      businessId,
      date,
    );

    return { predictions, date: date.toISOString().split('T')[0] };
  }

  @Get('reorder-suggestions')
  @HttpCacheTTL(120)
  @BusinessRoles(
    USER_ROLES.RESTAURANT_OWNER,
    USER_ROLES.FRANCHISE_OWNER,
    USER_ROLES.MANAGER,
  )
  async getReorderSuggestions(
    @Param('businessId') businessId: string,
    @Session() session: UserSession,
  ) {
    const suggestions =
      await this.predictionService.getReorderSuggestions(businessId);

    return { suggestions };
  }
}
