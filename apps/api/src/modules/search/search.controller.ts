import {
  Controller,
  Get,
  Param,
  Query,
  ParseIntPipe,
  UsePipes,
  ValidationPipe,
} from '@nestjs/common';
import { Session } from '@thallesp/nestjs-better-auth';
import { CurrentBusinessUser, UserSession } from 'src/lib/common';
import type { RequestBusinessUser } from 'src/lib/common/types/business-user.type';
import { SearchService } from './search.service';

@Controller('business/:businessId/search')
@UsePipes(new ValidationPipe({ transform: true }))
export class SearchController {
  constructor(private readonly searchService: SearchService) {}

  /** STAFF find only their own expenses (search never widens a list). */
  @Get()
  async search(
    @Param('businessId') businessId: string,
    @Session() session: UserSession,
    @CurrentBusinessUser() bu: RequestBusinessUser,
    @Query('q') query: string,
    @Query('types') types?: string,
    @Query('limit', new ParseIntPipe({ optional: true })) limit: number = 5,
  ) {
    if (!query || query.length < 2) {
      return { query: '', results: [], totalCount: 0 };
    }
    return this.searchService.globalSearch(
      businessId,
      query,
      types?.split(','),
      Math.min(limit, 10),
      { userId: session.user.id, role: bu?.role },
    );
  }
}
