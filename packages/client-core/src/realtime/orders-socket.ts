import { io } from 'socket.io-client';
import { createSocketManager, type SocketLike, type SocketManager } from './socket-manager';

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
          withCredentials: true,
          autoConnect: false,
          transports: ['websocket', 'polling'],
          reconnectionDelayMax: 10_000,
        }) as unknown as SocketLike,
    });
    managers.set(origin, manager);
  }
  return manager;
}

/** Sign-out / identity switch: close every orders socket (FND-FR-57). */
export function disposeOrdersSockets(): void {
  for (const m of managers.values()) m.dispose();
  managers.clear();
}
