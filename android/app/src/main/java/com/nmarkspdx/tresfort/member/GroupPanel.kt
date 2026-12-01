package com.nmarkspdx.tresfort.member

import android.content.Intent
import android.net.Uri
import androidx.activity.compose.BackHandler
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.nmarkspdx.tresfort.LookCCard
import com.nmarkspdx.tresfort.MemberAccess
import com.nmarkspdx.tresfort.SectionKicker
import com.nmarkspdx.tresfort.SignalPillButton
import com.nmarkspdx.tresfort.TrainingGlyph
import com.nmarkspdx.tresfort.TrainingIcon
import com.nmarkspdx.tresfort.TresFortTheme
import com.nmarkspdx.tresfort.displayFace
import com.nmarkspdx.tresfort.numberFace
import com.nmarkspdx.tresfort.text
import kotlinx.coroutines.CancellationException
import kotlinx.serialization.json.*

internal typealias MemberAction = (suspend () -> Unit) -> Unit

private enum class GroupSection(val label: String) {
    FEED("Feed"),
    STATS("Stats"),
    MEMBERS("Members"),
}

private val statsRanges = listOf("7d" to "7 days", "14d" to "14 days", "30d" to "30 days")

@Composable
internal fun GroupPanel(
    access: MemberAccess,
    invite: MemberLink.Invite?,
    action: MemberAction,
    busy: Boolean,
    acknowledgeInvite: () -> Unit,
) {
    val colors = TresFortTheme.colors
    var groups by remember(access) { mutableStateOf<List<JsonObject>>(emptyList()) }
    var loaded by remember(access) { mutableStateOf(false) }
    var listError by remember(access) { mutableStateOf(false) }
    var name by remember { mutableStateOf("") }
    var code by remember { mutableStateOf("") }
    var previewGroup by remember { mutableStateOf<Pair<String, String>?>(null) }
    var inviteStatus by remember { mutableStateOf("") }
    var selected by remember(access) { mutableStateOf<JsonObject?>(null) }

    suspend fun load() {
        groups = access.request("GET", "/api/groups").jsonObject["groups"]!!.jsonArray.map { it.jsonObject }
        loaded = true
        listError = false
    }

    suspend fun preview(candidate: String) {
        val data = access.request("GET", "/api/groups/invite/" + Uri.encode(candidate)).jsonObject
        val groupName = data.text("group_name")
        if (data.text("status") == "valid" && groupName != null) {
            previewGroup = candidate to groupName
            inviteStatus = ""
        } else {
            previewGroup = null
            inviteStatus = "This invitation is no longer available."
        }
    }

    LaunchedEffect(access) {
        try {
            load()
        } catch (e: CancellationException) {
            throw e
        } catch (_: Exception) {
            listError = true
        }
    }

    LaunchedEffect(invite) {
        if (invite != null) {
            selected = null
            code = invite.code
            previewGroup = null
            try {
                preview(invite.code)
            } catch (e: CancellationException) {
                throw e
            } catch (_: Exception) {
                inviteStatus = "Couldn’t check this invite. Try again."
            }
        }
    }

    val group = selected
    if (group != null) {
        GroupDetail(
            access = access,
            group = group,
            action = action,
            busy = busy,
            back = { selected = null },
            onLeftGroup = { leftId ->
                selected = null
                groups = groups.filterNot { it.text("id") == leftId }
                try {
                    load()
                } catch (e: CancellationException) {
                    throw e
                } catch (_: Exception) {
                }
            },
        )
        return
    }

    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
        SectionKicker("Private groups", modifier = Modifier.padding(horizontal = 4.dp))
        LookCCard(modifier = Modifier.fillMaxWidth()) {
            Column(modifier = Modifier.fillMaxWidth().padding(14.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                when {
                    listError -> {
                        Text(
                            text = "Couldn’t load your groups while offline.",
                            style = MaterialTheme.typography.bodyMedium,
                            color = colors.muted,
                        )
                        OutlinedButton(onClick = { action { load() } }, enabled = !busy) {
                            Text("Retry group list", color = colors.text)
                        }
                    }
                    !loaded -> {
                        LinearProgressIndicator(
                            modifier = Modifier.fillMaxWidth(),
                            color = colors.accent,
                            trackColor = colors.surface2,
                        )
                    }
                    groups.isEmpty() -> {
                        Text(
                            text = "You haven’t joined a group yet. Create one below or enter an invite code.",
                            style = MaterialTheme.typography.bodyMedium,
                            color = colors.muted,
                        )
                    }
                    else -> {
                        groups.forEachIndexed { index, entry ->
                            if (index > 0) HorizontalDivider(thickness = 1.dp, color = colors.surface2)
                            Row(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .clickable(enabled = !busy) { selected = entry }
                                    .padding(vertical = 8.dp),
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.spacedBy(12.dp),
                            ) {
                                Box(
                                    modifier = Modifier
                                        .size(36.dp)
                                        .clip(CircleShape)
                                        .background(colors.accent.copy(alpha = 0.12f)),
                                    contentAlignment = Alignment.Center,
                                ) {
                                    TrainingGlyph(TrainingIcon.GROUP, size = 18.dp, tint = colors.accent)
                                }
                                Text(
                                    text = entry.text("name") ?: "Group",
                                    style = MaterialTheme.typography.titleMedium,
                                    fontWeight = FontWeight.SemiBold,
                                    color = colors.text,
                                    modifier = Modifier.weight(1f),
                                )
                                TrainingGlyph(TrainingIcon.CHEVRON_RIGHT, size = 18.dp, tint = colors.dim)
                            }
                        }
                    }
                }
            }
        }
    }

    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
        SectionKicker("Create or join", modifier = Modifier.padding(horizontal = 4.dp))
        LookCCard(modifier = Modifier.fillMaxWidth()) {
            Column(
                modifier = Modifier.fillMaxWidth().padding(14.dp),
                verticalArrangement = Arrangement.spacedBy(12.dp),
            ) {
                OutlinedTextField(
                    value = name,
                    onValueChange = { name = it.take(80) },
                    label = { Text("New group name") },
                    singleLine = true,
                    modifier = Modifier.fillMaxWidth(),
                )
                SignalPillButton(
                    enabled = !busy && name.isNotBlank(),
                    onClick = {
                        action {
                            access.request("POST", "/api/groups", buildJsonObject { put("name", name.trim()) })
                            name = ""
                            load()
                        }
                    },
                    modifier = Modifier.fillMaxWidth().height(46.dp),
                ) { Text("Create group", fontWeight = FontWeight.Bold) }

                HorizontalDivider(thickness = 1.dp, color = colors.surface2)

                OutlinedTextField(
                    value = code,
                    onValueChange = {
                        code = it.uppercase().trim().take(6)
                        previewGroup = null
                        inviteStatus = ""
                    },
                    label = { Text("Invite code") },
                    singleLine = true,
                    modifier = Modifier.fillMaxWidth(),
                )
                val canPreview = !busy && invitePattern.matches(code)
                OutlinedButton(
                    enabled = canPreview,
                    onClick = {
                        previewGroup = null
                        action { preview(code) }
                    },
                    modifier = Modifier.fillMaxWidth(),
                ) {
                    Text(
                        text = "Preview invite",
                        color = if (canPreview) colors.text else colors.muted,
                        fontWeight = FontWeight.SemiBold,
                    )
                }
                if (inviteStatus.isNotBlank()) {
                    Text(inviteStatus, style = MaterialTheme.typography.bodySmall, color = colors.muted)
                }
            }
        }
    }

    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
        SectionKicker("Safety", modifier = Modifier.padding(horizontal = 4.dp))
        LookCCard(modifier = Modifier.fillMaxWidth()) {
            Column(modifier = Modifier.fillMaxWidth().padding(14.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                BlockedMembers(access, action, busy)
            }
        }
    }

    previewGroup?.let { (checkedCode, groupName) ->
        AlertDialog(
            onDismissRequest = { if (!busy) { previewGroup = null; acknowledgeInvite() } },
            title = { Text("Join $groupName?") },
            text = { Text("Members can see your shared training in the group feed.") },
            confirmButton = {
                TextButton(enabled = !busy, onClick = {
                    action {
                        access.request("POST", "/api/groups/join", buildJsonObject { put("code", checkedCode) })
                        previewGroup = null
                        code = ""
                        acknowledgeInvite()
                        load()
                    }
                }) { Text("Join group", color = colors.accent, fontWeight = FontWeight.Bold) }
            },
            dismissButton = {
                TextButton(enabled = !busy, onClick = { previewGroup = null; acknowledgeInvite() }) { Text("Cancel") }
            },
        )
    }
}

@Composable
private fun GroupDetail(
    access: MemberAccess,
    group: JsonObject,
    action: MemberAction,
    busy: Boolean,
    back: () -> Unit,
    onLeftGroup: suspend (String) -> Unit,
) {
    val context = LocalContext.current
    val colors = TresFortTheme.colors
    val groupId = group.text("id") ?: return
    val groupName = group.text("name") ?: "Group"
    val path = "/api/groups/" + Uri.encode(groupId)

    BackHandler(enabled = !busy) { back() }

    var section by rememberSaveable(groupId) { mutableStateOf(GroupSection.FEED) }

    // Feed state
    var rows by remember(groupId) { mutableStateOf<List<JsonObject>>(emptyList()) }
    var next by remember(groupId) { mutableStateOf<String?>(null) }
    var feedStatus by remember(groupId) { mutableStateOf("Loading feed…") }

    // Stats state
    var statsRange by rememberSaveable(groupId) { mutableStateOf("7d") }
    var stats by remember(groupId) { mutableStateOf<List<GroupStatRow>>(emptyList()) }
    var statsStatus by remember(groupId) { mutableStateOf("Loading stats…") }
    var statsFailed by remember(groupId) { mutableStateOf(false) }
    var statsRevision by remember(groupId) { mutableIntStateOf(0) }

    // Members state
    var members by remember(groupId) { mutableStateOf<List<GroupMemberRow>>(emptyList()) }
    var membersStatus by remember(groupId) { mutableStateOf("Loading members…") }
    var membersFailed by remember(groupId) { mutableStateOf(false) }
    var membersRevision by remember(groupId) { mutableIntStateOf(0) }
    var nickname by remember(groupId) { mutableStateOf("") }
    var savedNickname by remember(groupId) { mutableStateOf("") }
    var nicknameLoaded by remember(groupId) { mutableStateOf(false) }
    var memberNotice by remember(groupId) { mutableStateOf<String?>(null) }
    var confirmLeave by remember(groupId) { mutableStateOf(false) }

    suspend fun loadFeed(cursor: String?) {
        val data = access.request("GET", "$path/feed?limit=25" + cursor.orEmpty()).jsonObject
        val incoming = data.getValue("items").jsonArray.map { it.jsonObject }
        rows = ((if (cursor == null) emptyList() else rows) + incoming).distinctBy { it.text("id") }
        val since = data.text("next_since")
        val id = data.text("next_since_id")
        next = if (incoming.size == 25 && since != null && id != null) "&since=$since&since_id=" + Uri.encode(id) else null
        feedStatus = if (rows.isEmpty()) "No shared workouts yet." else ""
    }

    suspend fun shareInvite() {
        val shareCode = access.request("POST", "$path/invites", buildJsonObject {}).jsonObject.text("code")
        require(shareCode != null && invitePattern.matches(shareCode))
        context.startActivity(
            Intent.createChooser(
                Intent(Intent.ACTION_SEND).apply {
                    type = "text/plain"
                    putExtra(Intent.EXTRA_TEXT, "https://tres-fort.nmarkspdx.workers.dev/join/$shareCode")
                },
                "Share group invite",
            )
        )
    }

    LaunchedEffect(groupId) {
        try {
            loadFeed(null)
        } catch (e: CancellationException) {
            throw e
        } catch (_: Exception) {
            feedStatus = "Couldn’t load the feed."
        }
    }

    LaunchedEffect(groupId, statsRange, statsRevision, section) {
        if (section != GroupSection.STATS) return@LaunchedEffect
        statsFailed = false
        statsStatus = "Loading stats…"
        try {
            val res = access.request("GET", "$path/stats?range=$statsRange").jsonObject
            stats = parseGroupStats(res)
            statsStatus = if (stats.isEmpty()) "No activity in this window yet." else ""
        } catch (e: CancellationException) {
            throw e
        } catch (_: Exception) {
            statsFailed = true
            statsStatus = "Couldn’t load group stats."
        }
    }

    LaunchedEffect(groupId, membersRevision, section) {
        if (section != GroupSection.MEMBERS) return@LaunchedEffect
        membersFailed = false
        if (members.isEmpty()) membersStatus = "Loading members…"
        try {
            val detail = access.request("GET", path).jsonObject
            val parsed = parseGroupMembers(detail, access.accountId)
            members = parsed
            val me = parsed.firstOrNull { it.isMe }
            val serverNick = me?.perGroupName.orEmpty()
            val prevSaved = savedNickname
            savedNickname = serverNick
            if (!nicknameLoaded || nickname == prevSaved) nickname = serverNick
            nicknameLoaded = true
            membersStatus = ""
        } catch (e: CancellationException) {
            throw e
        } catch (_: Exception) {
            membersFailed = true
            membersStatus = "Couldn’t load members."
        }
    }

    // Header bar
    Row(
        modifier = Modifier.fillMaxWidth(),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        IconButton(onClick = back, modifier = Modifier.size(40.dp)) {
            TrainingGlyph(
                icon = TrainingIcon.BACK,
                size = 22.dp,
                tint = colors.text,
                modifier = Modifier.semantics { contentDescription = "Back" },
            )
        }
        Text(
            text = groupName.uppercase(),
            fontFamily = displayFace,
            fontSize = 28.sp,
            lineHeight = 30.sp,
            color = colors.text,
            modifier = Modifier.weight(1f),
        )
        TextButton(enabled = !busy, onClick = { action { shareInvite() } }) {
            Text("Invite", color = colors.accent, fontWeight = FontWeight.Bold)
        }
    }

    // 3-way Look C section switcher: Feed · Stats · Members
    Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        GroupSection.entries.forEach { tab ->
            val active = section == tab
            Surface(
                modifier = Modifier
                    .weight(1f)
                    .clip(CircleShape)
                    .clickable(enabled = !busy) { section = tab },
                shape = CircleShape,
                color = if (active) colors.accent else colors.surface,
                border = if (active) null else BorderStroke(1.dp, colors.surface2),
            ) {
                Box(Modifier.padding(vertical = 9.dp), contentAlignment = Alignment.Center) {
                    Text(
                        text = tab.label,
                        style = MaterialTheme.typography.labelLarge,
                        fontWeight = FontWeight.SemiBold,
                        color = if (active) colors.onAccent else colors.text,
                    )
                }
            }
        }
    }

    when (section) {
        GroupSection.FEED -> {
            Row(
                modifier = Modifier.fillMaxWidth().padding(horizontal = 4.dp),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically,
            ) {
                SectionKicker("Shared training")
                Text(
                    text = "Refresh",
                    style = MaterialTheme.typography.labelLarge,
                    fontWeight = FontWeight.SemiBold,
                    color = colors.accent,
                    modifier = Modifier
                        .clickable(enabled = !busy) { action { loadFeed(null) } }
                        .padding(horizontal = 4.dp, vertical = 2.dp),
                )
            }
            if (feedStatus.isNotEmpty()) {
                LookCCard(modifier = Modifier.fillMaxWidth()) {
                    Text(
                        text = feedStatus,
                        style = MaterialTheme.typography.bodyMedium,
                        color = colors.muted,
                        modifier = Modifier.padding(14.dp),
                    )
                }
            }
            rows.forEach { row ->
                val type = row.text("type").orEmpty()
                val inner = row[type] as? JsonObject
                val item = inner?.text("day_name")
                    ?: inner?.text("day_label")
                    ?: inner?.text("name")
                    ?: inner?.text("title")
                    ?: inner?.text("kind")
                    ?: type
                LookCCard(modifier = Modifier.fillMaxWidth()) {
                    Column(
                        modifier = Modifier.fillMaxWidth().padding(14.dp),
                        verticalArrangement = Arrangement.spacedBy(4.dp),
                    ) {
                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            horizontalArrangement = Arrangement.SpaceBetween,
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            Text(
                                text = row.text("user_display_name") ?: "Member",
                                style = MaterialTheme.typography.titleSmall,
                                fontWeight = FontWeight.Bold,
                                color = colors.text,
                            )
                            row.text("date")?.let {
                                Text(it, style = MaterialTheme.typography.labelSmall, color = colors.muted)
                            }
                        }
                        Text(
                            text = item,
                            style = MaterialTheme.typography.bodyMedium,
                            color = colors.text,
                        )
                        inner?.text("source_attribution")?.let {
                            Text(it, style = MaterialTheme.typography.labelSmall, color = colors.muted)
                        }
                        key(row.text("id")) {
                            FeedSafetyActions(access, groupId, row, action, busy) { memberId ->
                                rows = rows.filter { it.text("user_id") != memberId }
                            }
                        }
                    }
                }
            }
            next?.let { cursor ->
                OutlinedButton(
                    enabled = !busy,
                    onClick = { action { loadFeed(cursor) } },
                    modifier = Modifier.fillMaxWidth(),
                ) { Text("Load older workouts", color = colors.text) }
            }
        }

        GroupSection.STATS -> {
            Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                statsRanges.forEach { (key, label) ->
                    val active = statsRange == key
                    Surface(
                        modifier = Modifier
                            .weight(1f)
                            .clip(CircleShape)
                            .clickable(enabled = !busy) { statsRange = key },
                        shape = CircleShape,
                        color = if (active) colors.accent else colors.surface,
                        border = if (active) null else BorderStroke(1.dp, colors.surface2),
                    ) {
                        Box(Modifier.padding(vertical = 8.dp), contentAlignment = Alignment.Center) {
                            Text(
                                text = label,
                                style = MaterialTheme.typography.labelMedium,
                                fontWeight = FontWeight.SemiBold,
                                color = if (active) colors.onAccent else colors.text,
                            )
                        }
                    }
                }
            }

            if (statsStatus.isNotEmpty()) {
                LookCCard(modifier = Modifier.fillMaxWidth()) {
                    Column(
                        modifier = Modifier.fillMaxWidth().padding(14.dp),
                        verticalArrangement = Arrangement.spacedBy(8.dp),
                    ) {
                        Text(
                            text = statsStatus,
                            style = MaterialTheme.typography.bodyMedium,
                            color = if (statsFailed) colors.danger else colors.muted,
                        )
                        if (statsFailed) {
                            OutlinedButton(enabled = !busy, onClick = { statsRevision++ }) {
                                Text("Retry", color = colors.text)
                            }
                        }
                    }
                }
            }
            if (stats.isNotEmpty()) {
                LookCCard(modifier = Modifier.fillMaxWidth()) {
                    Column(modifier = Modifier.fillMaxWidth().padding(14.dp)) {
                        stats.forEachIndexed { idx, row ->
                            if (idx > 0) HorizontalDivider(thickness = 1.dp, color = colors.surface2)
                            Column(
                                modifier = Modifier.fillMaxWidth().padding(vertical = 10.dp),
                                verticalArrangement = Arrangement.spacedBy(4.dp),
                            ) {
                                Row(
                                    modifier = Modifier.fillMaxWidth(),
                                    verticalAlignment = Alignment.CenterVertically,
                                    horizontalArrangement = Arrangement.spacedBy(12.dp),
                                ) {
                                    Box(
                                        modifier = Modifier
                                            .size(36.dp)
                                            .clip(CircleShape)
                                            .background(if (row.isMe) colors.accent else colors.surface2),
                                        contentAlignment = Alignment.Center,
                                    ) {
                                        Text(
                                            text = row.avatarInitials,
                                            style = MaterialTheme.typography.labelMedium,
                                            fontWeight = FontWeight.Bold,
                                            color = if (row.isMe) colors.onAccent else colors.text,
                                        )
                                    }
                                    Column(Modifier.weight(1f)) {
                                        Text(
                                            text = if (row.isMe) "${row.displayName} (You)" else row.displayName,
                                            style = MaterialTheme.typography.titleSmall,
                                            fontWeight = FontWeight.SemiBold,
                                            color = colors.text,
                                        )
                                        Text(
                                            text = if (row.streakDays > 0) "${row.streakDays}-day streak" else "No active streak",
                                            style = MaterialTheme.typography.labelSmall,
                                            color = colors.muted,
                                        )
                                    }
                                    Column(horizontalAlignment = Alignment.End) {
                                        Text(
                                            text = "${row.workoutCount}",
                                            fontFamily = numberFace,
                                            fontSize = 20.sp,
                                            color = colors.text,
                                        )
                                        Text(
                                            text = if (row.workoutCount == 1) "day" else "days",
                                            style = MaterialTheme.typography.labelSmall,
                                            color = colors.muted,
                                        )
                                    }
                                }
                                val attributions = listOfNotNull(row.sourceAttribution, row.streakSourceAttribution).distinct()
                                if (attributions.isNotEmpty()) {
                                    Text(
                                        text = attributions.joinToString(" · "),
                                        style = MaterialTheme.typography.labelSmall,
                                        color = colors.muted,
                                        modifier = Modifier.padding(start = 48.dp),
                                    )
                                }
                            }
                        }
                    }
                }
            }
        }

        GroupSection.MEMBERS -> {
            Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                SectionKicker("Members (${members.size})", modifier = Modifier.padding(horizontal = 4.dp))
                LookCCard(modifier = Modifier.fillMaxWidth()) {
                    Column(modifier = Modifier.fillMaxWidth().padding(14.dp)) {
                        if (membersStatus.isNotEmpty()) {
                            Text(
                                text = membersStatus,
                                style = MaterialTheme.typography.bodyMedium,
                                color = if (membersFailed) colors.danger else colors.muted,
                            )
                            if (membersFailed) {
                                Spacer(Modifier.height(8.dp))
                                OutlinedButton(enabled = !busy, onClick = { membersRevision++ }) {
                                    Text("Retry", color = colors.text)
                                }
                            }
                            if (members.isNotEmpty()) Spacer(Modifier.height(8.dp))
                        }
                        if (members.isNotEmpty()) {
                            members.forEachIndexed { idx, member ->
                                if (idx > 0) HorizontalDivider(thickness = 1.dp, color = colors.surface2)
                                Row(
                                    modifier = Modifier.fillMaxWidth().padding(vertical = 10.dp),
                                    verticalAlignment = Alignment.CenterVertically,
                                    horizontalArrangement = Arrangement.spacedBy(12.dp),
                                ) {
                                    Box(
                                        modifier = Modifier
                                            .size(34.dp)
                                            .clip(CircleShape)
                                            .background(if (member.isMe) colors.accent else colors.surface2),
                                        contentAlignment = Alignment.Center,
                                    ) {
                                        Text(
                                            text = member.effectiveDisplayName.take(2).uppercase(),
                                            style = MaterialTheme.typography.labelSmall,
                                            fontWeight = FontWeight.Bold,
                                            color = if (member.isMe) colors.onAccent else colors.text,
                                        )
                                    }
                                    Text(
                                        text = if (member.isMe) "${member.effectiveDisplayName} (You)" else member.effectiveDisplayName,
                                        style = MaterialTheme.typography.bodyMedium,
                                        fontWeight = if (member.isMe) FontWeight.SemiBold else FontWeight.Normal,
                                        color = colors.text,
                                        modifier = Modifier.weight(1f),
                                    )
                                }
                            }
                        }
                    }
                }
            }

            Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                SectionKicker("Your name in this group", modifier = Modifier.padding(horizontal = 4.dp))
                LookCCard(modifier = Modifier.fillMaxWidth()) {
                    Column(
                        modifier = Modifier.fillMaxWidth().padding(14.dp),
                        verticalArrangement = Arrangement.spacedBy(10.dp),
                    ) {
                        OutlinedTextField(
                            value = nickname,
                            onValueChange = { nickname = it.take(80) },
                            label = { Text("Per-group nickname (optional)") },
                            singleLine = true,
                            modifier = Modifier.fillMaxWidth(),
                        )
                        val trimmed = nickname.trim()
                        val dirty = trimmed != savedNickname
                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            horizontalArrangement = Arrangement.SpaceBetween,
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            if (savedNickname.isNotEmpty()) {
                                TextButton(
                                    enabled = !busy,
                                    onClick = {
                                        action {
                                            val updated = access.request(
                                                "PATCH",
                                                "$path/members/me",
                                                buildJsonObject { put("display_name", "") },
                                            ).jsonObject
                                            members = parseGroupMembers(updated, access.accountId)
                                            savedNickname = ""
                                            nickname = ""
                                            memberNotice = "Group nickname cleared."
                                        }
                                    },
                                ) { Text("Use account name", color = colors.muted) }
                            } else {
                                Spacer(Modifier.width(1.dp))
                            }
                            SignalPillButton(
                                enabled = !busy && dirty,
                                onClick = {
                                    action {
                                        val updated = access.request(
                                            "PATCH",
                                            "$path/members/me",
                                            buildJsonObject { put("display_name", trimmed) },
                                        ).jsonObject
                                        members = parseGroupMembers(updated, access.accountId)
                                        savedNickname = trimmed
                                        nickname = trimmed
                                        memberNotice = if (trimmed.isEmpty()) "Group nickname cleared." else "Group nickname updated."
                                    }
                                },
                            ) { Text("Save", fontWeight = FontWeight.Bold) }
                        }
                        memberNotice?.let { msg ->
                            Text(msg, style = MaterialTheme.typography.bodySmall, color = colors.accent)
                        }
                    }
                }
            }

            Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                SectionKicker("Group actions", modifier = Modifier.padding(horizontal = 4.dp))
                LookCCard(modifier = Modifier.fillMaxWidth()) {
                    Column(
                        modifier = Modifier.fillMaxWidth().padding(14.dp),
                        verticalArrangement = Arrangement.spacedBy(10.dp),
                    ) {
                        OutlinedButton(
                            enabled = !busy,
                            onClick = { action { shareInvite() } },
                            modifier = Modifier.fillMaxWidth(),
                        ) { Text("Share an invite", color = colors.text, fontWeight = FontWeight.SemiBold) }
                        TextButton(
                            enabled = !busy,
                            onClick = { confirmLeave = true },
                            modifier = Modifier.align(Alignment.CenterHorizontally),
                        ) { Text("Leave group", color = colors.danger, fontWeight = FontWeight.SemiBold) }
                    }
                }
            }
        }
    }

    if (confirmLeave) {
        AlertDialog(
            onDismissRequest = { if (!busy) confirmLeave = false },
            title = { Text("Leave $groupName?") },
            text = { Text("You will stop seeing this group’s feed and stats. You can rejoin later with a new invite.") },
            confirmButton = {
                TextButton(
                    enabled = !busy,
                    onClick = {
                        action {
                            access.request("DELETE", "$path/members/me")
                            confirmLeave = false
                            onLeftGroup(groupId)
                        }
                    },
                ) { Text("Leave group", color = colors.danger, fontWeight = FontWeight.Bold) }
            },
            dismissButton = {
                TextButton(enabled = !busy, onClick = { confirmLeave = false }) { Text("Cancel") }
            },
        )
    }
}
