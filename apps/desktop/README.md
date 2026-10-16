# apps/desktop: the Luna desktop app for Windows (TAURI-04)

A Tauri 2 shell around the TAURI-02 SPA build (`apps/web/build-spa`), the same artefact the Android app embeds. Windows x64 first (tauri-offline-brief D19); the Rust crate is Windows-only.

## Build

Needs Node 24, pnpm 10, Rust stable (MSVC) with the Visual Studio C++ build tools, WebView2 (Windows 10 1803+ and 11 ship it), and a **Windows-native Perl** (Strawberry Perl) on `PATH`: the local store's SQLCipher builds a vendored OpenSSL, whose `Configure` refuses Git Bash's MSYS perl. GitHub's Windows runners have Strawberry Perl; locally, install it or put a portable copy's `perl\bin` first on `PATH` for the build.

```sh
# SPA (turbo builds it first), then the release app + NSIS (per-machine) and MSI installers
PUBLIC_API_BASE=https://api.<domain> pnpm turbo run desktop:build --filter=desktop
# -> apps/desktop/dist/Luna_<version>_x64-setup.exe, Luna_<version>_x64_en-US.msi

pnpm --filter desktop desktop:build -- --bundles nsis   # NSIS only (MSI downloads WiX on first use)
pnpm --filter desktop desktop:build -- --debug --no-bundle
pnpm --filter desktop desktop:run      # debug build of the current build-spa, then start it
pnpm --filter desktop typecheck        # cargo clippy --all-targets -D warnings
pnpm --filter desktop test             # cargo test + vitest (config/capability checks)
pnpm --filter desktop icons            # regenerate icons from packages/brand
```

`scripts/desktop.mjs` turns the environment into `--config` overrides, so nothing per-deploy is committed:

| Env | Effect |
|---|---|
| `PUBLIC_API_BASE` (required) | The API origin. Becomes CSP `connect-src` (that origin and its `wss:` twin only), the updater feed (`<origin>/api/v1/desktop/updates/{{target}}/{{arch}}/{{current_version}}`) and the only origin `open_auth_url` opens (compiled in as `OCOPUS_API_ORIGIN`). https, or http on localhost for a dev build. |
| `TAURI_UPDATER_PUBKEY` | The updater's Ed25519 (minisign) public key. Without it the placeholder stays and every update fails verification. |
| `TAURI_SIGNING_PRIVATE_KEY` (+ `_PASSWORD`) | Read by the Tauri CLI to sign the updater artefacts (`.sig`); turns on `createUpdaterArtifacts`. CI secret only. |
| `WINDOWS_SIGN_COMMAND` | Authenticode `bundle.windows.signCommand` (`%1` = file). Unset = unsigned. |

The API must list the app's origin: `NATIVE_APP_ORIGINS=https://tauri.localhost`. Never put it in `FRONTEND_URL`.

`PUBLIC_DISTRIBUTION` stays `web` for the desktop app: it's a direct download, not a store build, so purchase UI is allowed (native-apps-brief §5.3).

## What lives where

| Piece | Where |
|---|---|
| Commands (session token, device id/key/signing, device PIN, printing, save dialog, browser sign-in, deep links, autostart, kiosk, updates, LAN hub) | `src-tauri/src/lib.rs`; logic in `session.rs`, `device_key.rs`, `secrets.rs`, `print/`, `shell.rs`, `hub/` + `hub_commands.rs` |
| Which window may call what | `src-tauri/build.rs` (app manifest: each command is a permission) and `src-tauri/capabilities/main.json` (window `main` only) |
| CSP, windows, bundle targets, plugins | `src-tauri/tauri.conf.json` (+ the env overrides above) |
| The web side | `apps/web/src/lib/native/tauri.ts` (lazy chunk), `$lib/session/transport.ts` (`desktopOptions`), `$lib/device/app-lock.svelte.ts` + `DeviceLock.svelte` + `DesktopSettings.svelte`, `$lib/files/save.ts`, `$lib/auth/native-google.ts`, `$lib/print/device-printing.svelte.ts` |
| Print transport | `packages/client-core/src/print/tauri.ts` (`tauriPrintTransport(invoke)`) |
| Update feed (BE-TAURI-05) | `apps/api/src/modules/desktop` |

## Security model

- **Capabilities.** One window (`main`), bundled content only (no remote URLs). It gets our own commands and `core:event:allow-listen/unlisten`, nothing else: no `shell`, `fs`, `sql`, `http`, `process`, and no plugin JS API (updater, dialog, opener, autostart, deep-link and window-state are driven from Rust). `test/config.test.ts` fails if that drifts.
- **CSP.** `script-src 'self'` (no `unsafe-eval`; Tauri hashes the SPA's inline boot script), `connect-src` = self + IPC + the API origin and its socket. `style-src` keeps `'unsafe-inline'` (Svelte writes `style` attributes) and is excluded from Tauri's nonce injection so that works.
- **Session token.** Windows Credential Manager (`keyring`, DPAPI, per Windows user), service `com.ocopuslabs.luna`. It reaches the page only through `session_token_get`, and not at all while the app is PIN-locked or while someone other than the signed-in person unlocked it offline (`OTHER_USER`). Never web storage, never logged.
- **Device key.** A P-256 **non-exportable CNG key** (`Microsoft Software Key Storage Provider`, export policy 0, per Windows user) that only returns signatures (raw `r||s`, what the API verifies). TPM (`Microsoft Platform Crypto Provider`) is supported but off (`PREFER_TPM` in lib.rs): every API request is signed, and a TPM signature costs tens of milliseconds. A local administrator can still extract a software key from memory; the TPM path closes that once signing per request goes away.
- **Device PINs (OFF-02c).** One per person (`device-pin.<userId>`, index in `device-pin-index.<n>`), set by the signed-in person online: exactly 6 digits, no repeats or runs, Argon2id (m=64 MiB, t=3, p=1) in the credential store, verified in Rust; the page only gets right / wrong / locked-until. Five wrong PINs lock that person's PIN for 15 minutes (measured on the clock high-water mark, so winding the clock back doesn't shorten it). Sign-out removes the signed-in person's PIN unless they kept it; unpairing removes every PIN. The app opens locked after a restart when the signed-in person has a PIN; anyone with a PIN here can unlock it offline (an offline user switch), but only the signed-in person gets the token back. The page tells Rust whose token it is (`session_user_set`, once per sign-in).
- **Clock high-water mark (OFF-02c).** `offline-clock` in the credential store: the latest device time seen plus the last server offset (`offline_clock`). A clock set back more than 5 minutes sets `back` until the next server contact, and the web app refuses offline writes meanwhile.
- **Printing.** LAN targets must be private/loopback/link-local addresses (a hostname must resolve only to those, and the checked address is the one connected to), on a port ≥ 1024; installed printers must be in Windows' printer list; jobs are capped at 1 MiB; one job at a time.
- **Browser sign-in.** `open_auth_url` opens only the compiled-in API origin. The callback is `ocopus://auth/callback`; `ocopus://` links are filtered in Rust (scheme, length) and again in `resolveDeepLink` (`pair`, `invite`, `auth/callback` only).
- **Save dialog.** `save_file` sanitises the name (no path, no reserved names), caps at 50 MB, and writes only where the person picked.
- **Local store (`ocopus-store`, OFF-01).** `src/store.rs`: one SQLCipher database (`<local app data>/ocopus-store/local.db`) with a random raw 256-bit key in Credential Manager (`store-key`). The page calls `store_open` / `store_run { id, params }` / `store_batch { steps }` / `store_close` with ids from the named-statement allow-list `packages/client-core/local-store/statements.json` (compiled in with `include_str!`); there is no generic SQL command, and ill-typed parameters are refused (`STORE_BAD_CALL`). It holds the device read cache (warm boot of the till and KDS; read-layer-brief §4.7) and nothing that can't be downloaded again: a key that no longer opens the file starts a fresh store.

## Outlet LAN hub (LAN-01)

`src-tauri/src/hub/` (offline-write-brief §10.8). On the PC a manager made the hub in Settings › Devices, `hub_serve_start` runs an axum HTTPS + WebSocket server on port **47800** of every private IPv4 interface (TLS 1.3, the CNG device key as the TLS key and self-signed certificate), advertises `_luna-hub._tcp.local.` (mDNS), follows the cloud's `/orders` socket and relays order/KDS events to LAN clients, forwards tills' outbox batches to the cloud at once with `via`, and keeps the outlet replica (`hub_replica`) warm from `pos/changes?view=staff`. On every other shared till or kitchen PC, `hub_client_start` finds the hub (mDNS, last address, typed address), pins its registered key from `GET …/devices/keys` and follows its WebSocket (`ocopus://hub-event`); the outbox goes through `hub_client_send` first. Every LAN request carries the device's TAURI-03 signature; the hub refuses devices that aren't active in the business's trust list. The page can't run the store's `hub.*` statements. Tests: `cargo test hub` (loopback only, a fake cloud); the real-API run is `apps/api/test/lan-hub.e2e-spec.ts`. Windows asks once to allow the hub through the firewall on a private network (installer rules are not added yet).

## Hub authority and failover (LAN-02)

`src-tauri/src/hub/authority.rs` (offline-write-brief §10.9). When the cloud hasn't answered the hub for 40 s the hub becomes authority: it holds every till's commands in `hub_outbox` (`queued`), checks their capture signatures, applies them to the replica in arrival order with the domain reducer and fans the orders out; `POST /hub/v1/labels` hands out outlet call labels (`H12`). When the cloud is back it drains the outbox 50 at a time with `via`, catches the replica up and only then hands back. The reducer is `@ocopus/domain`'s `hub-runtime` run in an embedded QuickJS (`hub/reducer.rs`); `src-tauri/src/hub/hub-runtime.js` is generated: after changing the domain reducer or pricing, run `pnpm --filter @ocopus/domain hub-runtime:build` (the domain tests fail on a stale copy, and `cargo test` replays the domain's parity fixture through the engine). Tests: `cargo test hub::it_authority` (partition drills on loopback with a cuttable proxy); the real-API drill is the second block of `apps/api/test/lan-hub.e2e-spec.ts` (it runs the hub as a process from the crate's test binary, `hub::it_real::lan02_hub_process`).

## Kiosk, autostart, single instance

- Shared counter and kitchen PCs reuse the NAT-06 kiosk rules (`$lib/device/kiosk*`): "Lock to this app" makes the window full screen, on top and undecorated and blocks closing (Alt+F4 included) until a manager's till PIN is approved by the API. For a PC that runs nothing else, use Windows Assigned Access / Shell Launcher (tauri-offline-brief §4.4).
- "Open when Windows starts" is the autostart plugin (HKCU Run key). Kitchen and counter modes keep the display on (`SetThreadExecutionState`).
- A second launch focuses the running app and hands it its `ocopus://` link (single-instance + deep-link). The installers register the scheme; debug runs register it for the dev exe.

## Updates (tauri-offline-brief §3.12)

The app asks `GET /api/v1/desktop/updates/:target/:arch/:version`; the API answers 204 or the update from `DESKTOP_UPDATE_MANIFEST` / `DESKTOP_UPDATE_MANIFEST_FILE` (Tauri's static manifest: `version`, `notes`, `pub_date`, `platforms["windows-x86_64"] = { url, signature }`). The signature is mandatory and checked in the app with the baked-in public key. Installs happen only when someone taps "Restart to update" (passive NSIS install). Staged rollout and the "never mid-service" outbox gate come with the offline phases.

## CI and release (what you must provide)

1. **Updater key pair**: `pnpm --filter desktop exec tauri signer generate -w luna-updater.key` on a trusted machine. Store the private key + password as CI secrets (`TAURI_SIGNING_PRIVATE_KEY`, `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`) **and** in an offline backup: losing it strands every install. The public key goes in `TAURI_UPDATER_PUBKEY` (not secret).
2. **Code signing**: an OV certificate on a cloud HSM (SSL.com eSigner or DigiCert KeyLocker; EV gives no SmartScreen advantage, India isn't eligible for Azure Artifact Signing). Set `WINDOWS_SIGN_COMMAND` to the vendor's CLI with `%1` as the file, e.g. `smctl sign --keypair-alias <alias> --input %1` with `SM_*` secrets, or eSigner `CodeSignTool sign … -input_file_path=%1`. Expect SmartScreen warnings until reputation builds.
3. **Hosting**: upload `Luna_<v>_x64-setup.exe` and its `.sig` to object storage/CDN (https), then set the API's manifest env with that URL and the `.sig` contents.

A release job on `windows-latest`: `pnpm install --frozen-lockfile`, then `PUBLIC_API_BASE=… pnpm turbo run desktop:build --filter=desktop` with the secrets above, then upload `apps/desktop/dist/*`. The `desktop` job in `.github/workflows/ci.yml` runs clippy and the tests on every PR.

## Not here yet

Serial (COM) printers and driverless USB (`nusb`); the offline outbox the PIN-unlocked grant will feed (OFF-03); the customer-display window; local notifications; staged rollout and the 04:00 / empty-outbox update gate; macOS and Linux builds.
