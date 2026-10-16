package com.ocopuslabs.capacitor.hub

import android.content.Context
import java.net.InetSocketAddress
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit

/**
 * The process-wide hub client (NAT-13): at most one link, for one business,
 * kept outside the plugin instance so an activity recreate doesn't drop it.
 * The app module sets [credentials] (it composes this plugin with
 * `@ocopus/capacitor-device`).
 */
object HubRuntime {
    /** Set by the app module: the Keystore device key, id, session and clock offset. */
    @Volatile
    var credentials: ((Context) -> HubCredentials)? = null

    private const val PREFS = "ocopus.hub"

    /** Where status changes and hub events go (the live plugin instance; replaced when it is recreated). */
    interface Listener {
        fun onStatus(status: HubStatus)

        fun onEvent(text: String)
    }

    @Volatile
    var listener: Listener? = null

    class Running(
        val businessId: String,
        val loop: HubClientLoop,
        val stop: CountDownLatch,
        val thread: Thread,
        @Volatile var status: HubStatus,
    ) {
        /**
         * The hub's last `authority` event on the current connection. The hub
         * announces authority only on connect and on change, but the link
         * outlives the page (a WebView reload, an activity recreate): a page
         * that starts following a link already up gets it replayed.
         */
        @Volatile
        var lastAuthority: String? = null
    }

    @Volatile
    private var running: Running? = null

    fun current(): Running? = running

    private fun prefs(context: Context) = context.applicationContext.getSharedPreferences(PREFS, Context.MODE_PRIVATE)

    /** The cached trust list (public keys only; app-private, never backed up). */
    fun cachedTrust(context: Context, businessId: String): String? = prefs(context).getString("trust.$businessId", null)

    fun cacheTrust(context: Context, businessId: String, raw: String) {
        prefs(context).edit().putString("trust.$businessId", raw).apply()
    }

    fun stored(context: Context, businessId: String): Pair<String?, String?> {
        val p = prefs(context)
        return p.getString("last.$businessId", null) to p.getString("typed.$businessId", null)
    }

    fun saveLast(context: Context, businessId: String, address: String) {
        prefs(context).edit().putString("last.$businessId", address).apply()
    }

    fun saveTyped(context: Context, businessId: String, address: String?) {
        prefs(context).edit().apply { if (address == null) remove("typed.$businessId") else putString("typed.$businessId", address) }.apply()
    }

    /**
     * The trust list for [businessId]: fresh from the API ([fetch]) and saved,
     * else the copy saved while online when the API can't be reached. When
     * the API refuses (signed out, 401, 403: a member removed, the device
     * revoked, the feature off) the saved copy is forgotten and there is no
     * hub to follow: a refusal is never treated as being offline.
     */
    fun readTrust(context: Context, businessId: String, fetch: () -> String): HubTrust? =
        readTrust(
            fetch,
            save = { cacheTrust(context, businessId, it) },
            saved = { cachedTrust(context, businessId) },
            forget = { prefs(context).edit().remove("trust.$businessId").apply() },
        )

    /** [readTrust] without Android preferences (the JVM tests drive it). */
    fun readTrust(fetch: () -> String, save: (String) -> Unit, saved: () -> String?, forget: () -> Unit): HubTrust? {
        val raw = try {
            fetch().also(save)
        } catch (e: HubException) {
            if (e.code in REFUSED) {
                forget()
                return HubTrust(null, null)
            }
            saved()
        } catch (e: Exception) {
            saved()
        }
        return raw?.let { runCatching { HubTrust.parse(it) }.getOrNull() }
    }

    private val REFUSED = setOf("HUB_TRUST_REFUSED", "HUB_NOT_SIGNED_IN", "HUB_NOT_PAIRED")

    /** Saved state belongs to one device id: paired again as another, forget it all. */
    fun adoptDevice(context: Context, deviceId: String) {
        val p = prefs(context)
        if (p.getString("device", null) == deviceId) return
        p.edit().clear().putString("device", deviceId).apply()
    }

    /** Forget everything for every business (a wipe or an unpair). */
    fun clear(context: Context) {
        stop()
        prefs(context).edit().clear().apply()
    }

    @Synchronized
    fun stop() {
        val r = running ?: return
        running = null
        r.stop.countDown()
        r.thread.interrupt()
        HubLinkState.shared.lost(r.businessId)
    }

    /**
     * Start following [trust]'s hub for [businessId] (the caller already
     * handled no hub / this device is the hub / no pinnable key).
     */
    @Synchronized
    fun start(
        context: Context,
        businessId: String,
        me: String,
        trust: HubTrust,
        fetchTrust: () -> HubTrust?,
        signer: HubRequestSigner,
    ): HubStatus {
        stop()
        val app = context.applicationContext
        val stop = CountDownLatch(1)
        val browser = NsdHubBrowser(app)
        val initial = HubStatus("searching", trust.hubDeviceId)
        lateinit var holder: Running
        val deps = object : HubClientLoop.Deps {
            override fun trust(): HubTrust? = fetchTrust()

            override fun browse(hubDeviceId: String) = browser.browse(hubDeviceId)

            override fun stored() = stored(app, businessId)

            override fun saveLast(address: String) = saveLast(app, businessId, address)

            override fun connect(address: InetSocketAddress, hubDeviceId: String, spki: ByteArray): HubClientLoop.Conn {
                val link = HubLink.connect(address, businessId, hubDeviceId, spki, signer)
                return LinkConn(link, stop)
            }

            override fun sleep(ms: Long): Boolean = !stop.await(ms, TimeUnit.MILLISECONDS)

            override fun stopped(): Boolean = stop.count == 0L
        }
        val loop = HubClientLoop(
            businessId, me, trust, deps, HubLinkState.shared,
            onStatus = { s ->
                if (running === holder) {
                    val changed = holder.status != s
                    holder.status = s
                    if (s.state != "connected") holder.lastAuthority = null
                    if (changed) listener?.onStatus(s)
                }
            },
            onEvent = { text ->
                if (running === holder) {
                    if (isAuthority(text)) holder.lastAuthority = text
                    listener?.onEvent(text)
                }
            },
            isCurrent = { running === holder },
        )
        val thread = Thread({ loop.run() }, "ocopus-hub-client").apply { isDaemon = true }
        holder = Running(businessId, loop, stop, thread, initial)
        running = holder
        thread.start()
        return initial
    }

    internal fun isAuthority(text: String): Boolean =
        runCatching { org.json.JSONObject(text).optString("type") == "authority" }.getOrDefault(false)

    /** The connected link for [businessId], or null. */
    fun link(businessId: String): HubLink? {
        val r = running ?: return null
        if (r.businessId != businessId) return null
        return (r.loop.current as? LinkConn)?.link
    }

    /** Any connected link (the plugin's send/read act on the one running business). */
    fun link(): HubLink? = (running?.loop?.current as? LinkConn)?.link

    class LinkConn(val link: HubLink, private val stop: CountDownLatch) : HubClientLoop.Conn {
        override val address: InetSocketAddress get() = link.address

        override fun follow(onOpen: () -> Unit, onEvent: (String) -> Unit) = link.subscribe(onEvent, stop, onOpen)
    }
}
