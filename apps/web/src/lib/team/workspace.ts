import {
  dateKey,
  fetchClockHistory,
  fetchInvitations,
  fetchMember,
  fetchOnDuty,
  fetchPermissionTree,
  fetchPinStatus,
  fetchTeamStats,
  fetchWholeTeam,
  teamKeys,
  type ClockHistoryFilters,
  type PolicyClient,
} from '@ocopus/client-core';
import type { QueryClient } from '@tanstack/svelte-query';
import { getContext, setContext } from 'svelte';
import type { TeamPage } from './access';

/**
 * Shared state for the Team workspace (team-brief §4): the page facts, the
 * client and the query options every tab builds from, so the header counts,
 * the member list and the sheet read the same data. No sockets in this
 * domain: every mutation patches from its response and refetches the team
 * views; the on-duty figures poll every 60 s while visible (§10).
 */
export interface TeamWorkspace {
  readonly page: TeamPage;
  readonly client: PolicyClient;
  /** Business-timezone date key for today. */
  today(): string;
  /** Open the invite dialog (the header's Invite button, `I`). */
  openInvite(): void;
}

const KEY = Symbol('team-workspace');
export const setTeamWorkspace = (w: TeamWorkspace) => setContext(KEY, w);
export const getTeamWorkspace = () => getContext<TeamWorkspace>(KEY);

export const businessToday = (timeZone: string, now = Date.now()) => dateKey(now, { timeZone });

export const ON_DUTY_POLL_MS = 60_000;

export function teamListQuery(w: TeamWorkspace) {
  return {
    queryKey: teamKeys.list(w.page.businessId),
    queryFn: () => fetchWholeTeam(w.client, w.page.businessId),
    refetchOnWindowFocus: true,
    enabled: w.page.access.read,
  };
}

export function teamStatsQuery(w: TeamWorkspace) {
  return {
    queryKey: teamKeys.stats(w.page.businessId),
    queryFn: () => fetchTeamStats(w.client, w.page.businessId),
    refetchOnWindowFocus: true,
    enabled: w.page.access.stats,
  };
}

export function onDutyQuery(w: TeamWorkspace) {
  return {
    queryKey: teamKeys.onDuty(w.page.businessId),
    queryFn: () => fetchOnDuty(w.client, w.page.businessId),
    refetchInterval: ON_DUTY_POLL_MS,
    refetchOnWindowFocus: true,
    enabled: w.page.access.onDuty,
  };
}

export function invitationsQuery(w: TeamWorkspace) {
  return {
    queryKey: teamKeys.invitations(w.page.businessId),
    queryFn: () => fetchInvitations(w.client, w.page.businessId, 'pending'),
    refetchOnWindowFocus: true,
    enabled: w.page.access.invitations,
  };
}

export function permissionTreeQuery(w: TeamWorkspace) {
  return {
    queryKey: teamKeys.permissionTree(w.page.businessId),
    queryFn: () => fetchPermissionTree(w.client, w.page.businessId),
    staleTime: 5 * 60_000,
    enabled: w.page.access.permissionTree,
  };
}

export function memberQuery(w: TeamWorkspace, id: string | null) {
  return {
    queryKey: teamKeys.member(w.page.businessId, id ?? ''),
    queryFn: () => fetchMember(w.client, w.page.businessId, id ?? ''),
    enabled: w.page.access.read && !!id,
  };
}

export function pinStatusQuery(w: TeamWorkspace, enabled: boolean) {
  return {
    queryKey: teamKeys.pinStatus(w.page.businessId),
    queryFn: () => fetchPinStatus(w.client, w.page.businessId),
    enabled: w.page.access.pinStatus && enabled,
  };
}

export function clockHistoryQuery(w: TeamWorkspace, filters: ClockHistoryFilters, enabled = true) {
  return {
    queryKey: teamKeys.clockHistory(w.page.businessId, filters),
    queryFn: () => fetchClockHistory(w.client, w.page.businessId, filters),
    refetchOnWindowFocus: true,
    enabled: w.page.access.attendance && enabled,
  };
}

/** After any team write: refetch every team view (TEAM-FR-07). */
export async function refreshTeam(queryClient: QueryClient, businessId: string): Promise<void> {
  await Promise.all([
    queryClient.invalidateQueries({ queryKey: teamKeys.all(businessId) }),
    queryClient.invalidateQueries({ queryKey: teamKeys.clock(businessId) }),
  ]);
}
