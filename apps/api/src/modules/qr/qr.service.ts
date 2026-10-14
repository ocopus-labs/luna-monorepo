import * as crypto from 'crypto';
import {
  Injectable,
  Logger,
  NotFoundException,
  BadRequestException,
  ConflictException,
  Optional,
} from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { emitSettingsChanged, emitTableUpdated } from 'src/lib/events';
import {
  assertSettingsVersion,
  bumpSettingsVersions,
  readSettingsForUpdate,
} from 'src/lib/common/utils/business-settings.util';
import { settingsVersionOf } from '@ocopus/domain';
import * as QRCode from 'qrcode';
import { PrismaService } from 'src/modules/prisma/prisma.service';
import type { UpiSettings, QrCodeResult } from './interfaces';
import { DEFAULT_UPI_SETTINGS } from './interfaces';

@Injectable()
export class QrService {
  private readonly logger = new Logger(QrService.name);

  constructor(
    private readonly prisma: PrismaService,
    @Optional() private readonly eventEmitter?: EventEmitter2,
  ) {}

  async getUpiSettings(
    businessId: string,
  ): Promise<UpiSettings & { version: number }> {
    const restaurant = await this.prisma.restaurant.findUnique({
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
        await tx.restaurant.update({
          where: { id: businessId },
          data: { settings: nextSettings as object },
        });

        await tx.auditLog.create({
          data: {
            restaurantId: businessId,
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

  /** The QR target: `/order/<slug>/<tableNumber>?t=<qrToken>`. */
  private tableQrUrl(
    baseUrl: string,
    slug: string,
    tableNumber: string,
    qrToken: string,
  ): string {
    return `${baseUrl}/order/${encodeURIComponent(slug)}/${encodeURIComponent(tableNumber)}?t=${qrToken}`;
  }

  private newQrToken(): string {
    return crypto.randomBytes(16).toString('base64url');
  }

  private async businessSlug(businessId: string): Promise<string> {
    const restaurant = await this.prisma.restaurant.findUnique({
      where: { id: businessId },
      select: { slug: true },
    });
    if (!restaurant) throw new NotFoundException('Business not found');
    return restaurant.slug;
  }

  /**
   * Write a fresh code. Conditional on the token just read, so two managers
   * generating at once can't leave the stored image and the token disagreeing.
   * Returns false when another request wrote first.
   */
  private async writeTableQr(
    businessId: string,
    table: { id: string; tableNumber: string; qrToken: string | null },
    slug: string,
    baseUrl: string,
  ): Promise<{ url: string; dataUrl: string; qrToken: string } | null> {
    const qrToken = this.newQrToken();
    const url = this.tableQrUrl(baseUrl, slug, table.tableNumber, qrToken);
    const dataUrl = await QRCode.toDataURL(url, { width: 300, margin: 2 });
    const written = await this.prisma.table.updateMany({
      where: {
        id: table.id,
        restaurantId: businessId,
        qrToken: table.qrToken,
      },
      data: {
        qrToken,
        qrCode: {
          url,
          dataUrl,
          generatedAt: new Date().toISOString(),
        } as object,
      },
    });
    return written.count === 1 ? { url, dataUrl, qrToken } : null;
  }

  /**
   * The table's QR code, created when it has none. An existing code is
   * returned unchanged: printed codes keep working (Q57, BE-TBL-05). A new
   * URL only comes from {@link rotateTableQr}.
   */
  async generateTableQr(
    businessId: string,
    tableId: string,
    baseUrl: string,
  ): Promise<{ dataUrl: string; url: string; created: boolean }> {
    const slug = await this.businessSlug(businessId);
    const table = await this.prisma.table.findFirst({
      where: { id: tableId, restaurantId: businessId },
      select: {
        id: true,
        tableNumber: true,
        status: true,
        qrToken: true,
        qrCode: true,
      },
    });
    if (!table) throw new NotFoundException('Table not found');

    const existing = table.qrCode as { url?: string; dataUrl?: string } | null;
    if (existing?.url && existing.dataUrl) {
      return { dataUrl: existing.dataUrl, url: existing.url, created: false };
    }

    const written = await this.writeTableQr(businessId, table, slug, baseUrl);
    if (!written) {
      // A concurrent generate won: return what it stored.
      const { qrCode } = await this.getTableQr(businessId, tableId);
      const stored = qrCode as { url: string; dataUrl: string };
      return { dataUrl: stored.dataUrl, url: stored.url, created: false };
    }
    this.notifyTable(businessId, tableId, table.status);
    return { dataUrl: written.dataUrl, url: written.url, created: true };
  }

  /**
   * Create codes for the tables that have none; never touches an existing
   * code, so running it twice changes nothing (Q57).
   */
  async generateAllTableQrs(
    businessId: string,
    baseUrl: string,
  ): Promise<{ count: number; created: number; total: number }> {
    const slug = await this.businessSlug(businessId);
    const tables = await this.prisma.table.findMany({
      where: { restaurantId: businessId },
      orderBy: { tableNumber: 'asc' },
      select: {
        id: true,
        tableNumber: true,
        status: true,
        qrToken: true,
        qrCode: true,
      },
    });

    let created = 0;
    for (const table of tables) {
      const existing = table.qrCode as { url?: string } | null;
      if (existing?.url) continue;
      if (await this.writeTableQr(businessId, table, slug, baseUrl)) {
        created += 1;
        this.notifyTable(businessId, table.id, table.status);
      }
    }

    this.logger.log(
      `Generated ${created} missing table QR codes (of ${tables.length}) in business ${businessId}`,
    );

    // `count` kept for older clients; it is the number created.
    return { count: created, created, total: tables.length };
  }

  /**
   * Issue a new QR URL for one table (MANAGER+, audited). The old URL stops
   * working: QR orders carry the token and are refused with
   * `TABLE_QR_INVALID` once it no longer matches.
   */
  async rotateTableQr(
    businessId: string,
    tableId: string,
    baseUrl: string,
    userId: string,
  ): Promise<{ dataUrl: string; url: string }> {
    const slug = await this.businessSlug(businessId);
    const table = await this.prisma.table.findFirst({
      where: { id: tableId, restaurantId: businessId },
      select: {
        id: true,
        tableNumber: true,
        status: true,
        qrToken: true,
        qrCode: true,
      },
    });
    if (!table) throw new NotFoundException('Table not found');

    const written = await this.writeTableQr(businessId, table, slug, baseUrl);
    if (!written) {
      throw new ConflictException(
        'This QR code was just changed on another device. Refresh and try again.',
      );
    }

    await this.prisma.auditLog.create({
      data: {
        restaurantId: businessId,
        userId,
        action: 'table.qr_rotated',
        resource: 'table',
        resourceId: tableId,
        details: {
          tableNumber: table.tableNumber,
          hadCode: Boolean(table.qrCode),
        } as object,
      },
    });
    this.notifyTable(businessId, tableId, table.status);

    return { dataUrl: written.dataUrl, url: written.url };
  }

  private notifyTable(
    businessId: string,
    tableId: string,
    status: string,
  ): void {
    emitTableUpdated(this.eventEmitter, businessId, tableId, status, 'qr');
  }

  async getTableQr(
    businessId: string,
    tableId: string,
  ): Promise<{ qrCode: object | null }> {
    const table = await this.prisma.table.findFirst({
      where: { id: tableId, restaurantId: businessId },
      select: { qrCode: true },
    });

    if (!table) {
      throw new NotFoundException('Table not found');
    }

    return { qrCode: table.qrCode as object | null };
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
