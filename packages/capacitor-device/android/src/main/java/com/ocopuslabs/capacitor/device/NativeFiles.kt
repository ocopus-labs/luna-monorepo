package com.ocopuslabs.capacitor.device

import android.content.ContentValues
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.os.Environment
import android.provider.MediaStore
import androidx.core.content.FileProvider
import java.io.File

/**
 * Saving a file the app downloaded itself (CSV exports, reports, backup
 * codes). The WebView can't save a `blob:` link or an `<a download>`, and an
 * export link can't be opened in a browser because the app authenticates
 * with its device-bound bearer token, not a cookie.
 *
 * - Android 10+: into the shared Downloads collection through MediaStore
 *   (no storage permission needed), where the Files app and every other app
 *   can open it.
 * - Android 8–9: into the app's cache and handed to the share sheet (the
 *   app has no storage permission to write to Downloads there).
 */
object NativeFiles {
    /** What `saveFile` did: `downloads` (with the MediaStore uri) or `shared`. */
    data class Saved(val location: String, val uri: String)

    /** The last path segment, no control or reserved characters, never empty. */
    fun safeName(raw: String): String {
        val last = raw.substringAfterLast('/').substringAfterLast('\\')
        val clean = last.filter { it >= ' ' && it != '\u007f' }
            .replace(Regex("[:*?\"<>|]+"), "-")
            .trimStart('.')
            .trim()
            .take(120)
        return clean.ifEmpty { "download" }
    }

    fun save(context: Context, rawName: String, mimeType: String, bytes: ByteArray): Saved {
        val name = safeName(rawName)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            val resolver = context.contentResolver
            val values = ContentValues().apply {
                put(MediaStore.Downloads.DISPLAY_NAME, name)
                put(MediaStore.Downloads.MIME_TYPE, mimeType)
                put(MediaStore.Downloads.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS)
                put(MediaStore.Downloads.IS_PENDING, 1)
            }
            val uri = resolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values)
                ?: throw IllegalStateException("MediaStore refused the file")
            try {
                resolver.openOutputStream(uri)?.use { it.write(bytes) }
                    ?: throw IllegalStateException("No output stream")
                values.clear()
                values.put(MediaStore.Downloads.IS_PENDING, 0)
                resolver.update(uri, values, null, null)
            } catch (e: Exception) {
                resolver.delete(uri, null, null)
                throw e
            }
            return Saved("downloads", uri.toString())
        }
        val dir = File(context.cacheDir, "exports").apply { mkdirs() }
        // Older exports are only kept until the next one.
        dir.listFiles()?.forEach { it.delete() }
        val file = File(dir, name)
        file.writeBytes(bytes)
        val uri: Uri = FileProvider.getUriForFile(context, "${context.packageName}.fileprovider", file)
        val send = Intent(Intent.ACTION_SEND).apply {
            type = mimeType
            putExtra(Intent.EXTRA_STREAM, uri)
            addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
        }
        context.startActivity(
            Intent.createChooser(send, name).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK),
        )
        return Saved("shared", uri.toString())
    }
}
