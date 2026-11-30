package com.nmarkspdx.tresfort.member

import android.content.Intent
import android.net.Uri
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.platform.LocalContext
import com.nmarkspdx.tresfort.MemberAccess
import com.nmarkspdx.tresfort.text
import kotlinx.serialization.json.*

@Composable
internal fun FeedSafetyActions(access: MemberAccess, groupId: String, item: JsonObject, action: MemberAction,
                              busy: Boolean, blocked: (String) -> Unit) {
    val memberId = item.text("user_id") ?: return
    if (memberId == access.accountId) return
    val context = LocalContext.current
    var dialog by remember(item) { mutableStateOf<String?>(null) }
    val ref = "Group: $groupId\nMember: $memberId\nItem: ${item.text("type")} / ${item.text("id")}"
    TextButton(enabled = !busy, onClick = { dialog = "report" }) { Text("Report or block") }
    when (dialog) {
        "report" -> AlertDialog(onDismissRequest = { dialog = null },
            title = { Text("Report a concern") }, text = {
                androidx.compose.foundation.layout.Column {
                    Text("Describe the concern in an email to nick@tresfort.app. The draft includes these references.")
                    SelectionContainer { Text(ref) }
                    TextButton(onClick = { dialog = "block" }) { Text("Block this member") }
                }
            },
            confirmButton = { TextButton(onClick = { action {
                val body = "$ref\n\nPlease describe the concern before sending:\n"
                val url = "mailto:nick@tresfort.app?subject=" + Uri.encode("Très Fort group report") + "&body=" + Uri.encode(body)
                context.startActivity(Intent(Intent.ACTION_SENDTO, Uri.parse(url)))
            } }) { Text("Open email draft") } },
            dismissButton = { TextButton(onClick = { dialog = null }) { Text("Close") } })
        "block" -> AlertDialog(onDismissRequest = { if (!busy) dialog = null },
            title = { Text("Block this member?") },
            text = { Text("Your profiles and activity will be hidden from one another in all shared groups.") },
            confirmButton = { TextButton(enabled = !busy, onClick = { action {
                access.request("PUT", "/api/me/group-blocks/" + Uri.encode(memberId), buildJsonObject { put("active", true) })
                dialog = null
                blocked(memberId)
            } }) { Text("Block member") } },
            dismissButton = { TextButton(enabled = !busy, onClick = { dialog = null }) { Text("Cancel") } })
    }
}

@Composable
internal fun BlockedMembers(access: MemberAccess, action: MemberAction, busy: Boolean) {
    var members by remember(access) { mutableStateOf<List<String>?>(null) }
    var show by remember(access) { mutableStateOf(false) }
    var unblock by remember { mutableStateOf<String?>(null) }
    suspend fun refresh() {
        members = access.request("GET", "/api/me/group-safety").jsonObject.getValue("blocks").jsonArray
            .mapNotNull { it.jsonObject.text("user_id") }
    }
    TextButton(enabled = !busy, onClick = {
        if (show) show = false else action { refresh(); show = true }
    }) { Text(if (show) "Hide blocked members" else "Blocked members") }
    if (show) {
        if (members.isNullOrEmpty()) Text("No blocked members.")
        members.orEmpty().forEach { id ->
            OutlinedButton(enabled = !busy, onClick = { unblock = id }) { Text("Unblock member $id") }
        }
    }
    unblock?.let { id ->
        AlertDialog(onDismissRequest = { if (!busy) unblock = null }, title = { Text("Unblock this member?") },
            text = { Text("Your profiles and activity can be visible to one another in shared groups again.") },
            confirmButton = { TextButton(enabled = !busy, onClick = { action {
                access.request("PUT", "/api/me/group-blocks/" + Uri.encode(id), buildJsonObject { put("active", false) })
                unblock = null
                refresh()
            } }) { Text("Unblock") } },
            dismissButton = { TextButton(enabled = !busy, onClick = { unblock = null }) { Text("Cancel") } })
    }
}
