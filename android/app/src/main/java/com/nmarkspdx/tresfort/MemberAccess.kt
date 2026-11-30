package com.nmarkspdx.tresfort

import java.io.File
import java.io.IOException
import java.io.OutputStream
import java.net.URI
import java.net.URL
import java.util.TimeZone
import java.util.UUID
import javax.net.ssl.HttpsURLConnection
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.*

class ApiException(val status: Int, val payload: JsonElement?) : IOException("Request failed ($status)") {
    val code: String? get() = (payload as? JsonObject)?.get("error")?.let { (it as? JsonPrimitive)?.contentOrNull }
}

/** Immutable handle bound to one login. Switching accounts invalidates existing screens and jobs. */
class MemberAccess internal constructor(
    val accountId: String,
    private val token: () -> String,
    private val onExpired: () -> Unit,
) {
    suspend fun request(method: String, path: String, body: JsonObject? = null): JsonElement =
        send(method, path, body?.let { "application/json; charset=utf-8" }, body?.let {
            { output -> output.write(it.toString().toByteArray(Charsets.UTF_8)) }
        })

    suspend fun report(fields: Map<String, String>, screenshot: ByteArray? = null): JsonObject {
        require(screenshot == null || screenshot.size in 1..1_000_000)
        val boundary = UUID.randomUUID().toString()
        return send("POST", "/api/me/problem-reports", "multipart/form-data; boundary=$boundary") { output ->
            fun line(value: String) = output.write((value + "\r\n").toByteArray(Charsets.UTF_8))
            fields.forEach { (key, value) ->
                require(key.matches(Regex("[a-z_]+")))
                line("--$boundary")
                line("Content-Disposition: form-data; name=\"$key\"")
                line("")
                line(value)
            }
            if (screenshot != null) {
                line("--$boundary")
                line("Content-Disposition: form-data; name=\"screenshot\"; filename=\"screenshot.jpg\"")
                line("Content-Type: image/jpeg")
                line("")
                output.write(screenshot)
                line("")
            }
            line("--$boundary--")
        }.jsonObject
    }

    suspend fun upload(path: String, file: File, mimeType: String, fields: Map<String, String> = emptyMap()): JsonObject {
        require(mimeType.matches(Regex("[a-zA-Z0-9.+-]+/[a-zA-Z0-9.+-]+")))
        val boundary = UUID.randomUUID().toString()
        val response = send("POST", path, "multipart/form-data; boundary=$boundary") { output ->
            fun line(s: String) = output.write((s + "\r\n").toByteArray(Charsets.UTF_8))
            for ((key, value) in fields) {
                require(key.matches(Regex("[a-zA-Z0-9_]+")))
                line("--$boundary")
                line("Content-Disposition: form-data; name=\"$key\"")
                line("")
                line(value)
            }
            line("--$boundary")
            val name = file.name.replace(Regex("[^a-zA-Z0-9._-]"), "_")
            line("Content-Disposition: form-data; name=\"file\"; filename=\"$name\"")
            line("Content-Type: $mimeType")
            line("")
            file.inputStream().use { it.copyTo(output) }
            line("")
            line("--$boundary--")
        }
        return response.jsonObject
    }

    private suspend fun send(method: String, path: String, type: String?, write: ((OutputStream) -> Unit)?): JsonElement {
        try {
            val result = WorkerHttp.send(method, path, token(), accountId, type, write = write)
            token() // A late response for a signed-out session cannot update the new account's UI.
            return result
        } catch (error: ApiException) {
            if ((error.status == 401 && error.code in setOf("missing_bearer", "invalid_token", "reauthentication_required")) ||
                (error.status == 409 && error.code == "account_changed")) onExpired()
            throw error
        }
    }
}

internal object WorkerHttp {
    private const val ORIGIN = "https://tres-fort.nmarkspdx.workers.dev"

    suspend fun send(method: String, path: String, jwt: String?, accountId: String?, type: String?,
                     deletionKey: String? = null, write: ((OutputStream) -> Unit)? = null): JsonElement = withContext(Dispatchers.IO) {
        val uri = URI(path)
        require(path.startsWith('/') && uri.rawAuthority == null && !uri.isAbsolute && uri.fragment == null)
        val connection = URL(ORIGIN + path).openConnection() as HttpsURLConnection
        try {
            connection.requestMethod = method
            connection.instanceFollowRedirects = false
            connection.connectTimeout = 15_000
            connection.readTimeout = 45_000
            connection.useCaches = false
            connection.setRequestProperty("Accept", "application/json")
            connection.setRequestProperty("User-Agent", "TresFort/${BuildConfig.VERSION_CODE} Android/${android.os.Build.VERSION.SDK_INT}")
            connection.setRequestProperty("X-Device-TZ", TimeZone.getDefault().id)
            connection.setRequestProperty("X-TresFort-Capabilities", "groups")
            if (deletionKey != null) {
                require(method == "DELETE" && path == "/api/me")
                connection.setRequestProperty("X-Account-Deletion-Key", deletionKey)
            }
            if (jwt != null) connection.setRequestProperty("Authorization", "Bearer $jwt")
            if (accountId != null) connection.setRequestProperty("X-TresFort-Account", accountId)
            if (path.startsWith("/api/sessions")) connection.setRequestProperty("X-TresFort-Write-Protocol", "attempt-v1")
            if (write != null) {
                connection.doOutput = true
                connection.setRequestProperty("Content-Type", type)
                connection.setChunkedStreamingMode(16 * 1024)
                connection.outputStream.use(write)
            }
            val status = connection.responseCode
            val successful = status in 200..299
            val stream = if (successful) connection.inputStream else connection.errorStream
            val text = stream?.bufferedReader(Charsets.UTF_8)?.use { it.readText() }.orEmpty()
            if (!successful) throw ApiException(status, runCatching { Json.parseToJsonElement(text) }.getOrNull())
            if (text.isBlank()) JsonObject(emptyMap()) else Json.parseToJsonElement(text)
        } finally {
            connection.disconnect()
        }
    }
}
