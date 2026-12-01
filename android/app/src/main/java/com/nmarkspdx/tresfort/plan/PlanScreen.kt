package com.nmarkspdx.tresfort.plan

import android.content.Context
import androidx.activity.compose.BackHandler
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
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
import com.nmarkspdx.tresfort.core.CalendarDay
import com.nmarkspdx.tresfort.core.PlanRules
import com.nmarkspdx.tresfort.core.projectCalendar
import com.nmarkspdx.tresfort.displayFace
import com.nmarkspdx.tresfort.lifting.confirmAdditionalLift
import com.nmarkspdx.tresfort.lifting.createAdditionalLift
import com.nmarkspdx.tresfort.numberFace
import java.security.MessageDigest
import java.time.LocalDate
import java.time.format.DateTimeFormatter
import java.time.format.FormatStyle
import java.util.Locale
import java.util.UUID
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.*

private val planDateFormatter: DateTimeFormatter = DateTimeFormatter.ofLocalizedDate(FormatStyle.MEDIUM)

private fun JsonObject.embedded(key: String): JsonObject? = when (val value = get(key)) {
    is JsonObject -> value
    is JsonPrimitive -> value.contentOrNull?.let { runCatching { Json.parseToJsonElement(it) as? JsonObject }.getOrNull() }
    else -> null
}

private fun attempt(state: JsonObject, date: String): Int = state.rows("sessions")
    .firstOrNull { it.txt("date") == date && (it.txt("slot")?.toIntOrNull() ?: 0) == 0 }
    ?.txt("attempt")?.toIntOrNull() ?: 0

private fun dayForEditing(plan: JsonObject, state: JsonObject, day: LocalDate?, today: LocalDate): CalendarDay? {
    if (day == null) return null
    val ids = plan.rows("workouts").filter { it.txt("archived_at") == null }.mapNotNull { it.txt("id") }.toSet()
    val schedule = plan["schedule"] as? JsonObject ?: JsonObject(emptyMap())
    val program = plan.embedded("meta")?.get("program") as? JsonObject
    val cell = projectCalendar(
        day, day, today, schedule, program, ids, state.rows("sessions"),
        plan.rows("trips"), emptyList(), emptyList(),
    ).firstOrNull() ?: return null
    // A concrete, unpinned planned session still follows the effective primary.
    if (cell.workoutId == null && cell.status == "planned" && !cell.suppressed) {
        val effective = PlanRules.main(PlanRules.weekOn(schedule, program, day), PlanRules.weekday(day))
        return cell.copy(workoutId = effective?.takeIf(ids::contains))
    }
    return cell
}

private fun formatDateLabel(iso: String): String = runCatching {
    LocalDate.parse(iso).format(planDateFormatter)
}.getOrDefault(iso)

private fun planEditsStorageKey(accountId: String): String =
    "plan_edits_" + MessageDigest.getInstance("SHA-256")
        .digest(accountId.toByteArray(Charsets.UTF_8))
        .joinToString("") { "%02x".format(Locale.ROOT, it) }

/** Clear both encrypted pending plan edits and any legacy SharedPreferences copy on account deletion. */
fun clearPlanEdits(context: Context, accountId: String) {
    SessionStorage(context).delete(planEditsStorageKey(accountId))
    context.deleteSharedPreferences("plan_edits_$accountId")
}

private fun loadPendingPlanEdit(context: Context, storage: SessionStorage, accountId: String): String? {
    val key = planEditsStorageKey(accountId)
    val legacy = context.getSharedPreferences("plan_edits_$accountId", Context.MODE_PRIVATE)
    storage.read(key)?.let { encrypted ->
        if (legacy.contains("operation")) context.deleteSharedPreferences("plan_edits_$accountId")
        return encrypted.toString()
    }
    val raw = legacy.getString("operation", null) ?: return null
    val parsed = runCatching { Json.parseToJsonElement(raw).jsonObject }.getOrNull() ?: return null
    storage.write(key, parsed)
    context.deleteSharedPreferences("plan_edits_$accountId")
    return parsed.toString()
}

/**
 * The saved request and its UUID survive a lost response or process death.
 * Resume uses the version and attempts that the member originally reviewed.
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun PlanScreen(accountId: String, state: JsonObject, access: MemberAccess, refresh: suspend () -> JsonObject) {
    val context = LocalContext.current
    val colors = TresFortTheme.colors
    val storage = remember(context) { SessionStorage(context) }
    val storageKey = remember(accountId) { planEditsStorageKey(accountId) }
    val scope = rememberCoroutineScope()
    var pending by remember(accountId) { mutableStateOf<String?>(null) }
    var restored by remember(accountId) { mutableStateOf(false) }
    var busy by remember(accountId) { mutableStateOf(false) }
    var message by remember(accountId) { mutableStateOf("") }
    LaunchedEffect(accountId) {
        try {
            pending = withContext(Dispatchers.IO) { loadPendingPlanEdit(context, storage, accountId) }
            restored = true
        } catch (e: CancellationException) {
            throw e
        } catch (_: Exception) {
            message = "Couldn’t restore your pending plan change. Reopen Plan to try again."
        }
    }
    val plan = state["plan"] as? JsonObject
    val version = plan?.txt("version")?.toIntOrNull()
    val planId = plan?.txt("id")
    var reviewed by remember(accountId) { mutableStateOf(false) }
    var date by rememberSaveable(accountId) { mutableStateOf(LocalDate.now().toString()) }
    var toDate by rememberSaveable(accountId) { mutableStateOf(LocalDate.now().plusDays(1).toString()) }
    var selectedWeekday by rememberSaveable(accountId) {
        mutableStateOf(WEEKDAY_KEYS[LocalDate.now().dayOfWeek.value - 1])
    }
    var scheduleSelection by rememberSaveable(accountId, planId) { mutableStateOf<String?>(null) }
    var editorWorkoutId by rememberSaveable(accountId, planId) { mutableStateOf<String?>(null) }
    var tab by rememberSaveable(accountId) { mutableStateOf("Schedule") }
    var showDatePicker by rememberSaveable { mutableStateOf(false) }
    var showMovePicker by rememberSaveable { mutableStateOf(false) }
    var showWorkoutSheet by rememberSaveable { mutableStateOf(false) }
    var showNewWorkoutSheet by rememberSaveable { mutableStateOf(false) }
    var timeEditTarget by remember { mutableStateOf<TimeEditTarget?>(null) }

    suspend fun persist(batch: JsonObject, requests: List<JsonObject>) {
        val nextObj = if (requests.isEmpty()) null else JsonObject(batch + ("requests" to JsonArray(requests)))
        withContext(Dispatchers.IO) {
            if (nextObj == null) storage.delete(storageKey) else storage.write(storageKey, nextObj)
        }
        pending = nextObj?.toString()
    }

    fun perform(title: String, requests: List<JsonObject>, retry: Boolean = false) {
        if (!restored || busy || (!retry && pending != null)) return
        val batch = if (retry) Json.parseToJsonElement(pending!!).jsonObject else buildJsonObject {
            put("title", title)
            put("plan_id", planId)
            put("requests", JsonArray(requests))
        }
        reviewed = false
        busy = true
        scope.launch {
            try {
                withContext(Dispatchers.IO) { storage.write(storageKey, batch) }
                pending = batch.toString()
            } catch (e: CancellationException) {
                throw e
            } catch (_: Exception) {
                message = "Couldn’t save this change on your phone."
                busy = false
                return@launch
            }
            try {
                val remaining = batch.rows("requests").toMutableList()
                while (remaining.isNotEmpty()) {
                    val op = remaining.first()
                    val method = op.txt("method")!!
                    val body = op["body"]!!.jsonObject
                    val path = op.txt("path")!!
                    val expectedPlan = batch.txt("plan_id") ?: planId
                    val result = if (path == "/api/sessions") {
                        val onDate = LocalDate.parse(body.txt("date"))
                        val workoutId = requireNotNull(body.txt("workout_id"))
                        val receipt = withContext(Dispatchers.IO) {
                            createAdditionalLift(
                                context, accountId, onDate, requireNotNull(expectedPlan), workoutId,
                                { m, url, data -> access.request(m, url, data).jsonObject }, body.txt("id"),
                            )
                        }
                        val observed = refresh().rows("sessions").first { it.txt("id") == receipt.txt("id") }
                        validatePlanReceipt(op, observed, accountId, expectedPlan)
                        check(confirmAdditionalLift(context, accountId, onDate, workoutId, receipt, observed))
                        receipt
                    } else {
                        access.request(method, path, if (method == "DELETE" && body.isEmpty()) null else body)
                    }
                    validatePlanReceipt(op, result, accountId, expectedPlan)
                    remaining.removeAt(0)
                    persist(batch, remaining)
                }
                message = "Saved."
                refresh()
            } catch (e: CancellationException) {
                throw e
            } catch (e: ApiException) {
                val reason = e.code?.replace('_', ' ')
                message = when {
                    pending == null -> "Saved. Refresh to see the change."
                    reason != null -> "Couldn’t confirm the change ($reason). Refresh to review your plan."
                    else -> "Couldn’t confirm the change. Refresh to review your plan."
                }
            } catch (_: Exception) {
                message = if (pending == null) "Saved. Refresh to see the change."
                else "Couldn’t confirm the change. Refresh to review your plan."
            } finally {
                busy = false
            }
        }
    }

    val workouts = plan?.rows("workouts").orEmpty()
    val library = remember(workouts) { workouts.filter { it.txt("one_time_date") == null && it.txt("archived_at") == null } }
    val dateOnlyWorkouts = remember(workouts) { workouts.filter { it.txt("one_time_date") != null && it.txt("archived_at") == null } }
    val selected = workouts.find { it.txt("id") == editorWorkoutId && it.txt("archived_at") == null }
    val schedule = plan?.get("schedule") as? JsonObject ?: plan?.embedded("meta")?.get("schedule") as? JsonObject

    // Native UTC-safe Material 3 DatePickerDialog for editing date
    if (showDatePicker) {
        val initialMillis = remember(date) { runCatching { LocalDate.parse(date).toEpochDay() * 86_400_000L }.getOrNull() }
        val pickerState = rememberDatePickerState(initialSelectedDateMillis = initialMillis)
        DatePickerDialog(
            onDismissRequest = { showDatePicker = false },
            confirmButton = {
                TextButton(onClick = {
                    pickerState.selectedDateMillis?.let { millis ->
                        val chosen = LocalDate.ofEpochDay(Math.floorDiv(millis, 86_400_000L))
                        date = chosen.toString()
                        selectedWeekday = WEEKDAY_KEYS[chosen.dayOfWeek.value - 1]
                        scheduleSelection = null
                    }
                    showDatePicker = false
                }) { Text("Select", color = colors.accent, fontWeight = FontWeight.Bold) }
            },
            dismissButton = { TextButton(onClick = { showDatePicker = false }) { Text("Cancel", color = colors.muted) } },
        ) { DatePicker(state = pickerState) }
    }

    // Native UTC-safe Material 3 DatePickerDialog for move destination
    if (showMovePicker) {
        val initialMillis = remember(toDate) { runCatching { LocalDate.parse(toDate).toEpochDay() * 86_400_000L }.getOrNull() }
        val pickerState = rememberDatePickerState(initialSelectedDateMillis = initialMillis)
        DatePickerDialog(
            onDismissRequest = { showMovePicker = false },
            confirmButton = {
                TextButton(onClick = {
                    pickerState.selectedDateMillis?.let { millis ->
                        toDate = LocalDate.ofEpochDay(Math.floorDiv(millis, 86_400_000L)).toString()
                    }
                    showMovePicker = false
                }) { Text("Select", color = colors.accent, fontWeight = FontWeight.Bold) }
            },
            dismissButton = { TextButton(onClick = { showMovePicker = false }) { Text("Cancel", color = colors.muted) } },
        ) { DatePicker(state = pickerState) }
    }

    // Native Material 3 TimePicker dialog for schedule.times
    val activeTimeTarget = timeEditTarget
    if (activeTimeTarget != null && planId != null && version != null) {
        val (initHour, initMinute) = remember(activeTimeTarget) { parseClockTime(activeTimeTarget.currentHHMM) }
        val timePickerState = rememberTimePickerState(initialHour = initHour, initialMinute = initMinute)
        AlertDialog(
            onDismissRequest = { timeEditTarget = null },
            containerColor = colors.surface,
            title = {
                Column(verticalArrangement = Arrangement.spacedBy(2.dp)) {
                    SectionKicker("${weekdayFullLabel(activeTimeTarget.weekday)} reminder")
                    Text(activeTimeTarget.workoutName, style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.Bold, color = colors.text)
                }
            },
            text = {
                Box(modifier = Modifier.fillMaxWidth(), contentAlignment = Alignment.Center) {
                    TimePicker(state = timePickerState)
                }
            },
            confirmButton = {
                TextButton(
                    enabled = !busy,
                    onClick = {
                        val hhmm = formatHHMM(timePickerState.hour, timePickerState.minute)
                        val week = schedule?.get("week") as? JsonObject ?: JsonObject(emptyMap())
                        val nextTimes = withScheduleTime(schedule, activeTimeTarget.weekday, activeTimeTarget.workoutId, hhmm)
                        timeEditTarget = null
                        perform(
                            "Set reminder time",
                            listOf(
                                planWrite(
                                    "PUT",
                                    "/api/plan/schedule",
                                    buildJsonObject {
                                        put("week", week)
                                        put("times", nextTimes)
                                        put("expected_plan_id", planId)
                                        put("expected_version", version)
                                    },
                                ),
                            ),
                        )
                    },
                ) { Text("Save", color = colors.accent, fontWeight = FontWeight.Bold) }
            },
            dismissButton = {
                Row(horizontalArrangement = Arrangement.spacedBy(4.dp)) {
                    if (activeTimeTarget.currentHHMM != null) {
                        TextButton(
                            enabled = !busy,
                            onClick = {
                                val week = schedule?.get("week") as? JsonObject ?: JsonObject(emptyMap())
                                val nextTimes = withScheduleTime(schedule, activeTimeTarget.weekday, activeTimeTarget.workoutId, null)
                                timeEditTarget = null
                                perform(
                                    "Clear reminder time",
                                    listOf(
                                        planWrite(
                                            "PUT",
                                            "/api/plan/schedule",
                                            buildJsonObject {
                                                put("week", week)
                                                put("times", nextTimes)
                                                put("expected_plan_id", planId)
                                                put("expected_version", version)
                                            },
                                        ),
                                    ),
                                )
                            },
                        ) { Text("Clear", color = colors.danger) }
                    }
                    TextButton(onClick = { timeEditTarget = null }) { Text("Cancel", color = colors.muted) }
                }
            },
        )
    }

    if (showNewWorkoutSheet && planId != null && version != null) {
        NewWorkoutSheet(
            busy = busy,
            onDismiss = { showNewWorkoutSheet = false },
            onCreate = { workoutName ->
                showNewWorkoutSheet = false
                perform(
                    "Create workout",
                    listOf(
                        planWrite(
                            "POST",
                            "/api/workouts",
                            buildJsonObject {
                                put("name", workoutName)
                                put("expected_plan_id", planId)
                                put("expected_version", version)
                            },
                        ),
                    ),
                )
            },
        )
    }

    BackHandler(enabled = tab == "Workouts" && selected != null) { editorWorkoutId = null }

    Column(
        modifier = Modifier
            .fillMaxSize()
            .verticalScroll(rememberScrollState())
            .padding(start = 16.dp, end = 16.dp, top = 8.dp, bottom = 28.dp),
        verticalArrangement = Arrangement.spacedBy(16.dp),
    ) {
        if (message.isNotEmpty()) {
            LookCCard(modifier = Modifier.fillMaxWidth()) {
                Row(
                    modifier = Modifier.fillMaxWidth().padding(horizontal = 14.dp, vertical = 10.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.SpaceBetween,
                ) {
                    Text(message, style = MaterialTheme.typography.bodySmall, color = colors.accent, fontWeight = FontWeight.Medium, modifier = Modifier.weight(1f))
                    TextButton(onClick = { message = "" }) { Text("Dismiss", color = colors.muted) }
                }
            }
        }

        // Durable pending-change recovery card
        if (pending != null) {
            val pendingObj = remember(pending) { Json.parseToJsonElement(pending!!).jsonObject }
            LookCCard(modifier = Modifier.fillMaxWidth()) {
                Column(
                    modifier = Modifier.fillMaxWidth().padding(16.dp),
                    verticalArrangement = Arrangement.spacedBy(10.dp),
                ) {
                    SectionKicker("Pending change", color = colors.signal)
                    Text(
                        text = pendingObj.txt("title") ?: "Plan update",
                        fontFamily = displayFace,
                        fontSize = 28.sp,
                        color = colors.text,
                    )
                    Text(
                        text = "This change is saved on your phone with its reviewed version. Retry it or refresh to check if it already landed.",
                        style = MaterialTheme.typography.bodySmall,
                        color = colors.muted,
                    )
                    Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                        SignalPillButton(
                            enabled = !busy && pendingObj.rows("requests").none { it.txt("path") == "/api/plan" },
                            onClick = { perform("", emptyList(), true) },
                            modifier = Modifier.weight(1f),
                        ) { Text("Retry", fontWeight = FontWeight.Bold) }
                        OutlinedButton(
                            enabled = !busy,
                            shape = RoundedCornerShape(14.dp),
                            border = BorderStroke(1.dp, colors.surface2),
                            modifier = Modifier.weight(1f).defaultMinSize(minHeight = 44.dp),
                            onClick = {
                                scope.launch {
                                    busy = true
                                    try {
                                        val batch = Json.parseToJsonElement(requireNotNull(pending)).jsonObject
                                        val remaining = reconcilePlanBatch(batch, refresh(), accountId)
                                        persist(batch, remaining)
                                        reviewed = remaining.isNotEmpty()
                                        message = if (remaining.isEmpty()) "Your plan confirms the change."
                                        else "The change is still pending. Retry it, or keep the current plan and choose a new change."
                                    } catch (e: CancellationException) {
                                        throw e
                                    } catch (_: Exception) {
                                        message = "Refresh failed. Your change is still pending."
                                    } finally {
                                        busy = false
                                    }
                                }
                            },
                        ) { Text("Refresh & review", color = colors.accent, fontWeight = FontWeight.SemiBold) }
                    }
                    if (reviewed) {
                        TextButton(
                            enabled = !busy,
                            onClick = {
                                val batch = Json.parseToJsonElement(requireNotNull(pending)).jsonObject
                                scope.launch {
                                    busy = true
                                    try {
                                        withContext(Dispatchers.IO) { storage.delete(storageKey) }
                                        pending = null
                                        reviewed = false
                                        val last = batch.rows("requests").lastOrNull()
                                        val path = last?.txt("path")
                                        if (last != null && last.txt("method") == "PUT" && path?.startsWith("/api/calendar/") == true) {
                                            date = path.substringAfterLast('/')
                                            scheduleSelection = last.getValue("body").jsonObject.txt("workout_id")
                                        }
                                        message = "Review the current plan before making another change."
                                    } catch (e: CancellationException) {
                                        throw e
                                    } catch (_: Exception) {
                                        message = "Couldn’t clear the pending change on your phone."
                                    } finally {
                                        busy = false
                                    }
                                }
                            },
                        ) { Text("Keep current plan", color = colors.muted) }
                    }
                }
            }
            return@Column
        }

        if (plan == null || planId == null || version == null) {
            LookCCard(modifier = Modifier.fillMaxWidth()) {
                Column(
                    modifier = Modifier.fillMaxWidth().padding(20.dp),
                    verticalArrangement = Arrangement.spacedBy(12.dp),
                ) {
                    Text("START YOUR PLAN", fontFamily = displayFace, fontSize = 32.sp, color = colors.text)
                    Text(
                        text = "Create a training plan to build workouts, schedule your repeating week, and set goal blocks.",
                        style = MaterialTheme.typography.bodyMedium,
                        color = colors.muted,
                    )
                    SignalPillButton(
                        enabled = !busy,
                        modifier = Modifier.fillMaxWidth().height(50.dp),
                        onClick = {
                            perform(
                                "Create plan",
                                listOf(planWrite("PUT", "/api/plan/active", buildJsonObject { put("name", "My training") })),
                            )
                        },
                    ) { Text("Create my plan", fontWeight = FontWeight.Bold) }
                }
            }
            return@Column
        }

        // Look C header + 3-way pill switcher (Schedule · Workouts · Block)
        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Text(
                text = (plan.txt("name")?.takeIf { it.isNotBlank() } ?: "TRAINING PLAN").uppercase(),
                fontFamily = displayFace,
                fontSize = 32.sp,
                lineHeight = 34.sp,
                color = colors.text,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
                modifier = Modifier.weight(1f).padding(horizontal = 4.dp),
            )
            Text(
                text = "v$version",
                fontFamily = numberFace,
                fontSize = 12.sp,
                color = colors.muted,
            )
        }

        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            listOf("Schedule", "Workouts", "Block").forEach { item ->
                val active = item == tab
                Surface(
                    modifier = Modifier
                        .weight(1f)
                        .clip(CircleShape)
                        .clickable {
                            tab = item
                            if (item != "Workouts") editorWorkoutId = null
                        },
                    shape = CircleShape,
                    color = if (active) colors.accent else colors.surface,
                    border = if (active) null else BorderStroke(1.dp, colors.surface2),
                ) {
                    Box(Modifier.padding(vertical = 9.dp), contentAlignment = Alignment.Center) {
                        Text(
                            text = item,
                            style = MaterialTheme.typography.labelLarge,
                            fontWeight = FontWeight.SemiBold,
                            color = if (active) colors.onAccent else colors.text,
                        )
                    }
                }
            }
        }

        when (tab) {
            "Schedule" -> {
                val day = runCatching { LocalDate.parse(date) }.getOrNull()
                val validDestination = runCatching { LocalDate.parse(toDate) }.getOrNull()
                val today = LocalDate.now()
                val origin = remember(plan, state, day, today) { dayForEditing(plan, state, day, today) }
                val destination = remember(plan, state, validDestination, today) { dayForEditing(plan, state, validDestination, today) }
                val choices = library + workouts.filter { it.txt("one_time_date") == date && it.txt("archived_at") == null }
                val workout = choices.firstOrNull { it.txt("id") == scheduleSelection }
                    ?: choices.firstOrNull { it.txt("id") == origin?.workoutId }
                    ?: choices.firstOrNull()
                val reusable = workout != null && workout.txt("one_time_date") == null
                val id = workout?.txt("id")
                val enabled = day != null && id != null && !busy
                val modifiable = origin?.status !in setOf("in_progress", "completed") && origin?.primary?.txt("kind") != "freestyle"

                if (showWorkoutSheet) {
                    WorkoutPickerSheet(
                        items = choices,
                        selectedId = id,
                        onDismiss = { showWorkoutSheet = false },
                        onSelect = { chosenId ->
                            scheduleSelection = chosenId
                            showWorkoutSheet = false
                        },
                    )
                }

                // Section 1: Change a specific date
                Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    SectionKicker("Change a date", modifier = Modifier.padding(horizontal = 4.dp))
                    LookCCard(modifier = Modifier.fillMaxWidth()) {
                        Column(Modifier.fillMaxWidth()) {
                            // Native DatePicker row
                            Row(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .clickable { showDatePicker = true }
                                    .padding(horizontal = 14.dp, vertical = 13.dp),
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.spacedBy(12.dp),
                            ) {
                                TrainingGlyph(TrainingIcon.CALENDAR, size = 20.dp, tint = colors.accent)
                                Column(modifier = Modifier.weight(1f)) {
                                    Text(formatDateLabel(date), style = MaterialTheme.typography.titleSmall, fontWeight = FontWeight.SemiBold, color = colors.text)
                                    origin?.let { cell ->
                                        val rows = listOfNotNull(cell.workoutId) + cell.additional.mapNotNull { it.txt("workout_id") } + cell.pendingExtras
                                        val names = rows.mapNotNull { w -> workouts.find { it.txt("id") == w }?.txt("name") }
                                        Text(
                                            text = if (names.isEmpty()) "Scheduled · ${cell.status}" else "Scheduled · ${names.joinToString(", ")}",
                                            style = MaterialTheme.typography.bodySmall,
                                            color = colors.muted,
                                            maxLines = 1,
                                            overflow = TextOverflow.Ellipsis,
                                        )
                                    }
                                }
                                Text("Change", style = MaterialTheme.typography.labelLarge, fontWeight = FontWeight.SemiBold, color = colors.accent)
                            }

                            HorizontalDivider(thickness = 1.dp, color = colors.surface2)

                            // Workout selector row -> ModalBottomSheet
                            Row(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .clickable(enabled = choices.isNotEmpty()) { showWorkoutSheet = true }
                                    .padding(horizontal = 14.dp, vertical = 13.dp),
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.spacedBy(12.dp),
                            ) {
                                TrainingGlyph(TrainingIcon.LIFT, size = 20.dp, tint = colors.accent)
                                Column(modifier = Modifier.weight(1f)) {
                                    Text("Selected workout", style = MaterialTheme.typography.labelSmall, color = colors.muted)
                                    Text(
                                        text = workout?.txt("name") ?: "No workouts yet",
                                        style = MaterialTheme.typography.titleSmall,
                                        fontWeight = FontWeight.SemiBold,
                                        color = colors.text,
                                    )
                                }
                                TrainingGlyph(TrainingIcon.CHEVRON_RIGHT, size = 18.dp, tint = colors.dim)
                            }

                            HorizontalDivider(thickness = 1.dp, color = colors.surface2)

                            // Date action buttons
                            Column(
                                modifier = Modifier.fillMaxWidth().padding(14.dp),
                                verticalArrangement = Arrangement.spacedBy(8.dp),
                            ) {
                                Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                                    SignalPillButton(
                                        enabled = enabled && modifiable,
                                        modifier = Modifier.weight(1f),
                                        onClick = {
                                            perform(
                                                "Assign workout",
                                                listOf(
                                                    planWrite(
                                                        "PUT",
                                                        "/api/calendar/$date",
                                                        buildJsonObject {
                                                            put("workout_id", id)
                                                            put("expected_attempt", attempt(state, date))
                                                        },
                                                    ),
                                                ),
                                            )
                                        },
                                    ) { Text("Assign to date", fontWeight = FontWeight.Bold) }
                                    OutlinedButton(
                                        enabled = day != null && !busy && modifiable,
                                        shape = CircleShape,
                                        border = BorderStroke(1.dp, colors.surface2),
                                        modifier = Modifier.weight(1f).defaultMinSize(minHeight = 44.dp),
                                        onClick = {
                                            perform(
                                                "Rest on $date",
                                                listOf(
                                                    planWrite(
                                                        "PUT",
                                                        "/api/calendar/$date",
                                                        buildJsonObject {
                                                            put("workout_id", JsonNull)
                                                            put("expected_attempt", attempt(state, date))
                                                        },
                                                    ),
                                                ),
                                            )
                                        },
                                    ) { Text("Rest day", color = colors.accent, fontWeight = FontWeight.SemiBold) }
                                }
                                Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                                    TextButton(
                                        enabled = enabled,
                                        modifier = Modifier.weight(1f),
                                        onClick = {
                                            perform(
                                                "Add workout on $date",
                                                listOf(
                                                    planWrite(
                                                        "POST",
                                                        "/api/sessions",
                                                        buildJsonObject {
                                                            put("id", UUID.randomUUID().toString())
                                                            put("date", date)
                                                            put("workout_id", id)
                                                            put("additional", true)
                                                            put("expected_attempt", 0)
                                                            put("kind", "planned")
                                                        },
                                                    ),
                                                ),
                                            )
                                        },
                                    ) { Text("+ Add another", color = colors.accent, fontWeight = FontWeight.SemiBold) }
                                    TextButton(
                                        enabled = enabled && modifiable && reusable,
                                        modifier = Modifier.weight(1f),
                                        onClick = {
                                            val copyId = UUID.randomUUID().toString()
                                            perform(
                                                "Copy for $date",
                                                listOf(
                                                    planWrite(
                                                        "POST",
                                                        "/api/workouts",
                                                        buildJsonObject {
                                                            put("name", workout!!.txt("name")!!)
                                                            put("copy_from", id)
                                                            put("one_time_date", date)
                                                            put("id", copyId)
                                                            put("expected_plan_id", planId)
                                                            put("expected_version", version)
                                                        },
                                                    ),
                                                    planWrite(
                                                        "PUT",
                                                        "/api/calendar/$date",
                                                        buildJsonObject {
                                                            put("workout_id", copyId)
                                                            put("expected_attempt", attempt(state, date))
                                                        },
                                                    ),
                                                ),
                                            )
                                        },
                                    ) { Text("Copy for date only", color = colors.accent, fontWeight = FontWeight.SemiBold) }
                                }
                            }

                            HorizontalDivider(thickness = 1.dp, color = colors.surface2)

                            // Move to another date (native DatePickerDialog)
                            val canMove = day != null && day >= today && validDestination != null && validDestination >= today &&
                                day != validDestination && origin != null && !origin.suppressed && origin.workoutId == id &&
                                destination != null && !destination.suppressed && destination.workoutId == null &&
                                destination.status !in setOf("in_progress", "completed")
                            Row(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .clickable { showMovePicker = true }
                                    .padding(horizontal = 14.dp, vertical = 12.dp),
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.spacedBy(10.dp),
                            ) {
                                Column(modifier = Modifier.weight(1f)) {
                                    Text("Move workout to", style = MaterialTheme.typography.labelSmall, color = colors.muted)
                                    Text(formatDateLabel(toDate), style = MaterialTheme.typography.titleSmall, fontWeight = FontWeight.SemiBold, color = colors.text)
                                }
                                TextButton(
                                    enabled = enabled && reusable && modifiable && canMove,
                                    onClick = {
                                        perform(
                                            "Move to $toDate",
                                            listOf(
                                                planWrite(
                                                    "POST",
                                                    "/api/calendar/$date/move",
                                                    buildJsonObject {
                                                        put("to_date", toDate)
                                                        put("today", LocalDate.now().toString())
                                                        put("id", UUID.randomUUID().toString())
                                                        put("workout_id", id)
                                                        put("expected_plan_id", planId)
                                                        put("expected_version", version)
                                                        put("expected_from_attempt", attempt(state, date))
                                                        put("expected_to_attempt", attempt(state, toDate))
                                                    },
                                                ),
                                            ),
                                        )
                                    },
                                ) {
                                    Text("Move", fontWeight = FontWeight.Bold, color = if (enabled && reusable && modifiable && canMove) colors.accent else colors.dim)
                                }
                            }
                        }
                    }
                }

                // Section 2: Repeating week + schedule.times editing
                val week = schedule?.get("week") as? JsonObject ?: JsonObject(emptyMap())
                val extras = schedule?.get("extras") as? JsonObject ?: JsonObject(emptyMap())
                val timesMap = remember(schedule) { parseScheduleTimes(schedule) }
                Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    SectionKicker("Repeating week & reminder times", modifier = Modifier.padding(horizontal = 4.dp))
                    LookCCard(modifier = Modifier.fillMaxWidth()) {
                        Column(Modifier.fillMaxWidth()) {
                            WEEKDAY_KEYS.forEachIndexed { idx, wday ->
                                if (idx > 0) HorizontalDivider(thickness = 1.dp, color = colors.surface2)
                                val isSelectedDay = wday == selectedWeekday
                                val primaryId = week.txt(wday)
                                val extraIds = (extras[wday] as? JsonArray).orEmpty().mapNotNull { (it as? JsonPrimitive)?.contentOrNull }
                                val dayWorkouts = (listOfNotNull(primaryId) + extraIds).mapNotNull { wid ->
                                    library.find { it.txt("id") == wid }?.let { wid to (it.txt("name") ?: "Workout") }
                                }
                                val dayTimes = timesMap[wday].orEmpty()

                                Column(
                                    modifier = Modifier
                                        .fillMaxWidth()
                                        .background(if (isSelectedDay) colors.accent.copy(alpha = 0.06f) else colors.surface)
                                        .clickable { selectedWeekday = wday }
                                        .padding(horizontal = 14.dp, vertical = 11.dp),
                                    verticalArrangement = Arrangement.spacedBy(6.dp),
                                ) {
                                    Row(
                                        modifier = Modifier.fillMaxWidth(),
                                        verticalAlignment = Alignment.CenterVertically,
                                        horizontalArrangement = Arrangement.spacedBy(10.dp),
                                    ) {
                                        Text(
                                            text = weekdayShortLabel(wday).uppercase(),
                                            fontFamily = numberFace,
                                            fontSize = 12.sp,
                                            color = if (isSelectedDay) colors.signal else colors.muted,
                                            modifier = Modifier.width(34.dp),
                                        )
                                        val summary = if (dayWorkouts.isEmpty()) "Rest" else dayWorkouts.joinToString(", ") { (wid, wname) ->
                                            val t = dayTimes[wid]?.let { " (${formatClockDisplay(it)})" }.orEmpty()
                                            "$wname$t"
                                        }
                                        Text(
                                            text = summary,
                                            style = MaterialTheme.typography.bodyMedium,
                                            fontWeight = if (isSelectedDay) FontWeight.SemiBold else FontWeight.Normal,
                                            color = if (dayWorkouts.isEmpty()) colors.muted else colors.text,
                                            modifier = Modifier.weight(1f),
                                        )
                                    }

                                    // Expanded controls for the selected weekday (assign/rest/extras + reminder times)
                                    if (isSelectedDay) {
                                        Row(
                                            modifier = Modifier.fillMaxWidth(),
                                            horizontalArrangement = Arrangement.spacedBy(8.dp),
                                        ) {
                                            TextButton(
                                                enabled = !busy && reusable && id != null,
                                                onClick = {
                                                    val changed = JsonObject(week + (wday to JsonPrimitive(id)))
                                                    perform(
                                                        "Update repeating $wday",
                                                        listOf(
                                                            planWrite(
                                                                "PUT",
                                                                "/api/plan/schedule",
                                                                buildJsonObject {
                                                                    put("week", changed)
                                                                    val prior = extras[wday] as? JsonArray
                                                                    if (prior != null && JsonPrimitive(id) in prior) {
                                                                        put("extras", JsonObject(extras + (wday to JsonArray(prior - JsonPrimitive(id)))))
                                                                    }
                                                                    put("expected_plan_id", planId)
                                                                    put("expected_version", version)
                                                                },
                                                            ),
                                                        ),
                                                    )
                                                },
                                            ) { Text("Set primary", color = colors.accent, fontWeight = FontWeight.SemiBold) }
                                            TextButton(
                                                enabled = !busy,
                                                onClick = {
                                                    val changed = JsonObject(week + (wday to JsonNull))
                                                    perform(
                                                        "Rest every $wday",
                                                        listOf(
                                                            planWrite(
                                                                "PUT",
                                                                "/api/plan/schedule",
                                                                buildJsonObject {
                                                                    put("week", changed)
                                                                    put("expected_plan_id", planId)
                                                                    put("expected_version", version)
                                                                },
                                                            ),
                                                        ),
                                                    )
                                                },
                                            ) { Text("Rest", color = colors.muted) }
                                            if (reusable && id != null && primaryId != id) {
                                                val dayExtrasArr = (extras[wday] as? JsonArray).orEmpty()
                                                val included = JsonPrimitive(id) in dayExtrasArr
                                                TextButton(
                                                    enabled = !busy && (included || dayExtrasArr.size < 4),
                                                    onClick = {
                                                        val updated = if (included) dayExtrasArr.filterNot { it == JsonPrimitive(id) } else dayExtrasArr + JsonPrimitive(id)
                                                        perform(
                                                            "Update additional workouts",
                                                            listOf(
                                                                planWrite(
                                                                    "PUT",
                                                                    "/api/plan/schedule",
                                                                    buildJsonObject {
                                                                        put("week", week)
                                                                        put("extras", JsonObject(extras + (wday to JsonArray(updated))))
                                                                        put("expected_plan_id", planId)
                                                                        put("expected_version", version)
                                                                    },
                                                                ),
                                                            ),
                                                        )
                                                    },
                                                ) { Text(if (included) "Remove extra" else "+ Extra", color = colors.accent, fontWeight = FontWeight.SemiBold) }
                                            }
                                        }

                                        // Reminder time pills for workouts on this weekday
                                        if (dayWorkouts.isNotEmpty()) {
                                            Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                                                dayWorkouts.forEach { (wid, wname) ->
                                                    val currentHHMM = dayTimes[wid]
                                                    Row(
                                                        modifier = Modifier
                                                            .fillMaxWidth()
                                                            .clip(RoundedCornerShape(10.dp))
                                                            .background(colors.bg)
                                                            .clickable(enabled = !busy) {
                                                                timeEditTarget = TimeEditTarget(wday, wid, wname, currentHHMM)
                                                            }
                                                            .padding(horizontal = 12.dp, vertical = 9.dp),
                                                        horizontalArrangement = Arrangement.SpaceBetween,
                                                        verticalAlignment = Alignment.CenterVertically,
                                                    ) {
                                                        Text(
                                                            text = "Reminder · $wname",
                                                            style = MaterialTheme.typography.labelMedium,
                                                            color = colors.text,
                                                            maxLines = 1,
                                                            overflow = TextOverflow.Ellipsis,
                                                            modifier = Modifier.weight(1f),
                                                        )
                                                        Text(
                                                            text = currentHHMM?.let(::formatClockDisplay) ?: "Set time",
                                                            style = MaterialTheme.typography.labelMedium.copy(fontFeatureSettings = "tnum"),
                                                            fontWeight = FontWeight.SemiBold,
                                                            color = colors.accent,
                                                        )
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

            "Workouts" -> {
                if (selected != null) {
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        IconButton(
                            onClick = { editorWorkoutId = null },
                            modifier = Modifier.semantics { contentDescription = "Back" },
                        ) {
                            TrainingGlyph(TrainingIcon.BACK, size = 22.dp, tint = colors.text)
                        }
                        Text(
                            text = selected.txt("name") ?: "Workout",
                            style = MaterialTheme.typography.titleMedium,
                            fontWeight = FontWeight.SemiBold,
                            color = colors.text,
                        )
                    }
                    key(selected.txt("id"), version) {
                        WorkoutEditor(
                            workout = selected,
                            version = version,
                            busy = busy,
                            loadCatalog = { access.request("GET", "/api/exercises").jsonArray.filterIsInstance<JsonObject>() },
                            save = { title, op -> perform(title, listOf(op)) },
                        )
                    }
                } else {
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        SectionKicker("Library (${library.size})", modifier = Modifier.padding(horizontal = 4.dp))
                        SignalPillButton(
                            enabled = !busy,
                            onClick = { showNewWorkoutSheet = true },
                            contentPadding = PaddingValues(horizontal = 16.dp, vertical = 8.dp),
                        ) { Text("New workout", fontWeight = FontWeight.Bold) }
                    }

                    if (library.isEmpty()) {
                        LookCCard(modifier = Modifier.fillMaxWidth()) {
                            Text(
                                text = "Create your first workout to start building prescriptions and scheduling your week.",
                                style = MaterialTheme.typography.bodyMedium,
                                color = colors.muted,
                                modifier = Modifier.padding(18.dp),
                            )
                        }
                    } else {
                        LookCCard(modifier = Modifier.fillMaxWidth()) {
                            Column(Modifier.fillMaxWidth()) {
                                library.forEachIndexed { idx, row ->
                                    if (idx > 0) HorizontalDivider(thickness = 1.dp, color = colors.surface2)
                                    val exCount = row.rows("exercises").size
                                    Row(
                                        modifier = Modifier
                                            .fillMaxWidth()
                                            .clickable { editorWorkoutId = row.txt("id") }
                                            .padding(horizontal = 14.dp, vertical = 13.dp),
                                        verticalAlignment = Alignment.CenterVertically,
                                        horizontalArrangement = Arrangement.spacedBy(12.dp),
                                    ) {
                                        Box(
                                            modifier = Modifier
                                                .size(34.dp)
                                                .clip(RoundedCornerShape(9.dp))
                                                .background(colors.bg),
                                            contentAlignment = Alignment.Center,
                                        ) {
                                            val glyph = if (exCount == 0) TrainingIcon.SPORT
                                            else if (row.rows("exercises").all { it.txt("exercise_id") == "ex_outdoor_run" }) TrainingIcon.RUN
                                            else TrainingIcon.LIFT
                                            TrainingGlyph(glyph, size = 18.dp, tint = colors.accent)
                                        }
                                        Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                                            Text(
                                                text = row.txt("name") ?: "Workout",
                                                style = MaterialTheme.typography.titleSmall,
                                                fontWeight = FontWeight.SemiBold,
                                                color = colors.text,
                                            )
                                            Text(
                                                text = when (exCount) {
                                                    0 -> "Activity"
                                                    1 -> "1 exercise"
                                                    else -> "$exCount exercises"
                                                },
                                                style = MaterialTheme.typography.bodySmall,
                                                color = colors.muted,
                                            )
                                        }
                                        TrainingGlyph(TrainingIcon.CHEVRON_RIGHT, size = 18.dp, tint = colors.dim)
                                    }
                                }
                            }
                        }
                    }

                    if (dateOnlyWorkouts.isNotEmpty()) {
                        Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                            SectionKicker("Date-specific copies", modifier = Modifier.padding(horizontal = 4.dp))
                            LookCCard(modifier = Modifier.fillMaxWidth()) {
                                Column(Modifier.fillMaxWidth()) {
                                    dateOnlyWorkouts.forEachIndexed { idx, row ->
                                        if (idx > 0) HorizontalDivider(thickness = 1.dp, color = colors.surface2)
                                        Row(
                                            modifier = Modifier
                                                .fillMaxWidth()
                                                .clickable { editorWorkoutId = row.txt("id") }
                                                .padding(horizontal = 14.dp, vertical = 12.dp),
                                            verticalAlignment = Alignment.CenterVertically,
                                            horizontalArrangement = Arrangement.SpaceBetween,
                                        ) {
                                            Column(Modifier.weight(1f)) {
                                                Text(row.txt("name") ?: "Workout", style = MaterialTheme.typography.titleSmall, fontWeight = FontWeight.SemiBold, color = colors.text)
                                                row.txt("one_time_date")?.let { d ->
                                                    Text(formatDateLabel(d), style = MaterialTheme.typography.labelSmall, color = colors.muted)
                                                }
                                            }
                                            TrainingGlyph(TrainingIcon.CHEVRON_RIGHT, size = 18.dp, tint = colors.dim)
                                        }
                                    }
                                }
                            }
                        }
                    }
                }
            }

            "Block" -> {
                ProgramPanel(
                    plan = plan,
                    version = version,
                    workouts = workouts,
                    access = access,
                    busy = busy,
                    perform = { title, ops -> perform(title, ops) },
                )
            }
        }
    }
}

private data class TimeEditTarget(
    val weekday: String,
    val workoutId: String,
    val workoutName: String,
    val currentHHMM: String?,
)

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun WorkoutPickerSheet(
    items: List<JsonObject>,
    selectedId: String?,
    onDismiss: () -> Unit,
    onSelect: (String) -> Unit,
) {
    val colors = TresFortTheme.colors
    ModalBottomSheet(onDismissRequest = onDismiss, containerColor = colors.surface) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .navigationBarsPadding()
                .padding(horizontal = 20.dp)
                .padding(bottom = 24.dp),
            verticalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            Text("CHOOSE WORKOUT", fontFamily = displayFace, fontSize = 28.sp, color = colors.text)
            LazyColumn(modifier = Modifier.fillMaxWidth().heightIn(max = 360.dp)) {
                items(items, key = { it.txt("id").orEmpty() }) { row ->
                    val wid = row.txt("id") ?: return@items
                    val active = wid == selectedId
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .clickable { onSelect(wid) }
                            .padding(vertical = 12.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.SpaceBetween,
                    ) {
                        Column(Modifier.weight(1f)) {
                            Text(
                                text = row.txt("name") ?: "Workout",
                                style = MaterialTheme.typography.titleSmall,
                                fontWeight = if (active) FontWeight.Bold else FontWeight.Medium,
                                color = if (active) colors.accent else colors.text,
                            )
                            row.txt("one_time_date")?.let { d ->
                                Text("Date copy · ${formatDateLabel(d)}", style = MaterialTheme.typography.labelSmall, color = colors.muted)
                            }
                        }
                        if (active) {
                            TrainingGlyph(TrainingIcon.CHECK_CIRCLE, size = 18.dp, tint = colors.done)
                        }
                    }
                    HorizontalDivider(thickness = 1.dp, color = colors.surface2)
                }
            }
        }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun NewWorkoutSheet(
    busy: Boolean,
    onDismiss: () -> Unit,
    onCreate: (String) -> Unit,
) {
    val colors = TresFortTheme.colors
    var name by rememberSaveable { mutableStateOf("") }
    ModalBottomSheet(onDismissRequest = onDismiss, containerColor = colors.surface) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .navigationBarsPadding()
                .padding(horizontal = 20.dp)
                .padding(bottom = 24.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            Text("NEW WORKOUT", fontFamily = displayFace, fontSize = 28.sp, color = colors.text)
            OutlinedTextField(
                value = name,
                onValueChange = { name = it },
                label = { Text("Workout name") },
                singleLine = true,
                modifier = Modifier.fillMaxWidth(),
            )
            SignalPillButton(
                enabled = !busy && name.isNotBlank(),
                modifier = Modifier.fillMaxWidth().height(50.dp),
                onClick = { onCreate(name.trim()) },
            ) { Text("Create workout", fontWeight = FontWeight.Bold) }
        }
    }
}
