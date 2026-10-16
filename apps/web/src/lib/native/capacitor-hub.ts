import { OcopusHub } from '@ocopus/capacitor-hub';
import type { HubBridge, HubClientStatus, HubEvent } from '$lib/hub/types';

/** Android is never the hub: only a shared Windows device can be designated. */
function notHere(): Promise<never> {
  return Promise.reject(
    Object.assign(new Error('Only a Windows PC can be the hub.'), { code: 'HUB_UNSUPPORTED' }),
  );
}

/** A hub event's JSON text → the event, or null for anything malformed. */
export function parseHubEvent(json: unknown): HubEvent | null {
  if (typeof json !== 'string') return null;
  try {
    const event = JSON.parse(json) as { type?: unknown } | null;
    return event && typeof event.type === 'string' ? (event as HubEvent) : null;
  } catch {
    return null;
  }
}

/**
 * The outlet LAN hub in the Android app (NAT-13, offline-write-brief §11):
 * the same `HubBridge` the Windows app gets from its Tauri commands, over
 * `@ocopus/capacitor-hub`. Discovery (`NsdManager`), the pinned TLS, the
 * device-key signatures and the WebSocket stay in Kotlin; the page starts,
 * stops and reads the link and hands it outbox batches. Loaded with a
 * dynamic `import()` only in the Android app.
 *
 * A plain object over the plugin: never hand the Capacitor proxy itself
 * through a promise (awaiting it calls `.then` on the proxy).
 */
export function hubBridge(): HubBridge {
  // The business this bridge follows: the plugin acts only on that link.
  let business: string | null = null;
  const following = (): string => {
    if (!business) {
      throw Object.assign(new Error('No hub connection.'), { code: 'HUB_UNREACHABLE' });
    }
    return business;
  };
  return {
    serveStart: notHere,
    serveStop: async () => undefined,
    serveStatus: async () => null,
    clientStart: (businessId) => {
      business = businessId;
      return OcopusHub.clientStart({ businessId });
    },
    clientStop: () => {
      business = null;
      return OcopusHub.clientStop();
    },
    clientStatus: () => OcopusHub.clientStatus(),
    send: async (body) => OcopusHub.send({ businessId: following(), body }),
    setAddress: (businessId, address) => OcopusHub.setAddress({ businessId, address }),
    label: async (day) => (await OcopusHub.label({ businessId: following(), day })).label,
    read: async (since) => OcopusHub.read({ businessId: following(), since: since ?? null }),
    onEvent: async (handler) => {
      const sub = await OcopusHub.addListener('hubEvent', ({ json }) => {
        const event = parseHubEvent(json);
        if (event) handler(event);
      });
      return () => void sub.remove();
    },
    onStatus: async (handler) => {
      const sub = await OcopusHub.addListener('hubStatus', (status) =>
        handler(status as HubClientStatus),
      );
      return () => void sub.remove();
    },
  };
}
