package com.nmarkspdx.tresfort.member

import android.content.Intent
import android.net.Uri
import androidx.compose.foundation.Image
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.unit.dp
import com.nmarkspdx.tresfort.BuildConfig
import com.nmarkspdx.tresfort.R
import com.nmarkspdx.tresfort.MemberAccess
import com.nmarkspdx.tresfort.text
import kotlinx.coroutines.CancellationException
import kotlinx.serialization.json.*

// Only an authenticated answer from a Worker that implements the Android date gate
// can enable Garmin. A stale app clock or an older Worker cannot enable the row.
internal fun garminAvailable(status: JsonObject?, buildEnabled: Boolean = BuildConfig.ALLOW_GARMIN_CONNECTION) =
    buildEnabled && status?.get("configured") == JsonPrimitive(true) &&
    status?.get("android_available") == JsonPrimitive(true)

@Composable
internal fun ConnectionsPanel(access: MemberAccess, callback: MemberLink.Connection?,
                              consumed: () -> Unit, action: MemberAction, busy: Boolean) {
    val context = LocalContext.current
    var states by remember(access) { mutableStateOf<Map<Provider, JsonObject>>(emptyMap()) }
    var status by remember(access) { mutableStateOf("") }
    var disconnect by remember(access) { mutableStateOf<Provider?>(null) }
    var revision by remember(access) { mutableIntStateOf(0) }
    var loaded by remember(access) { mutableStateOf(false) }

    LaunchedEffect(access, revision) {
        val current = mutableMapOf<Provider, JsonObject>()
        for (provider in Provider.entries) {
            if (provider == Provider.GARMIN && !BuildConfig.ALLOW_GARMIN_CONNECTION) continue
            try {
                val info = when (provider) {
                    Provider.INTERVALS -> access.request("GET", "/api/me").jsonObject["intervals"] as? JsonObject
                    Provider.WHOOP -> access.request("GET", "/api/me/whoop").jsonObject
                    Provider.GARMIN -> access.request("GET", "/api/me/garmin").jsonObject
                }
                if (info != null) current[provider] = info
            } catch (e: CancellationException) { throw e } catch (_: Exception) { /* Show the unavailable state. */ }
        }
        states = current
        loaded = true
    }
    Text("Connections", style = MaterialTheme.typography.headlineSmall)
    Provider.entries.forEach { provider ->
        val info = states[provider]
        if (provider == Provider.GARMIN && !garminAvailable(info)) return@forEach
        val connected = (info?.get("connected") as? JsonPrimitive)?.booleanOrNull
        val configured = info?.get("configured") != JsonPrimitive(false)
        val needsReauth = info?.get("needs_reauth") == JsonPrimitive(true)
        val needsActivityPermission = provider == Provider.GARMIN && connected == true && info?.get("activity_permission") != JsonPrimitive(true)
        if (provider == Provider.GARMIN) {
            val tileSize = with(LocalDensity.current) { maxOf(30.dp, 88.toDp()) }
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                Image(painterResource(R.drawable.garmin_connection_art), contentDescription = null,
                    modifier = Modifier.padding(tileSize * 0.1f).size(tileSize))
                Text(provider.label, style = MaterialTheme.typography.titleMedium)
            }
        } else Text(provider.label, style = MaterialTheme.typography.titleMedium)
        Text(when {
            needsReauth -> "Reconnect to resume syncing"
            needsActivityPermission -> "Reconnect and allow Activities to import workouts"
            connected == true -> "Connected"
            !configured -> "Currently unavailable"
            connected == false -> "Disconnected"
            else -> "Status unavailable"
        })
        if (provider == Provider.GARMIN) {
            Text("New Garmin workouts sync from the day you connect. Only you can see them in Très Fort. Your groups and connected AI apps cannot access them.")
        }
        if (connected == true) OutlinedButton(enabled = !busy, onClick = { disconnect = provider }) { Text("Disconnect") }
        if (configured && (connected == false || needsReauth || needsActivityPermission)) Button(enabled = !busy, onClick = {
            action {
                val start = access.request("POST", "/auth/${provider.key}/start", buildJsonObject {}).jsonObject
                val url = start.text("authorize_url")
                require(url != null && provider.accepts(url))
                context.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(url)))
                status = "Finish connecting ${provider.label} in your browser."
            }
        }) { Text(if (connected == true) "Reconnect ${provider.label}" else "Connect ${provider.label}") }
    }
    if (status.isNotBlank()) Text(status)
    TextButton(onClick = { revision++ }, enabled = !busy) { Text("Refresh connections") }
    val callbackAllowed = callback?.provider != Provider.GARMIN || garminAvailable(states[Provider.GARMIN])
    LaunchedEffect(callback, loaded, callbackAllowed) {
        if (loaded && !callbackAllowed) consumed()
    }
    if (callback != null && callbackAllowed) {
        val completion = callback.completion
        AlertDialog(onDismissRequest = { if (!busy) consumed() },
            title = { Text(if (completion == null) "Connection incomplete" else "Finish connecting ${callback.provider.label}?") },
            text = { Text(if (callback.denied) "Access was declined in Garmin Connect." else if (completion == null) "Start the connection again to try again." else
                "Confirm only if you just authorized this provider for your Très Fort account.") },
            confirmButton = {
                if (completion == null) TextButton(onClick = consumed) { Text("Done") }
                else TextButton(enabled = !busy, onClick = { action {
                    val result = access.request("POST", "/auth/${callback.provider.key}/finish", buildJsonObject { put("completion", completion) })
                    consumed()
                    status = if (callback.provider == Provider.GARMIN && result.jsonObject["activity_permission"] != JsonPrimitive(true))
                        "Garmin connected. Reconnect and allow Activities to import workouts." else "${callback.provider.label} connected."
                    revision++
                } }) { Text("Finish connection") }
            },
            dismissButton = { if (completion != null) TextButton(enabled = !busy, onClick = consumed) { Text("Cancel") } })
    }
    ConnectedCoaches(access, action, busy)
    disconnect?.let { provider ->
        AlertDialog(onDismissRequest = { disconnect = null },
            title = { Text("Disconnect ${provider.label}?") },
            text = { Text(when (provider) {
                Provider.GARMIN -> "Garmin will stop sending workouts. Your imported Garmin workouts will be removed from Très Fort."
                Provider.WHOOP -> "New workouts will stop syncing. Imported WHOOP workouts and recovery data will be removed from Très Fort."
                Provider.INTERVALS -> "New workouts will stop syncing from this provider."
            }) },
            confirmButton = { TextButton(enabled = !busy, onClick = { action {
                when (provider) {
                    Provider.INTERVALS -> access.request("PATCH", "/api/me/integrations/intervals", buildJsonObject {
                        put("athlete_id", JsonNull); put("api_key", JsonNull)
                    })
                    Provider.WHOOP -> access.request("DELETE", "/api/me/whoop")
                    Provider.GARMIN -> access.request("DELETE", "/api/me/garmin")
                }
                disconnect = null
                status = "${provider.label} disconnected."
                revision++
            } }) { Text("Disconnect") } },
            dismissButton = { TextButton(enabled = !busy, onClick = { disconnect = null }) { Text("Cancel") } })
    }
}
