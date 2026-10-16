/**
 * `@ocopus/capacitor-hub` (NAT-13, offline-write-brief §10, §11): the Android
 * staff app's side of the outlet LAN hub, the twin of the Windows app's
 * `hub_client_*` Tauri commands. Android is only ever a client (a till, a
 * captain tablet or a kitchen screen); only a shared Windows device can be
 * the hub.
 *
 * - **Find it**: `NsdManager` browse of `_luna-hub._tcp` (the TXT `did` must
 *   name the hub), then the last address that worked, then the address a
 *   person typed in Settings › Devices. Private IPv4 addresses only.
 * - **Trust it**: the hub and its key come from `devices/keys`, read natively
 *   with the device's session from the API origin pinned in the APK (never
 *   from the page). HTTPS + WebSocket over TLS 1.3 accept exactly the hub's
 *   registered public key; no CA (system or user-installed) counts. Then
 *   `hello` must name the expected hub and business.
 * - **Sign**: every request carries the TAURI-03 device headers, signed with
 *   the Android Keystore device key.
 *
 * Errors reject with a `code`: `HUB_BAD_CALL`, `HUB_BAD_ADDRESS`,
 * `HUB_UNSUPPORTED` (Android below 10: no TLS 1.3), `HUB_NOT_PAIRED`,
 * `HUB_NO_API`, `HUB_TRUST_UNAVAILABLE`, `HUB_UNTRUSTED`, `HUB_UNREACHABLE`.
 */

/** This device's link to the hub (`HubClientStatus` in the web app). */
export interface HubLinkStatus {
  state: 'none' | 'self' | 'searching' | 'connected';
  hubDeviceId: string | null;
  address: string | null;
  source: 'mdns' | 'last' | 'typed' | null;
}

/** A hub answer: the HTTP status and the body as text. */
export interface HubReply {
  status: number;
  body: string;
}

export interface OcopusHubPlugin {
  /** Follow the business's hub (a no-op `none` with no hub designated). */
  clientStart(options: { businessId: string }): Promise<HubLinkStatus>;
  clientStop(): Promise<void>;
  clientStatus(): Promise<HubLinkStatus>;
  /**
   * Hand an outbox batch (`{ commands }`, the stored bytes) to `POST /hub/v1/commands`.
   * `send`, `label` and `read` act only on the link of the business they name
   * (`HUB_UNREACHABLE` for any other).
   */
  send(options: { businessId: string; body: string }): Promise<HubReply>;
  /** LAN-02: the next outlet call label (`H12`) while the hub is authority, else null. */
  label(options: { businessId: string; day: string }): Promise<{ label: string | null }>;
  /** LAN-02: `/hub/v1/state` (`since` null) or `/hub/v1/changes?since=`. */
  read(options: { businessId: string; since: number | null }): Promise<HubReply>;
  /** The hub PC's address a person typed (`192.168.1.20`), or null to clear it. */
  setAddress(options: { businessId: string; address: string | null }): Promise<void>;

  /** Every hub WebSocket event, as JSON text (`HubEvent`). */
  addListener(
    eventName: 'hubEvent',
    listener: (event: { json: string }) => void,
  ): Promise<{ remove: () => Promise<void> }>;
  /** The link changed (searching, connected, none). */
  addListener(
    eventName: 'hubStatus',
    listener: (status: HubLinkStatus) => void,
  ): Promise<{ remove: () => Promise<void> }>;
}
