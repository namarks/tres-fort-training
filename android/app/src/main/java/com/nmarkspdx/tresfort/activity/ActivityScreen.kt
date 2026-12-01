package com.nmarkspdx.tresfort.activity

import android.content.Context
import android.net.Uri
import androidx.activity.compose.BackHandler
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import com.nmarkspdx.tresfort.ApiException
import com.nmarkspdx.tresfort.MemberAccess
import com.nmarkspdx.tresfort.SessionStorage
import java.io.File
import java.security.MessageDigest
import java.time.LocalDate
import java.util.Locale
import java.util.UUID
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.*

fun clearActivityData(context: Context, accountId: String) = SessionStorage(context).delete("manual_$accountId")

@Composable
fun ActivityScreen(
    accountId: String,
    state: JsonObject,
    access: MemberAccess,
    initialActivityId: String? = null,
    initialLogSport: String? = null,
    initialLogTitle: String? = null,
    openManualLog: Boolean = false,
    onInitialConsumed: () -> Unit = {},
    refresh: suspend () -> Unit,
) = key(accountId) {
    val context = androidx.compose.ui.platform.LocalContext.current
    val rows = remember(state) { history(state) }
    var selected by rememberSaveable { mutableStateOf<String?>(null) }
    var health by rememberSaveable { mutableStateOf(false) }
    var manual by rememberSaveable { mutableStateOf(false) }
    var prefillSport by rememberSaveable { mutableStateOf("") }
    var prefillTitle by rememberSaveable { mutableStateOf("") }
    var importing by remember { mutableStateOf(false) }
    var notice by remember { mutableStateOf<String?>(null) }
    val scope = rememberCoroutineScope()
    LaunchedEffect(initialActivityId, openManualLog, initialLogSport, initialLogTitle) {
        when {
            initialActivityId != null -> {
                selected = initialActivityId
                manual = false
                health = false
                onInitialConsumed()
            }
            openManualLog -> {
                prefillSport = initialLogSport.orEmpty()
                prefillTitle = initialLogTitle.orEmpty()
                manual = true
                selected = null
                health = false
                onInitialConsumed()
            }
        }
    }
    val fit = rememberLauncherForActivityResult(ActivityResultContracts.OpenDocument()) { uri ->
        if (uri != null) scope.launch {
            importing = true
            try {
                importFit(context, access, uri)
                notice = "Workout imported."
                refresh()
            } catch (e: CancellationException) { throw e }
            catch (e: Exception) { notice = e.message ?: "Couldn’t import the workout." }
            finally { importing = false }
        }
    }
    val detail = rows.firstOrNull { it.id == selected }
    BackHandler(enabled = manual || health || detail != null) { manual = false; health = false; selected = null }
    when {
        manual -> ManualActivity(
            access = access,
            initialSport = prefillSport,
            initialTitle = prefillTitle,
            onBack = { manual = false; prefillSport = ""; prefillTitle = "" },
            onSaved = {
                manual = false; prefillSport = ""; prefillTitle = ""
                notice = "Activity saved."
                scope.launch {
                    try { refresh() }
                    catch (e: CancellationException) { throw e }
                    catch (_: Exception) { notice = "Activity saved. Refresh to update history." }
                }
            },
        )
        detail != null -> ActivityDetail(detail, state, access, refresh) { selected = null }
        health -> LazyColumn(contentPadding = PaddingValues(16.dp)) {
            item { TextButton(onClick = { health = false }) { Text("Back to history") } }
            item { HealthPanel(access, refresh) }
        }
        else -> LazyColumn(contentPadding = PaddingValues(16.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            item {
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    Button(onClick = { prefillSport = ""; prefillTitle = ""; manual = true }) { Text("Log activity") }
                    OutlinedButton(onClick = { health = true }) { Text("Health Connect") }
                }
                TextButton(onClick = { fit.launch(arrayOf("*/*")) }, enabled = !importing) {
                    Text(if (importing) "Importing…" else "Import FIT file")
                }
                notice?.let { Text(it) }
                if (rows.isEmpty()) Text("Your recorded and imported activities will appear here.")
            }
            items(rows, key = { it.id }) { entry ->
                Card(modifier = Modifier.fillMaxWidth().clickable { selected = entry.id }) {
                    Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                        Text(entry.title, style = MaterialTheme.typography.titleMedium)
                        Text("${entry.date} · ${entry.source}")
                    }
                }
            }
        }
    }
}

private suspend fun importFit(context: Context, access: MemberAccess, uri: Uri) = withContext(Dispatchers.IO) {
    val file = File.createTempFile("activity-", ".fit", context.cacheDir)
    try {
        val digest = MessageDigest.getInstance("SHA-256")
        val stream = context.contentResolver.openInputStream(uri) ?: error("Couldn’t open this file.")
        var size = 0L
        stream.use { input ->
            file.outputStream().use { out ->
                val buffer = ByteArray(32768)
                while (true) {
                    val n = input.read(buffer)
                    if (n == -1) break
                    size += n
                    require(size <= 10L * 1024 * 1024) { "Choose a FIT file smaller than 10 MB." }
                    out.write(buffer, 0, n)
                    digest.update(buffer, 0, n)
                }
            }
        }
        require(size > 0) { "The file is empty." }
        val id = UUID.nameUUIDFromBytes(digest.digest()).toString()
        access.upload("/api/activities/fit", file, "application/octet-stream", mapOf("id" to id))
    } finally { file.delete() }
}

@Composable
private fun ManualActivity(
    access: MemberAccess,
    initialSport: String = "",
    initialTitle: String = "",
    onBack: () -> Unit,
    onSaved: () -> Unit,
) {
    val context = androidx.compose.ui.platform.LocalContext.current
    val store = remember(context) { SessionStorage(context) }
    val key = "manual_${access.accountId}"
    val scope = rememberCoroutineScope()
    var date by rememberSaveable { mutableStateOf(LocalDate.now().toString()) }
    var sport by rememberSaveable(initialSport, initialTitle) { mutableStateOf(initialSport.ifBlank { initialTitle }) }
    var minutes by rememberSaveable { mutableStateOf("") }
    var distance by rememberSaveable { mutableStateOf("") }
    var title by rememberSaveable(initialTitle) { mutableStateOf(initialTitle) }
    var pending by remember { mutableStateOf<JsonObject?>(null) }
    var restored by remember { mutableStateOf(false) }
    var busy by remember { mutableStateOf(false) }
    var message by remember { mutableStateOf<String?>(null) }
    LaunchedEffect(access) {
        try {
            pending = withContext(Dispatchers.IO) { store.read(key) }
            restored = true
        } catch (e: CancellationException) { throw e }
        catch (_: Exception) { message = "Couldn’t restore your pending activity. Reopen Activity to try again." }
    }
    LazyColumn(contentPadding = PaddingValues(16.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
        item { TextButton(onClick = onBack) { Text("Back to history") }; Text("Log activity", style = MaterialTheme.typography.headlineLarge) }
        if (pending == null) {
            item { OutlinedTextField(sport, { sport = it }, label = { Text("Sport, e.g. ride or soccer") }, singleLine = true) }
            item { OutlinedTextField(date, { date = it }, label = { Text("Date (YYYY-MM-DD)") }, singleLine = true) }
            item { OutlinedTextField(minutes, { minutes = it }, label = { Text("Duration (minutes)") }, singleLine = true) }
            if (isManualEndurance(sport))
                item { OutlinedTextField(distance, { distance = it }, label = { Text("Distance (km, optional)") }, singleLine = true) }
            item { OutlinedTextField(title, { title = it }, label = { Text("Title (optional)") }, singleLine = true) }
        } else {
            item { val body = pending?.get("body") as? JsonObject
                Text("Pending · ${body?.str("date")} · ${body?.str("type")}")
                Text("Retry to confirm this activity with the same ID.")
            }
        }
        item {
            Button(enabled = restored && !busy, onClick = {
                busy = true; message = null
                scope.launch {
                    try {
                        val saved = pending ?: run {
                            val endurance = isManualEndurance(sport)
                            val (path, body) = manualRequest(UUID.randomUUID().toString(), date, sport, minutes,
                                if (endurance) distance else "", title, System.currentTimeMillis())
                            val envelope = buildJsonObject { put("path", path); put("body", body) }
                            withContext(Dispatchers.IO) { store.write(key, envelope) }
                            pending = envelope
                            envelope
                        }
                        access.request("POST", saved.getValue("path").jsonPrimitive.content, saved.getValue("body").jsonObject)
                        withContext(Dispatchers.IO) { store.delete(key) }
                        onSaved()
                    } catch (e: CancellationException) { throw e }
                    catch (e: ApiException) {
                        if (e.status == 400 || e.status == 422 || e.code in setOf("intervals_not_connected", "intervals_write_forbidden")) {
                            withContext(Dispatchers.IO) { store.delete(key) }
                            pending = null
                        }
                        message = if (e.code == "intervals_not_connected") "Connect intervals.icu in Connections to log a run, ride, swim or walk."
                            else e.code?.replace('_', ' ') ?: "Couldn’t confirm the activity. Retry when connected."
                    } catch (e: Exception) { message = e.message ?: "Couldn’t save the activity." }
                    finally { busy = false }
                }
            }) { Text(if (busy) "Saving…" else if (pending == null) "Save activity" else "Retry save") }
            message?.let { Text(it) }
        }
    }
}

private suspend fun optionalDetail(access: MemberAccess, path: String): JsonObject? = try {
    access.request("GET", path).jsonObject
} catch (e: ApiException) { if (e.status == 404) null else throw e }

@Composable
private fun ActivityDetail(item: ActivityItem, state: JsonObject, access: MemberAccess, refresh: suspend () -> Unit, back: () -> Unit) {
    val row = item.row
    val path = "/api/activities/" + Uri.encode(item.id)
    var stream by remember(item.id) { mutableStateOf<JsonObject?>(null) }
    var route by remember(item.id) { mutableStateOf<JsonObject?>(null) }
    var swim by remember(item.id) { mutableStateOf<JsonObject?>(null) }
    var error by remember { mutableStateOf<String?>(null) }
    var attempt by remember { mutableIntStateOf(0) }
    var reporting by rememberSaveable(item.id) { mutableStateOf(false) }
    var effort by rememberSaveable(item.id, row.str("effort")) { mutableStateOf(row.str("effort").orEmpty()) }
    var saving by remember { mutableStateOf(false) }
    val scope = rememberCoroutineScope()
    LaunchedEffect(access, item.id, attempt) {
        if (!item.external) return@LaunchedEffect
        error = null
        try {
            stream = optionalDetail(access, "$path/streams")?.get("streams") as? JsonObject
            route = optionalDetail(access, "$path/route")?.get("route") as? JsonObject
            if (item.sport == "swim") swim = optionalDetail(access, "$path/swim")?.get("summary") as? JsonObject
        } catch (e: CancellationException) { throw e }
        catch (_: Exception) { error = "Couldn’t load activity detail." }
    }
    LazyColumn(contentPadding = PaddingValues(16.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
        item {
            TextButton(onClick = back) { Text("Back to history") }
            Text(item.title, style = MaterialTheme.typography.headlineLarge)
            Text("${item.date} · ${item.source}")
            val seconds = row.number("moving_time_sec") ?: row.number("elapsed_time_sec")
                ?: row.number("duration_s") ?: row.number("duration_minutes")?.times(60)
            if (item.id.startsWith("session:") && !item.external) CompletedWorkout(item, state, access)
            else seconds?.let { Text("Duration  ${duration(it)}") }
            row.number("distance_m")?.let { Text(String.format(Locale.getDefault(), "Distance  %.2f km", it / 1000)) }
            row.number("average_hr")?.let { Text("Average heart rate  ${it.toInt()} bpm") }
            row.number("average_watts")?.let { Text("Average power  ${it.toInt()} W") }
            row.number("effective_load")?.let { Text("Training load  ${it.toInt()} · ${row.str("load_method") ?: "provider"}") }
            row.str("notes")?.let { Text(it) }
            swim?.let { data ->
                data.str("length_count")?.let { Text("Pool lengths  $it") }
                data.str("strokes")?.let { Text("Strokes  $it") }
            }
            error?.let { Text(it); TextButton(onClick = { attempt++ }) { Text("Retry details") } }
        }
        route?.let { encoded -> item { RouteChart(encoded) } }
        val series = stream
        if (series != null) for ((name, label) in listOf("speed_mps" to "Speed (m/s)", "heart_rate" to "Heart rate (bpm)",
            "power_w" to "Power (W)", "cadence_rpm" to "Cadence (rpm)", "elevation_m" to "Elevation (m)")) {
            val ys = series[name] as? JsonArray ?: continue
            val ts = series["t"] as? JsonArray ?: continue
            item { SeriesChart(label, ts, ys) }
        }
        if (item.external) item {
            val eligible = row.str("source") in setOf("healthkit", "health_connect", "fit", "recording", "intervals")
            if (!reporting) OutlinedButton(onClick = { reporting = true }) { Text("Report a problem") }
            else {
                com.nmarkspdx.tresfort.member.ReportPanel(access, { op ->
                    if (!saving) {
                        saving = true
                        scope.launch {
                            try { op() }
                            catch (e: CancellationException) { throw e }
                            catch (_: Exception) { error = "Couldn’t confirm the report. Please retry." }
                            finally { saving = false }
                        }
                    }
                }, saving, item.id.takeIf { eligible }, item.title.takeIf { eligible })
                TextButton(enabled = !saving, onClick = { reporting = false }) { Text("Close report") }
            }
            OutlinedTextField(effort, { effort = it }, label = { Text("Effort (1–10, empty to clear)") }, singleLine = true)
            Button(enabled = !saving && (effort.isBlank() || effort.toIntOrNull()?.let { it in 1..10 } == true), onClick = {
                saving = true
                scope.launch {
                    try {
                        access.request("PUT", "$path/effort", buildJsonObject { put("effort", effort.toIntOrNull()?.let { JsonPrimitive(it) } ?: JsonNull) })
                        refresh()
                    } catch (e: CancellationException) { throw e }
                    catch (_: Exception) { error = "Couldn’t confirm your effort rating. Retry when connected." }
                    finally { saving = false }
                }
            }) { Text("Save effort") }
        }
    }
}
