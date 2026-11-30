package com.nmarkspdx.tresfort.member

import android.os.Build
import androidx.compose.foundation.layout.Row
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import com.nmarkspdx.tresfort.BuildConfig
import com.nmarkspdx.tresfort.MemberAccess
import com.nmarkspdx.tresfort.text
import java.util.UUID
import kotlinx.serialization.json.JsonObject

@Composable
internal fun ReportPanel(access: MemberAccess, action: MemberAction, busy: Boolean) {
    var kind by rememberSaveable(access.accountId) { mutableStateOf("bug") }
    var body by rememberSaveable(access.accountId) { mutableStateOf("") }
    var contact by rememberSaveable(access.accountId) { mutableStateOf("") }
    var receipt by rememberSaveable(access.accountId) { mutableStateOf<String?>(null) }
    var sent by remember { mutableStateOf(false) }
    fun edited() { receipt = null; sent = false }
    Text("Contact support", style = MaterialTheme.typography.headlineSmall)
    Row {
        FilterChip(selected = kind == "bug", enabled = !busy, onClick = { edited(); kind = "bug" }, label = { Text("Problem") })
        FilterChip(selected = kind == "feedback", enabled = !busy, onClick = { edited(); kind = "feedback" }, label = { Text("Feedback") })
    }
    OutlinedTextField(body, { edited(); body = it.take(4000) }, enabled = !busy,
        label = { Text("What happened?") }, minLines = 3)
    OutlinedTextField(contact, { edited(); contact = it.take(200) }, enabled = !busy,
        label = { Text("Contact for a reply (optional)") }, singleLine = true)
    Text("Support receives your message, account, app version and Android version.")
    Button(enabled = !busy && body.isNotBlank(), onClick = {
        action {
            val id = receipt ?: UUID.randomUUID().toString().also { receipt = it }
            val fields = mapOf(
                "id" to id, "kind" to kind, "message" to body, "contact" to contact,
                "platform" to "android", "screen" to "profile", "app_version" to BuildConfig.VERSION_NAME,
                "build" to BuildConfig.VERSION_CODE.toString(), "os_version" to "Android " + Build.VERSION.RELEASE,
            )
            val response = access.report(fields)
            check((response["report"] as? JsonObject)?.text("id") == id)
            receipt = null
            body = ""
            contact = ""
            sent = true
        }
    }) { Text("Send to support") }
    if (sent) Text("Your report was sent.")
}
