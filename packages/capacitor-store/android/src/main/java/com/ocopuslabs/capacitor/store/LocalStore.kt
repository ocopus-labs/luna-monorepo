package com.ocopuslabs.capacitor.store

import android.content.Context
import java.io.File

/**
 * The one open store in this process (NAT-12): the plugin (the WebView's
 * calls) and the background drain worker share the same SQLCipher
 * connection and the same monitor, so a worker write and a capture never
 * interleave inside one statement or batch. WorkManager runs workers in the
 * app's own process, which is what makes a process-wide object enough.
 *
 * The database is `files/ocopus-store/local.db`, keyed by [DbKeyVault].
 */
object LocalStore {
    private val lock = Any()
    private var store: KvStore? = null
    private var db: SqlDb? = null
    private var registry: StatementRegistry? = null

    private fun dbFile(context: Context): File = File(File(context.filesDir, "ocopus-store"), "local.db")

    private fun registry(context: Context): StatementRegistry =
        registry ?: StatementRegistry.parse(
            context.assets.open(StatementRegistry.ASSET).bufferedReader().use { it.readText() },
        ).also { registry = it }

    /**
     * Open, key and migrate (see [StoreOpener]: a transient failure throws
     * [StoreUnavailableException] and touches nothing; only a file that can
     * never be read again is set aside, renamed, never deleted).
     */
    private fun openLocked(context: Context): KvStore {
        store?.let { return it }
        val app = context.applicationContext
        val file = dbFile(app)
        file.parentFile?.mkdirs()
        val opened = StoreOpener.open(
            keys = DbKeyVault(app),
            fileExists = { file.exists() },
            setAside = { setAside(file) },
            openDb = { key -> SqlCipherDb.open(file, key) },
        )
        val kv = KvStore(registry(app), opened)
        try {
            kv.migrate()
        } catch (e: Exception) {
            opened.close()
            throw StoreUnavailableException("The local store couldn't be upgraded.", e)
        }
        db = opened
        store = kv
        return kv
    }

    /** Keep an unreadable file (and its WAL) as `local.db.unreadable` for recovery by hand. */
    private fun setAside(file: File) {
        for (suffix in listOf("", "-wal", "-shm", "-journal")) {
            val from = File(file.path + suffix)
            if (!from.exists()) continue
            val to = File(file.path + ".unreadable" + suffix)
            to.delete()
            if (!from.renameTo(to)) from.delete()
        }
    }

    /** Run [block] with the open store (opened, keyed and migrated on first use), under the store's monitor. */
    fun <T> with(context: Context, block: (KvStore) -> T): T = synchronized(lock) { block(openLocked(context)) }

    fun close() {
        synchronized(lock) {
            db?.close()
            db = null
            store = null
        }
    }

    /**
     * Delete the database and its key. Refuses (returns the count) while
     * offline commands are unsent unless [discardUnsynced]; 0 means wiped. A
     * store that can't be read right now refuses too ([UNKNOWN]): it may hold
     * unsent sales.
     */
    fun wipe(context: Context, discardUnsynced: Boolean): Long {
        synchronized(lock) {
            val unsynced = try {
                openLocked(context).unsynced()
            } catch (e: Exception) {
                UNKNOWN
            }
            if (unsynced != 0L && !discardUnsynced) return unsynced
            db?.close()
            db = null
            store = null
            deleteFiles(dbFile(context.applicationContext))
            DbKeyVault(context.applicationContext).clear()
            return 0L
        }
    }

    private fun deleteFiles(file: File) {
        for (suffix in listOf("", "-wal", "-shm", "-journal")) File(file.path + suffix).delete()
        for (suffix in listOf("", "-wal", "-shm", "-journal")) File(file.path + ".unreadable" + suffix).delete()
    }

    /** [wipe]: the store couldn't be read to count unsent commands. */
    const val UNKNOWN = -1L
}
