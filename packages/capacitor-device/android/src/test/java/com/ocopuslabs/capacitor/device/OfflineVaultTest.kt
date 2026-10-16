package com.ocopuslabs.capacitor.device

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test

/** The same cases as `session.rs`'s tests (OFF-02c): both shells keep one rule set. */
class OfflineVaultTest {
    private class MemoryStorage : OfflineVault.Storage {
        val values = HashMap<String, String>()
        override fun get(key: String) = values[key]
        override fun put(key: String, value: String) {
            values[key] = value
        }
        override fun remove(key: String) {
            values.remove(key)
        }
    }

    private var clock = T0
    private val fast = PinHasher(memoryKiB = 64, iterations = 1)

    private fun vault(storage: MemoryStorage = MemoryStorage()) = OfflineVault(storage, fast) { clock }

    private fun signedIn(user: String, storage: MemoryStorage = MemoryStorage()): OfflineVault {
        val v = vault(storage)
        v.onTokenSet(true)
        v.setSessionUser(user, hasToken = true)
        return v
    }

    private fun code(block: () -> Unit): String = try {
        block()
        fail("expected a refusal")
        ""
    } catch (e: OfflineVault.VaultException) {
        e.code
    }

    @Test
    fun validatesPinsAndIds() {
        assertTrue(OfflineVault.validPin("482915"))
        assertFalse(OfflineVault.validPin("4829") || OfflineVault.validPin("48a915"))
        assertTrue(OfflineVault.weakPin("111111") && OfflineVault.weakPin("123456") && OfflineVault.weakPin("890123"))
        assertFalse(OfflineVault.weakPin("482915"))
        assertTrue(OfflineVault.validUserId("aB3_x-9"))
        assertFalse(OfflineVault.validUserId("a,b") || OfflineVault.validUserId(""))
    }

    @Test
    fun hashesAtTheBriefCostAndVerifies() {
        val prod = PinHasher()
        val encoded = prod.hash("482915")
        assertTrue(encoded.startsWith("\$argon2id\$v=19\$m=65536,t=3,p=1\$"))
        assertFalse(encoded.contains("482915"))
        assertTrue(fast.verify("482915", fast.hash("482915")))
        assertFalse(fast.verify("000000", fast.hash("482915")))
        assertFalse(fast.verify("482915", "not-a-phc-string"))
    }

    @Test
    fun onlyTheSignedInPersonSetsTheirPin() {
        val v = signedIn(ASHA)
        assertEquals("NOT_SIGNED_IN_USER", code { v.setPin(RAVI, "482915", false, true) })
        assertEquals("INVALID_INPUT", code { v.setPin(ASHA, "1234", false, true) })
        assertEquals("INVALID_INPUT", code { v.setPin(ASHA, "123456", false, true) })
        val status = v.setPin(ASHA, "482915", false, true)
        assertTrue(status.getBoolean("set"))
        assertEquals(ASHA, status.getString("activeUser"))
        assertFalse(status.toString().contains("argon2"))
    }

    @Test
    fun startsLockedAfterARestartAndUnlocks() {
        val storage = MemoryStorage()
        signedIn(ASHA, storage).setPin(ASHA, "482915", false, true)
        val reopened = vault(storage)
        reopened.start(hasToken = true)
        assertTrue(reopened.isLocked)
        assertEquals("LOCKED", code { reopened.checkTokenRelease() })
        assertEquals(4, reopened.unlock(ASHA, "000000").remaining)
        assertTrue(reopened.unlock(ASHA, "482915").unlocked)
        reopened.checkTokenRelease()
    }

    @Test
    fun fiveWrongPinsLockFor15MinutesWithoutSigningOut() {
        val v = signedIn(ASHA)
        v.setPin(ASHA, "482915", false, true)
        v.lock(hasToken = true)
        for (left in 4 downTo 1) assertEquals(left, v.unlock(ASHA, "000000").remaining)
        val last = v.unlock(ASHA, "000000")
        assertFalse(last.unlocked)
        assertEquals(T0 + OfflineVault.PIN_LOCK_MS, last.lockedUntil)
        assertFalse(v.unlock(ASHA, "482915").unlocked)
        assertTrue(v.isLocked)
        // Winding the clock back doesn't shorten the lock.
        clock = T0 - 10 * H
        assertFalse(v.unlock(ASHA, "482915").unlocked)
        clock = T0 + OfflineVault.PIN_LOCK_MS + 1
        assertTrue(v.unlock(ASHA, "482915").unlocked)
    }

    @Test
    fun aSecondLockoutNeedsAnOnlineSignIn() {
        val v = signedIn(ASHA)
        v.setPin(ASHA, "482915", true, true)
        v.lock(true)
        repeat(5) { v.unlock(ASHA, "000000") }
        // Move the clock past the lock and guess five more times.
        clock = T0 + OfflineVault.PIN_LOCK_MS + 1
        repeat(4) { assertFalse(v.unlock(ASHA, "000000").needsOnline) }
        val last = v.unlock(ASHA, "000000")
        assertTrue(last.needsOnline)
        assertNull(last.lockedUntil)
        clock = T0 + 10 * H
        val right = v.unlock(ASHA, "482915")
        assertFalse(right.unlocked)
        assertTrue(right.needsOnline)
        // She signs in again online: the lock ends.
        v.onTokenSet(true)
        v.setSessionUser(ASHA, true)
        v.lock(true)
        assertTrue(v.unlock(ASHA, "482915").unlocked)
    }

    @Test
    fun anOfflineUserCannotReplaceOrRemoveTheSignedInPersonsPin() {
        val storage = MemoryStorage()
        val v = signedIn(RAVI, storage)
        v.setPin(RAVI, "730264", true, true)
        v.onSignOut()
        v.onTokenSet(true)
        v.setSessionUser(ASHA, true)
        v.setPin(ASHA, "482915", false, true)
        v.lock(true)
        assertTrue(v.unlock(RAVI, "730264").unlocked)
        assertEquals("NOT_SIGNED_IN_USER", code { v.setPin(ASHA, "111222", false, true) })
        assertEquals("NOT_SIGNED_IN_USER", code { v.clearPin(ASHA) })
        v.clearPin(RAVI)
    }

    @Test
    fun aNewSignInDropsThePreviousPersonsPinUnlessKept() {
        val storage = MemoryStorage()
        signedIn(ASHA, storage).apply {
            setPin(ASHA, "482915", false, true)
            onTokenSet(true)
        }
        assertNull(storage.get("pin.$ASHA"))
        signedIn(ASHA, storage).apply {
            setPin(ASHA, "482915", true, true)
            onTokenSet(true)
        }
        assertNotNull(storage.get("pin.$ASHA"))
        // A user id "index" can't overwrite the index.
        val v = vault(storage)
        v.onTokenSet(true)
        v.setSessionUser("index", true)
        v.setPin("index", "482915", false, true)
        assertEquals(2, v.status().getJSONArray("users").length())
    }

    @Test
    fun anOfflineSwitchWithholdsTheTokenFromTheOtherPerson() {
        val storage = MemoryStorage()
        val v = signedIn(RAVI, storage)
        v.setPin(RAVI, "730264", true, true)
        v.onSignOut()
        assertNotNull(storage.get("pin.$RAVI"))
        v.onTokenSet(true)
        v.setSessionUser(ASHA, true)
        v.setPin(ASHA, "482915", false, true)
        v.lock(true)
        assertTrue(v.unlock(RAVI, "730264").unlocked)
        assertEquals("OTHER_USER", code { v.checkTokenRelease() })
        assertEquals("OTHER_USER", code { v.setSessionUser(RAVI, true) })
        v.lock(true)
        assertTrue(v.unlock(ASHA, "482915").unlocked)
        v.checkTokenRelease()
    }

    /** Ravi (a manager) kept his PIN here; Asha signed in and unlocked. */
    private fun managerAndCashier(storage: MemoryStorage = MemoryStorage()): OfflineVault {
        val v = signedIn(RAVI, storage)
        v.setPin(RAVI, "730264", true, true)
        v.onSignOut()
        v.onTokenSet(true)
        v.setSessionUser(ASHA, true)
        v.setPin(ASHA, "482915", false, true)
        v.lock(true)
        assertTrue(v.unlock(ASHA, "482915").unlocked)
        return v
    }

    @Test
    fun aManagerApprovesWithTheirPinWithoutTakingOverTheSession() {
        val v = managerAndCashier()
        assertEquals(4, v.verifyApprover(RAVI, "000000").remaining)
        val ok = v.verifyApprover(RAVI, "730264")
        assertTrue(ok.unlocked)
        // Asha is still the one using the app, and still gets her token.
        assertEquals(ASHA, v.status().getString("activeUser"))
        assertFalse(v.isLocked)
        v.checkTokenRelease()
        // A right PIN resets the manager's wrong tries.
        assertEquals(OfflineVault.MAX_PIN_ATTEMPTS, v.status().getJSONArray("users").let { users ->
            (0 until users.length()).map { users.getJSONObject(it) }.first { it.getString("userId") == RAVI }.getInt("remaining")
        })
        assertEquals("NO_PIN", code { v.verifyApprover("user_nobody", "730264") })
        assertEquals("INVALID_INPUT", code { v.verifyApprover("a,b", "730264") })
    }

    @Test
    fun fiveWrongApprovalPinsLockThatManagersPinFor15Minutes() {
        val v = managerAndCashier()
        repeat(4) { assertFalse(v.verifyApprover(RAVI, "000000").unlocked) }
        val last = v.verifyApprover(RAVI, "000000")
        assertEquals(T0 + OfflineVault.PIN_LOCK_MS, last.lockedUntil)
        // Locked for approvals and for unlocking alike, even with the right PIN.
        assertFalse(v.verifyApprover(RAVI, "730264").unlocked)
        // Asha keeps working.
        assertEquals(ASHA, v.status().getString("activeUser"))
        v.checkTokenRelease()
        // Winding the clock back doesn't shorten it (the high-water mark).
        clock = T0 - 10 * H
        assertFalse(v.verifyApprover(RAVI, "730264").unlocked)
        clock = T0 + OfflineVault.PIN_LOCK_MS + 1
        assertTrue(v.verifyApprover(RAVI, "730264").unlocked)
    }

    @Test
    fun approvalsAreRefusedWhileTheAppIsLocked() {
        val v = managerAndCashier()
        v.lock(true)
        assertEquals("LOCKED", code { v.verifyApprover(RAVI, "730264") })
    }

    @Test
    fun signOutRemovesThePinUnlessKept() {
        val storage = MemoryStorage()
        val v = signedIn(ASHA, storage)
        v.setPin(ASHA, "482915", false, true)
        v.onSignOut()
        assertNull(storage.get("pin.$ASHA"))
        val w = signedIn(ASHA, storage)
        w.setPin(ASHA, "482915", true, true)
        w.onSignOut()
        assertNotNull(storage.get("pin.$ASHA"))
        w.clearAllPins()
        assertNull(storage.get("pin.$ASHA"))
    }

    @Test
    fun aClockSetBackIsFlaggedUntilTheServerAnswers() {
        val storage = MemoryStorage()
        val v = signedIn(ASHA, storage)
        assertFalse(v.clock(null).getBoolean("back"))
        clock = T0 + 2 * H
        assertFalse(v.clock(null).getBoolean("back"))
        clock = T0
        val back = v.clock(null)
        assertTrue(back.getBoolean("back"))
        assertEquals(T0 + 2 * H, back.getLong("now"))
        // Survives a restart.
        assertTrue(vault(storage).clock(null).getBoolean("back"))
        val fixed = vault(storage).clock(T0 + 10 * 60_000L)
        assertFalse(fixed.getBoolean("back"))
        assertEquals(10 * 60_000L, fixed.getLong("skewMs"))
    }

    @Test
    fun smallStepsBackPassButAddUp() {
        val v = signedIn(ASHA)
        v.clock(null)
        val step = OfflineVault.CLOCK_TOLERANCE_MS - 60_000L
        clock = T0 - step
        assertFalse(v.clock(null).getBoolean("back"))
        clock = T0 - 2 * step
        assertTrue(v.clock(null).getBoolean("back"))
    }

    // ── Cheap tablets (NAT-12, offline-write-brief §11: the high-water rule matters most here) ──

    @Test
    fun aSlowlyDriftingTabletKeepsWorkingAndCarriesTheServerOffset() {
        val storage = MemoryStorage()
        val v = signedIn(ASHA, storage)
        // Last contact: the tablet runs 4 minutes behind the server.
        v.clock(T0 + 4 * 60_000L)
        // 72 hours offline, losing another 3 minutes: never "back", and `now`
        // stays the server's time as best known (device + last offset).
        for (hour in 1..72) {
            clock = T0 + hour * H - hour * 2_500L
            val c = v.clock(null)
            assertFalse(c.getBoolean("back"))
            assertEquals(clock + 4 * 60_000L, c.getLong("now"))
        }
        // The background drain reads the offset from the same sealed entry (DeviceCredentials).
        val saved = org.json.JSONObject(storage.values[OfflineVault.KEY_CLOCK]!!)
        assertEquals(4 * 60_000L, saved.getLong("skewMs"))
    }

    @Test
    fun aTabletThatLostItsClockOnRebootIsStoppedUntilTheServerAnswers() {
        val storage = MemoryStorage()
        val v = signedIn(ASHA, storage)
        v.clock(T0)
        clock = T0 + 5 * H
        v.clock(null)
        // No RTC battery: the reboot comes up in 1970.
        clock = 0L
        val restarted = vault(storage)
        restarted.start(hasToken = true)
        val c = restarted.clock(null)
        assertTrue(c.getBoolean("back"))
        // Expiry is checked against the high-water mark, never the 1970 clock.
        assertTrue(c.getLong("now") >= T0 + 4 * H)
        assertTrue(restarted.clock(T0 + 5 * H + 60_000L).getBoolean("back").not())
    }

    companion object {
        const val ASHA = "user_asha"
        const val RAVI = "user_ravi"
        const val T0 = 1_792_000_000_000L
        const val H = 3_600_000L
    }
}
