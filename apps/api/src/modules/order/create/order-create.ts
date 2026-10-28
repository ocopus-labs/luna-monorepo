// CH-6: OrderService.createOrder as a pipeline of named steps, in the order
// the method always ran them: the request → an idempotent replay → the
// outlet and offline ids → the lines priced from the menu → the table and
// customer → the order's lines → the app order → tax → schemes → the
// discount approval → delivery → the bill → the instant sale's payments →
// the rows → the one transaction → after-commit events.
import type {
  CreateBasis,
  CreateDraft,
  CreateOrderDeps,
  CreateOrderInput,
  CreateOrderResult,
  CreatePricing,
  CreateRequest,
} from '../interfaces/order-create.interface';
import { commitOrder } from './create-commit';
import { resolveCreateContext } from './create-context';
import { finishCreate } from './create-finish';
import { priceCreateLines } from './create-lines';
import { resolveCreatePlace, startOrder } from './create-place';
import {
  assertInstantSalePaid,
  flagOfflineReprice,
  priceCreateOrder,
} from './create-pricing';
import {
  applyRunningSchemes,
  checkDiscountApproval,
  deliveryChargeOf,
} from './create-promotions';
import { buildCreateRecords } from './create-records';
import { findCreateReplay } from './create-replay';
import { buildCreateRequest } from './create-request';
import { resolveAppOrder, taxCreateLines } from './create-tax';

export class OrderCreation {
  constructor(private readonly deps: CreateOrderDeps) {}

  async run(input: CreateOrderInput): Promise<CreateOrderResult> {
    const req = buildCreateRequest(input);
    const replay = await findCreateReplay(req, this.deps);
    if (replay) return replay;
    const draft = await this.prepare(req);
    const done = await commitOrder(draft, this.deps);
    if ('replay' in done) return done.replay;
    return finishCreate(draft, done, this.deps);
  }

  /** Everything before the transaction opens. */
  private async prepare(req: CreateRequest): Promise<CreateDraft> {
    const basis = await this.basis(req);
    const priced = await this.price(basis);
    const records = await buildCreateRecords(basis, priced, this.deps);
    return { ...basis, priced, records };
  }

  private async basis(req: CreateRequest): Promise<CreateBasis> {
    const ctx = await resolveCreateContext(req, this.deps);
    const lines = await priceCreateLines(req, ctx, this.deps);
    const place = await resolveCreatePlace(req, ctx, this.deps);
    const start = startOrder(req, lines, place, this.deps);
    const app = await resolveAppOrder(req, place, ctx, this.deps);
    return { req, ctx, lines, place, start, app };
  }

  private async price(b: CreateBasis): Promise<CreatePricing> {
    const { rates, taxContext } = await taxCreateLines(b, this.deps);
    const schemes = await applyRunningSchemes(b, this.deps);
    const approval = await checkDiscountApproval(b, this.deps);
    const delivery = await deliveryChargeOf(b, this.deps);
    const bill = await priceCreateOrder(
      b,
      { rates, taxContext, schemes, delivery },
      this.deps,
    );
    flagOfflineReprice(b.req.offline, bill.pricing);
    await assertInstantSalePaid(b.req, bill.pricing, this.deps);
    return { rates, taxContext, schemes, approval, delivery, ...bill };
  }
}
