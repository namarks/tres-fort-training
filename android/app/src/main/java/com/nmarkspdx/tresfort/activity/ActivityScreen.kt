package com.nmarkspdx.tresfort.activity

import android.content.Context
import android.net.Uri
import androidx.activity.compose.BackHandler
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardOptions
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
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.nmarkspdx.tresfort.ApiException
import com.nmarkspdx.tresfort.LookCCard
import com.nmarkspdx.tresfort.MemberAccess
import com.nmarkspdx.tresfort.SectionKicker
import com.nmarkspdx.tresfort.SessionStorage
import com.nmarkspdx.tresfort.SignalPillButton
import com.nmarkspdx.tresfort.TrainingGlyph
import com.nmarkspdx.tresfort.TrainingIcon
import com.nmarkspdx.tresfort.TresFortTheme
import com.nmarkspdx.tresfort.displayFace
import com.nmarkspdx.tresfort.numberFace
import java.io.File
import java.security.MessageDigest
import java.time.LocalDate
import java.time.YearMonth
import java.time.format.DateTimeFormatter
import java.time.format.FormatStyle
import java.util.Locale
import java.util.UUID
import kotlin.math.roundToInt
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.*

private val monthHeaderFormatter: DateTimeFormatter = DateTimeFormatter.ofPattern("MMMM yyyy")
private val shortRowDateFormatter: DateTimeFormatter = DateTimeFormatter.ofPattern("EEE, MMM d")
private val pickerDateFormatter: DateTimeFormatter = DateTimeFormatter.ofLocalizedDate(FormatStyle.MEDIUM)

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
    val context = LocalContext.current
    val colors = TresFortTheme.colors
    val rows = remember(state) { history(state) }
    var category by rememberSaveable { mutableStateOf(ActivityCategory.ALL) }
    val filteredRows = remember(rows, category) { filterHistory(rows, category) }
    var selected by rememberSaveable { mutableStateOf<String?>(null) }
    var health by rememberSaveable { mutableStateOf(false) }
    var manual by rememberSaveable { mutableStateOf(false) }
    var prefillSport by rememberSaveable { mutableStateOf("") }
    var prefillTitle by rememberSaveable { mutableStateOf("") }
    var importing by remember { mutableStateOf(false) }
    var notice by remember { mutableStateOf<String?>(null) }
    var recoveryDays by remember { mutableStateOf<List<RecoveryDayView>>(emptyList()) }
    val scope = rememberCoroutineScope()

    // Private WHOOP daily recovery for the signed-in member only (never shown in groups).
    LaunchedEffect(access, state) {
        val today = LocalDate.now()
        val from = today.minusDays(6).toString()
        val to = today.toString()
        try {
            val response = access.request("GET", "/api/me/recovery?from=$from&to=$to").jsonObject
            recoveryDays = parseRecoveryDays(response)
        } catch (e: CancellationException) {
            throw e
        } catch (_: Exception) {
            // Offline or no WHOOP recovery rows — silently keep empty.
        }
    }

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
            notice = null
            try {
                importFit(context, access, uri)
                notice = "FIT workout imported."
                refresh()
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                notice = e.message ?: "Couldn’t import the workout."
            } finally {
                importing = false
            }
        }
    }

    val detail = rows.firstOrNull { it.id == selected }
    BackHandler(enabled = manual || health || detail != null) {
        manual = false
        health = false
        selected = null
    }

    when {
        manual -> ManualActivity(
            access = access,
            initialSport = prefillSport,
            initialTitle = prefillTitle,
            onBack = { manual = false; prefillSport = ""; prefillTitle = "" },
            onSaved = {
                manual = false
                prefillSport = ""
                prefillTitle = ""
                notice = "Activity saved."
                scope.launch {
                    try {
                        refresh()
                    } catch (e: CancellationException) {
                        throw e
                    } catch (_: Exception) {
                        notice = "Activity saved. Refresh to update history."
                    }
                }
            },
        )
        detail != null -> ActivityDetail(
            item = detail,
            state = state,
            access = access,
            refresh = refresh,
            onDeleted = {
                selected = null
                notice = "Activity deleted."
                scope.launch {
                    try {
                        refresh()
                    } catch (e: CancellationException) {
                        throw e
                    } catch (_: Exception) {
                        notice = "Activity deleted. Refresh to update history."
                    }
                }
            },
            back = { selected = null },
        )
        health -> LazyColumn(
            modifier = Modifier.fillMaxSize(),
            contentPadding = PaddingValues(start = 16.dp, end = 16.dp, top = 6.dp, bottom = 28.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            item {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    IconButton(
                        onClick = { health = false },
                        modifier = Modifier.semantics { contentDescription = "Back" },
                    ) {
                        TrainingGlyph(TrainingIcon.BACK, size = 22.dp, tint = colors.text)
                    }
                    Text(
                        text = "Activity",
                        style = MaterialTheme.typography.titleMedium,
                        fontWeight = FontWeight.SemiBold,
                        color = colors.text,
                    )
                }
            }
            item { HealthPanel(access, refresh) }
        }
        else -> {
            val grouped = remember(filteredRows) { groupHistoryByMonth(filteredRows) }
            LazyColumn(
                modifier = Modifier.fillMaxSize(),
                contentPadding = PaddingValues(start = 16.dp, end = 16.dp, top = 8.dp, bottom = 28.dp),
                verticalArrangement = Arrangement.spacedBy(16.dp),
            ) {
                // Header + primary/secondary actions
                item {
                    Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            horizontalArrangement = Arrangement.SpaceBetween,
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            Text(
                                text = "HISTORY",
                                fontFamily = displayFace,
                                fontSize = 36.sp,
                                lineHeight = 38.sp,
                                color = colors.text,
                                modifier = Modifier.padding(horizontal = 4.dp),
                            )
                            SignalPillButton(
                                onClick = { prefillSport = ""; prefillTitle = ""; manual = true },
                                contentPadding = PaddingValues(horizontal = 18.dp, vertical = 10.dp),
                            ) {
                                Text("Log activity", fontWeight = FontWeight.Bold)
                            }
                        }

                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            horizontalArrangement = Arrangement.spacedBy(10.dp),
                        ) {
                            OutlinedButton(
                                onClick = { health = true },
                                shape = RoundedCornerShape(14.dp),
                                border = BorderStroke(1.dp, colors.surface2),
                                colors = ButtonDefaults.outlinedButtonColors(containerColor = colors.surface),
                                modifier = Modifier.weight(1f).defaultMinSize(minHeight = 44.dp),
                            ) {
                                Text("Health Connect", color = colors.accent, fontWeight = FontWeight.SemiBold)
                            }
                            OutlinedButton(
                                onClick = { fit.launch(arrayOf("*/*")) },
                                enabled = !importing,
                                shape = RoundedCornerShape(14.dp),
                                border = BorderStroke(1.dp, colors.surface2),
                                colors = ButtonDefaults.outlinedButtonColors(containerColor = colors.surface),
                                modifier = Modifier.weight(1f).defaultMinSize(minHeight = 44.dp),
                            ) {
                                Text(
                                    text = if (importing) "Importing…" else "Import FIT",
                                    color = colors.accent,
                                    fontWeight = FontWeight.SemiBold,
                                )
                            }
                        }

                        notice?.let { message ->
                            LookCCard(modifier = Modifier.fillMaxWidth()) {
                                Row(
                                    modifier = Modifier.fillMaxWidth().padding(horizontal = 14.dp, vertical = 10.dp),
                                    verticalAlignment = Alignment.CenterVertically,
                                    horizontalArrangement = Arrangement.SpaceBetween,
                                ) {
                                    Text(
                                        text = message,
                                        style = MaterialTheme.typography.bodySmall,
                                        fontWeight = FontWeight.Medium,
                                        color = colors.accent,
                                        modifier = Modifier.weight(1f),
                                    )
                                    TextButton(onClick = { notice = null }) {
                                        Text("Dismiss", color = colors.muted)
                                    }
                                }
                            }
                        }
                    }
                }

                // Private WHOOP daily recovery card (only rendered when member has recovery rows)
                if (recoveryDays.isNotEmpty()) {
                    item(key = "whoop_recovery") {
                        PrivateRecoveryCard(days = recoveryDays)
                    }
                }

                // Category filter strip
                item(key = "category_filters") {
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                    ) {
                        for (option in ActivityCategory.entries) {
                            val active = option == category
                            Surface(
                                modifier = Modifier
                                    .clip(CircleShape)
                                    .clickable { category = option },
                                shape = CircleShape,
                                color = if (active) colors.accent else colors.surface,
                                border = if (active) null else BorderStroke(1.dp, colors.surface2),
                            ) {
                                Text(
                                    text = option.label,
                                    style = MaterialTheme.typography.labelLarge,
                                    fontWeight = FontWeight.SemiBold,
                                    color = if (active) colors.onAccent else colors.text,
                                    modifier = Modifier.padding(horizontal = 14.dp, vertical = 8.dp),
                                )
                            }
                        }
                    }
                }

                if (grouped.isEmpty()) {
                    item {
                        LookCCard(modifier = Modifier.fillMaxWidth()) {
                            Column(
                                modifier = Modifier.fillMaxWidth().padding(20.dp),
                                verticalArrangement = Arrangement.spacedBy(4.dp),
                            ) {
                                Text(
                                    text = if (rows.isEmpty()) "No activities yet" else "No ${category.label.lowercase()} yet",
                                    fontFamily = displayFace,
                                    fontSize = 26.sp,
                                    color = colors.text,
                                )
                                Text(
                                    text = if (rows.isEmpty()) {
                                        "Completed workouts, recorded runs, Health Connect imports, and hand-entered activities appear here."
                                    } else {
                                        "Switch filters or log a new activity above."
                                    },
                                    style = MaterialTheme.typography.bodyMedium,
                                    color = colors.muted,
                                )
                            }
                        }
                    }
                } else {
                    for ((monthLabel, entries) in grouped) {
                        item(key = "month_$monthLabel") {
                            Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                                SectionKicker(monthLabel, modifier = Modifier.padding(horizontal = 4.dp))
                                LookCCard(modifier = Modifier.fillMaxWidth()) {
                                    Column(Modifier.fillMaxWidth()) {
                                        entries.forEachIndexed { idx, entry ->
                                            if (idx > 0) {
                                                HorizontalDivider(
                                                    modifier = Modifier.padding(start = 62.dp),
                                                    thickness = 1.dp,
                                                    color = colors.surface2,
                                                )
                                            }
                                            ActivityHistoryRow(entry = entry, onClick = { selected = entry.id })
                                        }
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }
    }
}

private fun groupHistoryByMonth(rows: List<ActivityItem>): List<Pair<String, List<ActivityItem>>> {
    val ordered = linkedMapOf<String, MutableList<ActivityItem>>()
    for (row in rows) {
        val label = runCatching { YearMonth.from(LocalDate.parse(row.date)).format(monthHeaderFormatter) }
            .getOrDefault("Earlier")
        ordered.getOrPut(label) { mutableListOf() }.add(row)
    }
    return ordered.entries.map { it.key to it.value }
}

private fun activityGlyph(item: ActivityItem): TrainingIcon = when (item.category) {
    ActivityCategory.LIFT -> TrainingIcon.LIFT
    ActivityCategory.RUN -> TrainingIcon.RUN
    ActivityCategory.OTHER -> TrainingIcon.SPORT
    ActivityCategory.ALL -> TrainingIcon.ACTIVITY
}

@Composable
private fun ActivityHistoryRow(entry: ActivityItem, onClick: () -> Unit) {
    val colors = TresFortTheme.colors
    val dateText = remember(entry.date) {
        runCatching { LocalDate.parse(entry.date).format(shortRowDateFormatter) }.getOrDefault(entry.date)
    }
    val meta = remember(entry) { historyMetaSummary(entry) }
    val subLine = if (meta.isNotEmpty()) "$dateText · $meta" else dateText

    Row(
        modifier = Modifier
            .fillMaxWidth()
            .clickable(onClick = onClick)
            .padding(horizontal = 14.dp, vertical = 12.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        Box(
            modifier = Modifier
                .size(36.dp)
                .clip(RoundedCornerShape(10.dp))
                .background(colors.bg),
            contentAlignment = Alignment.Center,
        ) {
            TrainingGlyph(activityGlyph(entry), size = 18.dp, tint = colors.accent)
        }
        Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
            Text(
                text = entry.title,
                style = MaterialTheme.typography.titleSmall,
                fontWeight = FontWeight.SemiBold,
                color = colors.text,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
            Text(
                text = subLine,
                style = MaterialTheme.typography.bodySmall.copy(fontFeatureSettings = "tnum"),
                color = colors.muted,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
            Text(
                text = entry.source,
                style = MaterialTheme.typography.labelSmall,
                color = colors.muted,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
        }
        TrainingGlyph(TrainingIcon.CHEVRON_RIGHT, size = 18.dp, tint = colors.dim)
    }
}

@Composable
private fun PrivateRecoveryCard(days: List<RecoveryDayView>) {
    val colors = TresFortTheme.colors
    val latest = days.firstOrNull() ?: return
    val locale = Locale.getDefault()
    val scoreColor = when (val score = latest.recoveryScore) {
        null -> colors.muted
        in 67..100 -> colors.done
        in 34..66 -> colors.accent
        else -> colors.signal
    }
    val dateLabel = remember(latest.date) {
        runCatching { LocalDate.parse(latest.date).format(shortRowDateFormatter) }.getOrDefault(latest.date)
    }

    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
        Row(
            modifier = Modifier.fillMaxWidth().padding(horizontal = 4.dp),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.CenterVertically,
        ) {
            SectionKicker("Daily recovery · Private")
            Text("WHOOP · $dateLabel", style = MaterialTheme.typography.labelSmall, color = colors.muted)
        }
        LookCCard(modifier = Modifier.fillMaxWidth()) {
            Column(
                modifier = Modifier.fillMaxWidth().padding(16.dp),
                verticalArrangement = Arrangement.spacedBy(12.dp),
            ) {
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.spacedBy(12.dp),
                    verticalAlignment = Alignment.Bottom,
                ) {
                    Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                        Text("RECOVERY", fontSize = 11.sp, fontWeight = FontWeight.Bold, letterSpacing = 1.2.sp, color = colors.muted)
                        Text(
                            text = when {
                                latest.recoveryScore != null -> "${latest.recoveryScore}%"
                                latest.calibrating -> "Calibrating"
                                else -> "—"
                            },
                            fontFamily = numberFace,
                            fontSize = 26.sp,
                            color = scoreColor,
                        )
                    }
                    latest.hrvMs?.let { hrv ->
                        Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                            Text("HRV", fontSize = 11.sp, fontWeight = FontWeight.Bold, letterSpacing = 1.2.sp, color = colors.muted)
                            Text("${hrv.roundToInt()} ms", fontFamily = numberFace, fontSize = 20.sp, color = colors.text)
                        }
                    }
                    latest.restingHr?.let { rhr ->
                        Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                            Text("RHR", fontSize = 11.sp, fontWeight = FontWeight.Bold, letterSpacing = 1.2.sp, color = colors.muted)
                            Text("$rhr bpm", fontFamily = numberFace, fontSize = 20.sp, color = colors.text)
                        }
                    }
                }
                val secondRow = buildList {
                    latest.sleepMs?.takeIf { it > 0 }?.let { ms ->
                        val sleepLabel = durationCompact(ms / 1000.0)
                        val perf = latest.sleepPerformancePct?.let { " ($it%)" }.orEmpty()
                        add("Sleep $sleepLabel$perf")
                    }
                    latest.dayStrain?.takeIf { it > 0 }?.let { strain ->
                        // Explicitly labeled Strain, never Load.
                        add(String.format(locale, "Strain %.1f", strain))
                    }
                }
                if (secondRow.isNotEmpty()) {
                    Text(
                        text = secondRow.joinToString(" · "),
                        style = MaterialTheme.typography.bodySmall.copy(fontFeatureSettings = "tnum"),
                        color = colors.muted,
                    )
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
    } finally {
        file.delete()
    }
}

@OptIn(ExperimentalMaterial3Api::class, ExperimentalLayoutApi::class)
@Composable
private fun ManualActivity(
    access: MemberAccess,
    initialSport: String = "",
    initialTitle: String = "",
    onBack: () -> Unit,
    onSaved: () -> Unit,
) {
    val context = LocalContext.current
    val colors = TresFortTheme.colors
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
    var showDatePicker by rememberSaveable { mutableStateOf(false) }
    var showSportPicker by rememberSaveable { mutableStateOf(false) }

    LaunchedEffect(access) {
        try {
            pending = withContext(Dispatchers.IO) { store.read(key) }
            restored = true
        } catch (e: CancellationException) {
            throw e
        } catch (_: Exception) {
            message = "Couldn’t restore your pending activity. Reopen Activity to try again."
        }
    }

    if (showDatePicker) {
        val initialMillis = remember(date) {
            runCatching { LocalDate.parse(date).toEpochDay() * 86_400_000L }.getOrNull()
        }
        val datePickerState = rememberDatePickerState(initialSelectedDateMillis = initialMillis)
        DatePickerDialog(
            onDismissRequest = { showDatePicker = false },
            confirmButton = {
                TextButton(
                    onClick = {
                        datePickerState.selectedDateMillis?.let { millis ->
                            // Material 3 DatePicker emits midnight UTC epoch millis; floorDiv avoids timezone off-by-one.
                            date = LocalDate.ofEpochDay(Math.floorDiv(millis, 86_400_000L)).toString()
                        }
                        showDatePicker = false
                    },
                ) {
                    Text("Select", color = colors.accent, fontWeight = FontWeight.Bold)
                }
            },
            dismissButton = {
                TextButton(onClick = { showDatePicker = false }) {
                    Text("Cancel", color = colors.muted)
                }
            },
        ) {
            DatePicker(state = datePickerState)
        }
    }

    if (showSportPicker) {
        SportPickerSheet(
            currentSport = sport,
            onDismiss = { showSportPicker = false },
            onSelect = { chosen ->
                sport = chosen
                showSportPicker = false
            },
        )
    }

    val endurance = remember(sport) { isManualEndurance(sport) }
    val formattedDate = remember(date) {
        runCatching { LocalDate.parse(date).format(pickerDateFormatter) }.getOrDefault(date)
    }

    LazyColumn(
        modifier = Modifier.fillMaxSize(),
        contentPadding = PaddingValues(start = 16.dp, end = 16.dp, top = 6.dp, bottom = 28.dp),
        verticalArrangement = Arrangement.spacedBy(16.dp),
    ) {
        item {
            Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    IconButton(
                        onClick = onBack,
                        modifier = Modifier.semantics { contentDescription = "Back" },
                    ) {
                        TrainingGlyph(TrainingIcon.BACK, size = 22.dp, tint = colors.text)
                    }
                    Text(
                        text = "Activity",
                        style = MaterialTheme.typography.titleMedium,
                        fontWeight = FontWeight.SemiBold,
                        color = colors.text,
                    )
                }
                Text(
                    text = "LOG ACTIVITY",
                    fontFamily = displayFace,
                    fontSize = 36.sp,
                    lineHeight = 38.sp,
                    color = colors.text,
                    modifier = Modifier.padding(horizontal = 4.dp),
                )
            }
        }

        if (pending == null) {
            // Sport selection card
            item {
                Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    Row(
                        modifier = Modifier.fillMaxWidth().padding(horizontal = 4.dp),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        SectionKicker("Sport")
                        Text(
                            text = "All sports…",
                            style = MaterialTheme.typography.labelLarge,
                            fontWeight = FontWeight.SemiBold,
                            color = colors.accent,
                            modifier = Modifier.clickable { showSportPicker = true }.padding(horizontal = 4.dp, vertical = 2.dp),
                        )
                    }
                    LookCCard(modifier = Modifier.fillMaxWidth()) {
                        Column(
                            modifier = Modifier.fillMaxWidth().padding(14.dp),
                            verticalArrangement = Arrangement.spacedBy(12.dp),
                        ) {
                            FlowRow(
                                horizontalArrangement = Arrangement.spacedBy(8.dp),
                                verticalArrangement = Arrangement.spacedBy(8.dp),
                            ) {
                                for (id in commonSportIds) {
                                    val selectedChip = sport.trim().equals(id, ignoreCase = true)
                                    Surface(
                                        modifier = Modifier.clip(CircleShape).clickable { sport = id },
                                        shape = CircleShape,
                                        color = if (selectedChip) colors.accent else colors.bg,
                                        border = if (selectedChip) null else BorderStroke(1.dp, colors.surface2),
                                    ) {
                                        Text(
                                            text = sportDisplayLabel(id),
                                            style = MaterialTheme.typography.labelLarge,
                                            fontWeight = FontWeight.SemiBold,
                                            color = if (selectedChip) colors.onAccent else colors.text,
                                            modifier = Modifier.padding(horizontal = 13.dp, vertical = 8.dp),
                                        )
                                    }
                                }
                            }
                            if (sport.isNotBlank() && commonSportIds.none { it.equals(sport.trim(), ignoreCase = true) }) {
                                Row(
                                    modifier = Modifier.fillMaxWidth(),
                                    horizontalArrangement = Arrangement.SpaceBetween,
                                    verticalAlignment = Alignment.CenterVertically,
                                ) {
                                    Text(
                                        text = "Selected: ${sportDisplayLabel(sport)}",
                                        style = MaterialTheme.typography.bodyMedium,
                                        fontWeight = FontWeight.SemiBold,
                                        color = colors.accent,
                                    )
                                    TextButton(onClick = { showSportPicker = true }) {
                                        Text("Change", color = colors.accent)
                                    }
                                }
                            }
                        }
                    }
                }
            }

            // Date picker card (Material 3 DatePickerDialog — no hand-typed YYYY-MM-DD)
            item {
                Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    SectionKicker("Date", modifier = Modifier.padding(horizontal = 4.dp))
                    LookCCard(modifier = Modifier.fillMaxWidth()) {
                        Row(
                            modifier = Modifier
                                .fillMaxWidth()
                                .clickable { showDatePicker = true }
                                .padding(horizontal = 14.dp, vertical = 14.dp),
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(12.dp),
                        ) {
                            TrainingGlyph(TrainingIcon.CALENDAR, size = 20.dp, tint = colors.accent)
                            Column(modifier = Modifier.weight(1f)) {
                                Text(
                                    text = formattedDate,
                                    style = MaterialTheme.typography.titleSmall,
                                    fontWeight = FontWeight.SemiBold,
                                    color = colors.text,
                                )
                                Text(
                                    text = date,
                                    style = MaterialTheme.typography.labelSmall.copy(fontFeatureSettings = "tnum"),
                                    color = colors.muted,
                                )
                            }
                            Text(
                                text = "Change",
                                style = MaterialTheme.typography.labelLarge,
                                fontWeight = FontWeight.SemiBold,
                                color = colors.accent,
                            )
                        }
                    }
                }
            }

            // Duration, optional distance, optional title
            item {
                Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    SectionKicker("Details", modifier = Modifier.padding(horizontal = 4.dp))
                    LookCCard(modifier = Modifier.fillMaxWidth()) {
                        Column(
                            modifier = Modifier.fillMaxWidth().padding(14.dp),
                            verticalArrangement = Arrangement.spacedBy(12.dp),
                        ) {
                            OutlinedTextField(
                                value = minutes,
                                onValueChange = { minutes = it },
                                label = { Text("Duration (minutes)") },
                                singleLine = true,
                                keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Decimal),
                                modifier = Modifier.fillMaxWidth(),
                            )
                            if (endurance) {
                                OutlinedTextField(
                                    value = distance,
                                    onValueChange = { distance = it },
                                    label = { Text("Distance (km, optional)") },
                                    singleLine = true,
                                    keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Decimal),
                                    modifier = Modifier.fillMaxWidth(),
                                )
                            }
                            OutlinedTextField(
                                value = title,
                                onValueChange = { title = it },
                                label = { Text("Title (optional)") },
                                singleLine = true,
                                modifier = Modifier.fillMaxWidth(),
                            )
                        }
                    }
                }
            }
        } else {
            item {
                val body = pending?.get("body") as? JsonObject
                LookCCard(modifier = Modifier.fillMaxWidth()) {
                    Column(
                        modifier = Modifier.fillMaxWidth().padding(16.dp),
                        verticalArrangement = Arrangement.spacedBy(6.dp),
                    ) {
                        SectionKicker("Pending sync", color = colors.signal)
                        Text(
                            text = "${body?.str("date").orEmpty()} · ${sportDisplayLabel(body?.str("type").orEmpty())}",
                            style = MaterialTheme.typography.titleMedium,
                            fontWeight = FontWeight.SemiBold,
                            color = colors.text,
                        )
                        Text(
                            text = "Saved on this device with its original ID. Retry to confirm when connected.",
                            style = MaterialTheme.typography.bodySmall,
                            color = colors.muted,
                        )
                    }
                }
            }
        }

        item {
            Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                SignalPillButton(
                    enabled = restored && !busy,
                    modifier = Modifier.fillMaxWidth().height(52.dp),
                    onClick = {
                        busy = true
                        message = null
                        scope.launch {
                            try {
                                val saved = pending ?: run {
                                    val isEndurance = isManualEndurance(sport)
                                    val (path, body) = manualRequest(
                                        id = UUID.randomUUID().toString(),
                                        date = date,
                                        sportName = sport,
                                        minutes = minutes,
                                        kilometers = if (isEndurance) distance else "",
                                        title = title,
                                        loggedAt = System.currentTimeMillis(),
                                    )
                                    val envelope = buildJsonObject { put("path", path); put("body", body) }
                                    withContext(Dispatchers.IO) { store.write(key, envelope) }
                                    pending = envelope
                                    envelope
                                }
                                access.request(
                                    "POST",
                                    saved.getValue("path").jsonPrimitive.content,
                                    saved.getValue("body").jsonObject,
                                )
                                withContext(Dispatchers.IO) { store.delete(key) }
                                onSaved()
                            } catch (e: CancellationException) {
                                throw e
                            } catch (e: ApiException) {
                                if (e.status == 400 || e.status == 422 || e.code in setOf("intervals_not_connected", "intervals_write_forbidden")) {
                                    withContext(Dispatchers.IO) { store.delete(key) }
                                    pending = null
                                }
                                message = if (e.code == "intervals_not_connected") {
                                    "Connect intervals.icu in Account → Connections to log a run, ride, swim or walk."
                                } else {
                                    e.code?.replace('_', ' ') ?: "Couldn’t confirm the activity. Retry when connected."
                                }
                            } catch (e: Exception) {
                                message = e.message ?: "Couldn’t save the activity."
                            } finally {
                                busy = false
                            }
                        }
                    },
                ) {
                    Text(
                        text = if (busy) "Saving…" else if (pending == null) "Save activity" else "Retry save",
                        fontWeight = FontWeight.Bold,
                        fontSize = 16.sp,
                    )
                }
                message?.let { err ->
                    LookCCard(modifier = Modifier.fillMaxWidth()) {
                        Text(
                            text = err,
                            style = MaterialTheme.typography.bodySmall,
                            color = colors.danger,
                            modifier = Modifier.padding(14.dp),
                        )
                    }
                }
            }
        }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun SportPickerSheet(
    currentSport: String,
    onDismiss: () -> Unit,
    onSelect: (String) -> Unit,
) {
    val colors = TresFortTheme.colors
    var query by rememberSaveable { mutableStateOf("") }
    val options = remember(query) { filterSportOptions(query) }
    val trimmedQuery = query.trim()
    val hasExact = options.any {
        it.id.equals(trimmedQuery, ignoreCase = true) || it.label.equals(trimmedQuery, ignoreCase = true)
    }

    ModalBottomSheet(onDismissRequest = onDismiss, containerColor = colors.surface) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .fillMaxHeight(0.8f)
                .navigationBarsPadding()
                .padding(horizontal = 20.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            Text(
                text = "CHOOSE SPORT",
                fontFamily = displayFace,
                fontSize = 30.sp,
                color = colors.text,
            )
            OutlinedTextField(
                value = query,
                onValueChange = { query = it },
                singleLine = true,
                label = { Text("Search sports or type custom") },
                modifier = Modifier.fillMaxWidth(),
            )
            LazyColumn(
                modifier = Modifier.weight(1f),
                contentPadding = PaddingValues(bottom = 20.dp),
            ) {
                if (trimmedQuery.isNotEmpty() && trimmedQuery.length <= 40 && !hasExact) {
                    item(key = "custom_sport") {
                        Row(
                            modifier = Modifier
                                .fillMaxWidth()
                                .clickable { onSelect(trimmedQuery) }
                                .padding(vertical = 12.dp),
                            horizontalArrangement = Arrangement.SpaceBetween,
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            Text(
                                text = "Use \"$trimmedQuery\"",
                                style = MaterialTheme.typography.titleSmall,
                                fontWeight = FontWeight.SemiBold,
                                color = colors.accent,
                            )
                            Text("Custom", style = MaterialTheme.typography.labelSmall, color = colors.muted)
                        }
                        HorizontalDivider(thickness = 1.dp, color = colors.surface2)
                    }
                }
                items(options, key = { it.id }) { opt ->
                    val selected = currentSport.trim().equals(opt.id, ignoreCase = true)
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .clickable { onSelect(opt.id) }
                            .padding(vertical = 12.dp),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Column(modifier = Modifier.weight(1f)) {
                            Text(
                                text = opt.label,
                                style = MaterialTheme.typography.titleSmall,
                                fontWeight = if (selected) FontWeight.Bold else FontWeight.Medium,
                                color = if (selected) colors.accent else colors.text,
                            )
                            if (opt.endurance) {
                                Text(
                                    text = "Supports distance",
                                    style = MaterialTheme.typography.labelSmall,
                                    color = colors.muted,
                                )
                            }
                        }
                        if (selected) {
                            TrainingGlyph(TrainingIcon.CHECK_CIRCLE, size = 18.dp, tint = colors.done)
                        }
                    }
                    HorizontalDivider(thickness = 1.dp, color = colors.surface2)
                }
            }
        }
    }
}
