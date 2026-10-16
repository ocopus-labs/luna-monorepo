package com.ocopuslabs.capacitor.device

import org.json.JSONArray
import org.json.JSONObject

/**
 * Per-person device PINs, the app lock and the clock high-water mark on a
 * shared Android device (OFF-02c, offline-write-brief §6.4–6.5). The same
 * rules as the desktop app's `session.rs`, line for line:
 *
 * - Each person sets their own PIN while signed in online; it is exactly 6
 *   digits, never a repeat or a run, and kept only as an Argon2id hash
 *   (m = 64 MiB, t = 3) in [Storage] (Keystore-sealed in the app). JS only
 *   learns "right", "wrong, N left" or "locked until"; the hash never crosses.
 * - Five wrong tries lock that person's PIN for 15 minutes, measured on a
 *   clock that never runs backwards (the high-water mark); five more after
 *   that lock it until they sign in online (brief §6.5), so moving the clock
 *   forward buys at most ten guesses.
 * - Nobody changes or removes another person's PIN: while someone has
 *   unlocked the app offline, only their own PIN can be changed.
 * - While the app is locked, or someone other than the signed-in person
 *   unlocked it (an offline user switch), the session token is withheld.
 * - Sign-out removes the signed-in person's PIN unless they kept it.
 * - The high-water mark: a device clock that steps back past the tolerance
 *   sets `back` until the next server contact; offline writes stop meanwhile.
 *
 * Pure Kotlin over [Storage], [Hasher] and a clock, so it is unit-tested on
 * the JVM.
 */
internal class OfflineVault(
    private val storage: Storage,
    private val hasher: Hasher,
    private val now: () -> Long = System::currentTimeMillis,
) {
    interface Storage {
        fun get(key: String): String?
        fun put(key: String, value: String)
        fun remove(key: String)
    }

    interface Hasher {
        fun hash(pin: String): String
        fun verify(pin: String, encoded: String): Boolean
    }

    class VaultException(val code: String, message: String) : Exception(message)

    data class PinRecord(
        val hash: String,
        val failures: Int,
        val lockedUntil: Long?,
        val keep: Boolean,
        val setAt: Long,
        /** Lockouts since the last right PIN; [MAX_LOCKOUTS] needs an online sign-in. */
        val lockouts: Int = 0,
    )

    data class ClockState(val highWater: Long, val skewMs: Long, val back: Boolean)

    data class UnlockResult(
        val unlocked: Boolean,
        val remaining: Int,
        val lockedUntil: Long?,
        val needsOnline: Boolean = false,
    )

    @Volatile
    private var locked: Boolean = false

    @Volatile
    private var active: String? = null

    private var clockState: ClockState? = null

    init {
        clockState = readClock()
    }

    /** Locked at start when the signed-in person has a PIN and a token is held. */
    @Synchronized
    fun start(hasToken: Boolean) {
        locked = hasToken && sessionUser()?.let { pin(it) } != null
    }

    val isLocked: Boolean get() = locked

    val activeUser: String? get() = active

    fun sessionUser(): String? = storage.get(KEY_SESSION_USER)

    // ── Token gate ──────────────────────────────────────────────────────

    /** Throws `LOCKED` / `OTHER_USER` when the token must not be handed out. */
    @Synchronized
    fun checkTokenRelease() {
        if (locked) throw VaultException("LOCKED", "Enter your PIN to carry on.")
        val a = active
        val s = sessionUser()
        if (a != null && s != null && a != s) {
            throw VaultException("OTHER_USER", "Someone else is using the app offline. Sign in to go online.")
        }
    }

    /** A token was saved; [changed] = a different sign-in from before. */
    @Synchronized
    fun onTokenSet(changed: Boolean) {
        if (changed) {
            // A new sign-in: the previous person's PIN goes unless they kept it.
            sessionUser()?.let { user -> if (pin(user)?.keep == false) removePin(user) }
            storage.remove(KEY_SESSION_USER)
            active = null
        }
        locked = false
    }

    /** Sign-out: the signed-in person's PIN goes unless they kept it. */
    @Synchronized
    fun onSignOut() {
        sessionUser()?.let { user -> if (pin(user)?.keep == false) removePin(user) }
        storage.remove(KEY_SESSION_USER)
        active = null
        locked = false
    }

    @Synchronized
    fun setSessionUser(userId: String, hasToken: Boolean): JSONObject {
        if (!validUserId(userId)) throw VaultException("INVALID_INPUT", "That isn't a user id.")
        if (locked) throw VaultException("LOCKED", "Enter your PIN to carry on.")
        if (!hasToken) throw VaultException("SIGNED_OUT", "Sign in first.")
        // Once told, the owner of a token never changes (a new sign-in clears it).
        val current = sessionUser()
        if (current != null && current != userId) {
            throw VaultException("OTHER_USER", "This sign-in belongs to someone else. Sign in again.")
        }
        val a = active
        if (a != null && a != userId) {
            throw VaultException("OTHER_USER", "Someone else is using the app offline. Sign in to go online.")
        }
        storage.put(KEY_SESSION_USER, userId)
        // They signed in online with their password: an online-only PIN lock ends.
        pin(userId)?.let { r ->
            if (r.lockouts >= MAX_LOCKOUTS || r.lockedUntil != null) {
                savePin(userId, r.copy(lockouts = 0, failures = 0, lockedUntil = null))
            }
        }
        return status()
    }

    /** Unpairing: every PIN on the device goes. */
    @Synchronized
    fun clearAllPins() {
        for (user in index()) storage.remove(pinKey(user))
        storage.remove(KEY_INDEX)
        active = null
        locked = false
    }

    // ── Clock ───────────────────────────────────────────────────────────

    private fun readClock(): ClockState? = try {
        storage.get(KEY_CLOCK)?.let { raw ->
            val o = JSONObject(raw)
            if (o.optInt("v") != 1) null
            else ClockState(o.getLong("highWater"), o.getLong("skewMs"), o.getBoolean("back"))
        }
    } catch (e: Exception) {
        null
    }

    private fun saveClock(c: ClockState) {
        storage.put(
            KEY_CLOCK,
            JSONObject().put("v", 1).put("highWater", c.highWater).put("skewMs", c.skewMs).put("back", c.back).toString(),
        )
    }

    /** A tick, or a server contact when [serverMs] is the server's clock. */
    @Synchronized
    fun clock(serverMs: Long?): JSONObject {
        val deviceNow = now()
        val prev = clockState
        val next = when {
            serverMs != null -> ClockState(deviceNow, serverMs - deviceNow, false)
            prev == null -> ClockState(deviceNow, 0, false)
            deviceNow < prev.highWater - CLOCK_TOLERANCE_MS -> prev.copy(back = true)
            else -> prev.copy(highWater = maxOf(prev.highWater, deviceNow))
        }
        val persist = prev == null || serverMs != null || prev.back != next.back ||
            next.highWater - prev.highWater >= CLOCK_PERSIST_STEP_MS
        if (persist) saveClock(next)
        clockState = if (persist || prev == null) next else prev.copy(highWater = next.highWater)
        return JSONObject()
            .put("highWater", next.highWater)
            .put("skewMs", next.skewMs)
            .put("back", next.back)
            .put("now", maxOf(deviceNow, next.highWater) + next.skewMs)
    }

    private fun steadyNow(): Long = maxOf(now(), clockState?.highWater ?: Long.MIN_VALUE)

    private fun skew(): Long = clockState?.skewMs ?: 0

    // ── PIN records ─────────────────────────────────────────────────────

    private fun pinKey(user: String) = "$KEY_PIN_PREFIX$user"

    private fun pin(user: String): PinRecord? = try {
        storage.get(pinKey(user))?.let { raw ->
            val o = JSONObject(raw)
            if (o.optInt("v") != 2) null
            else PinRecord(
                hash = o.getString("hash"),
                failures = o.optInt("failures", 0),
                lockedUntil = if (o.isNull("lockedUntil") || !o.has("lockedUntil")) null else o.getLong("lockedUntil"),
                keep = o.optBoolean("keep", false),
                setAt = o.optLong("setAt", 0),
                lockouts = o.optInt("lockouts", 0),
            )
        }
    } catch (e: Exception) {
        null
    }

    private fun savePin(user: String, r: PinRecord) {
        storage.put(
            pinKey(user),
            JSONObject()
                .put("v", 2)
                .put("hash", r.hash)
                .put("failures", r.failures)
                .put("lockedUntil", r.lockedUntil ?: JSONObject.NULL)
                .put("keep", r.keep)
                .put("setAt", r.setAt)
                .put("lockouts", r.lockouts)
                .toString(),
        )
    }

    private fun index(): List<String> = try {
        val arr = JSONArray(storage.get(KEY_INDEX) ?: "[]")
        (0 until arr.length()).map { arr.getString(it) }.filter(::validUserId)
    } catch (e: Exception) {
        emptyList()
    }

    private fun saveIndex(ids: List<String>) {
        storage.put(KEY_INDEX, JSONArray(ids).toString())
    }

    private fun removePin(user: String) {
        storage.remove(pinKey(user))
        saveIndex(index().filter { it != user })
    }

    @Synchronized
    fun status(): JSONObject {
        val clock = clock(null)
        val now = steadyNow()
        val skew = skew()
        val users = JSONArray()
        val session = sessionUser()
        var set = false
        for (id in index()) {
            val r = pin(id) ?: continue
            val until = r.lockedUntil?.takeIf { it > now }
            val needsOnline = r.lockouts >= MAX_LOCKOUTS
            if (id == session) set = true
            users.put(
                JSONObject()
                    .put("userId", id)
                    .put("keep", r.keep)
                    .put("remaining", if (until != null || needsOnline) 0 else maxOf(0, MAX_PIN_ATTEMPTS - r.failures))
                    .put("lockedUntil", until?.let { it + skew } ?: JSONObject.NULL)
                    .put("needsOnline", needsOnline)
                    .put("setAt", r.setAt),
            )
        }
        return JSONObject()
            .put("locked", locked)
            .put("activeUser", active ?: JSONObject.NULL)
            .put("sessionUser", session ?: JSONObject.NULL)
            .put("set", set)
            .put("users", users)
            .put("clock", clock)
    }

    @Synchronized
    fun setPin(userId: String, pin: String, keep: Boolean, hasToken: Boolean): JSONObject {
        if (locked) throw VaultException("LOCKED", "Enter your PIN to carry on.")
        if (!hasToken) throw VaultException("SIGNED_OUT", "Sign in before setting a PIN.")
        if (sessionUser() != userId) {
            throw VaultException("NOT_SIGNED_IN_USER", "Only the person signed in can set their PIN.")
        }
        // Someone else unlocked the app offline: they can't replace the
        // signed-in person's PIN (and so get their token).
        val a = active
        if (a != null && a != userId) {
            throw VaultException("NOT_SIGNED_IN_USER", "Only that person can change their PIN.")
        }
        if (!validPin(pin)) throw VaultException("INVALID_INPUT", "A PIN is 6 digits.")
        if (weakPin(pin)) {
            throw VaultException("INVALID_INPUT", "That PIN is too easy to guess. Avoid repeats and runs like 123456.")
        }
        val ids = index().toMutableList()
        if (userId !in ids) {
            if (ids.size >= MAX_PIN_USERS) {
                throw VaultException("PIN_USERS_FULL", "This device already has the most PINs it can hold.")
            }
            ids.add(userId)
        }
        savePin(userId, PinRecord(hasher.hash(pin), 0, null, keep, now()))
        saveIndex(ids)
        active = userId
        return status()
    }

    @Synchronized
    fun clearPin(userId: String): JSONObject {
        if (locked) throw VaultException("LOCKED", "Enter your PIN to carry on.")
        val a = active
        val own = if (a != null) a == userId else sessionUser() == userId
        if (!own) {
            throw VaultException("NOT_SIGNED_IN_USER", "Only that person can remove their PIN.")
        }
        removePin(userId)
        return status()
    }

    @Synchronized
    fun lock(hasToken: Boolean): JSONObject {
        if (index().isNotEmpty() && hasToken) {
            locked = true
            active = null
        }
        return status()
    }

    @Synchronized
    fun unlock(userId: String, pin: String): UnlockResult {
        val result = checkPin(userId, pin)
        if (result.unlocked) {
            active = userId
            locked = false
        }
        return result
    }

    /**
     * OFF-07 (offline-write-brief §9): a manager's own PIN to approve someone
     * else's action on this device, without unlocking the app as them (the
     * person using it stays who they are). The same record, the same 5 wrong
     * → 15 min lock on the high-water clock and the same second-lockout rule
     * as [unlock], so approving is no extra way to guess. Refused while the
     * app is locked: an approval happens inside someone's unlocked session.
     */
    @Synchronized
    fun verifyApprover(userId: String, pin: String): UnlockResult {
        if (locked) throw VaultException("LOCKED", "Unlock the app first.")
        return checkPin(userId, pin)
    }

    /** The PIN check shared by [unlock] and [verifyApprover]; counts failures. */
    private fun checkPin(userId: String, pin: String): UnlockResult {
        if (!validUserId(userId)) throw VaultException("INVALID_INPUT", "That isn't a user id.")
        var r = pin(userId) ?: throw VaultException("NO_PIN", "There's no PIN for that person here.")
        clock(null)
        val now = steadyNow()
        val skew = skew()
        if (r.lockouts >= MAX_LOCKOUTS) return UnlockResult(false, 0, null, needsOnline = true)
        r.lockedUntil?.let { until ->
            if (until > now) return UnlockResult(false, 0, until + skew)
            r = r.copy(lockedUntil = null, failures = 0)
        }
        val ok = validPin(pin) && hasher.verify(pin, r.hash)
        if (ok) {
            savePin(userId, r.copy(failures = 0, lockedUntil = null, lockouts = 0))
            return UnlockResult(true, MAX_PIN_ATTEMPTS, null)
        }
        val failures = r.failures + 1
        return if (failures >= MAX_PIN_ATTEMPTS) {
            val until = now + PIN_LOCK_MS
            val lockouts = r.lockouts + 1
            val needsOnline = lockouts >= MAX_LOCKOUTS
            savePin(userId, r.copy(failures = 0, lockedUntil = if (needsOnline) null else until, lockouts = lockouts))
            UnlockResult(false, 0, if (needsOnline) null else until + skew, needsOnline)
        } else {
            savePin(userId, r.copy(failures = failures))
            UnlockResult(false, MAX_PIN_ATTEMPTS - failures, null)
        }
    }

    companion object {
        const val MAX_PIN_ATTEMPTS = 5
        const val PIN_LOCK_MS = 15 * 60_000L
        const val MAX_LOCKOUTS = 2
        const val CLOCK_TOLERANCE_MS = 5 * 60_000L
        const val MAX_PIN_USERS = 50
        private const val CLOCK_PERSIST_STEP_MS = 60_000L
        private const val KEY_SESSION_USER = "session.user"
        private const val KEY_PIN_PREFIX = "pin."
        private const val KEY_INDEX = "pins.index"
        internal const val KEY_CLOCK = "offline.clock"

        fun validUserId(id: String): Boolean =
            id.length in 1..64 && id.all { it in 'a'..'z' || it in 'A'..'Z' || it in '0'..'9' || it == '-' || it == '_' }

        fun validPin(pin: String): Boolean = pin.length == 6 && pin.all { it in '0'..'9' }

        /** One repeated digit or a run up or down (`isWeakPin` in `@ocopus/domain`). */
        fun weakPin(pin: String): Boolean {
            if (pin.length < 2 || !pin.all { it in '0'..'9' }) return false
            val d = pin.map { it - '0' }
            val steps = d.zipWithNext { a, b -> (b - a + 10) % 10 }
            return steps.all { it == 0 } || steps.all { it == 1 } || steps.all { it == 9 }
        }
    }
}
