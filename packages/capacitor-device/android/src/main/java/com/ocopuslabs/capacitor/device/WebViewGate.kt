package com.ocopuslabs.capacitor.device

import android.content.Context
import androidx.webkit.WebViewCompat

/**
 * The WebView floor (native-apps-brief §3.4, D-N13): the SPA is built for
 * Vite's default target (Chrome 111), so below that the app would load to a
 * white screen or a syntax error. The shell checks before it starts the
 * bridge and shows "This device's web engine is too old" instead.
 */
object WebViewGate {
    /** Lowest Android System WebView / Chrome major the SPA build runs on. */
    const val MIN_MAJOR = 111

    data class Status(val packageName: String?, val version: String?, val major: Int) {
        /** Unknown (0) passes: better to try than to lock out a device we can't read. */
        val supported: Boolean get() = isSupported(major)
    }

    fun isSupported(major: Int): Boolean = major == 0 || major >= MIN_MAJOR

    fun status(context: Context): Status {
        val pkg = try {
            WebViewCompat.getCurrentWebViewPackage(context)
        } catch (e: Exception) {
            null
        }
        val version = pkg?.versionName
        return Status(pkg?.packageName, version, majorOf(version))
    }

    /** `"141.0.7390.122"` to 141; anything unreadable to 0. */
    fun majorOf(version: String?): Int =
        version?.trim()?.substringBefore('.')?.toIntOrNull()?.takeIf { it > 0 } ?: 0
}
