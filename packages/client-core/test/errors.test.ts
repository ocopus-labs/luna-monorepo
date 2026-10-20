import { describe, expect, it } from 'vitest';
import { ERROR_CODES } from '@ocopus/domain';
import {
  ApiError,
  ERROR_HANDLERS,
  HANDLED_ERROR_CODES,
  STATUS_SENTENCES,
  UserInputError,
  canSubmit,
  toPresentedError,
  toSectionState,
} from '../src';

/** PRD 00 §7.2: every code in the table must have a handler. */
const SECTION_7_2 = [
  'BUSINESS_SUSPENDED',
  'BUSINESS_DELETED',
  'BUSINESS_NOT_FOUND',
  'TEAM_SELF_EDIT',
  'TEAM_TARGET_SENIOR',
  'TEAM_OWNER_REQUIRED',
  'TEAM_ROLE_ESCALATION',
  'TEAM_PERMISSION_ESCALATION',
  'TEAM_FRANCHISE_OUTRANKS',
  'LAST_OWNER',
  'LAST_FRANCHISE_OWNER',
  'FOUNDING_OWNER_REQUIRED',
  'FOUNDING_OWNER_PROTECTED',
  'FRANCHISE_INACTIVE',
  'API_KEY_LIMIT_REACHED',
  'PLAN_FEATURE_REQUIRED',
  'FEATURE_DISABLED',
  'FEATURE_GRACE_READONLY',
  'RATE_LIMITED',
  'OTP_RATE_LIMITED',
  'PAID_ORDER_EDIT_REQUIRES_MANAGER',
  'DISCOUNT_REQUIRES_MANAGER',
  'ORDER_HAS_PAYMENTS',
  'REFUND_REQUIRED',
  'REFUND_IN_PROGRESS',
  'GATEWAY_REFUND_PENDING',
  'GATEWAY_REFUND_FAILED',
  'PAYMENT_NOT_APPLIED',
  'PAYMENTS_UNAVAILABLE',
  'GATEWAY_METHOD_NOT_MANUAL',
  'GATEWAY_NOT_CONFIGURED',
  'PHONE_VERIFICATION_REQUIRED',
  'INVALID_ORIGIN',
  'UNAUTHENTICATED',
  'FORBIDDEN',
  'NOT_FOUND',
];

describe('error handler map (FND-FR-41)', () => {
  it('covers every §7.2 code', () => {
    for (const code of SECTION_7_2) expect(ERROR_HANDLERS, code).toHaveProperty(code);
  });

  it('only registers codes the API can emit', () => {
    for (const code of Object.keys(ERROR_HANDLERS)) expect(ERROR_CODES, code).toHaveProperty(code);
    expect(HANDLED_ERROR_CODES).toHaveLength(Object.keys(ERROR_HANDLERS).length);
  });
});

describe('toPresentedError precedence (§7.1)', () => {
  it('1. a registered handler wins', () => {
    const err = new ApiError({
      status: 403,
      code: 'TEAM_SELF_EDIT',
      message: 'Forbidden resource',
    });
    expect(toPresentedError(err)).toMatchObject({
      kind: 'inline',
      message: "You can't change your own role or access",
      code: 'TEAM_SELF_EDIT',
    });
  });

  it('a handler without copy keeps the server message', () => {
    const err = new ApiError({
      status: 403,
      code: 'BUSINESS_SUSPENDED',
      message: 'Suspended for non-payment',
    });
    expect(toPresentedError(err)).toMatchObject({
      kind: 'business-suspended',
      message: 'Suspended for non-payment',
    });
  });

  it('2. a 4xx shows the server message verbatim', () => {
    const err = new ApiError({
      status: 400,
      message: 'name must be shorter than or equal to 80 characters',
    });
    expect(toPresentedError(err)).toMatchObject({
      kind: 'validation',
      message: 'name must be shorter than or equal to 80 characters',
    });
  });

  it('3. status sentences only for network, timeout and 5xx', () => {
    expect(toPresentedError(new ApiError({ status: 500, message: 'stack trace…' })).message).toBe(
      STATUS_SENTENCES.server,
    );
    expect(toPresentedError(new ApiError({ status: 0, message: 'Network error' })).kind).toBe(
      'network',
    );
    const timeout = new ApiError({ status: 0, message: 'Network error' });
    (timeout as { cause?: unknown }).cause = new DOMException('timed out', 'TimeoutError');
    expect(toPresentedError(timeout).message).toBe(STATUS_SENTENCES.timeout);
    expect(toPresentedError(new Error('boom')).kind).toBe('network');
  });

  it("a screen's own input check shows its sentence, not the network one", () => {
    const presented = toPresentedError(new UserInputError('Give a reason.'));
    expect(presented).toEqual({ kind: 'validation', status: 0, message: 'Give a reason.' });
    expect(new UserInputError('x')).toBeInstanceOf(Error);
  });

  it('a codeless 403 is forbidden (reason role)', () => {
    expect(
      toPresentedError(new ApiError({ status: 403, message: 'Forbidden resource' })).kind,
    ).toBe('forbidden');
  });

  it('rate limits carry Retry-After, defaulting to 30 s (FND-FR-42)', () => {
    expect(
      toPresentedError(new ApiError({ status: 429, message: 'Too many', retryAfterSeconds: 12 })),
    ).toMatchObject({ kind: 'rate-limited', retryAfterSeconds: 12 });
    expect(
      toPresentedError(new ApiError({ status: 429, message: 'Too many' })).retryAfterSeconds,
    ).toBe(30);
  });
});

describe('section states (§6.1)', () => {
  it('maps query results to exactly one state', () => {
    expect(toSectionState({ status: 'pending', data: undefined, error: null })).toEqual({
      status: 'loading',
    });
    expect(toSectionState({ status: 'success', data: [], error: null })).toEqual({
      status: 'empty',
    });
    expect(toSectionState({ status: 'success', data: [1], error: null })).toEqual({
      status: 'data',
      data: [1],
    });
    expect(
      toSectionState(
        { status: 'success', data: [1], error: null },
        { readOnlyReason: 'Read-only until 1 Nov' },
      ),
    ).toMatchObject({ status: 'read-only' });
  });

  it('never renders a failed or forbidden load as empty (G5)', () => {
    const forbidden = toSectionState({
      status: 'error',
      data: undefined,
      error: new ApiError({ status: 403, message: 'x' }),
    });
    expect(forbidden.status).toBe('forbidden');
    expect(canSubmit(forbidden)).toBe(false);
    const disabled = toSectionState({
      status: 'error',
      data: undefined,
      error: new ApiError({ status: 403, code: 'FEATURE_DISABLED', message: 'x' }),
    });
    expect(disabled.status).toBe('feature-disabled');
    const plan = toSectionState({
      status: 'error',
      data: undefined,
      error: new ApiError({ status: 403, code: 'PLAN_FEATURE_REQUIRED', message: 'x' }),
    });
    expect(plan.status).toBe('plan-required');
    const failed = toSectionState({
      status: 'error',
      data: [1],
      error: new ApiError({ status: 500, message: 'x' }),
    });
    expect(failed).toMatchObject({ status: 'error', stale: [1] });
    expect(canSubmit(failed)).toBe(false);
  });
});
