import {
  Injectable,
  Logger,
  NotFoundException,
  ConflictException,
} from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { PrismaService } from 'src/modules/prisma/prisma.service';
import { OpenDrawerDto, CloseDrawerDto } from './dto';
import type { CashTransaction } from './interfaces/cash-drawer.interface';
import { AuditLogService } from 'src/lib/common';

@Injectable()
export class CashDrawerService {
  private readonly logger = new Logger(CashDrawerService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly auditLogService: AuditLogService,
  ) {}

  async openDrawer(restaurantId: string, userId: string, dto: OpenDrawerDto) {
    const existing = await this.prisma.cashDrawerSession.findFirst({
      where: { restaurantId, status: 'open' },
    });

    if (existing) {
      throw new ConflictException(
        'A cash drawer session is already open. Close it before opening a new one.',
      );
    }

    const session = await this.prisma.cashDrawerSession.create({
      data: {
        restaurantId,
        openedById: userId,
        openingAmount: dto.openingAmount,
        status: 'open',
      },
      include: {
        openedBy: { select: { id: true, name: true, email: true } },
      },
    });

    await this.auditLogService.create(
      restaurantId,
      userId,
      'OPEN',
      'cash_drawer',
      session.id,
      { openingAmount: dto.openingAmount },
    );

    this.logger.log(
      `Cash drawer opened for restaurant ${restaurantId} by user ${userId}`,
    );

    return { message: 'Cash drawer opened', session };
  }

  async getCurrentSession(restaurantId: string) {
    const session = await this.prisma.cashDrawerSession.findFirst({
      where: { restaurantId, status: 'open' },
      include: {
        openedBy: { select: { id: true, name: true, email: true } },
      },
    });

    return { session };
  }

  async closeDrawer(restaurantId: string, userId: string, dto: CloseDrawerDto) {
    const session = await this.prisma.cashDrawerSession.findFirst({
      where: { restaurantId, status: 'open' },
    });

    if (!session) {
      throw new NotFoundException('No open cash drawer session found');
    }

    const cashIn = session.cashIn as unknown as CashTransaction[];
    const cashOut = session.cashOut as unknown as CashTransaction[];

    const totalIn = cashIn.reduce((sum, t) => sum + t.amount, 0);
    const totalOut = cashOut.reduce((sum, t) => sum + t.amount, 0);
    const expectedAmount = Number(session.openingAmount) + totalIn - totalOut;
    const difference = dto.actualAmount - expectedAmount;

    const closed = await this.prisma.cashDrawerSession.update({
      where: { id: session.id },
      data: {
        status: 'closed',
        closedById: userId,
        expectedAmount,
        actualAmount: dto.actualAmount,
        difference,
        denominations: dto.denominations
          ? (dto.denominations as object)
          : undefined,
        notes: dto.notes,
        closedAt: new Date(),
      },
      include: {
        openedBy: { select: { id: true, name: true, email: true } },
        closedBy: { select: { id: true, name: true, email: true } },
      },
    });

    await this.auditLogService.create(
      restaurantId,
      userId,
      'CLOSE',
      'cash_drawer',
      session.id,
      { expectedAmount, actualAmount: dto.actualAmount, difference },
    );

    this.logger.log(
      `Cash drawer closed for restaurant ${restaurantId}. Difference: ${difference}`,
    );

    return { message: 'Cash drawer closed', session: closed };
  }

  async getHistory(
    restaurantId: string,
    options?: { limit?: number; offset?: number },
  ) {
    const limit = options?.limit || 20;
    const offset = options?.offset || 0;

    const [sessions, total] = await Promise.all([
      this.prisma.cashDrawerSession.findMany({
        where: { restaurantId },
        orderBy: { openedAt: 'desc' },
        take: limit,
        skip: offset,
        include: {
          openedBy: { select: { id: true, name: true, email: true } },
          closedBy: { select: { id: true, name: true, email: true } },
        },
      }),
      this.prisma.cashDrawerSession.count({ where: { restaurantId } }),
    ]);

    return { sessions, total };
  }

  async getSessionById(restaurantId: string, sessionId: string) {
    const session = await this.prisma.cashDrawerSession.findFirst({
      where: { id: sessionId, restaurantId },
      include: {
        openedBy: { select: { id: true, name: true, email: true } },
        closedBy: { select: { id: true, name: true, email: true } },
      },
    });

    if (!session) {
      throw new NotFoundException('Cash drawer session not found');
    }

    return { session };
  }

  /**
   * Append a cash movement to the open drawer session.
   *
   * Pass the caller's transaction (`tx`) so the entry commits or rolls back
   * with the payment/refund that caused it — a crash between the two can then
   * no longer lose drawer entries. The append is an atomic array `push`, so
   * concurrent cash payments don't overwrite each other's entries.
   * Returns false (and logs) when no drawer session is open.
   */
  async recordTransaction(
    restaurantId: string,
    transaction: CashTransaction,
    tx?: Pick<Prisma.TransactionClient, 'cashDrawerSession'>,
  ): Promise<boolean> {
    const client = tx ?? this.prisma;
    const session = await client.cashDrawerSession.findFirst({
      where: { restaurantId, status: 'open' },
      select: { id: true },
    });

    if (!session) {
      this.logger.warn(
        `No open cash drawer session for restaurant ${restaurantId}, skipping transaction record`,
      );
      return false;
    }

    const field =
      transaction.type === 'refund' || transaction.type === 'payout'
        ? 'cashOut'
        : 'cashIn';

    await client.cashDrawerSession.update({
      where: { id: session.id },
      data: {
        [field]: { push: transaction as unknown as Prisma.InputJsonValue },
      },
    });
    return true;
  }
}
