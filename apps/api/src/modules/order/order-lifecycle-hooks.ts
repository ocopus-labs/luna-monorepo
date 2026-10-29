import {
  BadRequestException,
  Injectable,
  Logger,
  OnApplicationBootstrap,
  Optional,
} from '@nestjs/common';
import { DiscoveryService } from '@nestjs/core';
import type { Prisma } from '@prisma/client';
import {
  ORDER_LIFECYCLE_HOOKS,
  type OrderAcceptContext,
  type OrderBeforeCreateContext,
  type OrderCreatedInTxContext,
  type OrderDeliveryCharge,
  type OrderDeliveryChargeInput,
  type OrderKotContext,
  type OrderKotExtras,
  type OrderLifecycleHook,
  type OrderMergeContext,
  type OrderRecallContext,
  type OrderSettleContext,
  type OrderSplitContext,
  type OrderTransferContext,
} from 'src/lib/orders/order-lifecycle';
import { findPackProviders } from 'src/lib/packs/pack-providers';

/** Ascending `order`, then `name`: the same sequence on every run. */
function sortHooks(hooks: readonly OrderLifecycleHook[]): OrderLifecycleHook[] {
  return [...hooks].sort(
    (a, b) => a.order - b.order || a.name.localeCompare(b.name),
  );
}

/**
 * ORD-2: runs the packs' order lifecycle hooks (`src/lib/orders/
 * order-lifecycle.ts`) for `OrderService`. In-transaction hooks are awaited
 * one after another with the caller's transaction client, so a hook that
 * throws rolls the order back; nothing here awaits anything but the hooks.
 *
 * In the app the hooks are every provider under `ORDER_LIFECYCLE_HOOKS`
 * (collected once the app is up); specs and the real-DB nets build one with
 * `OrderLifecycleHooks.of([...])`.
 */
@Injectable()
export class OrderLifecycleHooks implements OnApplicationBootstrap {
  private readonly logger = new Logger(OrderLifecycleHooks.name);
  private hooks: OrderLifecycleHook[] | null = null;

  constructor(@Optional() private readonly discovery?: DiscoveryService) {}

  static of(hooks: readonly OrderLifecycleHook[]): OrderLifecycleHooks {
    const runner = new OrderLifecycleHooks();
    runner.hooks = sortHooks(hooks);
    return runner;
  }

  onApplicationBootstrap(): void {
    // Which packs take part in orders here (`table, delivery` in the app).
    const names = this.list().map((h) => h.name);
    this.logger.log(`order lifecycle hooks: ${names.join(', ') || 'none'}`);
  }

  /** The registered hooks, in run order. */
  list(): readonly OrderLifecycleHook[] {
    if (!this.hooks) {
      this.hooks = sortHooks(
        this.discovery
          ? findPackProviders<OrderLifecycleHook>(
              this.discovery,
              ORDER_LIFECYCLE_HOOKS,
            )
          : [],
      );
    }
    return this.hooks;
  }

  async beforeCreate(ctx: OrderBeforeCreateContext): Promise<void> {
    for (const h of this.list()) await h.beforeCreate?.(ctx);
  }

  async afterCreateInTx(
    tx: Prisma.TransactionClient,
    ctx: OrderCreatedInTxContext,
  ): Promise<void> {
    for (const h of this.list()) await h.afterCreateInTx?.(tx, ctx);
  }

  async onAccept(
    tx: Prisma.TransactionClient,
    ctx: OrderAcceptContext,
  ): Promise<void> {
    for (const h of this.list()) await h.onAccept?.(tx, ctx);
  }

  async beforeTransfer(
    tx: Prisma.TransactionClient,
    ctx: OrderTransferContext,
  ): Promise<void> {
    for (const h of this.list()) await h.beforeTransfer?.(tx, ctx);
  }

  async onTransfer(
    tx: Prisma.TransactionClient,
    ctx: OrderTransferContext,
  ): Promise<void> {
    for (const h of this.list()) await h.onTransfer?.(tx, ctx);
  }

  async onMerge(
    tx: Prisma.TransactionClient,
    ctx: OrderMergeContext,
  ): Promise<void> {
    for (const h of this.list()) await h.onMerge?.(tx, ctx);
  }

  async beforeSplit(
    tx: Prisma.TransactionClient,
    ctx: OrderSplitContext,
  ): Promise<void> {
    for (const h of this.list()) await h.beforeSplit?.(tx, ctx);
  }

  async onRecall(
    tx: Prisma.TransactionClient,
    ctx: OrderRecallContext,
  ): Promise<void> {
    for (const h of this.list()) await h.onRecall?.(tx, ctx);
  }

  async onSettle(
    tx: Prisma.TransactionClient,
    ctx: OrderSettleContext,
  ): Promise<void> {
    for (const h of this.list()) await h.onSettle?.(tx, ctx);
  }

  /** The delivery fee, from the first hook that prices delivery. */
  deliveryCharge(
    input: OrderDeliveryChargeInput,
  ): Promise<OrderDeliveryCharge> {
    for (const h of this.list()) {
      if (h.deliveryCharge) return h.deliveryCharge(input);
    }
    throw new BadRequestException('Delivery orders are not available.');
  }

  /** Extra KOT fields from every hook that adds some, merged in order. */
  async kotExtras(ctx: OrderKotContext): Promise<OrderKotExtras> {
    let extras: OrderKotExtras = {};
    for (const h of this.list()) {
      if (h.kotExtras) extras = { ...extras, ...(await h.kotExtras(ctx)) };
    }
    return extras;
  }
}
