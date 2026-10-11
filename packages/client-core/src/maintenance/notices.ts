import { unwrap, type Schema } from '@ocopus/contract';
import type { PolicyClient } from '../http/clients';
import { readStored, writeStored, STORAGE_KEYS, type StorageAreas } from '../storage/registry';
import type { PlannedMaintenance } from './maintenance';

/**
 * The one banner slot in the tenant shell (public-display-tracking-brief
 * §6.4, platform admin phase C): a planned-maintenance notice (staff only,
 * D17) or a platform announcement, never both at once. Planned maintenance
 * wins: it says the POS is about to stop.
 */

export type ShellAnnouncement = Schema<'PublicAnnouncementDto'>;

export const platformNoticeKeys = {
  all: ['platform-notices'] as const,
  announcements: () => ['platform-notices', 'announcements'] as const,
  maintenance: () => ['platform-notices', 'maintenance'] as const,
};

/** Announcements for the signed-in staff user (targeted and not dismissed). */
export async function fetchActiveAnnouncements(
  client: PolicyClient,
): Promise<readonly ShellAnnouncement[]> {
  const r = await unwrap(client.api.GET('/api/v1/announcements/active'));
  return r.announcements;
}

/** Dismiss for this user, on every device (the server records it). */
export async function dismissAnnouncement(client: PolicyClient, id: string): Promise<void> {
  await unwrap(client.api.POST('/api/v1/announcements/{id}/dismiss', { params: { path: { id } } }));
}

export type NoticeTone = 'neutral' | 'warning' | 'destructive';

export type ShellNotice =
  | { readonly kind: 'maintenance'; readonly key: string; readonly planned: PlannedMaintenance }
  | {
      readonly kind: 'announcement';
      readonly key: string;
      readonly tone: NoticeTone;
      readonly announcement: ShellAnnouncement;
    };

/** info → quiet neutral; warning / maintenance → warning; critical → destructive. */
export function announcementTone(type: string): NoticeTone {
  if (type === 'critical') return 'destructive';
  if (type === 'warning' || type === 'maintenance') return 'warning';
  return 'neutral';
}

/** The dismissal key for a planned window: a new start time shows again. */
export const plannedNoticeKey = (p: PlannedMaintenance) => `maintenance:${p.startsAt}`;

/**
 * What the slot shows: the planned window unless this device dismissed that
 * window, else the first announcement still showing (the API already orders
 * pinned first, then newest, and drops ones this user dismissed).
 */
export function pickShellNotice(input: {
  planned: PlannedMaintenance | null;
  announcements: readonly ShellAnnouncement[] | null | undefined;
  dismissed: ReadonlySet<string>;
}): ShellNotice | null {
  const { planned, announcements, dismissed } = input;
  if (planned) {
    const key = plannedNoticeKey(planned);
    if (!dismissed.has(key)) return { kind: 'maintenance', key, planned };
  }
  for (const a of announcements ?? []) {
    const key = `announcement:${a.id}`;
    if (dismissed.has(key)) continue;
    return { kind: 'announcement', key, tone: announcementTone(a.type), announcement: a };
  }
  return null;
}

/** The planned-window keys this device dismissed (§6.4). */
export function readDismissedPlanned(areas: StorageAreas): string[] {
  const v = readStored<unknown>(areas, STORAGE_KEYS.plannedNoticeDismissed);
  return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];
}

/** Remember a dismissed window; keeps the last five. */
export function rememberDismissedPlanned(areas: StorageAreas, key: string): void {
  const next = [...readDismissedPlanned(areas).filter((k) => k !== key), key].slice(-5);
  writeStored(areas, STORAGE_KEYS.plannedNoticeDismissed, next);
}
