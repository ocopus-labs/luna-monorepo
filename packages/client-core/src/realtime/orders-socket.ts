import { io } from 'socket.io-client';
import { createSocketManager, type SocketLike, type SocketManager } from './socket-manager';
import { staffSocketAuthOptions } from './socket-auth';
import { registerSessionDisposer } from './session-disposers';

/**
 * The `/orders` namespace (00 §9.1). The browser connects to the API origin
 * (`PUBLIC_API_BASE`, or the page origin when it's empty: the dev server and
 * the production reverse proxy forward `/socket.io`), sending the staff
 * session cookie. One manager per origin per tab.
 */
const managers = new Map<string, SocketManager>();

export function ordersSocketManager(apiBase: string): SocketManager {
  const origin = apiBase || (typeof location === 'undefined' ? '' : location.origin);
  let manager = managers.get(origin);
  if (!manager) {
    manager = createSocketManager({
      create: () =>
        io(`${origin}/orders`, {
          // The session cookie, or the SPA build's bearer handshake (TAURI-02).
          ...staffSocketAuthOptions(),
          autoConnect: false,
          transports: ['websocket', 'polling'],
          reconnectionDelayMax: 10_000,
        }) as unknown as SocketLike,
    });
    managers.set(origin, manager);
    registerSessionDisposer('orders-sockets', disposeOrdersSockets);
  }
  return manager;
}

const publicManagers = new Map<string, SocketManager>();

/**
 * The `/orders` namespace for an anonymous public screen (the order board):
 * no cookies, so the room join is judged as any passer-by's would be
 * (BE-PUB-01), and its own connection, separate from a staff tab's.
 */
export function publicOrdersSocketManager(apiBase: string): SocketManager {
  const origin = apiBase || (typeof location === 'undefined' ? '' : location.origin);
  let manager = publicManagers.get(origin);
  if (!manager) {
    manager = createSocketManager({
      create: () =>
        io(`${origin}/orders`, {
          withCredentials: false,
          autoConnect: false,
          transports: ['websocket', 'polling'],
          reconnectionDelayMax: 10_000,
        }) as unknown as SocketLike,
    });
    publicManagers.set(origin, manager);
  }
  return manager;
}

/** Sign-out / identity switch: close every orders socket (FND-FR-57). */
export function disposeOrdersSockets(): void {
  for (const m of managers.values()) m.dispose();
  managers.clear();
}
