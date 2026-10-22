import { Module } from '@nestjs/common';
import { PrismaModule } from 'src/modules/prisma/prisma.module';
import { BusinessModule } from 'src/modules/business/business.module';
import { ReservationModule } from 'src/modules/reservation';
import { CustomerAuthModule } from 'src/modules/customer-auth';
import { OnlineBookingService } from './online-booking.service';
import {
  OnlineBookingMeController,
  OnlineBookingPublicController,
  OnlineBookingSettingsController,
} from './online-booking.controller';

/**
 * Online table bookings (CX11, consumer-pages-plan v2 §8): the guest booking
 * page API, the tracker (cancel, `.ics`), the account list and Settings ›
 * Online bookings. Bookings are `Reservation` rows (`source = 'online'`);
 * staff confirm / reject / spam them on the Reservations screen
 * (`ReservationModule`). Guest messages go through the outbox to
 * `GuestNotifyModule`.
 */
@Module({
  imports: [
    PrismaModule,
    BusinessModule,
    ReservationModule,
    CustomerAuthModule,
  ],
  controllers: [
    OnlineBookingPublicController,
    OnlineBookingMeController,
    OnlineBookingSettingsController,
  ],
  providers: [OnlineBookingService],
  exports: [OnlineBookingService],
})
export class OnlineBookingModule {}
