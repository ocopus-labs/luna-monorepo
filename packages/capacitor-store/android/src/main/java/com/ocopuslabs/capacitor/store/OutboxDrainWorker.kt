package com.ocopuslabs.capacitor.store

import android.content.Context
import android.util.Log
import androidx.work.Worker
import androidx.work.WorkerParameters

/**
 * One background drain, without the Android glue (so the JVM tests run the
 * worker's real decisions): check there is someone to send as and something
 * to send, drain, and say whether WorkManager should run it again.
 */
object DrainJob {
    enum class Next { DONE, RETRY }

    data class Outcome(val next: Next, val report: OutboxDrainer.Report?)

    fun execute(
        config: BackgroundDrain.Config?,
        credentials: DrainCredentials?,
        store: StoreAccess,
        http: (BackgroundDrain.Config, DrainCredentials) -> SyncHttp,
        lock: DrainLock,
        isStopped: () -> Boolean = { false },
        hubHolds: (businessId: String) -> Boolean = { false },
    ): Outcome {
        if (config == null || credentials == null) return Outcome(Next.DONE, null)
        // Signed out, or paired again as another device: nothing to send as.
        if (credentials.sessionToken() == null || credentials.deviceId() != config.deviceId) {
            return Outcome(Next.DONE, null)
        }
        val unsent = try {
            store.use { it.unsent(config.businessId, config.deviceId) }
        } catch (e: Exception) {
            return Outcome(Next.RETRY, null)
        }
        if (unsent == 0L) return Outcome(Next.DONE, null)
        val drainer = OutboxDrainer(
            store, http(config, credentials), lock, owner = WORKER_OWNER,
            hubHolds = { hubHolds(config.businessId) },
        )
        val report = try {
            drainer.drain(config.businessId, config.deviceId, maxBatches = 200, shouldStop = isStopped)
        } catch (e: Exception) {
            return Outcome(Next.RETRY, null)
        }
        val next = when (report.outcome) {
            OutboxDrainer.Outcome.DRAINED,
            OutboxDrainer.Outcome.UNAUTHORIZED,
            OutboxDrainer.Outcome.REVOKED,
            OutboxDrainer.Outcome.CLIENT_TOO_OLD,
            // The JS replayer holds the lock: the app is open and sending. Not
            // a failure (no backoff growth); leaving the app schedules again.
            OutboxDrainer.Outcome.BUSY,
            -> Next.DONE
            OutboxDrainer.Outcome.RETRY,
            // NAT-13: the hub is authority and this device follows it. Look
            // again later: if the app is killed meanwhile there is no hub link
            // and the drain sends (held commands too; the server dedupes).
            OutboxDrainer.Outcome.HUB_HOLDS,
            -> Next.RETRY
        }
        return Outcome(next, report)
    }

    const val WORKER_OWNER = "worker"
}

/**
 * The WorkManager job that drains the outbox when the app isn't open
 * (NAT-12, offline-write-brief §11): after the app is backgrounded, killed
 * or the device rebooted, as soon as there is a network.
 *
 * It runs in the app process on WorkManager's background thread, opens the
 * same store the plugin uses ([LocalStore]), takes the same lock as the JS
 * replayer ([DrainLock.shared]) around every batch and sends the stored,
 * already-signed commands with the device's bearer session
 * ([HttpSyncClient], credentials from `@ocopus/capacitor-device` through
 * [BackgroundDrain.credentials]).
 *
 * Drained, stopped by the server (401, 403, revoked, 426), signed out, or
 * the JS replayer sending (it holds the lock) → success (the app takes over
 * when it opens; leaving it schedules again); network, 5xx, 429, no
 * progress, or the outlet hub holding the outbox (NAT-13) → retry with
 * WorkManager's linear backoff. Logs carry counts and the outcome only.
 */
class OutboxDrainWorker(context: Context, params: WorkerParameters) : Worker(context, params) {
    override fun doWork(): Result {
        val ctx = applicationContext
        val outcome = DrainJob.execute(
            config = BackgroundDrain.config(ctx),
            credentials = BackgroundDrain.credentials?.invoke(ctx),
            store = object : StoreAccess {
                override fun <T> use(block: (KvStore) -> T): T = LocalStore.with(ctx, block)
            },
            http = { config, credentials -> HttpSyncClient(config.apiBase, credentials, config.clientVersion) },
            lock = DrainLock.shared,
            isStopped = { isStopped },
            hubHolds = { businessId -> BackgroundDrain.hubHold?.invoke(businessId) == true },
        )
        val config = BackgroundDrain.config(ctx)
        if (config != null) outcome.report?.let { report ->
            BackgroundDrain.record(ctx, config, report, System.currentTimeMillis())
            Log.i(TAG, "drain ${report.outcome.name.lowercase()}: ${report.synced} synced, ${report.rejected} to review")
        }
        return if (outcome.next == DrainJob.Next.RETRY) Result.retry() else Result.success()
    }

    companion object {
        private const val TAG = "OcopusDrain"
    }
}
