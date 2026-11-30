package com.nmarkspdx.tresfort.member

import android.content.Intent
import android.net.Uri
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.platform.LocalContext
import com.nmarkspdx.tresfort.MemberAccess
import com.nmarkspdx.tresfort.text
import kotlinx.serialization.json.*

internal typealias MemberAction = (suspend () -> Unit) -> Unit

@Composable
internal fun GroupPanel(access: MemberAccess, invite: MemberLink.Invite?, action: MemberAction,
                       busy: Boolean, acknowledgeInvite: () -> Unit) {
    var groups by remember(access) { mutableStateOf<List<JsonObject>>(emptyList()) }
    var loaded by remember(access) { mutableStateOf(false) }
    var listError by remember(access) { mutableStateOf(false) }
    var name by remember { mutableStateOf("") }
    var code by remember { mutableStateOf("") }
    var previewGroup by remember { mutableStateOf<Pair<String,String>?>(null) }
    var inviteStatus by remember { mutableStateOf("") }
    var selected by remember { mutableStateOf<JsonObject?>(null) }
    suspend fun load() {
        groups = access.request("GET", "/api/groups").jsonObject["groups"]!!.jsonArray.map { it.jsonObject }
        loaded = true
        listError = false
    }
    suspend fun preview(candidate: String) {
        val data = access.request("GET", "/api/groups/invite/$candidate").jsonObject
        val groupName = data.text("group_name")
        if (data.text("status") == "valid" && groupName != null) {
            previewGroup = candidate to groupName
            inviteStatus = ""
        } else {
            previewGroup = null
            inviteStatus = "This invitation is no longer available."
        }
    }
    LaunchedEffect(access) { try { load() } catch (e: kotlinx.coroutines.CancellationException) { throw e }
        catch (_: Exception) { listError = true } }
    LaunchedEffect(invite) {
        if (invite != null) {
            selected = null
            code = invite.code
            previewGroup = null
            try { preview(invite.code) } catch (e: kotlinx.coroutines.CancellationException) { throw e }
            catch (_: Exception) { inviteStatus = "Couldn’t check this invite. Try again." }
        }
    }
    val group = selected
    if (group != null) {
        GroupFeed(access, group, action, busy) { selected = null }
        return
    }
    Text("Private groups", style = MaterialTheme.typography.headlineSmall)
    BlockedMembers(access, action, busy)
    if (listError) TextButton(onClick = { action { load() } }, enabled = !busy) { Text("Retry group list") }
    else if (!loaded) LinearProgressIndicator()
    else if (groups.isEmpty()) Text("You haven’t joined a group.")
    groups.forEach { entry ->
        OutlinedButton(enabled = !busy, onClick = { selected = entry }) { Text(entry.text("name") ?: "Group") }
    }
    OutlinedTextField(name, { name = it.take(80) }, label = { Text("New group name") }, singleLine = true)
    TextButton(enabled = !busy && name.isNotBlank(), onClick = {
        action {
            access.request("POST", "/api/groups", buildJsonObject { put("name",name.trim()) })
            name = ""
            load()
        }
    }) { Text("Create group") }
    OutlinedTextField(code, {
        code = it.uppercase().trim().take(6)
        previewGroup = null
        inviteStatus = ""
    }, label = { Text("Invite code") }, singleLine = true)
    TextButton(enabled = !busy && invitePattern.matches(code), onClick = {
        previewGroup = null
        action { preview(code) }
    }) { Text("Preview invite") }
    if (inviteStatus.isNotBlank()) Text(inviteStatus)
    previewGroup?.let { (checkedCode, groupName) ->
        AlertDialog(onDismissRequest = { if (!busy) { previewGroup = null; acknowledgeInvite() } },
            title = { Text("Join $groupName?") },
            text = { Text("Members can see your shared training in the group feed.") },
            confirmButton = { TextButton(enabled = !busy, onClick = { action {
                access.request("POST","/api/groups/join",buildJsonObject { put("code",checkedCode) })
                previewGroup = null; code = ""; acknowledgeInvite(); load()
            } }) { Text("Join group") } },
            dismissButton = { TextButton(enabled = !busy, onClick = { previewGroup = null; acknowledgeInvite() }) { Text("Cancel") } })
    }
}

@Composable
private fun GroupFeed(access: MemberAccess, group: JsonObject, action: MemberAction, busy: Boolean, back: () -> Unit) {
    val context = LocalContext.current
    val path = "/api/groups/" + Uri.encode(group.text("id")!!)
    var rows by remember(group) { mutableStateOf<List<JsonObject>>(emptyList()) }
    var next by remember(group) { mutableStateOf<String?>(null) }
    var status by remember(group) { mutableStateOf("Loading feed…") }
    suspend fun page(cursor: String?) {
        val data = access.request("GET", "$path/feed?limit=25" + cursor.orEmpty()).jsonObject
        val incoming = data.getValue("items").jsonArray.map { it.jsonObject }
        rows = ((if (cursor == null) emptyList() else rows) + incoming).distinctBy { it.text("id") }
        val since = data.text("next_since")
        val id = data.text("next_since_id")
        next = if (incoming.size == 25 && since != null && id != null) "&since=$since&since_id=" + Uri.encode(id) else null
        status = if (rows.isEmpty()) "No shared workouts yet." else ""
    }
    LaunchedEffect(group) {
        try { page(null) } catch (e: kotlinx.coroutines.CancellationException) { throw e }
        catch (_: Exception) { status = "Couldn’t load the feed." }
    }
    TextButton(onClick = back) { Text("All groups") }
    Text(group.text("name") ?: "Group", style = MaterialTheme.typography.headlineSmall)
    TextButton(enabled = !busy, onClick = { action {
        val shareCode = access.request("POST", "$path/invites", buildJsonObject {}).jsonObject.text("code")
        require(shareCode != null && invitePattern.matches(shareCode))
        context.startActivity(Intent.createChooser(Intent(Intent.ACTION_SEND).apply {
            type = "text/plain"
            putExtra(Intent.EXTRA_TEXT, "https://tres-fort.nmarkspdx.workers.dev/join/$shareCode")
        }, "Share group invite"))
    } }) { Text("Share an invite") }
    if (status.isNotEmpty()) Text(status)
    TextButton(enabled = !busy, onClick = { action { page(null) } }) { Text("Refresh feed") }
    rows.forEach { row ->
        val type = row.text("type").orEmpty()
        val inner = row[type] as? JsonObject
        val item = inner?.text("day_name") ?: inner?.text("day_label") ?: inner?.text("name") ?: inner?.text("title") ?: inner?.text("kind") ?: type
        Text(row.text("user_display_name") ?: "Member", style = MaterialTheme.typography.titleMedium)
        Text(listOfNotNull(item, row.text("date")).joinToString(" · "))
        inner?.text("source_attribution")?.let { Text(it) }
        key(row.text("id")) {
            FeedSafetyActions(access, group.getValue("id").jsonPrimitive.content, row, action, busy) { memberId ->
                rows = rows.filter { it.text("user_id") != memberId }
            }
        }
        HorizontalDivider()
    }
    next?.let { cursor -> TextButton(enabled = !busy, onClick = { action { page(cursor) } }) { Text("Older workouts") } }
}
