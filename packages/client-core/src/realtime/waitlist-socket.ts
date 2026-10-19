import { io } from 'socket.io-client';
import { createSocketManager, type SocketLike, type SocketManager } from './socket-manager';
import { staffSocketAuthOptions } from './socket-auth';
import { registerSessionDisposer } from './session-disposers';

/**
 * The `/waitlist` namespace (00 §9.1; PRD 05 TBL-FR-32): the same ref-counted
 * manager as `/orders`, one connection per origin per tab, joined with
 * `join:business` and acknowledged by `joined` / `error {code}`.
 */
const managers = new Map<string, SocketManager>();

export function waitlistSocketManager(apiBase: string): SocketManager {
  const origin = apiBase || (typeof location === 'undefined' ? '' : location.origin);
  let manager = managers.get(origin);
  if (!manager) {
    manager = createSocketManager({
      create: () =>
        io(`${origin}/waitlist`, {
          // The session cookie, or the SPA build's bearer handshake (TAURI-02).
          ...staffSocketAuthOptions(),
          autoConnect: false,
          transports: ['websocket', 'polling'],
          reconnectionDelayMax: 10_000,
        }) as unknown as SocketLike,
    });
    managers.set(origin, manager);
    registerSessionDisposer('waitlist-sockets', disposeWaitlistSockets);
  }
  return manager;
}

/** Sign-out / identity switch: close every waitlist socket (FND-FR-57). */
export function disposeWaitlistSockets(): void {
  for (const m of managers.values()) m.dispose();
  managers.clear();
}
