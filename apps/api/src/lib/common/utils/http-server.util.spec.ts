import {
  DEFAULT_KEEP_ALIVE_TIMEOUT_MS,
  configureKeepAlive,
  resolveKeepAliveTimeoutMs,
} from './http-server.util';

describe('resolveKeepAliveTimeoutMs', () => {
  it('outlasts the common proxy idle timeouts by default', () => {
    expect(resolveKeepAliveTimeoutMs(undefined)).toBe(
      DEFAULT_KEEP_ALIVE_TIMEOUT_MS,
    );
    // Traefik keeps idle upstream connections 90 s, AWS ALB 60 s.
    expect(DEFAULT_KEEP_ALIVE_TIMEOUT_MS).toBeGreaterThan(90_000);
  });

  it('takes a positive integer from the env, else the default', () => {
    expect(resolveKeepAliveTimeoutMs('120000')).toBe(120_000);
    for (const bad of ['', ' ', '0', '-5', '1.5', 'soon']) {
      expect(resolveKeepAliveTimeoutMs(bad)).toBe(
        DEFAULT_KEEP_ALIVE_TIMEOUT_MS,
      );
    }
  });
});

describe('configureKeepAlive', () => {
  it('sets the timeout and keeps headersTimeout above it', () => {
    const server = { keepAliveTimeout: 5_000, headersTimeout: 60_000 };
    configureKeepAlive(server, 95_000);
    expect(server.keepAliveTimeout).toBe(95_000);
    expect(server.headersTimeout).toBe(96_000);
  });

  it('leaves a longer headersTimeout alone', () => {
    const server = { keepAliveTimeout: 5_000, headersTimeout: 200_000 };
    configureKeepAlive(server, 95_000);
    expect(server.headersTimeout).toBe(200_000);
  });
});
