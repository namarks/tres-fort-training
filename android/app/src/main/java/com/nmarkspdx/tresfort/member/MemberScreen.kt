package com.nmarkspdx.tresfort.member

import android.net.Uri
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import com.nmarkspdx.tresfort.ApiException
import com.nmarkspdx.tresfort.MemberAccess
import com.nmarkspdx.tresfort.reminders.ReminderSettings
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.launch

private enum class AccountPage(val label: String) {
    ACCOUNT("Account"), CONNECTIONS("Connections"), REPORT("Support")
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
            modifier = Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(16.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            if (message.isNotEmpty()) Text(message, color = MaterialTheme.colorScheme.error)
            GroupPanel(access, invite, action, busy) { pendingUri = null }
        }
    }
}

/** Account, reminders, provider connections, coach approval, and support screen. */
@Composable
fun MemberScreen(
    access: MemberAccess,
    incoming: Uri?,
    onLinkHandled: () -> Unit,
    onSignOut: () -> Unit,
    deletionPending: Boolean,
    deleteAccount: suspend () -> Unit,
) {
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
            modifier = Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(16.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            if (message.isNotEmpty()) Text(message, color = MaterialTheme.colorScheme.error)
            if (!deletionPending) {
                Row(Modifier.horizontalScroll(rememberScrollState()), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    AccountPage.entries.forEach { choice ->
                        FilterChip(
                            selected = page == choice,
                            enabled = !busy,
                            onClick = { pendingUri = null; page = choice; message = "" },
                            label = { Text(choice.label) },
                        )
                    }
                }
            }
            when (if (deletionPending) AccountPage.ACCOUNT else page) {
                AccountPage.CONNECTIONS -> {
                    val coach = link as? MemberLink.Coach
                    if (coach != null) CoachPanel(access, coach.request, { pendingUri = null }, action, busy)
                    else ConnectionsPanel(access, link as? MemberLink.Connection, { pendingUri = null }, action, busy)
                }
                AccountPage.REPORT -> ReportPanel(access, action, busy)
                AccountPage.ACCOUNT -> {
                    if (deletionPending) {
                        Text("Account deletion", style = MaterialTheme.typography.headlineSmall)
                        Text("A deletion request is pending. Retry it to confirm the result for this account.")
                        Button(enabled = !busy, onClick = { confirmDeletion = true }) { Text("Retry deletion") }
                    } else {
                        ReminderSettings(access.accountId)
                        HorizontalDivider()
                        Text("Account", style = MaterialTheme.typography.headlineSmall)
                        OutlinedButton(enabled = !busy, onClick = onSignOut) { Text("Sign out") }
                        TextButton(enabled = !busy, onClick = { confirmDeletion = true }) { Text("Delete account") }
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
                    }) { Text(if (deletionPending) "Retry deletion" else "Delete permanently") }
                },
                dismissButton = {
                    TextButton(enabled = !busy, onClick = { confirmDeletion = false }) { Text("Cancel") }
                },
            )
        }
    }
}
