import {
  BadRequestException,
  Injectable,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import * as QRCode from 'qrcode';
import { settingsVersionOf } from '@ocopus/domain';
import { emitSettingsChanged } from 'src/lib/events';
import {
  assertSettingsVersion,
  bumpSettingsVersions,
  readSettingsForUpdate,
} from 'src/lib/common/utils/business-settings.util';
import { PrismaService } from 'src/modules/prisma';
import {
  DEFAULT_UPI_SETTINGS,
  type QrCodeResult,
  type UpiSettings,
} from './upi.interface';

/**
 * The business's UPI settings (`settings.upi`) and the UPI payment QR
 * (BND-3b: moved from the restaurant pack's `QrService`). UPI is how any
 * business is paid, so guest checkout (`CustomerOrderModule`) and the table
 * QR screens both use it from here.
 */
@Injectable()
export class UpiService {
  constructor(
    private readonly prisma: PrismaService,
    @Optional() private readonly eventEmitter?: EventEmitter2,
  ) {}

  async getUpiSettings(
    businessId: string,
  ): Promise<UpiSettings & { version: number }> {
    const restaurant = await this.prisma.business.findUnique({
      where: { id: businessId },
      select: { settings: true },
    });

    if (!restaurant) {
      throw new NotFoundException('Business not found');
    }

    const settings = restaurant.settings as Record<string, unknown>;
    return {
      ...DEFAULT_UPI_SETTINGS,
      ...(settings?.upi as Partial<UpiSettings>),
      version: settingsVersionOf(settings, 'upi'),
    };
  }

  async updateUpiSettings(
    businessId: string,
    input: Partial<UpiSettings> & { expectedVersion?: number },
    userId: string,
  ): Promise<UpiSettings & { version: number }> {
    const { expectedVersion, ...updates } = input;
    // Read-modify-write under the business row lock (business-settings.util).
    return this.prisma
      .$transaction(async (tx) => {
        const existingSettings = await readSettingsForUpdate(tx, businessId);
        assertSettingsVersion(existingSettings, 'upi', expectedVersion);
        const currentUpi = {
          ...DEFAULT_UPI_SETTINGS,
          ...(existingSettings?.upi as Partial<UpiSettings>),
        };

        const newUpi: UpiSettings = {
          ...currentUpi,
          ...updates,
        };

        // `version` is response-only; never store it inside the section.
        delete (newUpi as Partial<{ version: number }>).version;
        const nextSettings = bumpSettingsVersions(
          { ...existingSettings, upi: newUpi },
          ['upi'],
        );
        await tx.business.update({
          where: { id: businessId },
          data: { settings: nextSettings as object },
        });

        await tx.auditLog.create({
          data: {
            businessId,
            userId,
            action: 'upi.settings_updated',
            resource: 'upi',
            // The VPA is often `phone@bank`: record that it changed, not what.
            details: {
              changes: {
                ...updates,
                ...(updates.vpa !== undefined
                  ? { vpa: undefined, vpaChanged: true }
                  : {}),
              },
            } as object,
          },
        });
        return { ...newUpi, version: settingsVersionOf(nextSettings, 'upi') };
      })
      .then((saved) => {
        // After commit: other devices reload (BE-READ-03).
        emitSettingsChanged(
          this.eventEmitter,
          businessId,
          { versions: { upi: saved.version } },
          ['upi'],
        );
        return saved;
      });
  }

  async generatePaymentQr(
    businessId: string,
    amount: number,
    note?: string,
  ): Promise<QrCodeResult> {
    const upiSettings = await this.getUpiSettings(businessId);

    if (!upiSettings.enabled) {
      throw new BadRequestException('UPI payments are not enabled');
    }

    if (!upiSettings.vpa) {
      throw new BadRequestException('UPI VPA is not configured');
    }

    const upiString = this.buildUpiString(
      upiSettings.vpa,
      upiSettings.merchantName,
      amount,
      note,
    );

    const dataUrl = await QRCode.toDataURL(upiString, {
      width: 300,
      margin: 2,
    });

    return { dataUrl, upiString };
  }

  private buildUpiString(
    vpa: string,
    merchantName: string,
    amount?: number,
    note?: string,
  ): string {
    const params = new URLSearchParams();
    params.set('pa', vpa);
    params.set('pn', merchantName);
    if (amount !== undefined) {
      params.set('am', amount.toFixed(2));
    }
    params.set('cu', 'INR');
    if (note) {
      params.set('tn', note);
    }
    return `upi://pay?${params.toString()}`;
  }
}
