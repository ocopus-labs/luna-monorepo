package com.ocopuslabs.capacitor.store

/** The store can't be opened right now (a Keystore hiccup at boot, I/O): try again later, never start over. */
class StoreUnavailableException(message: String, cause: Throwable? = null) : Exception(message, cause)

/** What loading the wrapped database key found. */
sealed class KeyLoad {
    class Found(val key: ByteArray) : KeyLoad()

    /** No key was ever saved (first run, or the app's data was cleared). */
    object Absent : KeyLoad()

    /** The Keystore key is definitely gone or invalidated: the old file can never be read. */
    object Gone : KeyLoad()
}

/** The database key, as [DbKeyVault] keeps it. */
interface KeySource {
    /** Throws [StoreUnavailableException] on a transient failure. */
    fun load(): KeyLoad

    fun create(): ByteArray
}

/**
 * Opening the store without ever losing unsent sales to a transient error
 * (NAT-12 review). Before the outbox (OFF-03b) the store was a disposable
 * read cache and any failure meant "start fresh"; now it holds commands that
 * exist nowhere else, and the background drain opens it at boot, when the
 * Keystore is most likely to be briefly unavailable. So:
 *
 * - a key that is definitely gone ([KeyLoad.Gone], or [KeyLoad.Absent] with
 *   a file left over) → the file can never be read: set it aside, start fresh;
 * - the key loads but SQLCipher says the file isn't a database under it, or
 *   is corrupt ([isUnreadable]) → set it aside (renamed, never deleted, so
 *   it can still be recovered by hand), start fresh;
 * - anything else (a Keystore exception, an I/O error) → [StoreUnavailableException],
 *   nothing touched; the caller retries later.
 */
object StoreOpener {
    fun <D> open(
        keys: KeySource,
        fileExists: () -> Boolean,
        setAside: () -> Unit,
        openDb: (ByteArray) -> D,
        isUnreadable: (Exception) -> Boolean = ::looksUnreadable,
    ): D {
        val key = when (val loaded = keys.load()) {
            is KeyLoad.Found -> loaded.key
            KeyLoad.Absent, KeyLoad.Gone -> {
                if (fileExists()) setAside()
                keys.create()
            }
        }
        return try {
            openDb(key)
        } catch (e: Exception) {
            if (!isUnreadable(e)) throw StoreUnavailableException("The local store couldn't be opened.", e)
            setAside()
            try {
                // Same key: the set-aside file stays readable with it.
                openDb(key)
            } catch (e2: Exception) {
                throw StoreUnavailableException("The local store couldn't be opened.", e2)
            }
        }
    }

    /**
     * SQLCipher's answer for a file that isn't a database under this key
     * (SQLITE_NOTADB, code 26) or is corrupt (SQLITE_CORRUPT, code 11).
     */
    fun looksUnreadable(e: Exception): Boolean {
        var t: Throwable? = e
        while (t != null) {
            val m = t.message.orEmpty()
            if (UNREADABLE.any { m.contains(it, ignoreCase = true) }) return true
            t = t.cause
        }
        return false
    }

    private val UNREADABLE = listOf("not a database", "SQLITE_NOTADB", "code 26", "malformed", "SQLITE_CORRUPT", "code 11")
}
