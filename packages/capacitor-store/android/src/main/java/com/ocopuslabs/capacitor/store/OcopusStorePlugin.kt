package com.ocopuslabs.capacitor.store

import com.getcapacitor.JSArray
import com.getcapacitor.JSObject
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.CapacitorPlugin
import org.json.JSONArray
import org.json.JSONObject
import java.io.File

/**
 * `OcopusStore` (OFF-01 / READ-09): see packages/capacitor-store/src/definitions.ts
 * for the JS contract. One SQLCipher database in the app's private files
 * (`files/ocopus-store/local.db`); calls are serialised on this plugin's
 * single worker (Capacitor runs plugin methods off the main thread).
 */
@CapacitorPlugin(name = "OcopusStore")
class OcopusStorePlugin : Plugin() {
    private val lock = Any()
    private var store: KvStore? = null
    private var db: SqlDb? = null
    private val registry: StatementRegistry by lazy {
        StatementRegistry.parse(context.assets.open(StatementRegistry.ASSET).bufferedReader().use { it.readText() })
    }

    private fun dbFile(): File = File(File(context.filesDir, "ocopus-store"), "local.db")

    private fun openLocked(): KvStore {
        store?.let { return it }
        val vault = DbKeyVault(context)
        val file = dbFile()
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
        val kv = KvStore(registry, opened)
        kv.migrate()
        db = opened
        store = kv
        return kv
    }

    private fun deleteFiles(file: File) {
        for (suffix in listOf("", "-wal", "-shm", "-journal")) File(file.path + suffix).delete()
    }

    private fun fail(call: PluginCall, e: Exception) {
        val (code, message) = when {
            e is BadCallException -> "STORE_BAD_CALL" to (e.message ?: "Bad call")
            (e.message ?: "").contains("full", ignoreCase = true) -> "STORE_FULL" to "The device storage is full."
            else -> "STORE_FAILED" to "The local store failed."
        }
        call.reject(message, code)
    }

    private fun values(array: JSONArray?): List<Any?> {
        if (array == null) return emptyList()
        return List(array.length()) { i ->
            val v = array.opt(i)
            if (v == null || v == JSONObject.NULL) null else v
        }
    }

    @PluginMethod
    fun open(call: PluginCall) {
        try {
            synchronized(lock) { openLocked() }
            call.resolve()
        } catch (e: Exception) {
            call.reject("The local store isn't available on this device.", "STORE_UNAVAILABLE")
        }
    }

    @PluginMethod
    fun run(call: PluginCall) {
        val id = call.getString("id") ?: return call.reject("Missing id", "STORE_BAD_CALL")
        try {
            val rows = synchronized(lock) { openLocked().run(id, values(call.getArray("params"))) }
            val out = JSArray()
            for (row in rows) {
                val r = JSONArray()
                for (v in row) r.put(v ?: JSONObject.NULL)
                out.put(r)
            }
            call.resolve(JSObject().put("rows", out))
        } catch (e: Exception) {
            fail(call, e)
        }
    }

    @PluginMethod
    fun batch(call: PluginCall) {
        val steps = call.getArray("steps") ?: return call.reject("Missing steps", "STORE_BAD_CALL")
        try {
            val parsed = List(steps.length()) { i ->
                val step = steps.getJSONObject(i)
                step.getString("id") to values(step.optJSONArray("params"))
            }
            synchronized(lock) { openLocked().batch(parsed) }
            call.resolve()
        } catch (e: Exception) {
            fail(call, e)
        }
    }

    @PluginMethod
    fun close(call: PluginCall) {
        synchronized(lock) {
            db?.close()
            db = null
            store = null
        }
        call.resolve()
    }

    /**
     * Delete the database file and its key. OFF-04 (offline-write-brief
     * §13.3): never silently while offline commands are unsent. Refused with
     * `STORE_UNSYNCED` unless `discardUnsynced` is true (a manager chose to
     * lose them).
     */
    @PluginMethod
    fun wipe(call: PluginCall) {
        val discard = call.getBoolean("discardUnsynced", false) ?: false
        val unsynced = try {
            synchronized(lock) { openLocked().unsynced() }
        } catch (e: Exception) {
            0L
        }
        if (unsynced > 0 && !discard) {
            return call.reject("$unsynced offline actions haven't been sent yet.", "STORE_UNSYNCED")
        }
        synchronized(lock) {
            db?.close()
            db = null
            store = null
            deleteFiles(dbFile())
            DbKeyVault(context).clear()
        }
        call.resolve()
    }
}
