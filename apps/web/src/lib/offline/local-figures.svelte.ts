import {
  NO_LOCAL_FIGURES,
  dateKey,
  localDayFigures,
  type LocalDayFigures,
  type LocalOrderView,
} from '@ocopus/client-core';
import { offlineOutbox } from './outbox.svelte';

/**
 * This device's unsent work for today, live (OFF-04b, offline-write-brief
 * §12.6): re-read from the outbox's local orders whenever a command is
 * captured or a sync answer lands (`offlineOutbox.version`), so the
 * dashboard, Owner home and the orders list move the moment a sale is taken
 * offline, and fall back to the server's figures once it syncs.
 *
 * Empty unless this device keeps an outbox for the business (a shared till,
 * or an owner's or manager's own device in the apps).
 */
export function useLocalFigures(
  businessId: () => string,
  timeZone: () => string,
): {
  readonly current: LocalDayFigures;
  readonly views: readonly LocalOrderView[];
  readonly day: string;
} {
  let views = $state.raw<LocalOrderView[]>([]);
  $effect(() => {
    void offlineOutbox.version;
    const id = businessId();
    if (!id || !offlineOutbox.runtime || offlineOutbox.businessId !== id) {
      views = [];
      return;
    }
    let cancelled = false;
    void offlineOutbox.openOrders().then((list) => {
      if (!cancelled) views = list;
    });
    return () => {
      cancelled = true;
    };
  });
  // The business day moves at midnight in the outlet's time zone.
  let tick = $state(0);
  $effect(() => {
    const timer = setInterval(() => (tick += 1), 60_000);
    return () => clearInterval(timer);
  });
  const day = $derived.by(() => {
    void tick;
    return dateKey(Date.now(), { timeZone: timeZone() });
  });
  const current = $derived(
    views.length ? localDayFigures(views, { day, timeZone: timeZone() }) : NO_LOCAL_FIGURES,
  );
  return {
    get current() {
      return current;
    },
    get views() {
      return views;
    },
    get day() {
      return day;
    },
  };
}
