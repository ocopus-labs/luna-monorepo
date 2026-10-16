/**
 * The QuickJS bundle's entry (LAN-02): exposes the hub runtime as
 * `globalThis.LunaHub` for the Rust hub (`hub/reducer.rs`). Built by
 * `scripts/build-hub-runtime.mjs`; not part of the package's entries.
 */
import { createHubRuntime } from './hub-runtime';

(globalThis as Record<string, unknown>).LunaHub = createHubRuntime();
