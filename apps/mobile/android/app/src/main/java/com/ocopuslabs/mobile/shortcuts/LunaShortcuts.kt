package com.ocopuslabs.mobile.shortcuts

import android.content.Context
import androidx.core.content.pm.ShortcutInfoCompat
import androidx.core.content.pm.ShortcutManagerCompat
import androidx.core.graphics.drawable.IconCompat
import com.ocopuslabs.mobile.R

/**
 * Long-press shortcuts on the launcher icon. All dynamic, none static:
 * a static `shortcuts.xml` must name the literal package in
 * `android:targetPackage`, which would break the `--app-id-suffix` test
 * copies (NAT-01: the id lives only in app-identity.properties). Published
 * at every app start and whenever the business on screen changes.
 */
object LunaShortcuts {
    /** The shortcuts to show, most used last-business first; pure for the JVM test. */
    fun plan(businessName: String?): List<LaunchTarget> = buildList {
        if (!businessName.isNullOrBlank()) add(LaunchTarget.HOME)
        add(LaunchTarget.NEW_SALE)
        add(LaunchTarget.SCAN)
        add(LaunchTarget.ORDERS)
    }

    fun publish(context: Context, businessName: String?) {
        val max = ShortcutManagerCompat.getMaxShortcutCountPerActivity(context).coerceAtLeast(1)
        val shortcuts = plan(businessName).take(max).mapIndexed { rank, target ->
            val (short, long, icon) = when (target) {
                LaunchTarget.HOME -> Triple(
                    businessName!!.take(25),
                    context.getString(R.string.shortcut_business_long, businessName),
                    IconCompat.createWithResource(context, R.mipmap.ic_launcher),
                )
                LaunchTarget.NEW_SALE -> Triple(
                    context.getString(R.string.shortcut_new_sale),
                    context.getString(R.string.shortcut_new_sale_long),
                    IconCompat.createWithResource(context, R.drawable.ic_shortcut_new_sale),
                )
                LaunchTarget.SCAN -> Triple(
                    context.getString(R.string.shortcut_scan),
                    context.getString(R.string.shortcut_scan_long),
                    IconCompat.createWithResource(context, R.drawable.ic_shortcut_scan),
                )
                else -> Triple(
                    context.getString(R.string.shortcut_orders),
                    context.getString(R.string.shortcut_orders_long),
                    IconCompat.createWithResource(context, R.drawable.ic_shortcut_orders),
                )
            }
            ShortcutInfoCompat.Builder(context, target.key)
                .setShortLabel(short)
                .setLongLabel(long)
                .setIcon(icon)
                .setRank(rank)
                .setIntent(target.intent(context))
                .build()
        }
        try {
            ShortcutManagerCompat.setDynamicShortcuts(context, shortcuts)
        } catch (e: Exception) {
            // Rate-limited or a launcher without shortcuts: the next start tries again.
        }
    }

    /** Ranks the launcher's suggestions; called when a shortcut, widget or tile opened the app. */
    fun reportUsed(context: Context, target: LaunchTarget) {
        try {
            ShortcutManagerCompat.reportShortcutUsed(context, target.key)
        } catch (e: Exception) {
            // Not published (yet).
        }
    }
}
