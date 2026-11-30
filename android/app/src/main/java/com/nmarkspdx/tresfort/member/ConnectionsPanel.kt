package com.nmarkspdx.tresfort.member

import android.content.Intent
import android.net.Uri
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.platform.LocalContext
import com.nmarkspdx.tresfort.MemberAccess
import com.nmarkspdx.tresfort.text
import kotlinx.coroutines.CancellationException
import kotlinx.serialization.json.*

@Composable
internal fun ConnectionsPanel(access: MemberAccess, callback: MemberLink.Connection?,
                              consumed: () -> Unit, action: MemberAction, busy: Boolean) {
    val context = LocalContext.current
    var states by remember(access) { mutableStateOf<Map<Provider, JsonObject>>(emptyMap()) }
    var status by remember(access) { mutableStateOf("") }
    var disconnect by remember(access) { mutableStateOf<Provider?>(null) }
    var revision by remember(access) { mutableIntStateOf(0) }

    LaunchedEffect(access, revision) {
        val current = mutableMapOf<Provider, JsonObject>()
        for (provider in Provider.entries) {
            try {
                val info = when (provider) {
                    Provider.INTERVALS -> access.request("GET", "/api/me").jsonObject["intervals"] as? JsonObject
                    Provider.WHOOP -> access.request("GET", "/api/me/whoop").jsonObject
                }
                if (info != null) current[provider] = info
            } catch (e: CancellationException) { throw e } catch (_: Exception) { /* Show the unavailable state. */ }
        }
        states = current
    }
    Text("Connections", style = MaterialTheme.typography.headlineSmall)
    Provider.entries.forEach { provider ->
        val info = states[provider]
        val connected = (info?.get("connected") as? JsonPrimitive)?.booleanOrNull
        val configured = info?.get("configured") != JsonPrimitive(false)
        val needsReauth = info?.get("needs_reauth") == JsonPrimitive(true)
        Text(provider.label, style = MaterialTheme.typography.titleMedium)
        Text(when {
            needsReauth -> "Reconnect to resume syncing"
            connected == true -> "Connected"
            !configured -> "Currently unavailable"
            connected == false -> "Disconnected"
            else -> "Status unavailable"
        })
        if (connected == true) OutlinedButton(enabled = !busy, onClick = { disconnect = provider }) { Text("Disconnect") }
        if (configured && (connected == false || needsReauth)) Button(enabled = !busy, onClick = {
            action {
                val start = access.request("POST", "/auth/${provider.key}/start", buildJsonObject {}).jsonObject
                val url = start.text("authorize_url")
                require(url != null && provider.accepts(url))
                context.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(url)))
                status = "Finish connecting ${provider.label} in your browser."
            }
        }) { Text("Connect ${provider.label}") }
    }
    if (status.isNotBlank()) Text(status)
    TextButton(onClick = { revision++ }, enabled = !busy) { Text("Refresh connections") }
    if (callback != null) {
        val completion = callback.completion
        AlertDialog(onDismissRequest = { if (!busy) consumed() },
            title = { Text(if (completion == null) "Connection incomplete" else "Finish connecting ${callback.provider.label}?") },
            text = { Text(if (completion == null) "Start the connection again to try again." else
                "Confirm only if you just authorized this provider for your Très Fort account.") },
            confirmButton = {
                if (completion == null) TextButton(onClick = consumed) { Text("Done") }
                else TextButton(enabled = !busy, onClick = { action {
                    consumed()
                    access.request("POST", "/auth/${callback.provider.key}/finish", buildJsonObject { put("completion", completion) })
                    status = "${callback.provider.label} connected."
                    revision++
                } }) { Text("Finish connection") }
            },
            dismissButton = { if (completion != null) TextButton(enabled = !busy, onClick = consumed) { Text("Cancel") } })
    }
    ConnectedCoaches(access, action, busy)
    disconnect?.let { provider ->
        AlertDialog(onDismissRequest = { disconnect = null },
            title = { Text("Disconnect ${provider.label}?") },
            text = { Text(if (provider == Provider.WHOOP) "New workouts will stop syncing. Imported WHOOP workouts and recovery data will be removed from Très Fort." else "New workouts will stop syncing from this provider.") },
            confirmButton = { TextButton(enabled = !busy, onClick = { action {
                when (provider) {
                    Provider.INTERVALS -> access.request("PATCH", "/api/me/integrations/intervals", buildJsonObject {
                        put("athlete_id", JsonNull); put("api_key", JsonNull)
                    })
                    Provider.WHOOP -> access.request("DELETE", "/api/me/whoop")
                }
                disconnect = null
                status = "${provider.label} disconnected."
                revision++
            } }) { Text("Disconnect") } },
            dismissButton = { TextButton(enabled = !busy, onClick = { disconnect = null }) { Text("Cancel") } })
    }
}
