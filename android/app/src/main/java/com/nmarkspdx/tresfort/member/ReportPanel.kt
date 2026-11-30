package com.nmarkspdx.tresfort.member

import android.net.Uri
import android.os.Build
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.ui.platform.LocalContext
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
    var screenshot by rememberSaveable(access.accountId) { mutableStateOf<String?>(null) }
    var sent by remember { mutableStateOf(false) }
    fun edited() { receipt = null; sent = false }
    val resolver = LocalContext.current.contentResolver
    val pickImage = rememberLauncherForActivityResult(ActivityResultContracts.GetContent()) { uri ->
        if (uri != null) { edited(); screenshot = uri.toString() }
    }
    Text("Contact support", style = MaterialTheme.typography.headlineSmall)
    Row {
        FilterChip(selected = kind == "bug", enabled = !busy, onClick = { edited(); kind = "bug" }, label = { Text("Problem") })
        FilterChip(selected = kind == "feedback", enabled = !busy, onClick = { edited(); kind = "feedback" }, label = { Text("Feedback") })
    }
    OutlinedTextField(body, { edited(); body = it.take(4000) }, enabled = !busy,
        label = { Text("What happened?") }, minLines = 3)
    OutlinedTextField(contact, { edited(); contact = it.take(200) }, enabled = !busy,
        label = { Text("Contact for a reply (optional)") }, singleLine = true)
    if (screenshot != null) {
        Text("One image attached. Support will receive it when you send this report.")
        TextButton(enabled = !busy, onClick = { edited(); screenshot = null }) { Text("Remove image") }
    } else OutlinedButton(enabled = !busy, onClick = { pickImage.launch("image/*") }) { Text("Attach screenshot") }
    Text("Support receives your message, account, app version and Android version.")
    Button(enabled = !busy && body.isNotBlank(), onClick = {
        action {
            val id = receipt ?: UUID.randomUUID().toString().also { receipt = it }
            val fields = mapOf(
                "id" to id, "kind" to kind, "message" to body, "contact" to contact,
                "platform" to "android", "screen" to "profile", "app_version" to BuildConfig.VERSION_NAME,
                "build" to BuildConfig.VERSION_CODE.toString(), "os_version" to "Android " + Build.VERSION.RELEASE,
            )
            val image = screenshot?.let { reportScreenshot(resolver, Uri.parse(it)) }
            val response = access.report(fields, image)
            check((response["report"] as? JsonObject)?.text("id") == id)
            receipt = null
            screenshot = null
            body = ""
            contact = ""
            sent = true
        }
    }) { Text("Send to support") }
    if (sent) Text("Your report was sent.")
}
