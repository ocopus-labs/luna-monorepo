// The recorder (rrweb + PostHog's `initSessionRecording`), registered on
// `window.__PosthogExtensions__` when this chunk runs. The slim bundle has
// no recorder and we never let it fetch one (`disable_external_dependency_loading`).
import 'posthog-js/dist/lazy-recorder';
import { SessionReplayExtensions } from 'posthog-js/dist/extension-bundles';

/**
 * Session replay's code (PostHog plan §1.10, PR 4): its own chunk, imported
 * by the loader only after `sampleReplay` said this tab records, so about
 * nine in ten sessions (and every Android session without `replay_android`)
 * never download it. `__extensionClasses` is read at `posthog.init`, so the
 * decision is made first, then this is imported, then the SDK is set up once.
 *
 * `extension-bundles` is one pre-built file that doesn't tree-shake (every
 * bundle comes with it, measured about 65 KB gz): only `sessionRecording`
 * is handed to the SDK, so none of the others is ever constructed.
 */
export const replayExtensions = { ...SessionReplayExtensions };
