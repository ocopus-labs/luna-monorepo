package com.ocopuslabs.capacitor.store

import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test

/** Opening the store never throws away unsent sales on a transient failure (NAT-12 review). */
class StoreOpenerTest {
    private class Keys(var next: () -> KeyLoad) : KeySource {
        var created = 0
        override fun load(): KeyLoad = next()
        override fun create(): ByteArray {
            created += 1
            return byteArrayOf(created.toByte())
        }
    }

    private var exists = true
    private var setAside = 0
    private val opened = ArrayList<ByteArray>()

    private fun open(keys: KeySource, failFirst: Exception? = null): String {
        var fail = failFirst
        return StoreOpener.open(
            keys = keys,
            fileExists = { exists },
            setAside = {
                setAside += 1
                exists = false
            },
            openDb = { key ->
                opened += key
                fail?.let {
                    fail = null
                    throw it
                }
                "db"
            },
        )
    }

    @Test
    fun `a Keystore hiccup touches nothing and says unavailable`() {
        val keys = Keys { throw StoreUnavailableException("keystore2 not ready") }
        try {
            open(keys)
            fail("expected unavailable")
        } catch (e: StoreUnavailableException) {
            // expected
        }
        assertEquals(0, setAside)
        assertEquals(0, keys.created)
        assertTrue(exists)
    }

    @Test
    fun `an open that fails for another reason touches nothing`() {
        val keys = Keys { KeyLoad.Found(byteArrayOf(7)) }
        try {
            open(keys, failFirst = RuntimeException("disk I/O error (code 10)"))
            fail("expected unavailable")
        } catch (e: StoreUnavailableException) {
            // expected
        }
        assertEquals(0, setAside)
        assertTrue(exists)
    }

    @Test
    fun `a file that isn't a database under its key is set aside and the same key reused`() {
        val keys = Keys { KeyLoad.Found(byteArrayOf(7)) }
        assertEquals("db", open(keys, failFirst = RuntimeException("file is not a database (code 26 SQLITE_NOTADB)")))
        assertEquals(1, setAside)
        assertEquals(0, keys.created)
        assertArrayEquals(byteArrayOf(7), opened.last())
    }

    @Test
    fun `a corrupt file is set aside, not deleted`() {
        val keys = Keys { KeyLoad.Found(byteArrayOf(7)) }
        assertEquals("db", open(keys, failFirst = RuntimeException("database disk image is malformed (code 11)")))
        assertEquals(1, setAside)
    }

    @Test
    fun `a key that is gone sets the unreadable file aside and starts fresh`() {
        val keys = Keys { KeyLoad.Gone }
        assertEquals("db", open(keys))
        assertEquals(1, setAside)
        assertEquals(1, keys.created)
    }

    @Test
    fun `first run creates a key without setting anything aside`() {
        exists = false
        val keys = Keys { KeyLoad.Absent }
        assertEquals("db", open(keys))
        assertEquals(0, setAside)
        assertEquals(1, keys.created)
    }

    @Test
    fun `the unreadable test follows the cause chain`() {
        assertTrue(StoreOpener.looksUnreadable(RuntimeException("wrapped", RuntimeException("file is not a database"))))
        assertFalse(StoreOpener.looksUnreadable(RuntimeException("database is locked (code 5)")))
    }
}
