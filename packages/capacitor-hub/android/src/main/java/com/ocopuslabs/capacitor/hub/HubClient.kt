package com.ocopuslabs.capacitor.hub

import org.json.JSONObject
import java.net.InetSocketAddress
import java.util.concurrent.atomic.AtomicBoolean

/** This device's link to the hub (`HubClientStatus` in the web app, the Windows `ClientStatus`). */
data class HubStatus(
    /** `none` (no hub designated), `self`, `searching`, `connected`. */
    val state: String,
    val hubDeviceId: String? = null,
    val address: String? = null,
    val source: HubSource? = null,
) {
    companion object {
        val NONE = HubStatus("none")
    }
}

/**
 * What the hub says about authority, process-wide (LAN-02, §10.5), for the
 * NAT-12 background drain: while the hub is authority (or draining) and this
 * device is connected to it, the commands it holds (`HUB_HELD`) must not be
 * sent to the cloud again, so the drain worker yields to the hub path
 * ([holdsHeld]). Mirrors `hubLink.holdsHeld` in the web app: once the hub has
 * been draining for [DRAIN_WAIT_MS] (`HUB_DRAIN_WAIT_MS`) a device that
 * reaches the cloud itself stops waiting (the drain worker only runs with a
 * validated internet connection, so it counts as reaching the cloud).
 *
 * It lives in memory only: a killed process has no hub link, which is the
 * "hub lost" case (held commands go directly, the server dedupes).
 */
class HubLinkState(private val now: () -> Long = System::currentTimeMillis) {
    private var businessId: String? = null
    private var connected = false
    private var authority: String? = null
    private var drainingSince = 0L

    /**
     * Called (off the lock) when the hold ends for a business: the hub handed
     * back, or the link dropped. The app module schedules a background drain
     * then, so a worker that yielded during a long outage (and backed off)
     * doesn't wait out its whole backoff once there is nothing to wait for.
     */
    @Volatile
    var onRelease: ((businessId: String) -> Unit)? = null

    private fun holdsLocked(): Boolean {
        if (!connected) return false
        return when (authority) {
            "hub" -> true
            "draining" -> now() - drainingSince < DRAIN_WAIT_MS
            else -> false
        }
    }

    /** Run [change] under the lock; report a release once it is done. */
    private fun update(change: () -> Unit) {
        val released: String?
        synchronized(this) {
            val before = holdsLocked()
            val was = businessId
            change()
            released = if (before && !(holdsLocked() && businessId == was)) was else null
        }
        released?.let { b -> runCatching { onRelease?.invoke(b) } }
    }

    fun connected(businessId: String) = update {
        if (this.businessId != businessId) authority = null
        this.businessId = businessId
        connected = true
    }

    /** The link dropped (or stopped): whatever the hub said no longer holds. */
    fun lost(businessId: String? = null) = update {
        if (businessId == null || businessId == this.businessId) {
            connected = false
            authority = null
        }
    }

    fun authority(businessId: String, next: String?) = update {
        if (businessId == this.businessId) {
            if (next == "draining" && authority != "draining") drainingSince = now()
            authority = next
        }
    }

    /** Read a hub event's text; an `authority` event updates the state. */
    fun onEvent(businessId: String, text: String) {
        val o = runCatching { JSONObject(text) }.getOrNull() ?: return
        if (o.optString("type") == "authority") {
            val a = o.optString("authority")
            authority(businessId, a.takeIf { it == "cloud" || it == "hub" || it == "draining" })
        }
    }

    /** The hub is authority (or still within the drain wait) and this device reaches it. */
    @Synchronized
    fun holdsHeld(businessId: String): Boolean = businessId == this.businessId && holdsLocked()

    companion object {
        /** `HUB_DRAIN_WAIT_MS` in `@ocopus/domain`. */
        const val DRAIN_WAIT_MS = 120_000L

        /** The process-wide state the plugin writes and the drain worker reads. */
        val shared = HubLinkState()
    }
}

/** Reconnect timing: 2 s, doubling to 30 s, back to 2 s after a connection (the Windows loop). */
class HubBackoff(private val minMs: Long = 2_000, private val maxMs: Long = 30_000) {
    private var next = minMs

    /** The wait before the next search; each call doubles the following one. */
    fun next(): Long {
        val wait = next
        next = (next * 2).coerceAtMost(maxMs)
        return wait
    }

    fun reset() {
        next = minMs
    }
}

/**
 * The find-connect-follow loop of one till or KDS (the Windows
 * `hub_client_start` task), without the Android or network types so the JVM
 * tests drive it: re-read the trust list before every search after the first
 * (a manager may have moved or cleared the hub; the cached copy offline),
 * search (mDNS, last, typed), connect through the pin and `hello`, follow the
 * events until the link drops, then search again after [HubBackoff].
 */
class HubClientLoop(
    private val businessId: String,
    private val me: String,
    initial: HubTrust,
    private val deps: Deps,
    private val state: HubLinkState,
    private val onStatus: (HubStatus) -> Unit,
    private val onEvent: (String) -> Unit,
    private val backoff: HubBackoff = HubBackoff(),
    /**
     * False once this loop was replaced (a stop and a restart for the same
     * business): a loop still winding down must not write the process-wide
     * [HubLinkState] the new loop owns (it would clear or fake the hold the
     * drain worker reads).
     */
    private val isCurrent: () -> Boolean = { true },
) {
    /**
     * A hub that passed the pin and `hello`: its address, and its event
     * stream (blocks until it drops). [follow] calls `onOpen` once the hub
     * accepted the signed WebSocket upgrade, which proves it trusts this
     * device; only then is the link "connected".
     */
    interface Conn {
        val address: InetSocketAddress

        fun follow(onOpen: () -> Unit, onEvent: (String) -> Unit)
    }

    interface Deps {
        /** A fresh trust list (the cached one when the API can't be reached), or null. */
        fun trust(): HubTrust?

        /** mDNS answers for this hub, private addresses only. */
        fun browse(hubDeviceId: String): List<InetSocketAddress>

        /** The last address that worked, and the typed one. */
        fun stored(): Pair<String?, String?>

        fun saveLast(address: String)

        /** The pinned handshake and `hello`; throws when it isn't this business's hub. */
        fun connect(address: InetSocketAddress, hubDeviceId: String, spki: ByteArray): Conn

        /** Wait [ms]; false once the loop was stopped. */
        fun sleep(ms: Long): Boolean

        fun stopped(): Boolean
    }

    @Volatile
    var current: Conn? = null
        private set

    private var hubId: String = initial.hubDeviceId ?: ""
    private var spki: ByteArray = initial.hubSpki ?: ByteArray(0)

    fun run() {
        var first = true
        while (!deps.stopped()) {
            if (!first) {
                val fresh = deps.trust()
                if (fresh != null) {
                    val id = fresh.hubDeviceId
                    val key = fresh.hubSpki
                    if (id == null || id == me || key == null) {
                        // No hub any more (or this device became it).
                        onStatus(HubStatus.NONE)
                        if (!deps.sleep(NO_HUB_RECHECK_MS)) return
                        continue
                    }
                    if (id != hubId || !key.contentEquals(spki)) {
                        hubId = id
                        spki = key
                        backoff.reset()
                    }
                }
            }
            first = false
            onStatus(HubStatus("searching", hubId))
            val (last, typed) = deps.stored()
            val list = HubAddresses.candidates(runCatching { deps.browse(hubId) }.getOrDefault(emptyList()), last, typed)
            var found: Pair<Conn, HubSource>? = null
            for ((addr, source) in list) {
                if (deps.stopped()) return
                val conn = runCatching { deps.connect(addr, hubId, spki) }.getOrNull() ?: continue
                found = conn to source
                break
            }
            if (found != null) {
                val (conn, source) = found
                val address = HubAddresses.format(conn.address)
                val opened = AtomicBoolean(false)
                try {
                    conn.follow(
                        onOpen = {
                            if (!deps.stopped() && isCurrent()) {
                                opened.set(true)
                                backoff.reset()
                                deps.saveLast(address)
                                current = conn
                                state.connected(businessId)
                                onStatus(HubStatus("connected", hubId, address, source))
                            }
                        },
                        onEvent = { text ->
                            if (isCurrent()) {
                                state.onEvent(businessId, text)
                                onEvent(text)
                            }
                        },
                    )
                } catch (e: Exception) {
                    // Dropped (or refused before it opened): search again below.
                }
                current = null
                if (opened.get() && isCurrent()) state.lost(businessId)
                if (deps.stopped()) return
                if (opened.get()) onStatus(HubStatus("searching", hubId))
            }
            if (!deps.sleep(backoff.next())) return
        }
    }

    companion object {
        const val NO_HUB_RECHECK_MS = 60_000L
    }
}
