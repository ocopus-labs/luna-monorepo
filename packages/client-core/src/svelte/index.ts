/**
 * `@ocopus/client-core/svelte`: Svelte 5 rune bindings for the framework-
 * agnostic core. The TanStack Query Svelte adapter is re-exported from here so
 * the app has one import path and one version of it.
 */
export {
  QueryClientProvider,
  createMutation,
  createQuery,
  useQueryClient,
} from '@tanstack/svelte-query';
export { sectionState } from './section.svelte';
export { useNow, useRoom } from './realtime.svelte';
export { ThreadState, threadView } from './agent.svelte';
