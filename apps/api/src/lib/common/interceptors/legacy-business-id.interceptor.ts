import {
  CallHandler,
  ExecutionContext,
  Injectable,
  NestInterceptor,
} from '@nestjs/common';
import { Observable, map } from 'rxjs';
import { withLegacyBusinessId } from '../utils/legacy-business-id.util';

/**
 * FND-1: on controllers that return Prisma rows as they are (orders,
 * payments, tables, floor plan, reservations, …), every object that carries
 * `businessId` also carries the old wire name `restaurantId` (see
 * `withLegacyBusinessId`). Remove with the alias in FND-3.
 */
@Injectable()
export class LegacyBusinessIdInterceptor implements NestInterceptor {
  intercept(
    _context: ExecutionContext,
    next: CallHandler,
  ): Observable<unknown> {
    return next.handle().pipe(map((body) => withLegacyBusinessId(body)));
  }
}
