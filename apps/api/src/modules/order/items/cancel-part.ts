// CQ-8: cancel part of a line (1 of 4 naan after the KOT). The units asked
// for are checked against the line, then split off it as a new line that the
// void cancels; the line keeps its id (the kitchen's ticket, the stock posted
// on it) at the rest, and both keep the KOT stamp and round.
import { BadRequestException } from '@nestjs/common';
import {
  partialVoidProblem,
  splitLineForVoid,
  withSplitLine,
} from '@ocopus/domain';
import { v4 as uuidv4 } from 'uuid';
import type { OrderItem } from '../interfaces';
import type {
  CancelItemInput,
  CancelStep,
} from '../interfaces/order-items.interface';

/**
 * The units a partial void cancels, or undefined for the whole line (no
 * quantity, or all of it). 400 past the line; a partial void synced from a
 * device must name its cancelled part, so the server makes the line the
 * device made.
 */
export function partOfVoid(
  item: OrderItem,
  input: CancelItemInput,
): number | undefined {
  const { quantity } = input.dto;
  if (quantity === undefined || quantity === item.quantity) return undefined;
  const problem = partialVoidProblem(item.quantity, quantity);
  if (problem) throw new BadRequestException(problem);
  if (input.offline && !input.dto.cancelledLineId) {
    throw new BadRequestException(
      'cancelledLineId is required to cancel part of a line from a device',
    );
  }
  return quantity;
}

/** The order's lines after the split, and the line the void cancels. */
interface VoidSplit {
  items: OrderItem[];
  item: OrderItem;
  partial?: CancelStep['partial'];
}

/**
 * `quantity` units split off `line` (in place, at the rest) as the line to
 * cancel; with no quantity, the line itself.
 */
export function splitForVoid(
  items: OrderItem[],
  line: OrderItem,
  input: CancelItemInput,
  quantity: number | undefined,
): VoidSplit {
  if (quantity === undefined) return { items, item: line };
  const partId = input.dto.cancelledLineId?.toLowerCase() ?? uuidv4();
  const { kept, part } = splitLineForVoid(line, quantity, partId);
  Object.assign(line, kept);
  return {
    items: withSplitLine(items, line, part),
    item: part,
    partial: { quantity, keptItemId: line.id, keptQuantity: line.quantity },
  };
}
