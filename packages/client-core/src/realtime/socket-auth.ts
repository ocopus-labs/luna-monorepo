/**
 * How staff sockets authenticate. The web build sends the session cookie
 * (`withCredentials`); the SPA build, which has no cookie, installs a provider
 * that returns the device-bound bearer `auth` (token + device signature,
 * TAURI-03) for every (re)connect, so each handshake carries a fresh
 * signature.
 */
export type SocketAuthProvider = () => Promise<Record<string, unknown> | null>;

let provider: SocketAuthProvider | null = null;

/** Install (or with null, remove) the bearer handshake provider. */
export function setSocketAuthProvider(next: SocketAuthProvider | null): void {
  provider = next;
}

/** The socket.io-client options for a staff socket under the current mode. */
export function staffSocketAuthOptions(): {
  withCredentials: boolean;
  auth?: (cb: (data: object) => void) => void;
} {
  const current = provider;
  if (!current) return { withCredentials: true };
  return {
    withCredentials: false,
    auth: (cb) => {
      current().then(
        (data) => cb(data ?? {}),
        () => cb({}),
      );
    },
  };
}
