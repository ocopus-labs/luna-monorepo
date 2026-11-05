package com.ocopuslabs.mobile.widgets

import android.appwidget.AppWidgetManager
import android.content.ComponentName
import android.content.Context
import androidx.work.Constraints
import androidx.work.ExistingPeriodicWorkPolicy
import androidx.work.ExistingWorkPolicy
import androidx.work.NetworkType
import androidx.work.OneTimeWorkRequestBuilder
import androidx.work.PeriodicWorkRequestBuilder
import androidx.work.WorkManager
import androidx.work.Worker
import androidx.work.WorkerParameters
import java.util.concurrent.TimeUnit

/**
 * Refreshes the widgets: every 15 minutes (WorkManager's floor) while at
 * least one is on the home screen, plus once when the app comes to the
 * foreground or the business changes. Network-constrained and Doze-friendly;
 * nothing runs with no widget placed.
 */
class WidgetRefreshWorker(context: Context, params: WorkerParameters) : Worker(context, params) {
    override fun doWork(): Result {
        WidgetRefresher(applicationContext).refresh()
        return Result.success()
    }

    companion object {
        private const val PERIODIC = "luna-widgets-periodic"
        private const val NOW = "luna-widgets-now"
        private const val MIN_GAP_MS = 60_000L
        @Volatile private var lastNow = 0L

        private val network = Constraints.Builder().setRequiredNetworkType(NetworkType.CONNECTED).build()

        fun anyPlaced(context: Context): Boolean {
            val manager = AppWidgetManager.getInstance(context) ?: return false
            return WidgetRenderer.DATA_PROVIDERS.any { manager.getAppWidgetIds(ComponentName(context, it)).isNotEmpty() }
        }

        /** Keep the 15-minute refresh while widgets exist; stop it when the last one goes. */
        fun schedule(context: Context) {
            val work = WorkManager.getInstance(context)
            if (!anyPlaced(context)) {
                work.cancelUniqueWork(PERIODIC)
                return
            }
            work.enqueueUniquePeriodicWork(
                PERIODIC,
                ExistingPeriodicWorkPolicy.KEEP,
                PeriodicWorkRequestBuilder<WidgetRefreshWorker>(15, TimeUnit.MINUTES).setConstraints(network).build(),
            )
        }

        /** A refresh soon (app foreground, business change, widget added); at most once a minute unless [force]. */
        fun refreshSoon(context: Context, force: Boolean = false) {
            if (!anyPlaced(context)) return
            val t = System.currentTimeMillis()
            if (!force && t - lastNow < MIN_GAP_MS) return
            lastNow = t
            WorkManager.getInstance(context).enqueueUniqueWork(
                NOW,
                ExistingWorkPolicy.REPLACE,
                OneTimeWorkRequestBuilder<WidgetRefreshWorker>().setConstraints(network).build(),
            )
        }
    }
}
