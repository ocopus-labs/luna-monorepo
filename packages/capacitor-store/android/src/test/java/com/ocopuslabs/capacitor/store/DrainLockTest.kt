package com.ocopuslabs.capacitor.store

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class DrainLockTest {
    private var t = 0L
    private val lock = DrainLock { t }

    @Test
    fun `one holder at a time`() {
        assertTrue(lock.tryAcquire("js:a", 60_000))
        assertFalse(lock.tryAcquire("worker", 60_000))
        assertEquals("js:a", lock.holder())
        lock.release("js:a")
        assertTrue(lock.tryAcquire("worker", 60_000))
        assertFalse(lock.tryAcquire("js:a", 60_000))
    }

    @Test
    fun `the holder may renew its lease`() {
        assertTrue(lock.tryAcquire("js:a", 10_000))
        t += 9_000
        assertTrue(lock.tryAcquire("js:a", 10_000))
        t += 9_000
        assertFalse(lock.tryAcquire("worker", 10_000))
    }

    @Test
    fun `an abandoned lease expires`() {
        assertTrue(lock.tryAcquire("js:a", 10_000))
        t += 10_001
        assertNull(lock.holder())
        assertTrue(lock.tryAcquire("worker", 10_000))
    }

    @Test
    fun `only the holder releases, and a late release is a no-op`() {
        assertTrue(lock.tryAcquire("js:a", 10_000))
        lock.release("worker")
        assertEquals("js:a", lock.holder())
        t += 20_000
        assertTrue(lock.tryAcquire("worker", 10_000))
        lock.release("js:a") // the old holder comes back late
        assertEquals("worker", lock.holder())
    }

    @Test
    fun `the lease is clamped`() {
        assertTrue(lock.tryAcquire("js:a", 1))
        t += DrainLock.MIN_TTL_MS - 1
        assertFalse(lock.tryAcquire("worker", 1))
        assertTrue(lock.tryAcquire("js:b", Long.MAX_VALUE).not())
        t += DrainLock.MIN_TTL_MS
        assertTrue(lock.tryAcquire("js:b", Long.MAX_VALUE))
        t += DrainLock.MAX_TTL_MS + 1
        assertTrue(lock.tryAcquire("worker", 1))
    }
}
