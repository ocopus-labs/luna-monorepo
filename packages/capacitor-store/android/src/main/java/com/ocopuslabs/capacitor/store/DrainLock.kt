package com.ocopuslabs.capacitor.store

/**
 * The one-replayer lock (offline-write-brief §3.5 rule 5, §11; NAT-12).
 *
 * On Android two things can send the outbox: the JS replayer in the WebView
 * while the app is open, and the WorkManager drain after it was backgrounded
 * or killed. Both run in the app process and take this lock around every
 * batch (read the unfinished commands → send → record the answers), so the
 * same command is never in flight twice. The server dedupes by command id
 * anyway (OFF-03a); the lock keeps the chain clean and the work single.
 *
 * It is a lease, not a monitor: the JS side holds it across an async HTTP
 * round trip and may die with it held (a WebView reload, a renderer crash),
 * so a holder that doesn't release within its TTL loses it. A process death
 * releases everything (it lives in memory only), which is right: nothing is
 * in flight any more.
 */
class DrainLock(private val now: () -> Long = System::currentTimeMillis) {
    private var holder: String? = null
    private var expiresAt: Long = 0L

    /** Take (or renew) the lease for [owner]; false while someone else holds a live one. */
    @Synchronized
    fun tryAcquire(owner: String, ttlMs: Long): Boolean {
        require(owner.isNotEmpty()) { "owner is required" }
        val t = now()
        val current = holder
        if (current != null && current != owner && expiresAt > t) return false
        holder = owner
        expiresAt = t + ttlMs.coerceIn(MIN_TTL_MS, MAX_TTL_MS)
        return true
    }

    /** Release, only if [owner] still holds it (a late release after expiry is a no-op). */
    @Synchronized
    fun release(owner: String) {
        if (holder == owner) {
            holder = null
            expiresAt = 0L
        }
    }

    /** Who holds a live lease, or null. */
    @Synchronized
    fun holder(): String? = holder?.takeIf { expiresAt > now() }

    companion object {
        const val MIN_TTL_MS = 5_000L
        const val MAX_TTL_MS = 10 * 60_000L

        /** The process-wide lock the plugin and the worker share. */
        val shared = DrainLock()
    }
}
