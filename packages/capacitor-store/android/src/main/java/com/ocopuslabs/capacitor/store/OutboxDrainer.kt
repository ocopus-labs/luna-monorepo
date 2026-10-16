package com.ocopuslabs.capacitor.store

import org.json.JSONArray
import org.json.JSONObject
import java.io.IOException
import java.util.Base64

/** The open store, under its monitor (the plugin and the worker share one). */
interface StoreAccess {
    fun <T> use(block: (KvStore) -> T): T
}

/** What the HTTP side answered: the status and the raw body. */
data class SyncAnswer(val status: Int, val body: String?)

/** `POST /api/v1/business/:businessId/sync/commands` with the body as given; throws on a network error. */
fun interface SyncHttp {
    @Throws(IOException::class)
    fun send(businessId: String, body: String): SyncAnswer
}

/**
 * The background drain (NAT-12, offline-write-brief §11): the JS replayer's
 * send-and-record loop (client-core `outbox/replayer.ts`) in Kotlin, over the
 * same named statements (`outbox.unfinished`, `outbox.mark`), for when the
 * WebView isn't running.
 *
 * It never builds or signs a command: the stored canonical bytes are the
 * signed commands (the device key signed each at capture), and the body is
 * those bytes joined into `{"commands":[…]}` exactly as the JS sends them.
 * Only the request is authenticated here (bearer session + the device's
 * request signature, [HttpSyncClient]).
 *
 * The rules match the JS replayer, so whichever side sends next carries on
 * from the same rows:
 * - seq order; never skip a command the server hasn't seen; hold back only
 *   seen commands that are stuck or wait on a parent not in this batch;
 * - ≤ 50 commands and ≤ 1 MB a batch; one at a time after `OFFLINE_BATCH_INVALID`,
 *   or after a 5xx / 413 on a batch of several (once per run: a poison command
 *   at the head can't hold the others back for the whole run);
 * - applied / applied_with_flags / replayed → `synced` (with the same stored
 *   result JSON: known refs, server figures and flags only); deferred → pending;
 *   retry → pending or `stuck` when the server says so; rejected →
 *   `needs_review`, or `failed` for a device bug;
 * - 401 / any 403 (`DEVICE_REVOKED` → [Outcome.REVOKED]) / 426 stop the drain
 *   (the app handles them when it opens); a network error, 5xx, 429 or a
 *   batch with no progress ends it with [Outcome.RETRY] (WorkManager backs off).
 * - The lease is renewed right before the request and before recording, and
 *   [HttpSyncClient] caps a whole request well under it, so a slow link can't
 *   let the JS replayer take over mid-request.
 *
 * What it leaves to the app: the local order projection (`orders_local`) is
 * rebuilt by the JS outbox for the [Report.orderIds] it touched, poison
 * detection on whole-request failures and the stuck retry window.
 */
class OutboxDrainer(
    private val store: StoreAccess,
    private val http: SyncHttp,
    private val lock: DrainLock,
    private val owner: String = "worker",
    private val now: () -> Long = System::currentTimeMillis,
    private val lockTtlMs: Long = 180_000L,
    /**
     * NAT-13: true while the outlet hub is authority (or draining) and this
     * device is connected to it (`@ocopus/capacitor-hub`'s link state). The
     * JS replayer then sends through the hub, which holds the commands and
     * serialises the tills; a direct send from here would be a second path
     * for the same commands (and would put new ones on the cloud ahead of
     * the ones the hub holds). So the drain yields: [Outcome.HUB_HOLDS].
     */
    private val hubHolds: () -> Boolean = { false },
) {
    enum class Outcome {
        /** Nothing left to send. */
        DRAINED,

        /** Try again later (network, 5xx, 429, no progress, more than one run's worth). */
        RETRY,

        /** The JS replayer holds the lock. */
        BUSY,

        /** 401 or an ineligible session: needs a sign-in in the app. */
        UNAUTHORIZED,

        /** 403 `DEVICE_REVOKED`: the app's wipe rules take over. */
        REVOKED,

        /** 426: the app needs an update. */
        CLIENT_TOO_OLD,

        /** NAT-13: the outlet hub is authority and this device follows it; the hub path sends. */
        HUB_HOLDS,
    }

    data class Report(
        val outcome: Outcome,
        /** Commands the server finished in this run. */
        val synced: Int,
        /** Commands that landed in review or failed. */
        val rejected: Int,
        /** Orders whose commands changed state (the app rebuilds their projection). */
        val orderIds: Set<String>,
        /** The change-feed cursor from the last batch, if any. */
        val cursor: String?,
    )

    internal data class Row(
        val id: String,
        val seq: Long,
        val kind: String,
        val orderId: String?,
        val status: String,
        val dependsOn: List<String>,
        val canonical: String,
        val failures: Long,
        val seen: Boolean,
    )

    private class Run {
        var synced = 0
        var rejected = 0
        val orderIds = LinkedHashSet<String>()
        var cursor: String? = null
        var single = false
        var shrunkForServer = false
    }

    /** Send batches until nothing is left, the server stops us, or [maxBatches] went out. */
    fun drain(businessId: String, deviceId: String, maxBatches: Int = 200, shouldStop: () -> Boolean = { false }): Report {
        val run = Run()
        repeat(maxBatches) {
            if (shouldStop()) return report(Outcome.RETRY, run)
            val outcome = pass(businessId, deviceId, run) ?: return@repeat
            return report(outcome, run)
        }
        return report(Outcome.RETRY, run)
    }

    private fun report(outcome: Outcome, run: Run) =
        Report(outcome, run.synced, run.rejected, run.orderIds.toSet(), run.cursor)

    /** One batch under the lock. Null = progress, go again. */
    private fun pass(businessId: String, deviceId: String, run: Run): Outcome? {
        if (!lock.tryAcquire(owner, lockTtlMs)) return Outcome.BUSY
        try {
            // Checked under the lock, right before reading the rows: the JS
            // replayer marks what the hub took `HUB_HELD` under the same lock.
            if (hubHolds()) return Outcome.HUB_HOLDS
            val batch = nextBatch(businessId, deviceId, if (run.single) 1 else MAX_COMMANDS)
            if (batch.isEmpty()) return Outcome.DRAINED
            val body = batch.joinToString(",", prefix = "{\"commands\":[", postfix = "]}") { it.canonical }
            lock.tryAcquire(owner, lockTtlMs) // renew: the request starts now
            val answer = try {
                http.send(businessId, body)
            } catch (e: IOException) {
                return Outcome.RETRY
            }
            lock.tryAcquire(owner, lockTtlMs) // renew before recording
            val parsed = parse(answer.body)
            val code = (parsed?.opt("code") as? String)?.takeIf { it.isNotEmpty() }
            when {
                answer.status == 401 -> return Outcome.UNAUTHORIZED
                answer.status == 403 && code == "DEVICE_REVOKED" -> return Outcome.REVOKED
                // Any other refusal (an ineligible session, a member removed,
                // the feature off): retrying in the background won't change it.
                answer.status == 403 -> return Outcome.UNAUTHORIZED
                answer.status == 426 -> return Outcome.CLIENT_TOO_OLD
                answer.status == 400 && code == "OFFLINE_BATCH_INVALID" -> {
                    if (batch.size > 1) {
                        run.single = true
                        return null
                    }
                    // One command the server can't take even alone: a device bug.
                    // Park it so it doesn't block everything after it.
                    val row = batch[0]
                    val t = now()
                    val result = JSONObject().put("outcome", "rejected").put("at", t).put("code", "OFFLINE_BATCH_INVALID")
                    store.use { kv ->
                        kv.batch(listOf(mark(row, businessId, deviceId, "failed", "OFFLINE_BATCH_INVALID", result.toString(), false, 0, null, t)))
                    }
                    run.rejected += 1
                    row.orderId?.let(run.orderIds::add)
                    run.single = false
                    return null
                }
                (answer.status >= 500 || answer.status == 413) && batch.size > 1 && !run.shrunkForServer -> {
                    // Maybe one command breaks the request: try them one at a time.
                    run.single = true
                    run.shrunkForServer = true
                    return null
                }
                answer.status != 200 && answer.status != 201 -> return Outcome.RETRY
            }
            (parsed?.opt("cursor") as? String)?.takeIf { it.isNotEmpty() }?.let { run.cursor = it }
            val results = parsed?.optJSONArray("results") ?: JSONArray()
            val progress = record(batch, results, businessId, deviceId, run)
            if (!progress) return Outcome.RETRY
            // After a server-failure shrink, stay at one command for the rest of this run.
            if (!run.shrunkForServer) run.single = false
            return null
        } finally {
            lock.release(owner)
        }
    }

    internal fun nextBatch(businessId: String, deviceId: String, size: Int): List<Row> {
        val rows = store.use { kv -> kv.run("outbox.unfinished", listOf(businessId, deviceId, UNFINISHED_LIMIT)) }
            .map(::toRow)
        val unfinished = rows.mapTo(HashSet()) { it.id }
        val batch = ArrayList<Row>()
        val inBatch = HashSet<String>()
        var bytes = BATCH_OVERHEAD
        for (row in rows) {
            // The stuck retry window belongs to the app (every start, hourly).
            val hold = row.seen && (
                row.status == "stuck" ||
                    row.dependsOn.any { it in unfinished && it !in inBatch }
                )
            if (hold) continue
            val cost = row.canonical.length + 1
            if (batch.size >= size || (batch.isNotEmpty() && bytes + cost > MAX_BATCH_CHARS)) break
            batch += row
            inBatch += row.id
            bytes += cost
        }
        return batch
    }

    private fun record(batch: List<Row>, results: JSONArray, businessId: String, deviceId: String, run: Run): Boolean {
        val answeredAt = now()
        val byId = batch.associateBy { it.id }
        val seen = HashSet<String>()
        val steps = ArrayList<Pair<String, List<Any?>>>()
        var progress = false
        for (i in 0 until results.length()) {
            val res = results.optJSONObject(i) ?: continue
            val id = (res.opt("id") as? String)?.lowercase() ?: continue
            val row = byId[id] ?: continue
            if (!seen.add(id)) continue
            val outcome = res.opt("outcome")?.toString() ?: ""
            val code = (res.opt("code") as? String)?.takeIf { it.isNotEmpty() }
            when (outcome) {
                "applied", "applied_with_flags", "replayed" -> {
                    progress = true
                    run.synced += 1
                    row.orderId?.let(run.orderIds::add)
                    refOrderId(res)?.let(run.orderIds::add)
                    steps += mark(row, businessId, deviceId, "synced", code, storedResult(res, outcome, code, answeredAt), true, 0, answeredAt, answeredAt)
                }
                "deferred" -> steps += mark(row, businessId, deviceId, "pending", code ?: "DEPENDENCY_PENDING", null, true, row.failures, null, answeredAt)
                "retry" -> {
                    val failures = if (res.opt("attempts") is Number) res.getLong("attempts") else row.failures + 1
                    val stuck = res.opt("stuck") == true
                    steps += mark(row, businessId, deviceId, if (stuck) "stuck" else "pending", code ?: "OFFLINE_COMMAND_FAILED", null, true, failures, null, answeredAt)
                }
                "rejected" -> {
                    progress = true
                    run.rejected += 1
                    row.orderId?.let(run.orderIds::add)
                    val bug = code != null && code in DEVICE_BUG_CODES
                    steps += mark(
                        row, businessId, deviceId,
                        if (bug) "failed" else "needs_review",
                        code ?: "OFFLINE_COMMAND_REJECTED",
                        storedResult(res, outcome, code, answeredAt),
                        // Shape and signature refusals happen before the chain check.
                        !bug, 0, null, answeredAt,
                    )
                }
                // An unknown outcome leaves the row as it was.
            }
        }
        if (steps.isNotEmpty()) store.use { kv -> kv.batch(steps) }
        return progress
    }

    private fun mark(
        row: Row,
        businessId: String,
        deviceId: String,
        status: String,
        code: String?,
        result: String?,
        seen: Boolean,
        failures: Long,
        syncedAt: Long?,
        at: Long,
    ): Pair<String, List<Any?>> =
        "outbox.mark" to listOf(row.id, status, code, result, if (seen) 1L else 0L, failures, syncedAt, at, businessId, deviceId)

    private fun toRow(r: List<Any?>): Row {
        val deps = try {
            val a = JSONArray(r[5] as? String ?: "[]")
            List(a.length()) { a.get(it).toString() }
        } catch (e: Exception) {
            emptyList()
        }
        return Row(
            id = r[0] as String,
            seq = (r[1] as Number).toLong(),
            kind = r[2] as String,
            orderId = r[3] as String?,
            status = r[4] as String,
            dependsOn = deps,
            canonical = String(Base64.getDecoder().decode(r[6] as String), Charsets.UTF_8),
            failures = (r[9] as? Number)?.toLong() ?: 0L,
            seen = ((r[10] as? Number)?.toLong() ?: 0L) > 0,
        )
    }

    private fun parse(body: String?): JSONObject? = try {
        if (body.isNullOrEmpty()) null else JSONObject(body)
    } catch (e: Exception) {
        null
    }

    private fun refOrderId(res: JSONObject): String? =
        res.optJSONObject("refs")?.opt("orderId")?.let { it as? String }?.lowercase()

    companion object {
        const val MAX_COMMANDS = 50
        const val MAX_BATCH_CHARS = 1_000_000
        private const val UNFINISHED_LIMIT = 500L
        private val BATCH_OVERHEAD = "{\"commands\":[]}".length

        /** Rejections that mean the device did something wrong (replayer.ts `DEVICE_BUG_CODES`). */
        val DEVICE_BUG_CODES = setOf(
            "IDEMPOTENCY_KEY_REUSED",
            "OFFLINE_SEQ_REPLAYED",
            "OFFLINE_SIGNATURE_INVALID",
            "OFFLINE_ID_CONFLICT",
            "OFFLINE_COMMAND_INVALID",
        )

        /** `OFFLINE_FLAGS` in `@ocopus/domain` (a JVM test keeps them equal). */
        val OFFLINE_FLAGS = setOf(
            "repriced",
            "priced_from_offline_menu",
            "oversold",
            "sold_while_unavailable",
            "item_deleted",
            "table_unseatable",
            "redirected_to_merged_order",
            "discount_over_offline_cap",
            "cash_over_offline_cap",
            "overpaid_offline",
            "plan_limit_exceeded",
            "late_cash",
            "upi_unverified",
            "chain_broken",
            "clock_suspect",
            "upi_over_offline_cap",
            "upi_disputed",
            "offline_price_adjustment",
            "offline_approval_refused",
        )

        private val REF_KEYS = listOf("orderId", "orderNumber", "dailyNumber", "paymentId", "invoiceNumber")

        /**
         * The stored result, as the JS replayer stores it (`StoredResult`):
         * only the known ref keys, the server figures when both totals are
         * numbers, the known flags, and a message capped at 300 characters.
         */
        fun storedResult(res: JSONObject, outcome: String, code: String?, at: Long): String {
            val out = JSONObject().put("outcome", outcome).put("at", at)
            code?.let { out.put("code", it) }
            (res.opt("message") as? String)?.let { out.put("message", it.take(300)) }
            res.optJSONObject("refs")?.let { refs ->
                val kept = JSONObject()
                for (k in REF_KEYS) {
                    when (val v = refs.opt(k)) {
                        is String, is Number -> kept.put(k, v)
                    }
                }
                if (kept.length() > 0) out.put("refs", kept)
            }
            res.optJSONObject("server")?.let { s ->
                val total = s.opt("total")
                val balance = s.opt("balanceDue")
                if (total is Number && balance is Number) {
                    out.put(
                        "server",
                        JSONObject()
                            .put("total", total)
                            .put("balanceDue", balance)
                            .put("paymentStatus", s.opt("paymentStatus")?.takeIf { it != JSONObject.NULL }?.toString() ?: "")
                            .put("status", s.opt("status")?.takeIf { it != JSONObject.NULL }?.toString() ?: ""),
                    )
                }
            }
            res.optJSONArray("flags")?.let { a ->
                val kept = JSONArray()
                for (i in 0 until a.length()) (a.opt(i) as? String)?.takeIf { it in OFFLINE_FLAGS }?.let(kept::put)
                if (kept.length() > 0) out.put("flags", kept)
            }
            return out.toString()
        }
    }
}
