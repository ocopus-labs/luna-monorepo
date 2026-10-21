import {
  BadRequestException,
  ForbiddenException,
  ServiceUnavailableException,
  type ArgumentsHost,
} from '@nestjs/common';
import { AllExceptionsFilter } from './all-exceptions.filter';
import type { ServerErrorReport } from './server-error-report';

function run(exception: unknown) {
  const json = jest.fn();
  const res = { status: jest.fn(() => ({ json })) };
  const host = {
    switchToHttp: () => ({ getResponse: () => res }),
  } as unknown as ArgumentsHost;
  new AllExceptionsFilter().catch(exception, host);
  return json.mock.calls[0][0] as Record<string, unknown>;
}

describe('AllExceptionsFilter — code and details', () => {
  it('passes `details` through alongside a code', () => {
    const body = run(
      new ForbiddenException({
        code: 'ROLE_REQUIRED',
        message: 'nope',
        details: { requiredRoles: ['manager'] },
      }),
    );
    expect(body).toEqual({
      statusCode: 403,
      message: ['nope'],
      error: 'FORBIDDEN',
      code: 'ROLE_REQUIRED',
      details: { requiredRoles: ['manager'] },
    });
  });

  it('drops `details` when there is no code', () => {
    const body = run(
      new BadRequestException({ message: 'x', details: { secret: 1 } }),
    );
    expect(body).not.toHaveProperty('details');
    expect(body).not.toHaveProperty('code');
  });

  it('never exposes internals of a 500', () => {
    const body = run(new Error('db password is hunter2'));
    expect(body).toEqual({
      statusCode: 500,
      message: ['Internal server error'],
      error: 'Internal Server Error',
    });
  });
});

describe('AllExceptionsFilter — server error sink (PostHog plan §1.7)', () => {
  const req = {
    method: 'POST',
    baseUrl: '',
    route: { path: '/api/v1/business/:businessId/orders' },
    originalUrl: '/api/v1/business/b1/orders?phone=9876543210',
    url: '/api/v1/business/b1/orders?phone=9876543210',
    params: { businessId: 'b1' },
    query: { phone: '9876543210' },
    body: { customerName: 'Asha', phone: '9876543210' },
    headers: { cookie: 'session=secret', authorization: 'Bearer t' },
    user: { id: 'user-1', email: 'asha@example.com' },
    businessUser: { role: 'manager', permissions: [] },
  };

  function hostFor(request: unknown) {
    const json = jest.fn<void, [Record<string, unknown>]>();
    const res = { status: jest.fn(() => ({ json })) };
    const host = {
      getType: () => 'http',
      switchToHttp: () => ({
        getResponse: () => res,
        getRequest: () => request,
      }),
    } as unknown as ArgumentsHost;
    return { host, json };
  }

  function runWithSink(exception: unknown, request: unknown = req) {
    const { host, json } = hostFor(request);
    const sink = { reportServerError: jest.fn<void, [ServerErrorReport]>() };
    new AllExceptionsFilter(sink).catch(exception, host);
    return { sink, body: json.mock.calls[0][0] };
  }

  it('reports a 5xx with a redacted message, the route template and nothing from the request', () => {
    const err = new Error(
      'Unique constraint failed for asha@example.com phone 98765 43210 value "Asha Rao"\n  { data: { customerName: Asha } }',
    );
    const { sink, body } = runWithSink(err);
    expect(body.statusCode).toBe(500);
    expect(sink.reportServerError).toHaveBeenCalledTimes(1);
    const report = sink.reportServerError.mock.calls[0][0];
    expect(report).toMatchObject({
      name: 'Error',
      message:
        'Unique constraint failed for [email] phone [number] value [value]',
      status: 500,
      method: 'POST',
      route: '/api/v1/business/:businessId/orders',
      businessId: 'b1',
    });
    expect(report.frames.length).toBeGreaterThan(0);
    expect(report.frames.every((f: string) => f.startsWith('at '))).toBe(true);
    const wire = JSON.stringify(report);
    for (const leak of [
      'Asha',
      '9876543210',
      'asha@example.com',
      'secret',
      'Bearer',
      'user-1',
      '?phone',
      'customerName',
    ]) {
      expect(wire).not.toContain(leak);
    }
  });

  it('reports a thrown 5xx HttpException too', () => {
    const { sink } = runWithSink(new ServiceUnavailableException('down'));
    expect(sink.reportServerError.mock.calls[0][0]).toMatchObject({
      status: 503,
      name: 'ServiceUnavailableException',
    });
  });

  it('never reports a 4xx', () => {
    const { sink } = runWithSink(new BadRequestException('bad'));
    expect(sink.reportServerError).not.toHaveBeenCalled();
    const { sink: s2 } = runWithSink(
      new ForbiddenException({ code: 'ROLE_REQUIRED', message: 'no' }),
    );
    expect(s2.reportServerError).not.toHaveBeenCalled();
  });

  it('names no business without a verified membership, and no route when unmatched', () => {
    const { sink } = runWithSink(new Error('x'), {
      method: 'GET',
      params: { businessId: 'b9' },
    });
    expect(sink.reportServerError.mock.calls[0][0]).toMatchObject({
      businessId: null,
      route: 'unmatched',
    });
  });

  it('still answers the 500 when the sink throws', () => {
    const { host, json } = hostFor(req);
    const sink = {
      reportServerError: jest.fn(() => {
        throw new Error('sink');
      }),
    };
    expect(() =>
      new AllExceptionsFilter(sink).catch(new Error('x'), host),
    ).not.toThrow();
    expect(json).toHaveBeenCalledWith(
      expect.objectContaining({ statusCode: 500 }),
    );
  });
});
