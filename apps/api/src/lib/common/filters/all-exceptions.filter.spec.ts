import {
  BadRequestException,
  ForbiddenException,
  type ArgumentsHost,
} from '@nestjs/common';
import { AllExceptionsFilter } from './all-exceptions.filter';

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
