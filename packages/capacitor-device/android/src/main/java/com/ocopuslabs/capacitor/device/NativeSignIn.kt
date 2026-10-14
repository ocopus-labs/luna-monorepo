package com.ocopuslabs.capacitor.device

import android.app.Activity
import android.content.ActivityNotFoundException
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.content.pm.verify.domain.DomainVerificationManager
import android.content.pm.verify.domain.DomainVerificationUserState
import android.net.Uri
import android.os.Build
import androidx.browser.customtabs.CustomTabsIntent

/**
 * Sign-in through the system browser (TAURI-07 shared design,
 * native-apps-brief §4.3): Google refuses OAuth inside a WebView, so the app
 * opens the API's sign-in page in a Custom Tab and gets back a one-time code
 * on its App Link or its own scheme (`<applicationId>://auth/callback`).
 */
object NativeSignIn {
    /** Application meta-data the app manifest fills from app-identity.properties. */
    private const val META_APP_LINK_HOST = "ocopus.appLinkHost"

    /**
     * Open `uri` in a Custom Tab (the user's browser, with its cookies and
     * password manager, over the app), else the browser itself.
     */
    fun open(activity: Activity?, context: Context, uri: Uri): Boolean {
        if (activity != null) {
            try {
                CustomTabsIntent.Builder()
                    .setShowTitle(true)
                    .setUrlBarHidingEnabled(false)
                    .build()
                    .launchUrl(activity, uri)
                return true
            } catch (e: ActivityNotFoundException) {
                // No Custom Tabs provider: fall through to a plain browser.
            }
        }
        val intent = Intent(Intent.ACTION_VIEW, uri).apply {
            selector = Intent.makeMainSelectorActivity(Intent.ACTION_MAIN, Intent.CATEGORY_APP_BROWSER)
            addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        }
        return try {
            context.startActivity(intent)
            true
        } catch (e: ActivityNotFoundException) {
            false
        }
    }

    /** The App Links host in the manifest, or null. */
    fun appLinkHost(context: Context): String? = try {
        val info = context.packageManager.getApplicationInfo(context.packageName, PackageManager.GET_META_DATA)
        info.metaData?.getString(META_APP_LINK_HOST)?.takeIf { it.isNotBlank() }
    } catch (e: PackageManager.NameNotFoundException) {
        null
    }

    /**
     * Whether Android verified the App Links host for this app (Android 12+
     * reports it; below that the app can't tell, so it uses its scheme).
     */
    fun appLinkVerified(context: Context, host: String?): Boolean {
        if (host == null || Build.VERSION.SDK_INT < Build.VERSION_CODES.S) return false
        return try {
            val manager = context.getSystemService(DomainVerificationManager::class.java) ?: return false
            val state = manager.getDomainVerificationUserState(context.packageName) ?: return false
            state.hostToStateMap[host] == DomainVerificationUserState.DOMAIN_STATE_VERIFIED
        } catch (e: Exception) {
            false
        }
    }
}
