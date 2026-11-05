package com.ocopuslabs.mobile.shortcuts

import android.content.Context
import android.content.Intent
import android.net.Uri
import com.ocopuslabs.mobile.MainActivity

/**
 * Where a shortcut, widget tap or Quick Settings tile opens the app:
 * `<applicationId>://go/<target>`, sent explicitly to [MainActivity] (no
 * intent filter claims it, so no other app's links resolve to it). Capacitor
 * hands it to the web layer as an App URL (`appUrlOpen` / `getLaunchUrl`);
 * `resolveDeepLink` in `apps/web/src/lib/native/shell.ts` allow-lists the
 * same names and sends them to `/start?go=<target>`, which picks the
 * business this device opens and checks the person's access as usual.
 */
enum class LaunchTarget(val key: String) {
    HOME("home"),
    NEW_SALE("new-sale"),
    SCAN("scan"),
    ORDERS("orders"),
    TODAY("today"),
    ;

    fun uri(packageName: String): String = "$packageName://go/$key"

    fun intent(context: Context): Intent =
        Intent(Intent.ACTION_VIEW, Uri.parse(uri(context.packageName)))
            .setClass(context, MainActivity::class.java)
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP)
}
