package com.ocopuslabs.capacitor.hub

import android.os.Build
import com.getcapacitor.JSObject
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.CapacitorPlugin
import org.json.JSONObject
import java.util.concurrent.Executors

/**
 * `OcopusHub` (NAT-13): see packages/capacitor-hub/src/definitions.ts for the
 * JS contract. The Android twin of the Windows app's `hub_client_*` Tauri
 * commands: the page starts, stops and reads the link, hands an outbox batch
 * to `send`, reads the replica and asks for call labels; the session token,
 * the device key, the pinned TLS and the LAN sockets stay in Kotlin. Android
 * is never the hub (only a shared Windows device can be designated).
 *
 * Network work runs on the plugin's own threads, never Capacitor's plugin
 * thread (one slow LAN call must not stall the store or the printer).
 */
@CapacitorPlugin(name = "OcopusHub")
class OcopusHubPlugin : Plugin() {
    private val io = Executors.newCachedThreadPool { r -> Thread(r, "ocopus-hub-io").apply { isDaemon = true } }

    private val sink = object : HubRuntime.Listener {
        override fun onStatus(status: HubStatus) = notifyListeners("hubStatus", statusJson(status))

        override fun onEvent(text: String) = notifyListeners("hubEvent", JSObject().put("json", text))
    }

    override fun load() {
        super.load()
        // The process-wide link reports to this (the live) plugin instance.
        HubRuntime.listener = sink
    }

    private fun reject(call: PluginCall, e: Throwable) {
        val code = (e as? HubException)?.code ?: "HUB_UNREACHABLE"
        val message = when (code) {
            "HUB_UNREACHABLE" -> "No hub connection."
            else -> e.message ?: "The hub isn't available."
        }
        call.reject(message, code)
    }

    private fun statusJson(s: HubStatus): JSObject = JSObject().apply {
        put("state", s.state)
        put("hubDeviceId", s.hubDeviceId ?: JSONObject.NULL)
        put("address", s.address ?: JSONObject.NULL)
        put("source", s.source?.wire ?: JSONObject.NULL)
    }

    private fun appVersion(): String = try {
        context.packageManager.getPackageInfo(context.packageName, 0).versionName ?: "0.0.0"
    } catch (e: Exception) {
        "0.0.0"
    }

    /** The API origin pinned in this APK (`plugins.OcopusHub.apiBase`, the SPA's `PUBLIC_API_BASE`). */
    private fun pinnedApiBase(): String? = try {
        config.getString("apiBase")?.let(TrustClient::normaliseBase)
    } catch (e: Exception) {
        null
    }

    private fun validBusinessId(id: String?): Boolean = id != null && id.length in 8..64 && id.all { it.isLetterOrDigit() || it == '-' }

    @PluginMethod
    fun clientStart(call: PluginCall) {
        val businessId = call.getString("businessId")
        if (!validBusinessId(businessId)) return call.reject("That isn't a business id.", "HUB_BAD_CALL")
        businessId!!
        // Another business's link never outlives a switch, whatever happens next.
        HubRuntime.current()?.let { r ->
            if (r.businessId == businessId) {
                call.resolve(statusJson(r.status))
                // A page following a link that was already up (a reload):
                // replay who is in charge, which the hub won't repeat.
                r.lastAuthority?.let { text -> io.execute { HubRuntime.listener?.onEvent(text) } }
                return
            }
            HubRuntime.stop()
        }
        // The hub speaks TLS 1.3 only, which Android has from 10 (API 29).
        if (Build.VERSION.SDK_INT < 29) return call.reject("The kitchen hub needs Android 10 or later.", "HUB_UNSUPPORTED")
        val credentials = HubRuntime.credentials?.invoke(context)
            ?: return call.reject("This build has no device identity for the hub.", "HUB_NOT_PAIRED")
        val apiBase = pinnedApiBase() ?: return call.reject("This build has no API address.", "HUB_NO_API")
        io.execute {
            try {
                val me = credentials.deviceId() ?: throw HubException("HUB_NOT_PAIRED", "Pair this device first.")
                // Paired again as another device: nothing saved for the old one counts.
                HubRuntime.adoptDevice(context, me)
                val trustClient = TrustClient(apiBase, credentials, appVersion())
                val fetchTrust: () -> HubTrust? = { HubRuntime.readTrust(context, businessId) { trustClient.fetch(businessId) } }
                val trust = fetchTrust() ?: throw HubException("HUB_TRUST_UNAVAILABLE", "The hub list isn't saved on this device yet.")
                val hubId = trust.hubDeviceId
                when {
                    hubId == null -> {
                        // No hub (or no longer allowed to see it): a no-op, the device
                        // talks to the cloud as before.
                        HubRuntime.stop()
                        call.resolve(statusJson(HubStatus.NONE))
                    }
                    hubId == me -> {
                        HubRuntime.stop()
                        call.resolve(statusJson(HubStatus("self", hubId)))
                    }
                    trust.hubSpki == null -> throw HubException("HUB_UNTRUSTED", "The hub's key can't be pinned.")
                    else -> {
                        val status = HubRuntime.start(context, businessId, me, trust, fetchTrust, HubRequestSigner(credentials))
                        call.resolve(statusJson(status))
                    }
                }
            } catch (e: Exception) {
                reject(call, e)
            }
        }
    }

    @PluginMethod
    fun clientStop(call: PluginCall) {
        HubRuntime.stop()
        call.resolve()
    }

    @PluginMethod
    fun clientStatus(call: PluginCall) {
        call.resolve(statusJson(HubRuntime.current()?.status ?: HubStatus.NONE))
    }

    /** The connected link for the business the call names, or a rejection (never another business's). */
    private fun linkFor(call: PluginCall): HubLink? {
        val businessId = call.getString("businessId")
        if (!validBusinessId(businessId)) {
            call.reject("That isn't a business id.", "HUB_BAD_CALL")
            return null
        }
        return HubRuntime.link(businessId!!) ?: run {
            call.reject("No hub connection.", "HUB_UNREACHABLE")
            null
        }
    }

    @PluginMethod
    fun send(call: PluginCall) {
        val body = call.getString("body")
        if (body.isNullOrEmpty() || body.length > MAX_SEND) return call.reject("Nothing to send, or too much.", "HUB_BAD_CALL")
        val link = linkFor(call) ?: return
        io.execute {
            try {
                val res = link.sendCommands(body)
                call.resolve(JSObject().put("status", res.status).put("body", res.body))
            } catch (e: Exception) {
                reject(call, e)
            }
        }
    }

    @PluginMethod
    fun label(call: PluginCall) {
        val day = call.getString("day")
        if (day == null || !DAY.matches(day)) return call.reject("That isn't a business day.", "HUB_BAD_CALL")
        val link = linkFor(call) ?: return
        io.execute {
            try {
                call.resolve(JSObject().put("label", link.label(day) ?: JSONObject.NULL))
            } catch (e: Exception) {
                reject(call, e)
            }
        }
    }

    @PluginMethod
    fun read(call: PluginCall) {
        val since = if (call.data.has("since") && !call.data.isNull("since")) call.data.optLong("since", -1) else null
        val link = linkFor(call) ?: return
        io.execute {
            try {
                val res = if (since == null) link.state() else link.changes(since)
                call.resolve(JSObject().put("status", res.status).put("body", res.body))
            } catch (e: Exception) {
                reject(call, e)
            }
        }
    }

    @PluginMethod
    fun setAddress(call: PluginCall) {
        val businessId = call.getString("businessId")
        if (!validBusinessId(businessId)) return call.reject("That isn't a business id.", "HUB_BAD_CALL")
        val raw = call.getString("address")?.trim()?.takeIf { it.isNotEmpty() }
        val typed = if (raw == null) {
            null
        } else {
            HubAddresses.parse(raw)?.let(HubAddresses::format)
                ?: return call.reject("Type the hub PC's local address, like 192.168.1.20.", "HUB_BAD_ADDRESS")
        }
        HubRuntime.saveTyped(context, businessId!!, typed)
        call.resolve()
    }

    override fun handleOnDestroy() {
        super.handleOnDestroy()
        if (HubRuntime.listener === sink) {
            HubRuntime.listener = null
            // No page is left to send through the hub: drop the link, so the
            // background drain doesn't wait on a hub path nobody is using.
            HubRuntime.stop()
        }
        io.shutdown()
    }

    companion object {
        /** The largest batch the page hands the hub (the API's 1 MB plus envelope). */
        const val MAX_SEND = 1_200_000
        private val DAY = Regex("^\\d{4}-\\d{2}-\\d{2}$")
    }
}
