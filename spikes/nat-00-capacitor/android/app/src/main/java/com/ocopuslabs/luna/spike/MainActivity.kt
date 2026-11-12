package com.ocopuslabs.luna.spike

import android.content.Context
import android.content.Intent
import android.os.Bundle
import com.getcapacitor.BridgeActivity
import com.getcapacitor.CapConfig
import com.getcapacitor.ServerPath
import com.ocopuslabs.luna.spike.print.SpikePrintPlugin
import org.json.JSONArray
import org.json.JSONObject
import java.io.File

/**
 * Builds the Capacitor config at runtime, so the start URL changes without a
 * rebuild: the bundled capacitor.config.json plus `server.url` (remote) or a
 * start path (launcher pages). See SpikeState for the three modes.
 *
 * adb can pick the target directly (handy for scripted cold starts):
 *   adb shell am start -n com.ocopuslabs.luna.spike/.MainActivity \
 *     --es nat00.mode remote --es nat00.url https://frontend.rohitk06.in/login
 *   (nat00.mode: remote | bundled | launcher; nat00.apiBase and
 *    nat00.variant = default | legacy for bundled)
 */
class MainActivity : BridgeActivity() {

    override fun onCreate(savedInstanceState: Bundle?) {
        SpikeState.mark("activity.onCreate")
        if (SpikeState.firstActivityMs < 0) SpikeState.firstActivityMs = SpikeState.sinceProcessStartMs()
        logPushOpen(intent)
        registerPlugin(SpikePlugin::class.java)
        registerPlugin(SpikePrintPlugin::class.java)
        config = runtimeConfig(this, intent)
        if (SpikeState.mode == SpikeState.MODE_BUNDLED && SpikeState.variant == "legacy") {
            // The chrome90-target SPA lives in public/__legacy; serve it at the root.
            bridgeBuilder.setServerPath(ServerPath(ServerPath.PathType.ASSET_PATH, "public/__legacy"))
        }
        super.onCreate(savedInstanceState)
        SpikeState.mark("bridge.created")
    }

    /**
     * A tap on a tray notification (app killed or in background) launches us
     * with the FCM data as extras; record it, since the page that would get
     * Capacitor's pushNotificationActionPerformed may not be loaded.
     */
    private fun logPushOpen(intent: Intent?) {
        val extras = intent?.extras ?: return
        if (!extras.containsKey("google.message_id") && !extras.containsKey("nat00")) return
        val data = JSONObject()
        for (k in extras.keySet()) {
            if (k.startsWith("google.") || k == "from" || k == "collapse_key" || k == "nat00" || k == "sentAt" || k == "test") {
                @Suppress("DEPRECATION")
                data.put(k, extras.get(k)?.toString() ?: "")
            }
        }
        val sent = extras.getString("sentAt")?.toLongOrNull()
        Results.append(this, "push-opened", JSONObject().put("data", data)
            .put("tapDelayMs", if (sent != null) System.currentTimeMillis() - sent else JSONObject.NULL))
    }

    override fun onNewIntent(intent: Intent) {
        logPushOpen(intent)
        super.onNewIntent(intent)
        if (intent.hasExtra(EXTRA_MODE)) {
            setIntent(intent)
            recreate()
        }
    }

    companion object {
        const val EXTRA_MODE = "nat00.mode"
        const val EXTRA_URL = "nat00.url"
        const val EXTRA_API = "nat00.apiBase"
        const val EXTRA_VARIANT = "nat00.variant"

        fun hasLegacy(ctx: Context): Boolean = try {
            ctx.assets.open("public/__legacy/index.html").close()
            true
        } catch (e: Exception) {
            false
        }

        fun runtimeConfig(ctx: Context, intent: Intent?): CapConfig {
            val base = JSONObject(ctx.assets.open("capacitor.config.json").bufferedReader().use { it.readText() })
            val server = base.optJSONObject("server") ?: JSONObject().also { base.put("server", it) }
            server.remove("url")
            server.remove("appStartPath")
            server.put("allowNavigation", JSONArray().put("*"))

            // 1. explicit intent extras (adb), saved as the last choice
            val extraMode = intent?.getStringExtra(EXTRA_MODE)
            if (extraMode != null) {
                val t = SpikeState.Target(
                    extraMode,
                    intent.getStringExtra(EXTRA_URL) ?: "",
                    intent.getStringExtra(EXTRA_API) ?: "",
                    SpikeState.saved(ctx)?.auto ?: true,
                    intent.getStringExtra(EXTRA_VARIANT) ?: "default",
                )
                if (extraMode != SpikeState.MODE_LAUNCHER) SpikeState.save(ctx, t)
                intent.removeExtra(EXTRA_MODE)
            }

            // 2. the launcher: second icon, one-shot request, nothing saved, or auto off
            val viaAlias = intent?.component?.className?.endsWith("LauncherAlias") == true
            val launcherPage = SpikeState.takeLauncherRequest(ctx)
            val saved = SpikeState.saved(ctx)
            val target = when {
                extraMode == SpikeState.MODE_LAUNCHER -> null
                extraMode != null -> saved
                launcherPage != null || viaAlias -> null
                saved == null || !saved.auto -> null
                else -> saved
            }

            when (target?.mode) {
                SpikeState.MODE_REMOTE -> {
                    server.put("url", target.url)
                    SpikeState.mode = SpikeState.MODE_REMOTE
                    SpikeState.url = target.url
                    SpikeState.apiBase = ""
                    SpikeState.variant = "default"
                }
                SpikeState.MODE_BUNDLED -> {
                    SpikeState.mode = SpikeState.MODE_BUNDLED
                    SpikeState.url = "https://localhost/"
                    SpikeState.apiBase = target.apiBase
                    SpikeState.variant = if (target.variant == "legacy" && hasLegacy(ctx)) "legacy" else "default"
                }
                else -> {
                    val page = launcherPage ?: "index.html"
                    server.put("appStartPath", "/__spike/$page")
                    SpikeState.mode = SpikeState.MODE_LAUNCHER
                    SpikeState.url = "https://localhost/__spike/$page"
                    SpikeState.apiBase = ""
                    SpikeState.variant = "default"
                }
            }
            SpikeState.mark("config.${SpikeState.mode}")
            // Cold start = the target app is the first thing this process
            // shows. Launcher -> target in the same process is a warm start.
            SpikeState.configs++
            SpikeState.firstTargetLoad = SpikeState.configs == 1 && SpikeState.mode != SpikeState.MODE_LAUNCHER

            val dir = File(ctx.filesDir, "nat00-runtime").apply { mkdirs() }
            File(dir, "capacitor.config.json").writeText(base.toString())
            return CapConfig.loadFromFile(ctx, dir.absolutePath)
        }
    }
}
