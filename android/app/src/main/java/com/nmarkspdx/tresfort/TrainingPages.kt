package com.nmarkspdx.tresfort

import androidx.compose.foundation.*
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.semantics.*
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import com.nmarkspdx.tresfort.core.CalendarDay
import com.nmarkspdx.tresfort.core.TrainingSnapshot
import java.time.DayOfWeek
import java.time.LocalDate
import java.time.YearMonth
import java.time.format.DateTimeFormatter
import java.time.format.FormatStyle
import java.time.format.TextStyle
import java.time.temporal.TemporalAdjusters
import java.util.Locale
import kotlinx.serialization.json.*

internal fun JsonObject.records(key: String): List<JsonObject> =
    (this[key] as? JsonArray).orEmpty().mapNotNull { it as? JsonObject }

internal data class AgendaEntry(val title: String, val label: String, val workout: JsonObject? = null, val slot: Int? = null, val canStart: Boolean = false)
internal typealias StartWorkout = (date: LocalDate, workout: JsonObject, slot: Int?) -> Unit
private fun String.words() = replace('_', ' ').replaceFirstChar { it.titlecase() }

private fun JsonObject.attribution(): String? = text("source_attribution")
    ?: "Garmin".takeIf { text("source") == "garmin" }

internal class TrainingAgenda(private val snapshot: TrainingSnapshot, private val today: LocalDate) {
    private val manualByDate = snapshot.state.records("activities").groupBy { it.text("date") }
    private val externalByDate = snapshot.state.records("external_activities").groupBy { it.text("date") }

    fun hasTraining(date: LocalDate, day: CalendarDay?): Boolean =
        date.toString() in manualByDate || (day != null && day.status !in setOf("rest", "unavailable"))

    fun dateLabel(date: LocalDate, day: CalendarDay?): String = listOfNotNull(day?.status?.words(),
        if (date.toString() in manualByDate) "Logged activity" else null).joinToString(", ").ifBlank { "No training" }

    fun entries(date: LocalDate, day: CalendarDay?): List<AgendaEntry> = buildList {
        fun addWorkout(id: String?, status: String, slot: Int?) {
            val workout = id?.let { snapshot.workoutOn(it, date) }
            if (workout == null && id == null && status !in setOf("completed", "in_progress")) return
            val exercises = workout?.records("exercises")
            val count = exercises?.size
            val label = listOfNotNull(status.words(), count?.let { if (it == 1) "1 exercise" else "$it exercises" }).joinToString(" · ")
            add(AgendaEntry(workout?.text("name") ?: "Workout", label, workout, slot, status == "in_progress" || (date == today && status == "planned")))
        }
        if (day != null && (day.workoutId != null || day.primary != null)) {
            addWorkout(day.workoutId, if (day.status == "projected") "planned" else day.status, 0)
        }
        day?.additional.orEmpty().forEach { addWorkout(it.text("workout_id"), it.text("status") ?: "planned", it.text("slot")?.toIntOrNull()) }
        day?.pendingExtras.orEmpty().forEach { addWorkout(it, "planned", null) }
        val actuals = externalByDate[date.toString()].orEmpty()
        val items = day?.items.orEmpty()
        for (item in items) {
            val actual = actuals.firstOrNull { it.text("id") == item.id }
            val attribution = actual?.attribution()
            val label = listOfNotNull(if (item.completed) "Completed" else "Planned",
                item.durationSeconds?.let { "${it / 60} min" }, attribution).joinToString(" · ")
            add(AgendaEntry(item.title?.takeIf(String::isNotBlank) ?: item.kind.words(), label))
        }
        if (date == today) {
            actuals.filter { row -> items.none { it.completed && it.id == row.text("id") } }.forEach { row ->
                add(AgendaEntry(row.text("name") ?: row.text("sport")?.words() ?: "Activity",
                    listOfNotNull("Completed", row.attribution()).joinToString(" · ")))
            }
        }
        manualByDate[date.toString()].orEmpty().forEach { row ->
            add(AgendaEntry(row.text("title") ?: row.text("type")?.words() ?: "Activity", "Logged"))
        }
    }
}

private fun emptyLabel(day: CalendarDay?) = when (day?.status) {
    "rest" -> "Rest day"
    "unavailable" -> "Away from training"
    "light" -> "Light training"
    "skipped" -> "Workout skipped"
    else -> "No training recorded"
}

@Composable internal fun TodayPage(snapshot: TrainingSnapshot, today: LocalDate, openCalendar: (LocalDate) -> Unit, startWorkout: StartWorkout, record: () -> Unit,
    pending: List<Pair<LocalDate, Int>>, resume: (LocalDate, Int) -> Unit) {
    val monday = today.with(TemporalAdjusters.previousOrSame(DayOfWeek.MONDAY))
    val days = remember(snapshot, today) { snapshot.calendar(monday, today.plusDays(28), today).associateBy { it.date } }
    val day = days[today]
    val calendarAgenda = remember(snapshot, today) { TrainingAgenda(snapshot, today) }
    val agenda = remember(calendarAgenda, day) { calendarAgenda.entries(today, day) }
    val next = agenda.firstOrNull { it.label.startsWith("In progress") || it.label.startsWith("Planned") }
    val upcoming = remember(snapshot, today) {
        days.values.asSequence().filter { it.date > today }.map { it.date to calendarAgenda.entries(it.date, it) }
            .filter { it.second.isNotEmpty() }.take(3).toList()
    }
    var details by remember(snapshot) { mutableStateOf<AgendaEntry?>(null) }
    LazyColumn(Modifier.fillMaxSize(), contentPadding = PaddingValues(start = 16.dp, end = 16.dp, bottom = 24.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp)) {
        item { Text(today.format(DateTimeFormatter.ofLocalizedDate(FormatStyle.FULL)), color = MaterialTheme.colorScheme.onSurfaceVariant) }
        item {
            Card(colors = CardDefaults.cardColors(containerColor = heroNavy, contentColor = onHero), modifier = Modifier.fillMaxWidth()) {
                Column(Modifier.fillMaxWidth().padding(20.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                    Text(if (next == null) "Today" else "Up next", style = MaterialTheme.typography.labelLarge)
                    Text(next?.title ?: if (agenda.isEmpty()) emptyLabel(day) else "Training complete",
                        fontFamily = displayFace, style = MaterialTheme.typography.headlineLarge)
                    next?.let { Text(it.label) }
                    next?.workout?.let { workout ->
                        Button(onClick = { if (next.canStart) startWorkout(today, workout, next.slot) else details = next }, colors = ButtonDefaults.buttonColors(
                            containerColor = MaterialTheme.colorScheme.secondary, contentColor = MaterialTheme.colorScheme.onSecondary)) {
                            Text(if (next.canStart) "Open workout" else "View workout")
                        }
                    }
                }
            }
        }
        item {
            OutlinedButton(onClick = record, modifier = Modifier.fillMaxWidth()) { Text("Record a run") }
        }
        if (pending.isNotEmpty()) item {
            SectionTitle("Saved workouts")
            pending.forEach { (date, slot) ->
                TextButton(onClick = { resume(date, slot) }) {
                    Text("Resume " + date.format(DateTimeFormatter.ofLocalizedDate(FormatStyle.MEDIUM)) +
                        if (slot == 0) "" else " · workout ${slot + 1}")
                }
            }
        }
        if (agenda.any { it !== next }) item {
            SectionTitle("Also today")
            Agenda(agenda.filter { it !== next }, onOpen = { details = it })
        }
        item {
            SectionTitle("This week")
            Column(Modifier.horizontalScroll(rememberScrollState())) {
                Row {
                    (0L..6L).forEach { offset ->
                        val date = monday.plusDays(offset)
                        val scheduled = days[date]
                        val desc = calendarAgenda.dateLabel(date, scheduled)
                        Column(Modifier.width(48.dp).clickable { openCalendar(date) }.semantics(mergeDescendants = true) {
                            contentDescription = "${date.format(DateTimeFormatter.ofLocalizedDate(FormatStyle.FULL))}, $desc"
                        }.padding(vertical = 8.dp), horizontalAlignment = Alignment.CenterHorizontally) {
                            Text(date.dayOfWeek.getDisplayName(TextStyle.NARROW, Locale.getDefault()), style = MaterialTheme.typography.labelSmall)
                            Text(date.dayOfMonth.toString(), fontWeight = if (date == today) FontWeight.Bold else FontWeight.Normal)
                            if (calendarAgenda.hasTraining(date, scheduled))
                                Box(Modifier.size(6.dp).clip(CircleShape).background(MaterialTheme.colorScheme.primary))
                        }
                    }
                }
            }
        }
        if (upcoming.isNotEmpty()) item {
            SectionTitle("Coming up")
            upcoming.forEach { (date, entries) ->
                ListItem(headlineContent = { Text(entries.first().title) },
                    supportingContent = { Text(date.format(DateTimeFormatter.ofLocalizedDate(FormatStyle.MEDIUM))) },
                    modifier = Modifier.clickable { openCalendar(date) })
            }
        }
    }
    details?.let { entry -> entry.workout?.let { workout ->
        WorkoutDetails(workout, close = { details = null }, start = if (entry.canStart) {{
            details = null; startWorkout(today, workout, entry.slot)
        }} else null)
    } }
}

@Composable internal fun TrainingCalendar(snapshot: TrainingSnapshot, today: LocalDate, selected: LocalDate, onDate: (LocalDate) -> Unit, startWorkout: StartWorkout) {
    val month = YearMonth.from(selected)
    val days = remember(snapshot, month, today) { snapshot.calendar(month.atDay(1), month.atEndOfMonth(), today).associateBy { it.date } }
    val day = days[selected]
    val calendarAgenda = remember(snapshot, today) { TrainingAgenda(snapshot, today) }
    var details by remember(snapshot, selected) { mutableStateOf<AgendaEntry?>(null) }
    LazyColumn(Modifier.fillMaxSize(), contentPadding = PaddingValues(start = 12.dp, end = 12.dp, bottom = 24.dp)) {
        item {
            Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.SpaceBetween) {
                TextButton(onClick = { onDate(selected.minusMonths(1)) }, modifier = Modifier.semantics { contentDescription = "Previous month" }) { Text("‹") }
                Text(month.format(DateTimeFormatter.ofPattern("MMMM yyyy")), style = MaterialTheme.typography.titleMedium)
                TextButton(onClick = { onDate(selected.plusMonths(1)) }, modifier = Modifier.semantics { contentDescription = "Next month" }) { Text("›") }
            }
            Row {
                DayOfWeek.values().forEach { Text(it.getDisplayName(TextStyle.NARROW, Locale.getDefault()),
                    modifier = Modifier.weight(1f), textAlign = TextAlign.Center, style = MaterialTheme.typography.labelMedium) }
            }
            val offset = month.atDay(1).dayOfWeek.value - 1
            val weeks = (offset + month.lengthOfMonth() + 6) / 7
            (0 until weeks).forEach { week ->
                Row(Modifier.fillMaxWidth()) {
                    (0 until 7).forEach { col ->
                        val number = week * 7 + col - offset + 1
                        if (number !in 1..month.lengthOfMonth()) Spacer(Modifier.weight(1f))
                        else {
                            val date = month.atDay(number)
                            val cell = days[date]
                            val isSelected = date == selected
                            Column(Modifier.weight(1f).heightIn(min = 48.dp).clip(MaterialTheme.shapes.medium)
                                .background(if (date == selected) MaterialTheme.colorScheme.secondaryContainer else MaterialTheme.colorScheme.background)
                                .clickable { onDate(date) }.clearAndSetSemantics {
                                    contentDescription = date.format(DateTimeFormatter.ofLocalizedDate(FormatStyle.FULL)) + ", " + calendarAgenda.dateLabel(date, cell)
                                    this.selected = isSelected
                                    onClick { onDate(date); true }
                                }.padding(vertical = 6.dp), horizontalAlignment = Alignment.CenterHorizontally) {
                                val ink = if (date == selected) MaterialTheme.colorScheme.onSecondaryContainer else MaterialTheme.colorScheme.onBackground
                                Text(number.toString(), color = ink, fontWeight = if (date == today) FontWeight.Bold else FontWeight.Normal)
                                if (calendarAgenda.hasTraining(date, cell)) Box(Modifier.size(5.dp).clip(CircleShape).background(ink))
                            }
                        }
                    }
                }
            }
            SectionTitle(selected.format(DateTimeFormatter.ofLocalizedDate(FormatStyle.FULL)))
            val entries = calendarAgenda.entries(selected, day)
            if (entries.isEmpty()) Text(emptyLabel(day), Modifier.padding(12.dp))
            else Agenda(entries) { details = it }
        }
    }
    details?.let { entry -> entry.workout?.let { workout ->
        WorkoutDetails(workout, close = { details = null }, start = if (entry.canStart) {{
            details = null; startWorkout(selected, workout, entry.slot)
        }} else null)
    } }
}

@Composable private fun SectionTitle(title: String) {
    Text(title, fontFamily = displayFace, style = MaterialTheme.typography.headlineSmall,
        modifier = Modifier.padding(vertical = 8.dp).semantics { heading() })
}

@Composable private fun Agenda(entries: List<AgendaEntry>, onOpen: (AgendaEntry) -> Unit) {
    entries.forEach { entry ->
        ListItem(headlineContent = { Text(entry.title) }, supportingContent = { Text(entry.label) },
            modifier = entry.workout?.let { Modifier.clickable { onOpen(entry) } } ?: Modifier)
    }
}

@Composable private fun WorkoutDetails(workout: JsonObject, close: () -> Unit, start: (() -> Unit)?) {
    val slots = workout.records("exercises")
    AlertDialog(onDismissRequest = close, title = { Text(workout.text("name") ?: "Workout", fontFamily = displayFace) },
        text = {
            Column(Modifier.verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(12.dp)) {
                workout.text("notes")?.takeIf { it.isNotBlank() }?.let { Text(it) }
                if (slots.isEmpty()) Text("No exercises in this workout yet.")
                slots.forEach { slot ->
                    Column {
                        Text(slot.text("exercise_name") ?: "Exercise", fontWeight = FontWeight.SemiBold)
                        val reps = slot.text("target_reps_max")?.let { "${slot.text("target_reps")}–$it reps" } ?: slot.text("target_reps")?.let { "$it reps" }
                        val target = slot.text("target_duration_s")?.let { "$it sec" } ?: reps
                        val summary = listOfNotNull(slot.text("target_sets")?.let { "$it sets" }, target,
                            slot.text("target_weight")?.let { "$it ${slot.text("target_weight_unit") ?: "lb"}" },
                            if (slot.text("is_warmup") == "1") "Warm-up" else null)
                        Text(summary.joinToString(" · "), style = MaterialTheme.typography.bodyMedium)
                    }
                }
            }
        },
        confirmButton = { if (start != null) TextButton(onClick = start) { Text("Open workout") }
            else TextButton(onClick = close) { Text("Done") } },
        dismissButton = { if (start != null) TextButton(onClick = close) { Text("Close") } })
}
