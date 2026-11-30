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
internal fun CoachPanel(access: MemberAccess, request: String, onClose: () -> Unit, action: MemberAction, busy: Boolean) {
    var info by remember(request, access) { mutableStateOf<JsonObject?>(null) }
    var message by remember(request, access) { mutableStateOf("Loading request…") }
    var account by remember(request, access) { mutableStateOf("") }
    var decided by remember(request, access) { mutableStateOf(false) }
    var returnUri by remember(request, access) { mutableStateOf<Uri?>(null) }
    val context = LocalContext.current
    LaunchedEffect(request, access) {
        try {
            val data = access.request("GET", "/api/coach-requests/$request").jsonObject
            require(verifiedRecipient(data.text("redirect_uri")) != null &&
                (data.text("expires_at")?.toLongOrNull() ?: 0L) > System.currentTimeMillis())
            val member = access.request("GET", "/api/me").jsonObject
            require(member.text("id") == access.accountId)
            account = member.text("display_name") ?: member.text("email") ?: access.accountId
            info = data
            message = ""
        } catch (e: CancellationException) { throw e }
        catch (_: Exception) { message = "This request couldn’t be opened. Start a new connection in your AI app." }
    }
    Text("Connect an AI app", style = MaterialTheme.typography.headlineSmall)
    if (message.isNotBlank()) Text(message)
    val preview = info
    if (preview != null && !decided) {
        val recipient = verifiedRecipient(preview.text("redirect_uri"))!!
        Text(preview.text("client_name") ?: "AI app", style = MaterialTheme.typography.titleMedium)
        Text("Très Fort account: $account")
        Text("${recipientName(recipient)} will receive your data and process it under their own terms and privacy policy.")
        Text("What it can read", style = MaterialTheme.typography.titleMedium)
        Text("Your name, goals, training profile, equipment and movement restrictions. Your plan and its history, schedule, events, trips and coaching settings. Your workouts, sets, weights, effort, fatigue, saved feedback and notes.")
        Text("Eligible imported activities include heart-rate summaries and planned Intervals.icu events. Your coach can see your own eligible activities independently of your group sharing setting. It can also see group activity and member names visible to you.")
        Text("What it can change", style = MaterialTheme.typography.titleMedium)
        Text("Your training plan and training records. GPS routes, Garmin activities and WHOOP data stay private.")
        Text("Allow access only if you started this request. Disconnecting later stops future access. Your AI app keeps any earlier conversations.")
        fun decide(allow: Boolean) {
            action {
                require((preview.text("expires_at")?.toLongOrNull() ?: 0L) > System.currentTimeMillis())
                // A lost response may already have committed. This request must not be offered twice.
                decided = true
                message = "If the decision can’t be confirmed, start a new connection in your AI app."
                val response = access.request("POST", "/api/coach-requests/$request", buildJsonObject {
                    put("decision", if (allow) "allow" else "deny")
                    put("account", access.accountId)
                }).jsonObject
                require(response["allowed"] == JsonPrimitive(allow))
                val target = verifiedRecipient(response.text("redirect_uri"))
                message = if (allow) "Access allowed." else "Access denied."
                if (target != null && target.scheme == recipient.scheme && target.rawAuthority == recipient.rawAuthority &&
                    target.rawPath == recipient.rawPath) returnUri = Uri.parse(target.toString())
            }
        }
        Button(enabled = !busy, onClick = { decide(true) }) { Text("Allow access") }
        OutlinedButton(enabled = !busy, onClick = { decide(false) }) { Text("Deny access") }
    }
    returnUri?.let { uri ->
        Button(enabled = !busy, onClick = { action { context.startActivity(Intent(Intent.ACTION_VIEW, uri)) } }) { Text("Return to your AI app") }
    }
    TextButton(enabled = !busy, onClick = onClose) { Text("Close request") }
}
