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

    private fun openLocked(context: Context): KvStore {
        store?.let { return it }
        val app = context.applicationContext
        val vault = DbKeyVault(app)
        val file = dbFile(app)
        file.parentFile?.mkdirs()
        var key = vault.get()
        if (key == null) {
            // No key, or the Keystore lost it: the old file can't be read.
            deleteFiles(file)
            key = vault.create()
        }
        val opened = try {
            SqlCipherDb.open(file, key)
        } catch (e: Exception) {
            // A file from another key or a corrupt one: start fresh (A1).
            deleteFiles(file)
            SqlCipherDb.open(file, key)
        }
        val kv = KvStore(registry(app), opened)
        kv.migrate()
        db = opened
        store = kv
        return kv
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
     * offline commands are unsent unless [discardUnsynced]; 0 means wiped.
     */
    fun wipe(context: Context, discardUnsynced: Boolean): Long {
        synchronized(lock) {
            val unsynced = try {
                openLocked(context).unsynced()
            } catch (e: Exception) {
                0L
            }
            if (unsynced > 0 && !discardUnsynced) return unsynced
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
    }
}
