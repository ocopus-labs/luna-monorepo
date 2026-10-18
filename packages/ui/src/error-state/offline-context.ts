import { m } from '@ocopus/i18n/messages';
import { getContext, setContext } from 'svelte';

/**
 * Offline, a failed load isn't an error to the person using the app: the
 * device simply hasn't saved that screen yet (OFF-04b). The app shell sets
 * this once (the API can't be reached), and every `ErrorState` below it
 * renders the calm "not saved on this device yet" notice instead of a red
 * error with Retry. The shell's banner already says the device is offline.
 */
export interface OfflineView {
  /** The API can't be reached right now. */
  readonly active: boolean;
}

const KEY = Symbol('ocopus-offline-view');

/** Call during component init (the app's tenant layout). */
export function setOfflineView(view: OfflineView): void {
  setContext(KEY, view);
}

/** The offline view set above this component, if any. */
export function getOfflineView(): OfflineView | undefined {
  return getContext<OfflineView | undefined>(KEY);
}

/**
 * The notice's copy (one place, so the app and the tests agree). Getters, so
 * each read is in the current UI language.
 */
export const OFFLINE_NOT_SAVED = {
  get title(): string {
    return m.ui_offline_title();
  },
  get message(): string {
    return m.ui_offline_message();
  },
};
