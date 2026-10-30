import { describe, expect, it } from 'vitest';
import { ApiError } from '@ocopus/client-core';
import { classifyWrite } from './errors';

const err = (status: number, code?: string, message = 'Server says no.', details?: unknown) =>
  new ApiError({ status, code, message, details });

/** One row per line of qr-ordering-simple-brief §5. */
describe('classifyWrite', () => {
  it('ORDER_CHANGED (the optimistic lock) is the race: "changed"', () => {
    expect(classifyWrite(err(409, 'ORDER_CHANGED'))).toEqual({
      kind: 'changed',
      message: 'Someone else just changed this order. It’s updated now.',
    });
  });

  it('a 409 with no code is the race too', () => {
    expect(classifyWrite(err(409)).kind).toBe('changed');
  });

  it('ORDER_ALREADY_DECIDED is "decided", with the rejecting variant', () => {
    expect(classifyWrite(err(409, 'ORDER_ALREADY_DECIDED'))).toEqual({
      kind: 'decided',
      message: 'Already handled by someone else.',
    });
    expect(classifyWrite(err(409, 'ORDER_ALREADY_DECIDED', 'x', { rejecting: true })).message).toBe(
      'Someone else is rejecting this order and refunding it.',
    );
  });

  it('refund codes are unchanged', () => {
    expect(classifyWrite(err(400, 'REFUND_REQUIRED', 'Refund ₹200 first.')).kind).toBe(
      'refund-required',
    );
    expect(classifyWrite(err(503, 'GATEWAY_REFUND_PENDING')).kind).toBe('refund-pending');
    expect(classifyWrite(err(409, 'REFUND_IN_PROGRESS')).kind).toBe('refund-pending');
    expect(classifyWrite(err(422, 'GATEWAY_REFUND_FAILED')).kind).toBe('refund-failed');
  });

  it.each([
    'ORDER_NOT_CANCELLABLE',
    'ORDER_RECALL_NOT_ALLOWED',
    'TABLE_PENDING_LIMIT',
    'PREPAYMENT_PENDING',
  ])('any other coded 409 (%s) shows the server message, never "changed"', (code) => {
    const result = classifyWrite(err(409, code, 'This order can no longer be cancelled.'));
    expect(result.kind).toBe('other');
    expect(result.message).toBe('This order can no longer be cancelled.');
  });

  it('the role refusal is "manager"', () => {
    expect(classifyWrite(err(403, 'ORDER_APPROVAL_REQUIRES_MANAGER')).kind).toBe('manager');
  });

  it('a 429 is rate-limited with its retry', () => {
    const result = classifyWrite(
      new ApiError({ status: 429, message: 'Slow down', retryAfterSeconds: 5 }),
    );
    expect(result).toMatchObject({ kind: 'rate-limited', retryAfter: 5 });
  });
});
