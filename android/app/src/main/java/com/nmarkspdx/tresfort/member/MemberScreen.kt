package com.nmarkspdx.tresfort.member

import android.net.Uri
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.nmarkspdx.tresfort.ApiException
import com.nmarkspdx.tresfort.LookCCard
import com.nmarkspdx.tresfort.MemberAccess
import com.nmarkspdx.tresfort.SectionKicker
import com.nmarkspdx.tresfort.SignalPillButton
import com.nmarkspdx.tresfort.TresFortTheme
import com.nmarkspdx.tresfort.displayFace
import com.nmarkspdx.tresfort.reminders.ReminderSettings
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.launch

private enum class AccountPage(val label: String) {
    ACCOUNT("Account"),
    CONNECTIONS("Connections"),
    REPORT("Support"),
}

private fun formatMemberError(e: ApiException): String = when (e.code) {
    "already_member" -> "You already belong to this group."
    "expired", "used", "request_expired_or_used" -> "This request is no longer available."
    "rate_limited" -> "Too many requests today. Please try again later."
    else -> "The service couldn’t confirm the request (HTTP ${e.status})."
}

/** Top-level Group tab in Look C navigation. */
@Composable
fun GroupTabScreen(
    access: MemberAccess,
    incoming: Uri?,
    onLinkHandled: () -> Unit,
) {
    val colors = TresFortTheme.colors
    key(access) {
        var pendingUri by rememberSaveable(access.accountId) { mutableStateOf<String?>(null) }
        val invite = remember(pendingUri) { pendingUri?.let(::parseMemberLink) as? MemberLink.Invite }
        var message by remember { mutableStateOf("") }
        var busy by remember { mutableStateOf(false) }
        val scope = rememberCoroutineScope()
        val action: MemberAction = { operation ->
            if (!busy) {
                busy = true
                message = ""
                scope.launch {
                    try { operation() }
                    catch (e: CancellationException) { throw e }
                    catch (e: ApiException) { message = formatMemberError(e) }
                    catch (_: Exception) { message = "Couldn’t confirm the request. Check your connection and try again." }
                    finally { busy = false }
                }
            }
        }
        LaunchedEffect(incoming) {
            if (incoming != null) {
                val checked = parseMemberLink(incoming.toString())
                if (checked is MemberLink.Invite) {
                    pendingUri = incoming.toString()
                    onLinkHandled()
                }
            }
        }
        Column(
            modifier = Modifier
                .fillMaxSize()
                .verticalScroll(rememberScrollState())
                .padding(horizontal = 16.dp, vertical = 12.dp),
            verticalArrangement = Arrangement.spacedBy(16.dp),
        ) {
            if (message.isNotEmpty()) {
                LookCCard(modifier = Modifier.fillMaxWidth()) {
                    Text(
                        text = message,
                        color = colors.danger,
                        style = MaterialTheme.typography.bodySmall,
                        modifier = Modifier.padding(14.dp),
                    )
                }
            }
            GroupPanel(access, invite, action, busy) { pendingUri = null }
        }
    }
}

/** Account, profile, athlete thresholds, reminders, provider connections, coach approval, and support screen. */
@Composable
fun MemberScreen(
    access: MemberAccess,
    incoming: Uri?,
    onLinkHandled: () -> Unit,
    onSignOut: () -> Unit,
    deletionPending: Boolean,
    deleteAccount: suspend () -> Unit,
) {
    val colors = TresFortTheme.colors
    key(access) {
        var page by rememberSaveable { mutableStateOf(AccountPage.ACCOUNT) }
        var pendingUri by rememberSaveable(access.accountId) { mutableStateOf<String?>(null) }
        val link = remember(pendingUri) { pendingUri?.let(::parseMemberLink) }
        var message by remember { mutableStateOf("") }
        var busy by remember { mutableStateOf(false) }
        var confirmDeletion by remember { mutableStateOf(false) }
        val scope = rememberCoroutineScope()
        val action: MemberAction = { operation ->
            if (!busy) {
                busy = true
                message = ""
                scope.launch {
                    try { operation() }
                    catch (e: CancellationException) { throw e }
                    catch (e: ApiException) { message = formatMemberError(e) }
                    catch (_: Exception) { message = "Couldn’t confirm the request. Check your connection and try again." }
                    finally { busy = false }
                }
            }
        }
        LaunchedEffect(incoming) {
            if (incoming != null) {
                val checked = parseMemberLink(incoming.toString())
                if (checked is MemberLink.Coach || checked is MemberLink.Connection) {
                    pendingUri = incoming.toString()
                    page = AccountPage.CONNECTIONS
                    onLinkHandled()
                }
            }
        }
        Column(
            modifier = Modifier
                .fillMaxSize()
                .verticalScroll(rememberScrollState())
                .padding(horizontal = 16.dp, vertical = 12.dp),
            verticalArrangement = Arrangement.spacedBy(16.dp),
        ) {
            if (message.isNotEmpty()) {
                LookCCard(modifier = Modifier.fillMaxWidth()) {
                    Text(
                        text = message,
                        color = colors.danger,
                        style = MaterialTheme.typography.bodySmall,
                        modifier = Modifier.padding(14.dp),
                    )
                }
            }
            if (!deletionPending) {
                Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    AccountPage.entries.forEach { choice ->
                        val active = page == choice
                        Surface(
                            modifier = Modifier
                                .weight(1f)
                                .clip(CircleShape)
                                .clickable(enabled = !busy) {
                                    pendingUri = null
                                    page = choice
                                    message = ""
                                },
                            shape = CircleShape,
                            color = if (active) colors.accent else colors.surface,
                            border = if (active) null else BorderStroke(1.dp, colors.surface2),
                        ) {
                            Box(
                                modifier = Modifier.padding(vertical = 9.dp, horizontal = 8.dp),
                                contentAlignment = Alignment.Center,
                            ) {
                                Text(
                                    text = choice.label,
                                    style = MaterialTheme.typography.labelLarge,
                                    fontWeight = FontWeight.SemiBold,
                                    color = if (active) colors.onAccent else colors.text,
                                )
                            }
                        }
                    }
                }
            }
            when (if (deletionPending) AccountPage.ACCOUNT else page) {
                AccountPage.CONNECTIONS -> {
                    LookCCard(modifier = Modifier.fillMaxWidth()) {
                        Column(
                            modifier = Modifier.fillMaxWidth().padding(14.dp),
                            verticalArrangement = Arrangement.spacedBy(10.dp),
                        ) {
                            val coach = link as? MemberLink.Coach
                            if (coach != null) CoachPanel(access, coach.request, { pendingUri = null }, action, busy)
                            else ConnectionsPanel(access, link as? MemberLink.Connection, { pendingUri = null }, action, busy)
                        }
                    }
                }
                AccountPage.REPORT -> {
                    LookCCard(modifier = Modifier.fillMaxWidth()) {
                        Column(
                            modifier = Modifier.fillMaxWidth().padding(14.dp),
                            verticalArrangement = Arrangement.spacedBy(10.dp),
                        ) {
                            ReportPanel(access, action, busy)
                        }
                    }
                }
                AccountPage.ACCOUNT -> {
                    if (deletionPending) {
                        LookCCard(modifier = Modifier.fillMaxWidth()) {
                            Column(
                                modifier = Modifier.fillMaxWidth().padding(16.dp),
                                verticalArrangement = Arrangement.spacedBy(10.dp),
                            ) {
                                Text("ACCOUNT DELETION", fontFamily = displayFace, fontSize = 28.sp, color = colors.text)
                                Text(
                                    text = "A deletion request is pending. Retry it to confirm the result for this account.",
                                    style = MaterialTheme.typography.bodyMedium,
                                    color = colors.muted,
                                )
                                SignalPillButton(
                                    enabled = !busy,
                                    onClick = { confirmDeletion = true },
                                    modifier = Modifier.fillMaxWidth().height(48.dp),
                                ) { Text("Retry deletion", fontWeight = FontWeight.Bold) }
                            }
                        }
                    } else {
                        ProfileAndThresholdsPanel(access, action, busy)

                        Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                            SectionKicker("Notifications", modifier = Modifier.padding(horizontal = 4.dp))
                            LookCCard(modifier = Modifier.fillMaxWidth()) {
                                Column(
                                    modifier = Modifier.fillMaxWidth().padding(14.dp),
                                    verticalArrangement = Arrangement.spacedBy(8.dp),
                                ) {
                                    ReminderSettings(access.accountId)
                                }
                            }
                        }

                        Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                            SectionKicker("Account", modifier = Modifier.padding(horizontal = 4.dp))
                            LookCCard(modifier = Modifier.fillMaxWidth()) {
                                Column(
                                    modifier = Modifier.fillMaxWidth().padding(14.dp),
                                    verticalArrangement = Arrangement.spacedBy(10.dp),
                                ) {
                                    OutlinedButton(
                                        enabled = !busy,
                                        onClick = onSignOut,
                                        modifier = Modifier.fillMaxWidth(),
                                    ) { Text("Sign out", color = colors.text, fontWeight = FontWeight.SemiBold) }
                                    TextButton(
                                        enabled = !busy,
                                        onClick = { confirmDeletion = true },
                                        modifier = Modifier.align(Alignment.CenterHorizontally),
                                    ) { Text("Delete account", color = colors.danger, fontWeight = FontWeight.SemiBold) }
                                }
                            }
                        }
                    }
                }
            }
        }
        if (confirmDeletion) {
            AlertDialog(
                onDismissRequest = { if (!busy) confirmDeletion = false },
                title = { Text(if (deletionPending) "Retry account deletion?" else "Permanently delete your account?") },
                text = {
                    Text(
                        if (deletionPending) {
                            "This checks the original deletion request and completes it if it is still pending."
                        } else {
                            "Your plan, workouts, history and group memberships will be permanently removed. Confirm with the Google account you use for Très Fort."
                        }
                    )
                },
                confirmButton = {
                    TextButton(enabled = !busy, onClick = {
                        action {
                            confirmDeletion = false
                            deleteAccount()
                        }
                    }) {
                        Text(
                            text = if (deletionPending) "Retry deletion" else "Delete permanently",
                            color = colors.danger,
                            fontWeight = FontWeight.Bold,
                        )
                    }
                },
                dismissButton = {
                    TextButton(enabled = !busy, onClick = { confirmDeletion = false }) { Text("Cancel") }
                },
            )
        }
    }
}
