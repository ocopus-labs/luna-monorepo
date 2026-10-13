import {
  DAILY_SUMMARY_READY_EVENT,
  ORDER_AWAITING_APPROVAL_EVENT,
  dailySummaryPushKey,
  emitDailySummaryReady,
  emitOrderAwaitingApproval,
  emitServiceRequestCreated,
} from './push.events';

describe('push events: fire-and-forget emitters', () => {
  it('emit ids only', () => {
    const emitter = { emit: jest.fn() };
    emitOrderAwaitingApproval(emitter, 'biz', 'ord');
    expect(emitter.emit).toHaveBeenCalledWith(ORDER_AWAITING_APPROVAL_EVENT, {
      businessId: 'biz',
      orderId: 'ord',
    });
    emitDailySummaryReady(emitter, 'biz', '2026-10-12');
    expect(emitter.emit).toHaveBeenLastCalledWith(DAILY_SUMMARY_READY_EVENT, {
      businessId: 'biz',
      businessDay: '2026-10-12',
    });
  });

  it('a throwing emitter or a missing one never throws (the write already committed)', () => {
    const broken = {
      emit: () => {
        throw new Error('listener blew up');
      },
    };
    expect(() => emitOrderAwaitingApproval(broken, 'b', 'o')).not.toThrow();
    expect(() => emitServiceRequestCreated(broken, 'b', 'r')).not.toThrow();
    expect(() => emitDailySummaryReady(undefined, 'b', 'd')).not.toThrow();
  });

  it('the E7 key is per business day', () => {
    expect(dailySummaryPushKey('b', '2026-10-12')).toBe('e7:b:2026-10-12');
  });
});
