package com.ocopuslabs.mobile.widgets

import android.content.Context
import com.ocopuslabs.capacitor.device.DeviceCredentials

/**
 * Where the widgets keep their state.
 *
 * - The context (which business, the person's id and role there, shared or
 *   not, the API origin pinned in this APK) is in app-private preferences:
 *   ids and a business name, no figures and no token.
 * - Each widget's last figures are sealed with the Keystore through
 *   `DeviceCredentials.writeSealed` (today's money is class B: MANAGER+ only,
 *   encrypted at rest, read-layer-brief §3.4). Cleared on sign-out.
 * - The session token never leaves `@ocopus/capacitor-device`'s vault; the
 *   refresh asks `DeviceCredentials` for it at request time.
 */
class WidgetStore(context: Context) {
    private val app = context.applicationContext
    private val prefs = app.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
    val credentials = DeviceCredentials(app)

    fun context(): WidgetContext? = WidgetContext.parse(prefs.getString(KEY_CONTEXT, null))

    fun apiBase(): String? = prefs.getString(KEY_API_BASE, null)

    fun clientVersion(): String = prefs.getString(KEY_VERSION, null) ?: "0.0.0"

    /** Returns true when the business or person changed (the old figures are dropped). */
    fun setContext(next: WidgetContext, apiBase: String?, version: String): Boolean {
        val previous = context()
        val changed = previous?.userId != next.userId || previous.businessId != next.businessId
        prefs.edit()
            .putString(KEY_CONTEXT, next.toJson())
            .putString(KEY_VERSION, version)
            .apply { if (apiBase != null) putString(KEY_API_BASE, apiBase) }
            .apply()
        if (changed) WidgetKind.entries.forEach { credentials.removeSealed(snapshotKey(it)) }
        return changed
    }

    /** Sign-out: forget the business and every cached figure. */
    fun clear() {
        prefs.edit().remove(KEY_CONTEXT).apply()
        WidgetKind.entries.forEach { credentials.removeSealed(snapshotKey(it)) }
    }

    fun snapshot(kind: WidgetKind): WidgetSnapshot? = WidgetSnapshot.parse(credentials.readSealed(snapshotKey(kind)))

    fun save(kind: WidgetKind, snapshot: WidgetSnapshot) {
        credentials.writeSealed(snapshotKey(kind), snapshot.toJson())
    }

    fun signedIn(): Boolean = credentials.sessionToken() != null && credentials.deviceId() != null

    private fun snapshotKey(kind: WidgetKind) = "app.widget.${kind.key}"

    companion object {
        private const val PREFS = "luna.widgets"
        private const val KEY_CONTEXT = "context"
        private const val KEY_API_BASE = "apiBase"
        private const val KEY_VERSION = "version"
    }
}
