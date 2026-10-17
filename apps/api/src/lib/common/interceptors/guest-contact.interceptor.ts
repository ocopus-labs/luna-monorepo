import {
  CallHandler,
  ExecutionContext,
  Injectable,
  NestInterceptor,
} from '@nestjs/common';
import { Observable, map } from 'rxjs';
import { presentContactDeep } from 'src/lib/crypto/contact-seal';

/**
 * Compliance PR-2: the guest contact copies on orders and payments are
 * sealed at rest. Every order / payment / KDS response passes through here
 * so no ciphertext envelope or blind index reaches a client: `customerInfo`
 * is masked (name, last four digits, non-contact keys) and
 * `deliveryAddress` / `billingAddress` / a delivery's phone and address are
 * decrypted, as they were readable before. Endpoints that must show the full
 * phone (admin reveal, DSR export) open it explicitly in their service.
 */
@Injectable()
export class GuestContactInterceptor implements NestInterceptor {
  intercept(
    _context: ExecutionContext,
    next: CallHandler,
  ): Observable<unknown> {
    return next.handle().pipe(map((body) => presentContactDeep(body)));
  }
}
