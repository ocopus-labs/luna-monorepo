// CH-5b: OrderService.updateOrderStatus as a pipeline of named steps, all in
// the one transaction `withLockedOrder` opens, in the statement order the
// method always had: early exits → rules → cancel checks → target → apply →
// conditional write → side effects; then the after-commit events.
import { AfterCommitEffects } from 'src/lib/orders/order-lifecycle';
import type {
  LockedOrder,
  OrderStatusDeps,
  StatusRequest,
  StatusTxResult,
  Tx,
  UpdateOrderStatusInput,
  UpdateOrderStatusResult,
} from '../interfaces/order-status.interface';
import { applyStatusChange } from './status-apply';
import { checkCancel } from './status-cancel';
import { earlyExit } from './status-early-exit';
import { recordStatusEffects } from './status-effects';
import { finishStatusChange } from './status-finish';
import { assertStatusChangeAllowed } from './status-guards';
import { buildStatusRequest } from './status-request';
import { resolveTarget } from './status-target';
import { writeStatus } from './status-write';

export class OrderStatusTransition {
  constructor(private readonly deps: OrderStatusDeps) {}

  async run(input: UpdateOrderStatusInput): Promise<UpdateOrderStatusResult> {
    const req = buildStatusRequest(input);
    // ORD-2: the table pack's floor events and booking link, after commit.
    const effects = new AfterCommitEffects();
    const result = await this.deps.withLockedOrder(
      req.businessId,
      req.orderId,
      (tx, existing) => this.inTransaction(tx, req, existing, effects),
      req.offline,
    );
    return finishStatusChange(this.deps.events, req, result, effects);
  }

  private async inTransaction(
    tx: Tx,
    req: StatusRequest,
    existing: LockedOrder,
    effects: AfterCommitEffects,
  ): Promise<StatusTxResult> {
    const early = await earlyExit(tx, req, existing, this.deps);
    if (early) return early;
    await assertStatusChangeAllowed(tx, req, existing);
    const cancelApprovedBy = await checkCancel(tx, req, existing, this.deps);
    const resolved = await resolveTarget(tx, req, existing, this.deps);
    if ('noop' in resolved) return resolved.noop;
    const step = {
      req,
      existing,
      plan: resolved.plan,
      cancelApprovedBy,
      now: new Date().toISOString(),
    };
    const writtenStatus = applyStatusChange(step, this.deps);
    const written = { ...step, writtenStatus };
    await writeStatus(tx, written);
    return recordStatusEffects(tx, written, { deps: this.deps, effects });
  }
}
