# PostHog runbook (product analytics, error reports, session replay)

PostHog plan PR 6 (`tmp-inv/posthog-plan.md`). PostHog Inc. is the `posthog` sub-processor in `packages/domain/src/legal.ts` (PostHog Cloud EU, Frankfurt), active for production from **2026-11-22** (`SUBPROCESSOR_CHANGES` `2026-11-add-posthog`). Don't put production keys in any environment before that date.

| Thing                     | Value                                                                                                                                                            |
| ------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Project                   | id `314295`, name "Luna", PostHog Cloud **EU**                                                                                                                   |
| App (UI and private API)  | `https://eu.posthog.com`                                                                                                                                         |
| Ingestion                 | `https://eu.i.posthog.com`                                                                                                                                       |
| Browsers and apps send to | the managed reverse proxy `https://p.rohitk06.in` (`PUBLIC_POSTHOG_HOST`), or same-origin `/ingest` on the web build (`apps/web/src/lib/server/ingest-proxy.ts`) |

## 1. Project settings to keep

Check these after any change in PostHog's UI, after a plan change and once a quarter. Each one is something our code relies on and can't enforce itself.

| Setting (PostHog › Settings › Project)                                 | Must be                                                                               | Why                                                                                                                                                                                                                                   |
| ---------------------------------------------------------------------- | ------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Region                                                                 | EU Cloud                                                                              | The privacy notice and `SUBPROCESSORS` say the European Union. A US project is a new transfer and a notice change.                                                                                                                    |
| Discard client IP data (`anonymize_ips`)                               | **On** (on since setup)                                                               | No IP is stored on any event. Our server client also sets `disableGeoip`.                                                                                                                                                             |
| GeoIP enrichment (the "GeoIP" transformation under Data pipelines)     | **Off / not installed**                                                               | It would derive a location from the IP before it is discarded. We never ask for location.                                                                                                                                             |
| Cookieless server hash mode (`cookieless_server_hash_mode`)            | **2**, as set at setup (don't change it without re-reading PostHog's cookieless docs) | Guest and marketing pages send cookieless events before (or without) consent (`$posthog_cookieless`). Without it PostHog silently drops them.                                                                                         |
| Session replay (`session_recording_opt_in`)                            | **On**                                                                                | Needed for ingestion of consented recordings. Sampling, minimum duration (2 s) and the 30 min cap are set in our code, not here (we never fetch remote config).                                                                       |
| Session recording retention                                            | **`RETENTION.sessionRecordingDays` (30 days)**                                        | `packages/domain/src/retention.ts`, policy row `session-recordings` (`enforcedBy: processor posthog`). Pending legal review.                                                                                                          |
| Event data retention                                                   | **`RETENTION.productAnalyticsEventDays` (365 days)**                                  | Policy row `product-analytics`. Pending legal review; depends on the PostHog plan (some plans fix retention). If the plan can't be set to 365, change `RETENTION` (and so the published privacy table) to what PostHog actually does. |
| Person profiles                                                        | Identified only (default)                                                             | Staff are identified with their **user id** only after they consent. Guests (`person_profiles: 'never'`), website visitors and server events (`business_<id>`, `$process_person_profile: false`) never create a person.               |
| Autocapture, heatmaps, surveys, web experiments, exception autocapture | Leave as they are                                                                     | The SDK turns all of them off in code (`advanced_disable_flags`, no remote config); changing them here has no effect. Don't rely on that: don't turn them on.                                                                         |

If a setting is found wrong: fix it, then record it in Admin › Incidents if data was collected that the notice doesn't cover (e.g. GeoIP was on: locations were derived), per `incident-runbook.md`.

## 2. Keys

| Env var                                       | Where                | What                                                                                    | Scope                                        |
| --------------------------------------------- | -------------------- | --------------------------------------------------------------------------------------- | -------------------------------------------- |
| `POSTHOG_KEY` (`phc_…`)                       | API                  | Project API key, write-only, public by design                                           | n/a                                          |
| `PUBLIC_POSTHOG_KEY`                          | web, apps, marketing | Same project key                                                                        | n/a                                          |
| `POSTHOG_FLAGS_KEY` (`phs_…`)                 | API                  | Feature-flag secure key, local evaluation                                               | flags read                                   |
| `POSTHOG_PERSONAL_API_KEY` (`phx_…`)          | API                  | Person delete after a staff erasure                                                     | **`person:write` only**, project 314295 only |
| `POSTHOG_PROJECT_ID`                          | API                  | `314295` (numeric; boot refuses anything else)                                          |                                              |
| `POSTHOG_APP_HOST`                            | API                  | `https://eu.posthog.com` (default; https only)                                          |                                              |
| `POSTHOG_CLI_API_KEY`                         | release CI only      | Source map upload (`apps/web/scripts/sourcemaps.mjs`)                                   | `error tracking write` + `organization read` |
| `POSTHOG_CLI_PROJECT_ID` / `POSTHOG_CLI_HOST` | release CI only      | `314295` / `https://eu.posthog.com` (the script's default; the CLI's own default is US) |                                              |

**Any environment where the web app or the apps have `PUBLIC_POSTHOG_KEY` must give the API `POSTHOG_PERSONAL_API_KEY` + `POSTHOG_PROJECT_ID` (+ `POSTHOG_APP_HOST`)**, or every staff erasure there is flagged as failed (`user.analytics_erasure_failed`, `ANALYTICS_ERASURE_FAILED`): data may have been sent, so not deleting it is a real failure. The API logs a boot warning when PostHog is partly configured (any of `POSTHOG_KEY`, `POSTHOG_PERSONAL_API_KEY`, `POSTHOG_PROJECT_ID` set, but the delete config incomplete). Where PostHog is entirely off (none of the three set: dev, test, CI, production before go-live), the erasure job completes as a no-op with one log line ("PostHog not configured here; nothing to delete"), no failure row and no flag. The API can't see the web's `PUBLIC_POSTHOG_KEY`, so a web build keyed against an API with none of the three set would silently skip the delete: keep the two in step.

Use two different personal keys for the person delete and the source map upload, each with only its own scopes, so a CI leak can't delete people and an API leak can't upload maps. All of them are refused under `NODE_ENV=test` (API) or not read at all by tests.

**Rotation due before go-live.** A personal API key for this project was shared in a chat on **2026-10-21**. Treat it as exposed: before **2026-11-22**, in PostHog › Settings › Personal API keys, delete it, create the two least-privilege keys above, and put them only in the deploy secrets. Then check Settings › Activity for any use of the old key between 2026-10-21 and its deletion.

Routine rotation (yearly, or at once when someone with access leaves or a key may have leaked):

1. Create the new key with the same scopes.
2. Put it in the deploy secrets and redeploy the API (person delete) or the release pipeline (CLI). Nothing caches it.
3. Delete the old key in PostHog. Project keys (`phc_`) are public and only rotate if abused (spam events): rotating one needs a web, app and marketing rebuild.

## 3. Erasure (DSR) and what has nothing to delete

**Staff and owners.** `AnonymizationService.eraseInTx` writes an `analytics.person_delete` outbox row (`{ distinctId: <user id> }`) inside the erasure transaction: a rolled-back erasure writes nothing. After commit the outbox poller enqueues it on the `product-analytics` queue (job id `analytics.person_delete-<user id>`, 5 attempts, exponential backoff from 30 s) and `ProductAnalyticsProcessor` calls

```
POST https://eu.posthog.com/api/projects/314295/persons/bulk_delete/
{ "distinct_ids": ["<user id>"], "delete_events": true, "delete_recordings": true }
```

If PostHog is entirely off in that API (see §2), the job completes without calling PostHog. Otherwise, PostHog answers 202 and deletes the person, their events and recordings in the background ("only events captured before the request will be deleted"). The success is recorded as a `user.analytics_erased` platform audit row (`personsFound`; 0 means they never consented and were never identified, which is fine). A 429 waits out `Retry-After` without spending an attempt. A missing key or project id, a 401/403/4xx, or the fifth failed attempt records a `user.analytics_erasure_failed` platform audit row (`reason`: `NOT_CONFIGURED`, `HTTP_<status>`, `UNREACHABLE`, `RATE_LIMITED`, `DELETION_ERRORS`) and flags `users.deletion_failure = ANALYTICS_ERASURE_FAILED` (unless another erasure failure is already flagged).

To retry a failed one (after fixing the key, for example): failed jobs are removed from Redis at once, so re-queue the outbox row:

```sql
UPDATE outbox_events
SET processed = false, attempts = 0, dead_lettered_at = NULL, next_attempt_at = now() AT TIME ZONE 'UTC'
WHERE type = 'analytics.person_delete' AND payload->>'distinctId' = '<user id>';
```

The poller picks it up within 15 s. Processed rows are pruned after 7 days; if it's gone, insert a new row with the same `type` and `payload`. Then check for a `user.analytics_erased` platform audit row for the user; once it's there, set the user's `deletion_failure` / `deletion_failed_at` back to null if they still say `ANALYTICS_ERASURE_FAILED`.

Nothing in PostHog holds a staff member's name, email or phone (the distinct id is the user id), so until the delete has run, what remains there is pseudonymous; the erasure is still not complete until it has.

**Guests, storefront customers, website visitors.** Nothing to delete, and nothing to search by:

- Before they answer the prompt, or after "No thanks": cookieless events (`$posthog_cookieless`: PostHog derives a rotating server-side hash; nothing is stored in the browser), so there is no id the person could give us.
- After "Allow": an anonymous random id in their browser's storage, `person_profiles: 'never'`, never identified, never linked to a phone, account or order.
- Server events name a business (`business_<id>`), never a person.

So a guest's erasure request (privacy request form, a restaurant forwarding one, an `EndCustomer` deletion) needs no PostHog step. If someone asks specifically about "analytics data": answer that the data was never linked to them and can't be found by any identifier they could give us. If they still want the anonymous id gone, tell them to clear the site's storage in their browser (or choose "No thanks" on `/privacy/<slug>#analytics`, which stops collection). Record that answer on the DSR ledger entry. Don't ask for their browser's PostHog id: it would make the data identifiable.

**Business offboarding.** Business-level server events (`business_<id>`) are usage statistics about a business, not personal data: nothing to delete when a business closes. Its staff are erased by their own erasures above.

## 4. Data export (DSR access)

The staff export (`DataExportService`, requested from Account › Privacy) has an `analytics` section: provider, region, the pseudonymous id (their user id), what is collected, the retention terms and a note that the consent history is in `consents` (kind `analytics`). We don't fetch from PostHog for the export. If someone asks for the events themselves, export them from PostHog by hand (People › search the user id › Events › export CSV) and send them through the DSR ledger.

## 5. Source maps

Default builds emit no client maps, and the build fails if one appears in `build/client` or `build-spa/` (adapter-node still writes maps of its own server bundle, `build/*.js.map` and `build/server/**`, which are never served, as before). A release build with `POSTHOG_SOURCEMAPS=upload` (and the CLI key above) emits hidden maps, injects chunk ids and uploads them with `@posthog/cli` (`pnpm dlx`, pinned in `apps/web/scripts/sourcemaps.mjs`), then deletes every `.map` from `build/`, `build-spa/` and `.svelte-kit/output/`; the build fails if any map is left (or if the flag is on and none were emitted). Turbo keys the build on `POSTHOG_SOURCEMAPS`; a cache hit doesn't upload again, so run release builds with `--force` if the maps may not have been uploaded from that exact output.

## 6. Managed proxy

`https://p.rohitk06.in` is PostHog's managed reverse proxy (a CNAME to PostHog, TLS by PostHog). It keeps ingestion on our domain so blockers and the Tauri CSP allow it. If it is ever removed, every app build needs a new `PUBLIC_POSTHOG_HOST` (the apps refuse to build without an absolute https host) and the desktop CSP follows from it. It is not a sub-processor of its own: it's PostHog.
