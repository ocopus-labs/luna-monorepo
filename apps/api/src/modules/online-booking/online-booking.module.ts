import { Module } from '@nestjs/common';
import { DiscoveryModule, DiscoveryService } from '@nestjs/core';
import { PrismaModule } from 'src/modules/prisma';
import { BusinessModule } from 'src/modules/business';
import {
  BOOKING_TABLE_SYNC,
  bookingTableSyncPort,
} from 'src/lib/packs/booking-table-sync.port';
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
 *
 * BND-3b: no import of the restaurant pack. The bookings are written here
 * through Prisma; the one restaurant side effect (re-syncing a held table's
 * status after a guest cancels) goes through `BOOKING_TABLE_SYNC`, which the
 * reservation module provides and which is a no-op without it.
 */
@Module({
  imports: [DiscoveryModule, PrismaModule, BusinessModule, CustomerAuthModule],
  controllers: [
    OnlineBookingPublicController,
    OnlineBookingMeController,
    OnlineBookingSettingsController,
  ],
  providers: [
    OnlineBookingService,
    {
      provide: BOOKING_TABLE_SYNC,
      inject: [DiscoveryService],
      useFactory: bookingTableSyncPort,
    },
  ],
  exports: [OnlineBookingService],
})
export class OnlineBookingModule {}
