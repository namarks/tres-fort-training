package com.nmarkspdx.tresfort.member

import android.net.Uri
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardType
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
import java.time.LocalDate
import java.time.format.DateTimeFormatter
import java.time.format.FormatStyle
import java.util.UUID
import kotlinx.coroutines.CancellationException
import kotlinx.serialization.json.*

private val thresholdDateFormatter: DateTimeFormatter = DateTimeFormatter.ofLocalizedDate(FormatStyle.MEDIUM)

private fun formatThresholdDate(iso: String): String = runCatching {
    LocalDate.parse(iso).format(thresholdDateFormatter)
}.getOrDefault(iso)

@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun ProfileAndThresholdsPanel(
    access: MemberAccess,
    action: MemberAction,
    busy: Boolean,
) {
    val colors = TresFortTheme.colors
    var displayName by remember(access) { mutableStateOf("") }
    var savedDisplayName by remember(access) { mutableStateOf("") }
    var email by remember(access) { mutableStateOf<String?>(null) }
    var thresholds by remember(access) { mutableStateOf<List<ThresholdRow>>(emptyList()) }
    var currentRide by remember(access) { mutableStateOf<JsonObject?>(null) }
    var currentRun by remember(access) { mutableStateOf<JsonObject?>(null) }
    var suggestions by remember(access) { mutableStateOf<List<ThresholdSuggestionRow>>(emptyList()) }
    var profileLoaded by remember(access) { mutableStateOf(false) }
    var notice by remember(access) { mutableStateOf<String?>(null) }
    var revision by remember(access) { mutableIntStateOf(0) }
    var showAddThreshold by rememberSaveable { mutableStateOf(false) }
    var showHistory by rememberSaveable { mutableStateOf(false) }

    LaunchedEffect(access, revision) {
        try {
            val me = access.request("GET", "/api/me").jsonObject
            val name = me.text("display_name").orEmpty()
            val prevSaved = savedDisplayName
            savedDisplayName = name
            if (!profileLoaded || displayName == prevSaved) displayName = name
            email = me.text("email")
            profileLoaded = true
        } catch (e: CancellationException) {
            throw e
        } catch (_: Exception) {
            // Offline: keep existing local state
        }
        try {
            val res = access.request("GET", "/api/me/thresholds").jsonObject
            thresholds = parseThresholds(res)
            val current = res["current"] as? JsonObject
            currentRide = current?.get("ride") as? JsonObject
            currentRun = current?.get("run") as? JsonObject
        } catch (e: CancellationException) {
            throw e
        } catch (_: Exception) {
        }
        try {
            val sugRes = access.request("GET", "/api/me/thresholds/suggestions").jsonObject
            suggestions = parseThresholdSuggestions(sugRes)
        } catch (e: CancellationException) {
            throw e
        } catch (_: Exception) {
        }
    }

    if (showAddThreshold) {
        AddThresholdSheet(
            busy = busy,
            onDismiss = { showAddThreshold = false },
            onSave = { body ->
                showAddThreshold = false
                action {
                    access.request("POST", "/api/me/thresholds", body)
                    notice = "Threshold saved."
                    revision++
                }
            },
        )
    }

    Column(verticalArrangement = Arrangement.spacedBy(16.dp)) {
        // Profile display name card
        Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
            SectionKicker("Profile", modifier = Modifier.padding(horizontal = 4.dp))
            LookCCard(modifier = Modifier.fillMaxWidth()) {
                Column(
                    modifier = Modifier.fillMaxWidth().padding(14.dp),
                    verticalArrangement = Arrangement.spacedBy(10.dp),
                ) {
                    email?.takeIf { it.isNotBlank() }?.let {
                        Text(it, style = MaterialTheme.typography.labelSmall, color = colors.muted)
                    }
                    OutlinedTextField(
                        value = displayName,
                        onValueChange = { displayName = it.take(80) },
                        label = { Text("Display name") },
                        singleLine = true,
                        modifier = Modifier.fillMaxWidth(),
                    )
                    val trimmed = displayName.trim()
                    val dirty = trimmed.isNotEmpty() && trimmed != savedDisplayName
                    Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.End) {
                        SignalPillButton(
                            enabled = !busy && dirty,
                            onClick = {
                                action {
                                    access.request("PATCH", "/api/me/profile", buildJsonObject { put("display_name", trimmed) })
                                    savedDisplayName = trimmed
                                    displayName = trimmed
                                    notice = "Display name updated."
                                }
                            },
                        ) { Text("Save name", fontWeight = FontWeight.Bold) }
                    }
                }
            }
        }

        // Athlete thresholds card (Run & Ride load calibration)
        Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
            Row(
                modifier = Modifier.fillMaxWidth().padding(horizontal = 4.dp),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically,
            ) {
                SectionKicker("Athlete thresholds")
                Text(
                    text = "+ Add",
                    style = MaterialTheme.typography.labelLarge,
                    fontWeight = FontWeight.SemiBold,
                    color = colors.accent,
                    modifier = Modifier
                        .clickable(enabled = !busy) { showAddThreshold = true }
                        .padding(horizontal = 4.dp, vertical = 2.dp),
                )
            }

            LookCCard(modifier = Modifier.fillMaxWidth()) {
                Column(
                    modifier = Modifier.fillMaxWidth().padding(14.dp),
                    verticalArrangement = Arrangement.spacedBy(12.dp),
                ) {
                    val runHr = (currentRun?.get("threshold_hr") as? JsonPrimitive)?.doubleOrNull
                    val runPace = (currentRun?.get("threshold_pace_s_per_km") as? JsonPrimitive)?.doubleOrNull
                    val rideFtp = (currentRide?.get("ftp_w") as? JsonPrimitive)?.doubleOrNull
                    val rideHr = (currentRide?.get("threshold_hr") as? JsonPrimitive)?.doubleOrNull

                    if (runHr == null && runPace == null && rideFtp == null && rideHr == null) {
                        Text(
                            text = "Set your running pace/HR or cycling FTP to calculate training load on imported workouts.",
                            style = MaterialTheme.typography.bodySmall,
                            color = colors.muted,
                        )
                    } else {
                        Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                            Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                                Text("RUN", fontSize = 11.sp, fontWeight = FontWeight.Bold, letterSpacing = 1.2.sp, color = colors.muted)
                                Text(
                                    text = runPace?.let { formatThresholdValue("threshold_pace_s_per_km", it) } ?: "—",
                                    fontFamily = numberFace,
                                    fontSize = 18.sp,
                                    color = colors.text,
                                )
                                Text(
                                    text = runHr?.let { "LTHR ${formatThresholdValue("threshold_hr", it)}" } ?: "No LTHR",
                                    style = MaterialTheme.typography.labelSmall,
                                    color = colors.muted,
                                )
                            }
                            Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                                Text("RIDE", fontSize = 11.sp, fontWeight = FontWeight.Bold, letterSpacing = 1.2.sp, color = colors.muted)
                                Text(
                                    text = rideFtp?.let { formatThresholdValue("ftp_w", it) } ?: "—",
                                    fontFamily = numberFace,
                                    fontSize = 18.sp,
                                    color = colors.text,
                                )
                                Text(
                                    text = rideHr?.let { "LTHR ${formatThresholdValue("threshold_hr", it)}" } ?: "No LTHR",
                                    style = MaterialTheme.typography.labelSmall,
                                    color = colors.muted,
                                )
                            }
                        }
                    }

                    // intervals.icu threshold suggestions (confirm before saving)
                    if (suggestions.isNotEmpty()) {
                        HorizontalDivider(thickness = 1.dp, color = colors.surface2)
                        SectionKicker("Suggested from intervals.icu")
                        suggestions.forEach { sug ->
                            Row(
                                modifier = Modifier.fillMaxWidth(),
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.SpaceBetween,
                            ) {
                                Column(Modifier.weight(1f)) {
                                    Text(
                                        text = "${sug.sport.replaceFirstChar { it.uppercase() }} · ${formatThresholdValue(sug.metric, sug.value)}",
                                        style = MaterialTheme.typography.titleSmall,
                                        fontWeight = FontWeight.SemiBold,
                                        color = colors.text,
                                    )
                                    Text(
                                        text = "${thresholdMetricLabel(sug.metric)} · as of ${formatThresholdDate(sug.asOf)}",
                                        style = MaterialTheme.typography.labelSmall,
                                        color = colors.muted,
                                    )
                                }
                                TextButton(
                                    enabled = !busy,
                                    onClick = {
                                        action {
                                            access.request(
                                                "POST",
                                                "/api/me/thresholds",
                                                buildJsonObject {
                                                    put("id", UUID.randomUUID().toString())
                                                    put("sport", sug.sport)
                                                    put("metric", sug.metric)
                                                    put("value", sug.value)
                                                    put("effective_date", sug.asOf)
                                                    put("source", "intervals")
                                                },
                                            )
                                            notice = "Accepted intervals.icu threshold."
                                            revision++
                                        }
                                    },
                                ) { Text("Accept", color = colors.accent, fontWeight = FontWeight.Bold) }
                            }
                        }
                    }

                    if (thresholds.isNotEmpty()) {
                        HorizontalDivider(thickness = 1.dp, color = colors.surface2)
                        TextButton(onClick = { showHistory = !showHistory }) {
                            Text(
                                text = if (showHistory) "Hide threshold history" else "History (${thresholds.size})",
                                color = colors.accent,
                                fontWeight = FontWeight.SemiBold,
                            )
                        }
                        if (showHistory) {
                            thresholds.forEachIndexed { idx, row ->
                                if (idx > 0) HorizontalDivider(thickness = 1.dp, color = colors.surface2)
                                Row(
                                    modifier = Modifier.fillMaxWidth().padding(vertical = 4.dp),
                                    verticalAlignment = Alignment.CenterVertically,
                                    horizontalArrangement = Arrangement.SpaceBetween,
                                ) {
                                    Column(Modifier.weight(1f)) {
                                        Text(
                                            text = "${row.sport.replaceFirstChar { it.uppercase() }} · ${formatThresholdValue(row.metric, row.value)}",
                                            style = MaterialTheme.typography.bodyMedium,
                                            fontWeight = FontWeight.SemiBold,
                                            color = colors.text,
                                        )
                                        Text(
                                            text = "${thresholdMetricLabel(row.metric)} · from ${formatThresholdDate(row.effectiveDate)}",
                                            style = MaterialTheme.typography.labelSmall,
                                            color = colors.muted,
                                        )
                                    }
                                    TextButton(
                                        enabled = !busy,
                                        onClick = {
                                            action {
                                                access.request("DELETE", "/api/me/thresholds/" + Uri.encode(row.id))
                                                notice = "Threshold removed."
                                                revision++
                                            }
                                        },
                                    ) { Text("Remove", color = colors.danger) }
                                }
                            }
                        }
                    }
                }
            }
        }

        notice?.let { msg ->
            LookCCard(modifier = Modifier.fillMaxWidth()) {
                Row(
                    modifier = Modifier.fillMaxWidth().padding(horizontal = 14.dp, vertical = 8.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.SpaceBetween,
                ) {
                    Text(msg, style = MaterialTheme.typography.bodySmall, color = colors.accent, modifier = Modifier.weight(1f))
                    TextButton(onClick = { notice = null }) { Text("Dismiss", color = colors.muted) }
                }
            }
        }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun AddThresholdSheet(
    busy: Boolean,
    onDismiss: () -> Unit,
    onSave: (JsonObject) -> Unit,
) {
    val colors = TresFortTheme.colors
    var sport by rememberSaveable { mutableStateOf("run") }
    var metric by rememberSaveable { mutableStateOf("threshold_pace_s_per_km") }
    var rawValue by rememberSaveable { mutableStateOf("") }
    var date by rememberSaveable { mutableStateOf(LocalDate.now().toString()) }
    var showDatePicker by rememberSaveable { mutableStateOf(false) }

    val metrics = remember(sport) { thresholdMetricsForSport(sport) }
    LaunchedEffect(sport) {
        if (metric !in metrics && metrics.isNotEmpty()) metric = metrics.first()
    }

    if (showDatePicker) {
        val initialMillis = remember(date) { runCatching { LocalDate.parse(date).toEpochDay() * 86_400_000L }.getOrNull() }
        val state = rememberDatePickerState(initialSelectedDateMillis = initialMillis)
        DatePickerDialog(
            onDismissRequest = { showDatePicker = false },
            confirmButton = {
                TextButton(onClick = {
                    state.selectedDateMillis?.let { millis ->
                        date = LocalDate.ofEpochDay(Math.floorDiv(millis, 86_400_000L)).toString()
                    }
                    showDatePicker = false
                }) { Text("Select", color = colors.accent, fontWeight = FontWeight.Bold) }
            },
            dismissButton = { TextButton(onClick = { showDatePicker = false }) { Text("Cancel", color = colors.muted) } },
        ) { DatePicker(state = state) }
    }

    val parsed = parseThresholdInputValue(metric, rawValue)
    val hint = when (metric) {
        "ftp_w" -> "FTP in watts (30–2000)"
        "threshold_hr" -> "Heart rate in bpm (60–230)"
        "threshold_pace_s_per_km" -> "Pace as mm:ss per km (e.g. 4:15)"
        else -> "Value"
    }

    ModalBottomSheet(onDismissRequest = onDismiss, containerColor = colors.surface) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .verticalScroll(rememberScrollState())
                .navigationBarsPadding()
                .padding(horizontal = 20.dp)
                .padding(bottom = 24.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            Text("ADD THRESHOLD", fontFamily = displayFace, fontSize = 28.sp, color = colors.text)
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                listOf("run" to "Run", "ride" to "Ride").forEach { (id, label) ->
                    val active = sport == id
                    Surface(
                        modifier = Modifier.weight(1f).clip(CircleShape).clickable { sport = id; rawValue = "" },
                        shape = CircleShape,
                        color = if (active) colors.accent else colors.bg,
                        border = if (active) null else BorderStroke(1.dp, colors.surface2),
                    ) {
                        Box(Modifier.padding(vertical = 9.dp), contentAlignment = Alignment.Center) {
                            Text(label, style = MaterialTheme.typography.labelLarge, fontWeight = FontWeight.SemiBold, color = if (active) colors.onAccent else colors.text)
                        }
                    }
                }
            }
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                metrics.forEach { m ->
                    val active = metric == m
                    Surface(
                        modifier = Modifier.weight(1f).clip(CircleShape).clickable { metric = m; rawValue = "" },
                        shape = CircleShape,
                        color = if (active) colors.accent else colors.bg,
                        border = if (active) null else BorderStroke(1.dp, colors.surface2),
                    ) {
                        Box(Modifier.padding(vertical = 8.dp, horizontal = 6.dp), contentAlignment = Alignment.Center) {
                            Text(thresholdMetricLabel(m), style = MaterialTheme.typography.labelMedium, color = if (active) colors.onAccent else colors.text)
                        }
                    }
                }
            }
            OutlinedTextField(
                value = rawValue,
                onValueChange = { rawValue = it },
                label = { Text(hint) },
                singleLine = true,
                isError = rawValue.isNotBlank() && parsed == null,
                keyboardOptions = KeyboardOptions(
                    keyboardType = if (metric == "threshold_pace_s_per_km") KeyboardType.Text else KeyboardType.Decimal,
                ),
                modifier = Modifier.fillMaxWidth(),
            )
            Surface(
                shape = RoundedCornerShape(12.dp),
                color = colors.bg,
                modifier = Modifier.fillMaxWidth().clickable { showDatePicker = true },
            ) {
                Row(
                    modifier = Modifier.fillMaxWidth().padding(14.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(10.dp),
                ) {
                    TrainingGlyph(TrainingIcon.CALENDAR, size = 20.dp, tint = colors.accent)
                    Column(Modifier.weight(1f)) {
                        Text("Effective date", style = MaterialTheme.typography.labelSmall, color = colors.muted)
                        Text(formatThresholdDate(date), style = MaterialTheme.typography.titleSmall, fontWeight = FontWeight.SemiBold, color = colors.text)
                    }
                    Text("Change", style = MaterialTheme.typography.labelLarge, color = colors.accent, fontWeight = FontWeight.SemiBold)
                }
            }
            SignalPillButton(
                enabled = !busy && parsed != null,
                modifier = Modifier.fillMaxWidth().height(50.dp),
                onClick = {
                    val value = parsed ?: return@SignalPillButton
                    onSave(
                        buildJsonObject {
                            put("id", UUID.randomUUID().toString())
                            put("sport", sport)
                            put("metric", metric)
                            put("value", value)
                            put("effective_date", date)
                            put("source", "member")
                        },
                    )
                },
            ) { Text("Save threshold", fontWeight = FontWeight.Bold) }
        }
    }
}
