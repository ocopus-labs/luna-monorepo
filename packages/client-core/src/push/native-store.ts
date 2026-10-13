import {
  STORAGE_KEYS,
  readStored,
  removeStored,
  writeStored,
  type StorageAreas,
} from '../storage/registry';
import type { NativePushState, NativePushStateStore, PromptMemory } from './native-registration';

/** {@link NativePushStateStore} over the storage registry (`device:native-push-state`). */
export function storageNativePushStore(areas: StorageAreas): NativePushStateStore {
  return {
    get: async () => readStored<NativePushState>(areas, STORAGE_KEYS.nativePushState),
    set: async (state) => writeStored(areas, STORAGE_KEYS.nativePushState, state),
    clear: async () => removeStored(areas, STORAGE_KEYS.nativePushState),
  };
}

/** Ask-once memory for the OS notification prompt (`device:native-push-prompted`). */
export function storagePromptMemory(areas: StorageAreas): PromptMemory {
  return {
    asked: async () => readStored<boolean>(areas, STORAGE_KEYS.nativePushPrompted) === true,
    markAsked: async () => writeStored(areas, STORAGE_KEYS.nativePushPrompted, true),
  };
}
