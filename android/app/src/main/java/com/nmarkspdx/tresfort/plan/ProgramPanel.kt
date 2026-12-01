package com.nmarkspdx.tresfort.plan

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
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
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.nmarkspdx.tresfort.ApiException
import com.nmarkspdx.tresfort.HeroContent
import com.nmarkspdx.tresfort.LookCCard
import com.nmarkspdx.tresfort.MemberAccess
import com.nmarkspdx.tresfort.SectionKicker
import com.nmarkspdx.tresfort.SignalPillButton
import com.nmarkspdx.tresfort.TrainingGlyph
import com.nmarkspdx.tresfort.TrainingIcon
import com.nmarkspdx.tresfort.TresFortTheme
import com.nmarkspdx.tresfort.displayFace
import com.nmarkspdx.tresfort.numberFace
import java.time.LocalDate
import java.time.format.DateTimeFormatter
import java.time.format.FormatStyle
import java.util.Locale
import kotlin.math.roundToInt
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.launch
import kotlinx.serialization.json.*

private val blockDateFormatter: DateTimeFormatter = DateTimeFormatter.ofLocalizedDate(FormatStyle.MEDIUM)

private fun formatIsoDate(iso: String): String = runCatching {
    LocalDate.parse(iso).format(blockDateFormatter)
}.getOrDefault(iso)

@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun ProgramPanel(
    plan: JsonObject,
    version: Int,
    workouts: List<JsonObject>,
    access: MemberAccess,
    busy: Boolean,
    perform: (String, List<JsonObject>) -> Unit,
) {
    val colors = TresFortTheme.colors
    val meta = remember(plan) {
        when (val raw = plan["meta"]) {
            is JsonObject -> raw
            is JsonPrimitive -> raw.contentOrNull?.let { runCatching { Json.parseToJsonElement(it) as? JsonObject }.getOrNull() }
            else -> null
        }
    }
    val race = remember(meta) { parseRaceGoal(meta) }
    val program = remember(meta) { parseProgram(meta) }
    val workoutNames = remember(workouts) { workouts.associate { it.txt("id").orEmpty() to (it.txt("name") ?: "Workout") } }
    val today = remember { LocalDate.now() }
    val activeWeekIdx = remember(program, today) { program?.let { currentProgramWeekIndex(it, today) } }

    var showRaceSheet by rememberSaveable { mutableStateOf(false) }
    var showBuilderSheet by rememberSaveable { mutableStateOf(false) }
    var showEndDialog by remember { mutableStateOf(false) }
    var keepWeekIndex by remember { mutableStateOf<Int?>(null) }
    var confirmClearRace by remember { mutableStateOf(false) }

    if (showRaceSheet) {
        RaceGoalSheet(
            initial = race,
            version = version,
            busy = busy,
            onDismiss = { showRaceSheet = false },
            onSave = { op ->
                showRaceSheet = false
                perform("Save goal event", listOf(op))
            },
        )
    }

    if (showBuilderSheet) {
        BlockBuilderSheet(
            existingRace = race,
            version = version,
            access = access,
            busy = busy,
            onDismiss = { showBuilderSheet = false },
            onSave = { body ->
                showBuilderSheet = false
                perform("Build training block", listOf(planWrite("POST", "/api/plan/program/build", body)))
            },
        )
    }

    if (confirmClearRace && race != null) {
        AlertDialog(
            onDismissRequest = { confirmClearRace = false },
            containerColor = colors.surface,
            title = { Text("Remove goal event?", fontWeight = FontWeight.Bold, color = colors.text) },
            text = { Text("Removes ${race.name} from your plan. Your workouts and schedule stay intact.", color = colors.muted) },
            confirmButton = {
                TextButton(
                    enabled = !busy,
                    onClick = {
                        confirmClearRace = false
                        perform("Clear goal event", listOf(planWrite("DELETE", "/api/plan/race?expected_version=$version")))
                    },
                ) {
                    Text("Remove", color = colors.danger, fontWeight = FontWeight.Bold)
                }
            },
            dismissButton = {
                TextButton(onClick = { confirmClearRace = false }) { Text("Cancel", color = colors.accent) }
            },
        )
    }

    if (showEndDialog && program != null) {
        AlertDialog(
            onDismissRequest = { showEndDialog = false },
            containerColor = colors.surface,
            title = { Text("End training block?", fontWeight = FontWeight.Bold, color = colors.text) },
            text = {
                Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                    Text(
                        text = "You can return to your repeating week as-is, or carry one week from this block forward as your new repeating week.",
                        color = colors.muted,
                        style = MaterialTheme.typography.bodySmall,
                    )
                    LazyColumn(
                        modifier = Modifier.fillMaxWidth().heightIn(max = 280.dp),
                        verticalArrangement = Arrangement.spacedBy(2.dp),
                    ) {
                        item(key = "return_repeating") {
                            Row(
                                modifier = Modifier.fillMaxWidth().clickable { keepWeekIndex = null }.padding(vertical = 4.dp),
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.spacedBy(8.dp),
                            ) {
                                RadioButton(selected = keepWeekIndex == null, onClick = { keepWeekIndex = null })
                                Text("Return to repeating week", style = MaterialTheme.typography.bodyMedium, color = colors.text)
                            }
                        }
                        items(program.weeks, key = { it.index }) { w ->
                            val title = w.label ?: "Week ${w.index + 1}"
                            Row(
                                modifier = Modifier.fillMaxWidth().clickable { keepWeekIndex = w.index }.padding(vertical = 4.dp),
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.spacedBy(8.dp),
                            ) {
                                RadioButton(selected = keepWeekIndex == w.index, onClick = { keepWeekIndex = w.index })
                                Text("Carry on $title", style = MaterialTheme.typography.bodyMedium, color = colors.text)
                            }
                        }
                    }
                }
            },
            confirmButton = {
                TextButton(
                    enabled = !busy,
                    onClick = {
                        val keep = keepWeekIndex
                        showEndDialog = false
                        val path = if (keep != null) {
                            "/api/plan/program?expected_version=$version&keep_week=$keep"
                        } else {
                            "/api/plan/program?expected_version=$version"
                        }
                        perform("End training block", listOf(planWrite("DELETE", path)))
                    },
                ) {
                    Text("End block", color = colors.danger, fontWeight = FontWeight.Bold)
                }
            },
            dismissButton = {
                TextButton(onClick = { showEndDialog = false }) { Text("Cancel", color = colors.accent) }
            },
        )
    }

    Column(verticalArrangement = Arrangement.spacedBy(16.dp)) {
        // Section 1: Goal event
        Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
            Row(
                modifier = Modifier.fillMaxWidth().padding(horizontal = 4.dp),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically,
            ) {
                SectionKicker("Goal event")
                Text(
                    text = if (race == null) "Add event" else "Edit",
                    style = MaterialTheme.typography.labelLarge,
                    fontWeight = FontWeight.SemiBold,
                    color = colors.accent,
                    modifier = Modifier.clickable(enabled = !busy) { showRaceSheet = true }.padding(horizontal = 4.dp, vertical = 2.dp),
                )
            }
            if (race != null) {
                LookCCard(modifier = Modifier.fillMaxWidth()) {
                    Column(
                        modifier = Modifier.fillMaxWidth().padding(16.dp),
                        verticalArrangement = Arrangement.spacedBy(6.dp),
                    ) {
                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            horizontalArrangement = Arrangement.SpaceBetween,
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            Text(
                                text = race.name,
                                fontFamily = displayFace,
                                fontSize = 30.sp,
                                lineHeight = 32.sp,
                                color = colors.text,
                                modifier = Modifier.weight(1f),
                            )
                            race.priority?.let { p ->
                                Surface(shape = CircleShape, color = colors.accent.copy(alpha = 0.14f)) {
                                    Text(
                                        text = "$p race",
                                        style = MaterialTheme.typography.labelSmall,
                                        fontWeight = FontWeight.Bold,
                                        color = colors.accent,
                                        modifier = Modifier.padding(horizontal = 10.dp, vertical = 4.dp),
                                    )
                                }
                            }
                        }
                        val metaLine = buildList {
                            add(formatIsoDate(race.date))
                            race.distance?.takeIf { it.isNotBlank() }?.let { add(it) }
                                ?: race.distanceM?.let { add(formatDistanceMeters(it)) }
                            race.goalTimeS?.let { add("Goal ${formatGoalDuration(it)}") }
                        }.joinToString(" · ")
                        Text(
                            text = metaLine,
                            style = MaterialTheme.typography.bodySmall.copy(fontFeatureSettings = "tnum"),
                            color = colors.muted,
                        )
                        Row(horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                            TextButton(enabled = !busy, onClick = { showRaceSheet = true }) {
                                Text("Edit event", color = colors.accent, fontWeight = FontWeight.SemiBold)
                            }
                            TextButton(enabled = !busy, onClick = { confirmClearRace = true }) {
                                Text("Remove", color = colors.danger)
                            }
                        }
                    }
                }
            } else {
                LookCCard(modifier = Modifier.fillMaxWidth()) {
                    Row(
                        modifier = Modifier.fillMaxWidth().padding(16.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.SpaceBetween,
                    ) {
                        Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                            Text("No goal event set", style = MaterialTheme.typography.titleSmall, fontWeight = FontWeight.SemiBold, color = colors.text)
                            Text("Add a race or milestone date to focus a block.", style = MaterialTheme.typography.bodySmall, color = colors.muted)
                        }
                        TextButton(enabled = !busy, onClick = { showRaceSheet = true }) {
                            Text("Set event", color = colors.accent, fontWeight = FontWeight.SemiBold)
                        }
                    }
                }
            }
        }

        // Section 2: Active training block
        Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
            SectionKicker("Training block", modifier = Modifier.padding(horizontal = 4.dp))
            if (program != null) {
                HeroContent {
                    val heroColors = TresFortTheme.colors
                    Surface(
                        shape = RoundedCornerShape(16.dp),
                        color = heroColors.hero,
                        border = if (colors.dark) BorderStroke(1.dp, heroColors.heroEdge) else null,
                        modifier = Modifier.fillMaxWidth(),
                    ) {
                        Column(
                            modifier = Modifier.fillMaxWidth().padding(18.dp),
                            verticalArrangement = Arrangement.spacedBy(6.dp),
                        ) {
                            val badge = buildList {
                                add("${program.weeks.size} ${if (program.weeks.size == 1) "week" else "weeks"}")
                                add(if (program.repeat) "Repeating" else "One-off")
                                if (activeWeekIdx != null) add("Week ${activeWeekIdx + 1} now")
                            }.joinToString(" · ")
                            Text(
                                text = badge.uppercase(),
                                fontSize = 11.sp,
                                fontWeight = FontWeight.Bold,
                                letterSpacing = 1.4.sp,
                                color = heroColors.fortLabel,
                            )
                            Text(
                                text = program.name,
                                fontFamily = displayFace,
                                fontSize = 34.sp,
                                lineHeight = 36.sp,
                                color = heroColors.text,
                            )
                            Text(
                                text = "Starts Monday, ${formatIsoDate(program.start)}",
                                style = MaterialTheme.typography.bodySmall,
                                color = heroColors.muted,
                            )
                        }
                    }
                }

                LookCCard(modifier = Modifier.fillMaxWidth()) {
                    Column(Modifier.fillMaxWidth()) {
                        program.weeks.forEachIndexed { idx, week ->
                            if (idx > 0) HorizontalDivider(thickness = 1.dp, color = colors.surface2)
                            val isCurrent = activeWeekIdx == idx
                            Column(
                                modifier = Modifier.fillMaxWidth().padding(horizontal = 14.dp, vertical = 12.dp),
                                verticalArrangement = Arrangement.spacedBy(4.dp),
                            ) {
                                Row(
                                    modifier = Modifier.fillMaxWidth(),
                                    horizontalArrangement = Arrangement.SpaceBetween,
                                    verticalAlignment = Alignment.CenterVertically,
                                ) {
                                    Text(
                                        text = week.label ?: "Week ${idx + 1}",
                                        style = MaterialTheme.typography.titleSmall,
                                        fontWeight = FontWeight.Bold,
                                        color = if (isCurrent) colors.signal else colors.text,
                                    )
                                    val rightTag = buildList {
                                        if (isCurrent) add("Current")
                                        if (week.targetOverrideCount > 0) {
                                            add("${week.targetOverrideCount} custom ${if (week.targetOverrideCount == 1) "target" else "targets"}")
                                        }
                                    }.joinToString(" · ")
                                    if (rightTag.isNotEmpty()) {
                                        Text(
                                            text = rightTag,
                                            style = MaterialTheme.typography.labelSmall,
                                            fontWeight = FontWeight.SemiBold,
                                            color = if (isCurrent) colors.signal else colors.muted,
                                        )
                                    }
                                }
                                val daySummary = WEEKDAY_KEYS.mapNotNull { day ->
                                    val mainId = week.week[day]
                                    val extraIds = week.extras[day].orEmpty()
                                    val names = (listOfNotNull(mainId) + extraIds).map { workoutNames[it] ?: "Workout" }
                                    if (names.isEmpty()) null else "${weekdayShortLabel(day)}: ${names.joinToString(" + ")}"
                                }.joinToString(" · ").ifEmpty { "All rest days" }
                                Text(
                                    text = daySummary,
                                    style = MaterialTheme.typography.bodySmall,
                                    color = colors.muted,
                                )
                            }
                        }
                    }
                }

                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.spacedBy(10.dp),
                ) {
                    OutlinedButton(
                        enabled = !busy,
                        onClick = { showBuilderSheet = true },
                        shape = RoundedCornerShape(14.dp),
                        border = BorderStroke(1.dp, colors.surface2),
                        colors = ButtonDefaults.outlinedButtonColors(containerColor = colors.surface),
                        modifier = Modifier.weight(1f).defaultMinSize(minHeight = 46.dp),
                    ) {
                        Text("Rebuild block", color = colors.accent, fontWeight = FontWeight.SemiBold)
                    }
                    OutlinedButton(
                        enabled = !busy,
                        onClick = { keepWeekIndex = null; showEndDialog = true },
                        shape = RoundedCornerShape(14.dp),
                        border = BorderStroke(1.dp, colors.danger.copy(alpha = 0.45f)),
                        modifier = Modifier.weight(1f).defaultMinSize(minHeight = 46.dp),
                    ) {
                        Text("End block", color = colors.danger, fontWeight = FontWeight.SemiBold)
                    }
                }
            } else {
                LookCCard(modifier = Modifier.fillMaxWidth()) {
                    Column(
                        modifier = Modifier.fillMaxWidth().padding(18.dp),
                        verticalArrangement = Arrangement.spacedBy(10.dp),
                    ) {
                        Text(
                            text = "No active training block",
                            fontFamily = displayFace,
                            fontSize = 26.sp,
                            color = colors.text,
                        )
                        Text(
                            text = "Lay out a multi-week running progression toward a race date or build steadily over 4–16 weeks.",
                            style = MaterialTheme.typography.bodySmall,
                            color = colors.muted,
                        )
                        SignalPillButton(
                            enabled = !busy,
                            onClick = { showBuilderSheet = true },
                            modifier = Modifier.fillMaxWidth().height(48.dp),
                        ) {
                            Text("Build a training block", fontWeight = FontWeight.Bold)
                        }
                    }
                }
            }
        }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun RaceGoalSheet(
    initial: RaceGoalView?,
    version: Int,
    busy: Boolean,
    onDismiss: () -> Unit,
    onSave: (JsonObject) -> Unit,
) {
    val colors = TresFortTheme.colors
    var name by rememberSaveable { mutableStateOf(initial?.name.orEmpty()) }
    var date by rememberSaveable { mutableStateOf(initial?.date ?: LocalDate.now().plusWeeks(12).toString()) }
    var discipline by rememberSaveable { mutableStateOf(initial?.discipline ?: "running") }
    var distanceKm by rememberSaveable {
        mutableStateOf(initial?.distanceM?.let(::formatKmInput).orEmpty())
    }
    var goalTime by rememberSaveable { mutableStateOf(initial?.goalTimeS?.let(::formatGoalDuration).orEmpty()) }
    var showDatePicker by rememberSaveable { mutableStateOf(false) }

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

    val parsedDistM = distanceKm.trim().takeIf { it.isNotEmpty() }?.replace(',', '.')?.toDoubleOrNull()?.times(1000.0)
    val distValid = distanceKm.isBlank() || (parsedDistM != null && parsedDistM > 0 && parsedDistM <= 1_000_000.0)
    val parsedGoalS = goalTime.trim().takeIf { it.isNotEmpty() }?.let(::parseGoalTimeSeconds)
    val goalValid = goalTime.isBlank() || parsedGoalS != null
    val canSave = !busy && name.trim().isNotEmpty() && discipline.trim().isNotEmpty() && distValid && goalValid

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
            Text("GOAL EVENT", fontFamily = displayFace, fontSize = 30.sp, color = colors.text)
            OutlinedTextField(
                value = name,
                onValueChange = { name = it },
                label = { Text("Event name") },
                singleLine = true,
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
                        Text("Event date", style = MaterialTheme.typography.labelSmall, color = colors.muted)
                        Text(formatIsoDate(date), style = MaterialTheme.typography.titleSmall, fontWeight = FontWeight.SemiBold, color = colors.text)
                    }
                    Text("Change", style = MaterialTheme.typography.labelLarge, color = colors.accent, fontWeight = FontWeight.SemiBold)
                }
            }
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                listOf("running" to "Running", "cycling" to "Cycling", "triathlon" to "Triathlon").forEach { (id, label) ->
                    val active = discipline == id
                    Surface(
                        modifier = Modifier.clip(CircleShape).clickable { discipline = id },
                        shape = CircleShape,
                        color = if (active) colors.accent else colors.bg,
                        border = if (active) null else BorderStroke(1.dp, colors.surface2),
                    ) {
                        Text(
                            text = label,
                            style = MaterialTheme.typography.labelLarge,
                            color = if (active) colors.onAccent else colors.text,
                            modifier = Modifier.padding(horizontal = 12.dp, vertical = 8.dp),
                        )
                    }
                }
            }
            Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                OutlinedTextField(
                    value = distanceKm,
                    onValueChange = { distanceKm = it },
                    label = { Text("Distance (km)") },
                    singleLine = true,
                    isError = !distValid,
                    keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Decimal),
                    modifier = Modifier.weight(1f),
                )
                OutlinedTextField(
                    value = goalTime,
                    onValueChange = { goalTime = it },
                    label = { Text("Goal (H:MM:SS)") },
                    singleLine = true,
                    isError = !goalValid,
                    modifier = Modifier.weight(1f),
                )
            }
            SignalPillButton(
                enabled = canSave,
                modifier = Modifier.fillMaxWidth().height(50.dp),
                onClick = {
                    val body = buildJsonObject {
                        put("race", buildRacePayload(name, date, discipline, parsedDistM, parsedGoalS, initial))
                        put("expected_version", version)
                    }
                    onSave(planWrite("PUT", "/api/plan/race", body))
                },
            ) {
                Text("Save event", fontWeight = FontWeight.Bold)
            }
        }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun BlockBuilderSheet(
    existingRace: RaceGoalView?,
    version: Int,
    access: MemberAccess,
    busy: Boolean,
    onDismiss: () -> Unit,
    onSave: (JsonObject) -> Unit,
) {
    val colors = TresFortTheme.colors
    val scope = rememberCoroutineScope()
    var mode by rememberSaveable { mutableStateOf(if (existingRace != null) "event" else "open") }
    var raceName by rememberSaveable { mutableStateOf(existingRace?.name ?: "Target Race") }
    var raceDate by rememberSaveable { mutableStateOf(existingRace?.date ?: LocalDate.now().plusWeeks(12).toString()) }
    var raceDiscipline by rememberSaveable { mutableStateOf(existingRace?.discipline ?: "running") }
    var raceDistanceKm by rememberSaveable {
        mutableStateOf(existingRace?.distanceM?.let(::formatKmInput) ?: "21.0975")
    }
    var raceGoalTime by rememberSaveable {
        mutableStateOf(existingRace?.goalTimeS?.let(::formatGoalDuration).orEmpty())
    }
    var openWeeks by rememberSaveable { mutableStateOf("8") }
    var longRunDay by rememberSaveable { mutableStateOf("sun") }
    var showDatePicker by rememberSaveable { mutableStateOf(false) }
    var previewing by remember { mutableStateOf(false) }
    var preview by remember { mutableStateOf<JsonObject?>(null) }
    var previewedRequest by remember { mutableStateOf<JsonObject?>(null) }
    var previewGeneration by remember { mutableIntStateOf(0) }
    var error by remember { mutableStateOf<String?>(null) }

    fun clearPreview() {
        previewGeneration++
        previewing = false
        preview = null
        previewedRequest = null
    }

    if (showDatePicker) {
        val initialMillis = remember(raceDate) { runCatching { LocalDate.parse(raceDate).toEpochDay() * 86_400_000L }.getOrNull() }
        val state = rememberDatePickerState(initialSelectedDateMillis = initialMillis)
        DatePickerDialog(
            onDismissRequest = { showDatePicker = false },
            confirmButton = {
                TextButton(onClick = {
                    state.selectedDateMillis?.let { millis ->
                        raceDate = LocalDate.ofEpochDay(Math.floorDiv(millis, 86_400_000L)).toString()
                        clearPreview()
                    }
                    showDatePicker = false
                }) { Text("Select", color = colors.accent, fontWeight = FontWeight.Bold) }
            },
            dismissButton = { TextButton(onClick = { showDatePicker = false }) { Text("Cancel", color = colors.muted) } },
        ) { DatePicker(state = state) }
    }

    fun buildPreviewRequest(): JsonObject? {
        val today = LocalDate.now().toString()
        return if (mode == "open") {
            val weeks = openWeeks.trim().toIntOrNull()?.takeIf { it in 4..52 } ?: return null
            buildJsonObject {
                putJsonObject("open") { put("weeks", weeks) }
                put("today", today)
                put("long_run_weekday", longRunDay)
                put("unit", "km")
            }
        } else {
            val distM = raceDistanceKm.trim().replace(',', '.').toDoubleOrNull()?.times(1000.0)
                ?.takeIf { it in 1000.0..1_000_000.0 } ?: return null
            val goalS = if (raceGoalTime.isBlank()) null else parseGoalTimeSeconds(raceGoalTime) ?: return null
            if (raceName.trim().isEmpty() || raceDiscipline.trim().isEmpty()) return null
            buildJsonObject {
                put("race", buildRacePayload(raceName, raceDate, raceDiscipline, distM, goalS, existingRace))
                put("today", today)
                put("long_run_weekday", longRunDay)
                put("unit", "km")
            }
        }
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
            Text("BUILD A BLOCK", fontFamily = displayFace, fontSize = 30.sp, color = colors.text)
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                listOf("event" to "Train for an event", "open" to "Keep building").forEach { (id, label) ->
                    val active = mode == id
                    Surface(
                        modifier = Modifier.weight(1f).clip(CircleShape).clickable { mode = id; clearPreview(); error = null },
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

            if (mode == "event") {
                OutlinedTextField(
                    value = raceName,
                    onValueChange = { raceName = it; clearPreview() },
                    label = { Text("Event name") },
                    singleLine = true,
                    modifier = Modifier.fillMaxWidth(),
                )
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    val baseDisciplines = listOf("running" to "Running", "cycling" to "Cycling", "triathlon" to "Triathlon")
                    val disciplineChoices = if (baseDisciplines.any { it.first == raceDiscipline }) baseDisciplines
                    else baseDisciplines + (raceDiscipline to raceDiscipline.replaceFirstChar { it.uppercase() })
                    disciplineChoices.forEach { (id, label) ->
                        val active = raceDiscipline == id
                        Surface(
                            modifier = Modifier.clip(CircleShape).clickable { raceDiscipline = id; clearPreview() },
                            shape = CircleShape,
                            color = if (active) colors.accent else colors.bg,
                            border = if (active) null else BorderStroke(1.dp, colors.surface2),
                        ) {
                            Text(
                                text = label,
                                style = MaterialTheme.typography.labelMedium,
                                color = if (active) colors.onAccent else colors.text,
                                modifier = Modifier.padding(horizontal = 11.dp, vertical = 7.dp),
                            )
                        }
                    }
                }
                Row(horizontalArrangement = Arrangement.spacedBy(10.dp), verticalAlignment = Alignment.CenterVertically) {
                    Surface(
                        shape = RoundedCornerShape(12.dp),
                        color = colors.bg,
                        modifier = Modifier.weight(1.2f).clickable { showDatePicker = true },
                    ) {
                        Column(Modifier.padding(12.dp)) {
                            Text("Event date", style = MaterialTheme.typography.labelSmall, color = colors.muted)
                            Text(formatIsoDate(raceDate), style = MaterialTheme.typography.titleSmall, fontWeight = FontWeight.SemiBold, color = colors.text)
                        }
                    }
                    OutlinedTextField(
                        value = raceDistanceKm,
                        onValueChange = { raceDistanceKm = it; clearPreview() },
                        label = { Text("Distance (km)") },
                        singleLine = true,
                        keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Decimal),
                        modifier = Modifier.weight(1f),
                    )
                }
                val goalValid = raceGoalTime.isBlank() || parseGoalTimeSeconds(raceGoalTime) != null
                OutlinedTextField(
                    value = raceGoalTime,
                    onValueChange = { raceGoalTime = it; clearPreview() },
                    label = { Text("Goal time (H:MM:SS, optional)") },
                    singleLine = true,
                    isError = !goalValid,
                    modifier = Modifier.fillMaxWidth(),
                )
            } else {
                OutlinedTextField(
                    value = openWeeks,
                    onValueChange = { openWeeks = it; clearPreview() },
                    label = { Text("Block length (4–52 weeks)") },
                    singleLine = true,
                    keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number),
                    modifier = Modifier.fillMaxWidth(),
                )
            }

            Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                Text("LONG RUN DAY", fontSize = 11.sp, fontWeight = FontWeight.Bold, letterSpacing = 1.2.sp, color = colors.muted)
                Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                    WEEKDAY_KEYS.forEach { day ->
                        val active = day == longRunDay
                        Surface(
                            modifier = Modifier.weight(1f).clip(RoundedCornerShape(8.dp)).clickable { longRunDay = day; clearPreview() },
                            shape = RoundedCornerShape(8.dp),
                            color = if (active) colors.accent else colors.bg,
                            border = if (active) null else BorderStroke(1.dp, colors.surface2),
                        ) {
                            Box(Modifier.padding(vertical = 8.dp), contentAlignment = Alignment.Center) {
                                Text(
                                    text = weekdayShortLabel(day).take(2),
                                    style = MaterialTheme.typography.labelSmall,
                                    fontWeight = FontWeight.Bold,
                                    color = if (active) colors.onAccent else colors.text,
                                )
                            }
                        }
                    }
                }
            }

            error?.let { msg ->
                Text(msg, style = MaterialTheme.typography.bodySmall, color = colors.danger)
            }

            preview?.let { p ->
                val weeks = (p["weeks"] as? JsonArray).orEmpty()
                val start = p.txt("start").orEmpty()
                val peakM = ((p["rules"] as? JsonObject)?.get("peak_m") as? JsonPrimitive)?.doubleOrNull
                Surface(shape = RoundedCornerShape(12.dp), color = colors.bg, modifier = Modifier.fillMaxWidth()) {
                    Column(Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                        Text(
                            text = "PREVIEW · ${weeks.size} WEEKS",
                            fontSize = 11.sp,
                            fontWeight = FontWeight.Bold,
                            letterSpacing = 1.2.sp,
                            color = colors.accent,
                        )
                        val summary = buildList {
                            if (start.isNotBlank()) add("Starts ${formatIsoDate(start)}")
                            peakM?.let { add("Peak ${formatDistanceMeters(it)}") }
                        }.joinToString(" · ")
                        Text(summary, style = MaterialTheme.typography.bodySmall, color = colors.text)
                    }
                }
            }

            val valid = buildPreviewRequest() != null
            val activePreview = preview
            val activePreviewRequest = previewedRequest
            if (activePreview == null) {
                Text(
                    text = "Preview the block first to lock in its start date and progression before saving.",
                    style = MaterialTheme.typography.labelSmall,
                    color = colors.muted,
                )
            }
            Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                OutlinedButton(
                    enabled = valid && !previewing && !busy,
                    shape = RoundedCornerShape(14.dp),
                    border = BorderStroke(1.dp, colors.surface2),
                    modifier = Modifier.weight(1f).height(48.dp),
                    onClick = {
                        val req = buildPreviewRequest() ?: return@OutlinedButton
                        val gen = ++previewGeneration
                        previewing = true
                        error = null
                        scope.launch {
                            try {
                                val res = access.request("POST", "/api/plan/program/build", req).jsonObject
                                if (gen == previewGeneration) {
                                    preview = res["preview"] as? JsonObject
                                    previewedRequest = req
                                }
                            } catch (e: CancellationException) {
                                throw e
                            } catch (e: ApiException) {
                                if (gen == previewGeneration) error = e.code?.replace('_', ' ') ?: "Couldn’t preview this block."
                            } catch (_: Exception) {
                                if (gen == previewGeneration) error = "Couldn’t preview this block. Check your connection."
                            } finally {
                                if (gen == previewGeneration) previewing = false
                            }
                        }
                    },
                ) {
                    Text(if (previewing) "Building…" else "Preview", color = colors.accent, fontWeight = FontWeight.SemiBold)
                }
                SignalPillButton(
                    enabled = valid && activePreview != null && activePreviewRequest != null && !previewing && !busy,
                    modifier = Modifier.weight(1f).height(48.dp),
                    onClick = {
                        if (activePreview != null && activePreviewRequest != null) {
                            onSave(resolveBuildSaveRequest(activePreviewRequest, activePreview, version))
                        }
                    },
                ) {
                    Text("Save block", fontWeight = FontWeight.Bold)
                }
            }
        }
    }
}
