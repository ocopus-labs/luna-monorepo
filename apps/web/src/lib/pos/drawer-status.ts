import { fetchDrawerStatus, financeKeys, type PolicyClient } from '@ocopus/client-core';

/** What the till knows about the cash drawer (CQ-3). */
export interface DrawerStatus {
  readonly open: boolean;
  readonly required: boolean;
}

/**
 * CQ-3: the till's drawer read (`GET …/cash-drawer/status`). Refreshed on
 * focus and every minute while the till is open, and at once after an open
 * or close (its key sits under `financeKeys.drawer`). Kept in memory only:
 * offline the till warns from the last answer it had.
 */
export function drawerStatusQuery(client: PolicyClient, businessId: string, enabled: boolean) {
  return {
    queryKey: financeKeys.drawerStatus(businessId),
    queryFn: (): Promise<DrawerStatus> => fetchDrawerStatus(client, businessId),
    enabled,
    staleTime: 30_000,
    refetchInterval: 60_000,
    refetchOnWindowFocus: true,
  };
}

/**
 * The till's "Drawer not open" banner: cash is a tender on this bill, the
 * business needs a drawer for cash and none is open. Unknown (not loaded,
 * or the read failed) says nothing: the server still refuses the cash, and
 * the payment screen then offers to open the drawer in place.
 */
export function drawerBannerShown(p: {
  status: DrawerStatus | null | undefined;
  cashOffered: boolean;
  online: boolean;
}): boolean {
  return !!p.status && p.online && p.cashOffered && p.status.required && !p.status.open;
}
