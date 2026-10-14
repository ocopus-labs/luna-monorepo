import { businessSignalHandlers, ordersSocketManager } from '@ocopus/client-core';
import { useQueryClient, useRoom } from '@ocopus/client-core/svelte';
import { toast } from '@ocopus/ui';
import { browser } from '$app/environment';
import { invalidate } from '$app/navigation';
import { publicEnv } from '$lib/env';

/**
 * The tenant shell's hold on the business room (FND-FR-57, -63;
 * read-layer-brief §5.1): it lives as long as the business is open, so
 * leaving the KDS or the till never drops these signals.
 *
 * - `menu:published` / `catalog:changed` (BE-READ-02): the menu and catalog
 *   queries refetch (coalesced 250 ms), so a price edited on one device
 *   reaches every open till without a reload; the till re-resolves its cart
 *   against the new menu by itself.
 * - `subscription:plan_changed`: the business context and capability set
 *   reload (nav and access update in place) and the change is announced.
 *
 * The room is the business's own (`business:<id>`, membership checked by
 * the server at join); a payload naming another business is ignored.
 */
export function useBusinessSignals(
  businessId: () => string | null,
  slug: () => string | null,
): void {
  const queryClient = useQueryClient();
  const signals = businessSignalHandlers({
    queryClient,
    businessId,
    onPlanChanged: () => {
      const s = slug();
      if (s) void invalidate(`app:business-context:${s}`);
      toast.info('Plan updated', {
        description: 'Features on this business now follow the new plan.',
      });
    },
  });

  useRoom(
    () =>
      browser && businessId() ? ordersSocketManager(publicEnv().PUBLIC_API_BASE ?? '') : null,
    () => {
      const id = businessId();
      return id ? { kind: 'business', id } : null;
    },
    () => signals.handlers,
  );

  $effect(() => () => signals.dispose());
}
