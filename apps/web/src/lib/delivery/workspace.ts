import {
  ApiError,
  deliveryKeys,
  fetchDeliveryBands,
  fetchDeliveryBoard,
  fetchDeliveryDrivers,
  fetchDeliveryZones,
  formatMoney,
  formatTime,
  toPresentedError,
  type DeliveryStage,
  type PolicyClient,
} from '@ocopus/client-core';
import { vehicleLabel } from '@ocopus/domain/browser';
import { m } from '@ocopus/i18n/messages';
import type { QueryClient } from '@tanstack/svelte-query';
import { getContext, setContext } from 'svelte';
import type { DeliveryPage } from './access';
import type { DeliveryLive } from './live.svelte';

/**
 * Shared state for the Delivery workspace (delivery-brief §2): the page
 * facts, the client, the live room and the query options each tab builds
 * from, so the tab counts and the screens read the same data.
 */
export interface DeliveryWorkspace {
  readonly page: DeliveryPage;
  readonly client: PolicyClient;
  readonly live: DeliveryLive;
  readonly queryClient: QueryClient;
}

const KEY = Symbol('delivery-workspace');
export const setDeliveryWorkspace = (w: DeliveryWorkspace) => setContext(KEY, w);
export const getDeliveryWorkspace = () => getContext<DeliveryWorkspace>(KEY);

export function boardQuery(w: DeliveryWorkspace) {
  return {
    queryKey: deliveryKeys.board(w.page.businessId),
    queryFn: () => fetchDeliveryBoard(w.client, w.page.businessId),
    refetchInterval: () => w.live.poll(),
    refetchOnWindowFocus: true,
    enabled: w.page.access.read,
  };
}

export function driversQuery(w: DeliveryWorkspace) {
  return {
    queryKey: deliveryKeys.drivers(w.page.businessId),
    queryFn: () => fetchDeliveryDrivers(w.client, w.page.businessId),
    refetchOnWindowFocus: true,
    enabled: w.page.access.drivers.read,
  };
}

export function zonesQuery(w: DeliveryWorkspace) {
  return {
    queryKey: deliveryKeys.zones(w.page.businessId),
    queryFn: () => fetchDeliveryZones(w.client, w.page.businessId),
    refetchOnWindowFocus: true,
    enabled: w.page.access.zones.read,
  };
}

export function bandsQuery(w: DeliveryWorkspace) {
  return {
    queryKey: deliveryKeys.bands(w.page.businessId),
    queryFn: () => fetchDeliveryBands(w.client, w.page.businessId),
    refetchOnWindowFocus: true,
    enabled: w.page.access.bands.read,
  };
}

export const refreshBoard = (q: QueryClient, businessId: string) =>
  q.invalidateQueries({ queryKey: deliveryKeys.board(businessId) });
export const refreshDrivers = (q: QueryClient, businessId: string) =>
  q.invalidateQueries({ queryKey: deliveryKeys.drivers(businessId) });

// ── Words ──────────────────────────────────────────────────────────────

export function stageLabel(stage: DeliveryStage): string {
  switch (stage) {
    case 'needs_action':
      return m.dlv_stage_needs_action();
    case 'pending':
      return m.dlv_stage_pending();
    case 'assigned':
      return m.dlv_stage_assigned();
    case 'picked_up':
      return m.dlv_stage_picked_up();
    case 'in_transit':
      return m.dlv_stage_in_transit();
    default:
      return m.dlv_stage_done();
  }
}

/** A delivery status in words (status is never colour alone). */
export function statusLabel(status: string): string {
  switch (status) {
    case 'pending':
      return m.dlv_status_pending();
    case 'assigned':
      return m.dlv_status_assigned();
    case 'picked_up':
      return m.dlv_status_picked_up();
    case 'in_transit':
      return m.dlv_status_in_transit();
    case 'delivered':
      return m.dlv_status_delivered();
    case 'failed':
      return m.dlv_status_failed();
    case 'cancelled':
      return m.dlv_status_cancelled();
    default:
      return status;
  }
}

export function statusTone(status: string): 'neutral' | 'info' | 'warning' | 'success' | 'destructive' {
  switch (status) {
    case 'pending':
      return 'warning';
    case 'assigned':
    case 'picked_up':
    case 'in_transit':
      return 'info';
    case 'delivered':
      return 'success';
    case 'failed':
      return 'destructive';
    default:
      return 'neutral';
  }
}

const VEHICLE_WORDS: Record<string, () => string> = {
  motorcycle: m.dlv_vehicle_motorcycle,
  scooter: m.dlv_vehicle_scooter,
  bicycle: m.dlv_vehicle_bicycle,
  car: m.dlv_vehicle_car,
  van: m.dlv_vehicle_van,
};

/** A vehicle in the UI language; an unknown stored value as the domain names it. */
export function vehicleWord(value: string | null | undefined): string {
  if (!value) return '';
  return VEHICLE_WORDS[value]?.() ?? vehicleLabel(value);
}

export const money = (amount: string, currency: string) => formatMoney(amount, currency);

/** "8:10–8:25 pm" in the outlet's time zone; null without a window. */
export function etaWindow(from: string | null, to: string | null, timeZone: string): string | null {
  if (!from && !to) return null;
  const f = from ? formatTime(from, { timeZone }) : null;
  const t = to ? formatTime(to, { timeZone }) : null;
  if (f && t) return m.dlv_eta_window({ from: f, to: t });
  return f ?? t;
}

/** Copy for a failed delivery write; the server's sentence wins for 4xx. */
export function deliveryWriteMessage(failure: unknown): string {
  if (failure instanceof ApiError) {
    switch (failure.code) {
      case 'DELIVERY_INVALID_TRANSITION':
        return m.dlv_err_moved_on();
      case 'DELIVERY_ALREADY_ASSIGNED':
        return m.dlv_err_already_assigned();
      default:
        break;
    }
  }
  return toPresentedError(failure).message;
}

/** A Google Maps link to exactly this pin (brief §3.1). */
export const mapsLink = (at: { lat: number; lng: number }) =>
  `https://www.google.com/maps/search/?api=1&query=${at.lat},${at.lng}`;
