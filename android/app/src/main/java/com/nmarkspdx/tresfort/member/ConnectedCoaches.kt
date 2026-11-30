package com.nmarkspdx.tresfort.member

import android.net.Uri
import androidx.compose.material3.*
import androidx.compose.runtime.*
import com.nmarkspdx.tresfort.MemberAccess
import com.nmarkspdx.tresfort.text
import kotlinx.coroutines.CancellationException
import kotlinx.serialization.json.*

@Composable
internal fun ConnectedCoaches(access: MemberAccess, action: MemberAction, busy: Boolean) {
    var grants by remember(access) { mutableStateOf<List<JsonObject>>(emptyList()) }
    var disconnect by remember(access) { mutableStateOf<JsonObject?>(null) }
    var status by remember(access) { mutableStateOf("Loading connected AI apps…") }
    suspend fun refresh() {
        grants = access.request("GET", "/api/me/coach-grants").jsonObject.getValue("grants").jsonArray.map { it.jsonObject }
        status = if (grants.isEmpty()) "No AI apps connected." else ""
    }
    LaunchedEffect(access) {
        try { refresh() } catch (e: CancellationException) { throw e }
        catch (_: Exception) { status = "Couldn’t load connected AI apps." }
    }
    Text("AI apps", style = MaterialTheme.typography.headlineSmall)
    if (status.isNotEmpty()) Text(status)
    grants.forEach { grant ->
        Text(grant.text("client_name") ?: "AI app")
        OutlinedButton(enabled = !busy, onClick = { disconnect = grant }) { Text("Disconnect app") }
    }
    TextButton(enabled = !busy, onClick = { action { refresh() } }) { Text("Refresh AI apps") }
    disconnect?.let { grant ->
        AlertDialog(onDismissRequest = { if (!busy) disconnect = null },
            title = { Text("Disconnect ${grant.text("client_name") ?: "this app"}?") },
            text = { Text("Future access will stop. Conversations already shared with the app stay there.") },
            confirmButton = { TextButton(enabled = !busy, onClick = { action {
                val id = requireNotNull(grant.text("id"))
                access.request("DELETE", "/api/me/coach-grants/" + Uri.encode(id))
                disconnect = null
                refresh()
            } }) { Text("Disconnect") } },
            dismissButton = { TextButton(enabled = !busy, onClick = { disconnect = null }) { Text("Cancel") } })
    }
}
