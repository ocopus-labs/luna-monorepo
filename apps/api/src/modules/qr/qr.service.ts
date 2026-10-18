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
import {
  newShortCode,
  normalizeShortCode,
  shortTableUrl,
} from 'src/lib/tables';
import { isUniqueViolation } from 'src/lib/common/utils/idempotency.util';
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

  private newQrToken(): string {
    return crypto.randomBytes(16).toString('base64url');
  }

  /** The QR image for a link (Tables › QR codes also draws it locally). */
  private qrImage(url: string): Promise<string> {
    return QRCode.toDataURL(url, { width: 300, margin: 2 });
  }

  /**
   * The table's printed code as it is shown now: the short link (PR D1),
   * with its image. A code generated before short links stored the long
   * `/order/<slug>/<table>?t=` URL; that URL still works, but the short link
   * is what we print now.
   */
  private async currentQr(
    table: { shortCode: string },
    stored: { url?: string; dataUrl?: string } | null,
  ): Promise<{ url: string; dataUrl: string }> {
    const url = shortTableUrl(table.shortCode);
    if (stored?.url === url && stored.dataUrl) {
      return { url, dataUrl: stored.dataUrl };
    }
    return { url, dataUrl: await this.qrImage(url) };
  }

  /**
   * Write a fresh token. Conditional on the token just read, so two managers
   * generating at once can't leave two different tokens in play. Returns
   * null when another request wrote first. The short code never changes, so
   * the printed link (and its image) is the same before and after.
   */
  private async writeTableQr(
    businessId: string,
    table: { id: string; qrToken: string | null; shortCode: string },
  ): Promise<{ url: string; dataUrl: string; qrToken: string } | null> {
    const qrToken = this.newQrToken();
    const url = shortTableUrl(table.shortCode);
    const dataUrl = await this.qrImage(url);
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

  /** The table fields the QR writers read. */
  private static readonly QR_TABLE_SELECT = {
    id: true,
    tableNumber: true,
    status: true,
    qrToken: true,
    qrCode: true,
    shortCode: true,
  } as const;

  /**
   * The table's QR code, created when it has none. An existing code keeps
   * its token: printed codes keep working (Q57, BE-TBL-05). A new token
   * only comes from {@link rotateTableQr}. The link is the table's short
   * link, `<GUEST_ORIGIN>/t/<shortCode>` (PR D1).
   */
  async generateTableQr(
    businessId: string,
    tableId: string,
  ): Promise<{ dataUrl: string; url: string; created: boolean }> {
    const table = await this.prisma.table.findFirst({
      where: { id: tableId, restaurantId: businessId },
      select: QrService.QR_TABLE_SELECT,
    });
    if (!table) throw new NotFoundException('Table not found');

    const existing = table.qrCode as { url?: string; dataUrl?: string } | null;
    if (existing?.url) {
      return { ...(await this.currentQr(table, existing)), created: false };
    }

    const written = await this.writeTableQr(businessId, table);
    if (!written) {
      // A concurrent generate won: the same short link, with its token.
      return { ...(await this.currentQr(table, null)), created: false };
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
  ): Promise<{ count: number; created: number; total: number }> {
    const tables = await this.prisma.table.findMany({
      where: { restaurantId: businessId },
      orderBy: { tableNumber: 'asc' },
      select: QrService.QR_TABLE_SELECT,
    });

    let created = 0;
    for (const table of tables) {
      const existing = table.qrCode as { url?: string } | null;
      if (existing?.url) continue;
      if (await this.writeTableQr(businessId, table)) {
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
   * Issue a new QR token for one table (MANAGER+, audited). Links that carry
   * the old token stop working (an earlier scan kept open or bookmarked, a
   * long `/order/…?t=` code printed before short links): QR orders with it
   * are refused with `TABLE_QR_INVALID`. The printed short link is permanent
   * and opens the table with the new token from now on.
   */
  async rotateTableQr(
    businessId: string,
    tableId: string,
    userId: string,
  ): Promise<{ dataUrl: string; url: string }> {
    const table = await this.prisma.table.findFirst({
      where: { id: tableId, restaurantId: businessId },
      select: QrService.QR_TABLE_SELECT,
    });
    if (!table) throw new NotFoundException('Table not found');

    const written = await this.writeTableQr(businessId, table);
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

  /**
   * Replace a table's printed code (MANAGER+, audited `table.qr_reissued`):
   * a new short code **and** a new token, in one conditional write. The
   * code on the table (and every link from it) stops working at once; the
   * table needs the new code printed. For a stand that was photographed and
   * misused. Resetting links ({@link rotateTableQr}) never does this.
   */
  async reissueTableQr(
    businessId: string,
    tableId: string,
    userId: string,
  ): Promise<{ dataUrl: string; url: string }> {
    const table = await this.prisma.table.findFirst({
      where: { id: tableId, restaurantId: businessId },
      select: QrService.QR_TABLE_SELECT,
    });
    if (!table) throw new NotFoundException('Table not found');

    let written: { url: string; dataUrl: string } | null = null;
    for (let attempt = 0; attempt < 5 && !written; attempt++) {
      const shortCode = newShortCode();
      const qrToken = this.newQrToken();
      const url = shortTableUrl(shortCode);
      const dataUrl = await this.qrImage(url);
      try {
        const res = await this.prisma.table.updateMany({
          where: {
            id: table.id,
            restaurantId: businessId,
            qrToken: table.qrToken,
          },
          data: {
            shortCode,
            qrToken,
            qrCode: {
              url,
              dataUrl,
              generatedAt: new Date().toISOString(),
            } as object,
          },
        });
        if (res.count !== 1) {
          throw new ConflictException(
            'This QR code was just changed on another device. Refresh and try again.',
          );
        }
        written = { url, dataUrl };
      } catch (err) {
        // A code already in use (40 random bits: practically never): roll again.
        if (!isUniqueViolation(err)) throw err;
      }
    }
    if (!written) {
      throw new ConflictException('Could not issue a new code. Try again.');
    }

    await this.prisma.auditLog.create({
      data: {
        restaurantId: businessId,
        userId,
        action: 'table.qr_reissued',
        resource: 'table',
        resourceId: tableId,
        details: { tableNumber: table.tableNumber } as object,
      },
    });
    this.notifyTable(businessId, tableId, table.status);
    return written;
  }

  private notifyTable(
    businessId: string,
    tableId: string,
    status: string,
  ): void {
    emitTableUpdated(this.eventEmitter, businessId, tableId, status, 'qr');
  }

  /** The stored code as shown now (short link + image), or null when none. */
  async getTableQr(
    businessId: string,
    tableId: string,
  ): Promise<{ qrCode: object | null }> {
    const table = await this.prisma.table.findFirst({
      where: { id: tableId, restaurantId: businessId },
      select: { qrCode: true, shortCode: true },
    });

    if (!table) {
      throw new NotFoundException('Table not found');
    }

    const stored = table.qrCode as {
      url?: string;
      dataUrl?: string;
      generatedAt?: string;
    } | null;
    if (!stored?.url) return { qrCode: null };
    return {
      qrCode: { ...stored, ...(await this.currentQr(table, stored)) },
    };
  }

  /**
   * The short link resolver (PR D1, `GET /public/qr/:code`): the table a
   * printed code names, with its current QR token, so the guest lands on the
   * menu exactly as a long link would (anti-abuse unchanged). Null for
   * anything that isn't a live code (malformed, unknown, a table with no
   * code generated yet, a deleted business): the caller answers one uniform
   * 404, so nothing tells codes that exist from codes that don't.
   *
   * Looked up by the globally unique code itself: it is the only thing a
   * guest holds, and it names exactly one table of one business.
   */
  async resolveShortCode(raw: string): Promise<{
    slug: string;
    tableNumber: string;
    token: string | null;
  } | null> {
    const shortCode = normalizeShortCode(raw);
    if (!shortCode) return null;
    const table = await this.prisma.table.findUnique({
      where: { shortCode },
      select: {
        tableNumber: true,
        qrToken: true,
        qrCode: true,
        restaurant: { select: { slug: true, status: true } },
      },
    });
    if (!table?.qrCode || !table.restaurant) return null;
    if (table.restaurant.status === 'deleted') return null;
    return {
      slug: table.restaurant.slug,
      tableNumber: table.tableNumber,
      token: table.qrToken,
    };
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
