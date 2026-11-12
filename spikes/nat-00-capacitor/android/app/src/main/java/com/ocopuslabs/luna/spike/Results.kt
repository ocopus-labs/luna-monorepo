package com.ocopuslabs.luna.spike

import android.content.Context
import android.content.Intent
import android.os.Build
import androidx.core.content.FileProvider
import org.json.JSONObject
import java.io.File
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import java.util.TimeZone

/**
 * Every measurement is one JSON line in <app external files>/nat00/results.jsonl
 * (adb: /sdcard/Android/data/com.ocopuslabs.luna.spike/files/nat00/). Soak CSVs
 * sit next to it. "Share results" sends the lot through the share sheet.
 */
object Results {
    fun dir(ctx: Context): File {
        val base = ctx.getExternalFilesDir(null) ?: ctx.filesDir
        return File(base, "nat00").apply { mkdirs() }
    }

    fun file(ctx: Context) = File(dir(ctx), "results.jsonl")

    fun iso(ms: Long = System.currentTimeMillis()): String =
        SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss.SSS'Z'", Locale.US).apply { timeZone = TimeZone.getTimeZone("UTC") }.format(Date(ms))

    @Synchronized
    fun append(ctx: Context, kind: String, data: JSONObject): JSONObject {
        val row = JSONObject()
            .put("ts", iso())
            .put("kind", kind)
            .put("device", "${Build.MANUFACTURER} ${Build.MODEL}")
            .put("mode", SpikeState.mode)
        val keys = data.keys()
        while (keys.hasNext()) {
            val k = keys.next()
            if (k != "kind") row.put(k, data.get(k))
        }
        file(ctx).appendText(row.toString() + "\n")
        return row
    }

    fun readAll(ctx: Context): String = file(ctx).takeIf { it.exists() }?.readText() ?: ""

    fun clear(ctx: Context) {
        file(ctx).delete()
    }

    /** Share results.jsonl, device.json and every soak CSV. */
    fun share(ctx: Context, deviceJson: JSONObject) {
        val d = dir(ctx)
        File(d, "device.json").writeText(deviceJson.toString(2))
        val files = d.listFiles { f -> f.isFile && (f.name.endsWith(".jsonl") || f.name.endsWith(".csv") || f.name.endsWith(".json")) }
            ?.sortedBy { it.name } ?: emptyList()
        val uris = ArrayList(files.map { FileProvider.getUriForFile(ctx, "${ctx.packageName}.fileprovider", it) })
        val send = Intent(Intent.ACTION_SEND_MULTIPLE).apply {
            type = "text/plain"
            putParcelableArrayListExtra(Intent.EXTRA_STREAM, uris)
            putExtra(Intent.EXTRA_SUBJECT, "NAT-00 results: ${Build.MANUFACTURER} ${Build.MODEL}")
            addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
        }
        ctx.startActivity(Intent.createChooser(send, "Send NAT-00 results").addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
    }
}
