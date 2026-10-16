import type { ReducerContext } from '@ocopus/domain/browser';
import type { NativeStoreBridge } from '../local/native-sql';
import type { DeviceKey } from '../native/stores';
import { createEchoSuppressor, type EchoSuppressor } from './echo';
import {
  createOutbox,
  type CaptureInput,
  type CaptureResult,
  type Outbox,
  type OutboxClock,
  type OutboxOptions,
} from './outbox';
import {
  createReplayer,
  type OutboxStatusSnapshot,
  type Readable,
  type Replayer,
  type ReplayerOptions,
  type SyncTransport,
} from './replayer';
import { createOutboxStore } from './store';

/**
 * The outbox wired up for one shared device and business (what OFF-04's POS
 * and KDS call): one store over the native bridge, the capture side, exactly
 * one replayer, and echo suppression fed by the replayer's answers.
 *
 * - `capture(input)` records and returns at once; the replayer sends right
 *   after (online: one batch round trip, §3.8 default 7; offline: when the
 *   network returns).
 * - `status` is a Svelte-compatible store for the indicator and sync sheet.
 * - `echo.filter(changes)` / `echo.isEcho(payload)` drop the device's own
 *   writes from change-feed and socket refetches.
 *
 * Only for the native shells on a shared device (W11): the caller checks the
 * shell and device kind; this needs a native store bridge and the device key.
 */
export interface OutboxRuntimeOptions {
  readonly bridge: NativeStoreBridge;
  readonly businessId: string;
  readonly deviceId: string;
  readonly deviceKey: DeviceKey;
  readonly transport: SyncTransport;
  readonly context: () => ReducerContext | Promise<ReducerContext>;
  readonly clock?: OutboxClock;
  readonly refs?: () => { deviceCode: string | null; day: string } | null;
  readonly capsFor?: OutboxOptions['capsFor'];
  /** LAN-02: the hub's outlet-wide call label while it is authority. */
  readonly hubCallLabel?: OutboxOptions['hubCallLabel'];
  readonly replayer?: Partial<Omit<ReplayerOptions, 'store' | 'outbox' | 'transport'>>;
}

export interface OutboxRuntime {
  readonly outbox: Outbox;
  readonly replayer: Replayer;
  readonly echo: EchoSuppressor;
  readonly status: Readable<OutboxStatusSnapshot>;
  capture(input: CaptureInput): Promise<CaptureResult>;
  dispose(): void;
}

export function createOutboxRuntime(opts: OutboxRuntimeOptions): OutboxRuntime {
  const store = createOutboxStore(opts.bridge, opts.deviceId);
  const echo = createEchoSuppressor({
    skewMs: () => opts.clock?.status().skewMs ?? 0,
    ...(opts.replayer?.now && { now: opts.replayer.now }),
  });
  let replayer: Replayer | null = null;
  const outbox = createOutbox({
    store,
    businessId: opts.businessId,
    deviceId: opts.deviceId,
    deviceKey: opts.deviceKey,
    context: opts.context,
    ...(opts.clock && { clock: opts.clock }),
    ...(opts.refs && { refs: opts.refs }),
    ...(opts.capsFor && { capsFor: opts.capsFor }),
    ...(opts.hubCallLabel && { hubCallLabel: opts.hubCallLabel }),
    onCaptured: () => void replayer?.kick(),
  });
  replayer = createReplayer({
    ...opts.replayer,
    store,
    outbox,
    transport: opts.transport,
    onSynced: (e) => {
      echo.noteSynced(e);
      opts.replayer?.onSynced?.(e);
    },
  });
  void replayer.kick();
  return {
    outbox,
    replayer,
    echo,
    status: replayer.status,
    capture: (input) => outbox.capture(input),
    dispose: () => replayer?.dispose(),
  };
}
