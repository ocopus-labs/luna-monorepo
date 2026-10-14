import type { SettingsChangedPayload } from '@ocopus/domain';

/**
 * In-process event (BE-READ-03, read-layer-brief §5.1): a versioned settings
 * save committed. The order gateway relays it to the business room as
 * `settings:changed {businessId, versions, sections}` so other devices reload
 * the context (and the till its tender list) without waiting for a refetch.
 * Section names and version numbers only: never a setting's value.
 */
export const SETTINGS_CHANGED_EVENT = 'settings.changed';

export class SettingsChangedEvent implements SettingsChangedPayload {
  constructor(
    public readonly businessId: string,
    public readonly versions: Readonly<Record<string, number>>,
    public readonly sections: readonly string[],
  ) {}
}

interface Emitter {
  emit(event: string, payload: unknown): unknown;
}

/** Only the numeric section versions of a settings blob (`settings.versions`). */
export function settingsVersionsOf(settings: unknown): Record<string, number> {
  const versions = (settings as { versions?: unknown } | null | undefined)
    ?.versions;
  const out: Record<string, number> = {};
  if (!versions || typeof versions !== 'object' || Array.isArray(versions)) {
    return out;
  }
  for (const [k, v] of Object.entries(versions as Record<string, unknown>)) {
    if (typeof v === 'number' && Number.isFinite(v)) out[k] = v;
  }
  return out;
}

/**
 * Fire-and-forget after commit (call it once the settings write resolved);
 * never throws, skips an empty section list.
 */
export function emitSettingsChanged(
  emitter: Emitter | undefined,
  businessId: string,
  settings: unknown,
  sections: readonly string[],
): void {
  if (!sections.length) return;
  try {
    emitter?.emit(
      SETTINGS_CHANGED_EVENT,
      new SettingsChangedEvent(businessId, settingsVersionsOf(settings), [
        ...new Set(sections),
      ]),
    );
  } catch {
    // A missed signal only delays other devices until their next refetch.
  }
}
