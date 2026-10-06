import { createCustomerAuthRequestMiddleware } from './customer-auth-request.middleware';
import { getCustomerOtpContext } from './customer-otp-context';

describe('createCustomerAuthRequestMiddleware', () => {
  const originalFrontend = process.env.FRONTEND_URL;
  const originalBase = process.env.CUSTOMER_AUTH_BASE_URL;

  let middleware: ReturnType<typeof createCustomerAuthRequestMiddleware>;
  let next: jest.Mock;
  let res: { status: jest.Mock; json: jest.Mock };

  beforeEach(() => {
    process.env.FRONTEND_URL =
      'http://localhost:5173,https://frontend.example.com';
    process.env.CUSTOMER_AUTH_BASE_URL = 'https://backend.example.com';
    middleware = createCustomerAuthRequestMiddleware();
    next = jest.fn();
    res = { status: jest.fn(), json: jest.fn() };
    res.status.mockReturnValue(res);
  });

  afterAll(() => {
    if (originalFrontend === undefined) delete process.env.FRONTEND_URL;
    else process.env.FRONTEND_URL = originalFrontend;
    if (originalBase === undefined) delete process.env.CUSTOMER_AUTH_BASE_URL;
    else process.env.CUSTOMER_AUTH_BASE_URL = originalBase;
  });

  const call = (req: any) => middleware(req, res as any, next as any);

  const otpRequest = (overrides: any = {}) => ({
    method: 'POST',
    path: '/phone-number/send-otp',
    headers: {},
    socket: { remoteAddress: '203.0.113.9' },
    ...overrides,
  });

  it('rejects a mutating request from an untrusted origin', () => {
    call(otpRequest({ headers: { origin: 'https://evil.example.com' } }));

    expect(res.status).toHaveBeenCalledWith(403);
    expect(res.json).toHaveBeenCalledWith({
      message: 'Invalid origin',
      code: 'INVALID_ORIGIN',
    });
    expect(next).not.toHaveBeenCalled();
  });

  it('allows each configured frontend origin', () => {
    for (const origin of [
      'http://localhost:5173',
      'https://frontend.example.com',
      'https://backend.example.com',
    ]) {
      next.mockClear();
      call(otpRequest({ headers: { origin } }));
      expect(next).toHaveBeenCalled();
    }
  });

  it('tolerates a trailing slash on the Origin header', () => {
    call(otpRequest({ headers: { origin: 'https://frontend.example.com/' } }));
    expect(next).toHaveBeenCalled();
  });

  it('allows a missing Origin so non-browser clients keep working', () => {
    call(otpRequest());
    expect(next).toHaveBeenCalled();
    expect(res.status).not.toHaveBeenCalled();
  });

  it('does not origin-check safe methods', () => {
    call(
      otpRequest({
        method: 'GET',
        headers: { origin: 'https://evil.example.com' },
      }),
    );
    expect(next).toHaveBeenCalled();
  });

  it('exposes the resolved client IP to the sendOTP callback', () => {
    let seen: string | null | undefined = 'unset';
    next.mockImplementation(() => {
      seen = getCustomerOtpContext()?.ip;
    });

    call(otpRequest({ ip: '198.51.100.7' }));

    expect(seen).toBe('198.51.100.7');
  });

  it('ignores a client-sent CF-Connecting-IP unless explicitly trusted', () => {
    let seen: string | null | undefined = 'unset';
    next.mockImplementation(() => {
      seen = getCustomerOtpContext()?.ip;
    });

    call(otpRequest({ headers: { 'cf-connecting-ip': '6.6.6.6' } }));

    expect(seen).toBe('203.0.113.9');
  });

  it('reports a null IP for loopback so the limiter skips its IP dimension', () => {
    let seen: string | null | undefined = 'unset';
    next.mockImplementation(() => {
      seen = getCustomerOtpContext()?.ip;
    });

    call(otpRequest({ socket: { remoteAddress: '127.0.0.1' } }));

    expect(seen).toBeNull();
  });

  it('leaves no context behind once the request completes', () => {
    call(otpRequest());
    expect(getCustomerOtpContext()).toBeUndefined();
  });
});
