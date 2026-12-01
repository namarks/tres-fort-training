package com.nmarkspdx.tresfort

import com.nmarkspdx.tresfort.core.CalendarDay
import com.nmarkspdx.tresfort.core.PlanRules
import com.nmarkspdx.tresfort.core.Sports
import com.nmarkspdx.tresfort.core.TrainingSnapshot
import com.nmarkspdx.tresfort.recorder.expandedSteps
import java.time.DayOfWeek
import java.time.LocalDate
import java.time.LocalTime
import java.time.format.DateTimeFormatter
import java.time.format.FormatStyle
import java.time.temporal.TemporalAdjusters
import java.util.Locale
import kotlin.math.roundToInt
import kotlinx.serialization.json.*

internal enum class WorkoutKind { LIFT, RUN, ACTIVITY }

internal enum class TodayRowAction(val label: String?) {
    START("Start"),
    CONTINUE("Continue"),
    RECORD("Record"),
    LOG("Log"),
    NONE(null),
}

internal enum class WeekFortState { TRAINED, PLANNED, REST }

internal data class WeekFortDay(
    val date: LocalDate,
    val state: WeekFortState,
    val isToday: Boolean,
)

internal data class AgendaEntry(
    val id: String,
    val title: String,
    val label: String,
    val status: String,
    val kind: WorkoutKind,
    val workout: JsonObject? = null,
    val slot: Int? = null,
    val primary: Boolean = false,
    val scheduledMinutes: Int? = null,
    val action: TodayRowAction = TodayRowAction.NONE,
    val attribution: String? = null,
    val activityId: String? = null,
    val sportKey: String? = null,
) {
    val isDone: Boolean get() = status == "completed" || status == "logged"
    val isOpen: Boolean get() = status == "in_progress" || status == "planned"
    val canStart: Boolean get() = action != TodayRowAction.NONE
}

internal data class DoneActivityEntry(
    val id: String,
    val title: String,
    val detail: String,
    val attribution: String?,
    val kind: WorkoutKind,
)

internal data class TodayViewModel(
    val day: CalendarDay?,
    val rows: List<AgendaEntry>,
    val nextId: String?,
    val doneActivities: List<DoneActivityEntry>,
    val weekDays: List<WeekFortDay>,
    val weekSummary: String,
    val upcoming: List<UpcomingDay>,
)

internal data class UpcomingLine(
    val title: String,
    val detail: String?,
    val kind: WorkoutKind,
)

internal data class UpcomingDay(
    val date: LocalDate,
    val lines: List<UpcomingLine>,
)

private val trailingSports = setOf("run", "ride", "swim", "walk", "hike")

internal fun JsonObject.records(key: String): List<JsonObject> =
    (this[key] as? JsonArray).orEmpty().mapNotNull { it as? JsonObject }

private fun JsonObject.obj(key: String): JsonObject? = this[key] as? JsonObject
private fun JsonObject.num(key: String): Double? = (this[key] as? JsonPrimitive)?.doubleOrNull
private fun JsonObject.int(key: String): Int? = (this[key] as? JsonPrimitive)?.intOrNull

private fun String.words() = replace('_', ' ').replaceFirstChar { it.titlecase() }

internal fun workoutKind(workout: JsonObject): WorkoutKind {
    val exercises = workout.records("exercises")
    if (exercises.isEmpty()) return WorkoutKind.ACTIVITY
    if (exercises.all { it.text("exercise_id") == "ex_outdoor_run" }) return WorkoutKind.RUN
    return WorkoutKind.LIFT
}

/** Matches ios/TresFort/WorkoutLibrary.swift PlannedActivity.sport(named:). */
internal fun sportForActivityName(name: String): String? {
    val key = name.trim().lowercase(Locale.ROOT)
    if (key.isEmpty()) return null
    Sports.labels.entries.firstOrNull { (id, label) ->
        id == key || label.lowercase(Locale.ROOT) == key
    }?.let { return it.key }
    val words = key.split(Regex("\\s+"))
    if (words.size > 1 && words.last() in trailingSports) return words.last()
    return null
}

internal fun parseScheduleMinutes(hhmm: String?): Int? {
    if (hhmm == null) return null
    val parts = hhmm.split(':')
    if (parts.size != 2 || parts[0].length != 2 || parts[1].length != 2) return null
    val hour = parts[0].toIntOrNull() ?: return null
    val minute = parts[1].toIntOrNull() ?: return null
    return if (hour in 0..23 && minute in 0..59) hour * 60 + minute else null
}

internal fun formatScheduleTime(minutes: Int, locale: Locale = Locale.getDefault()): String =
    LocalTime.of(minutes / 60, minutes % 60)
        .format(DateTimeFormatter.ofLocalizedTime(FormatStyle.SHORT).withLocale(locale))

internal fun workoutAttribution(row: JsonObject): String? {
    row.text("source_attribution")?.takeIf { it.isNotBlank() }?.let { return it }
    val source = row.text("source")
    if (source != "garmin" && source != "intervals") return null
    val raw = row.text("raw")?.let { runCatching { Json.parseToJsonElement(it) as? JsonObject }.getOrNull() }
    val device = raw?.text("device_name") ?: return "Garmin".takeIf { source == "garmin" }
    val brand = device.indexOf("garmin", ignoreCase = true)
    if (brand < 0 && source != "garmin") return null
    val suffix = if (brand < 0) device else device.substring(brand + 6)
    val model = suffix.trim()
    return if (suffix.any { it.isISOControl() } || !model.matches(Regex("[\\p{L}\\p{N} .()+/®™_-]{1,80}"))) {
        "Garmin"
    } else "Garmin $model"
}

private fun matchesName(workoutName: String, candidate: String?): Boolean {
    val key = workoutName.trim().lowercase(Locale.ROOT)
    val other = candidate?.trim()?.lowercase(Locale.ROOT).orEmpty()
    return key.isNotEmpty() && other == key
}

private fun matchesSport(sportId: String?, row: JsonObject, external: Boolean): Boolean {
    if (sportId == null) return false
    val rowSport = if (external) (row.text("sport") ?: row.text("kind"))?.lowercase(Locale.ROOT)
    else row.text("type")?.trim()?.lowercase(Locale.ROOT)
    return rowSport == sportId
}

/**
 * Returns local offline workout checkpoints that are NOT already represented by an
 * actionable lifting row on Today (so today's unmatched checkpoints remain recoverable
 * even if the workout was cleared, archived, or replaced remotely).
 */
internal fun unrepresentedPendingCheckpoints(
    pending: List<Pair<LocalDate, Int>>,
    today: LocalDate,
    rows: List<AgendaEntry>,
): List<Pair<LocalDate, Int>> {
    val representedTodaySlots = rows
        .filter { it.kind == WorkoutKind.LIFT && it.canStart && it.slot != null }
        .mapNotNull { it.slot }
        .toSet()
    return pending.filter { (date, slot) -> date != today || slot !in representedTodaySlots }
}

private fun isExternalRun(row: JsonObject): Boolean {
    val sport = (row.text("sport") ?: row.text("kind"))?.lowercase(Locale.ROOT)
    return sport == "run"
}

private fun formatMinutesLabel(seconds: Long): String {
    val mins = (seconds / 60).coerceAtLeast(1)
    return if (mins >= 60) "${mins / 60}h ${mins % 60}m" else "$mins min"
}

private fun formatExternalDetails(row: JsonObject, locale: Locale = Locale.getDefault()): String {
    val parts = buildList {
        row.num("distance_m")?.takeIf { it > 0 }?.let {
            add(String.format(locale, "%.1f km", it / 1000.0))
        }
        val seconds = row.num("moving_time_sec") ?: row.num("elapsed_time_sec")
        seconds?.takeIf { it >= 60 }?.let { add(formatMinutesLabel(it.toLong())) }
    }
    return if (parts.isEmpty()) "Done" else "Done · ${parts.joinToString(" · ")}"
}

private fun formatManualDetails(row: JsonObject): String {
    val mins = row.num("duration_minutes")?.roundToInt()
        ?: row.num("duration_s")?.let { (it / 60).roundToInt() }
    return if (mins != null && mins > 0) "Done · $mins min" else "Logged"
}

internal fun runWorkoutSummary(workout: JsonObject): String {
    val slot = workout.records("exercises").firstOrNull { it.text("exercise_id") == "ex_outdoor_run" }
        ?: return "Run"
    val steps = runCatching { expandedSteps(slot["run_steps"]) }.getOrDefault(emptyList())
    if (steps.isNotEmpty()) {
        val totalSeconds = steps.mapNotNull { it.duration }.sum()
        val totalMeters = steps.mapNotNull { it.distance }.sum()
        val parts = buildList {
            if (totalSeconds > 0 && steps.all { it.duration != null }) add(formatMinutesLabel(totalSeconds.toLong()))
            else if (totalMeters > 0 && steps.all { it.distance != null }) {
                add(if (totalMeters >= 1000) String.format(Locale.getDefault(), "%.1f km", totalMeters / 1000.0) else "${totalMeters.roundToInt()} m")
            }
            add(if (steps.size == 1) "1 step" else "${steps.size} steps")
        }
        return parts.joinToString(" · ")
    }
    val seconds = slot.num("target_duration_s")?.toLong()
    return if (seconds != null && seconds > 0) formatMinutesLabel(seconds) else "Run at your own pace"
}

internal fun workoutSummary(workout: JsonObject): String = when (workoutKind(workout)) {
    WorkoutKind.ACTIVITY -> "Activity"
    WorkoutKind.RUN -> runWorkoutSummary(workout)
    WorkoutKind.LIFT -> {
        val names = workout.records("exercises").mapNotNull { it.text("exercise_name")?.trim()?.takeIf(String::isNotEmpty) }
        val count = workout.records("exercises").size
        if (count == 0) "No exercises yet"
        else {
            val countText = if (count == 1) "1 exercise" else "$count exercises"
            if (names.isEmpty()) countText
            else {
                val head = names.take(3).joinToString(", ")
                val tail = if (names.size > 3) " +${names.size - 3}" else ""
                "$countText · $head$tail"
            }
        }
    }
}

internal fun weekFortSummary(days: List<WeekFortDay>): String {
    val trained = days.count { it.state == WeekFortState.TRAINED }
    val planned = days.count { it.state == WeekFortState.PLANNED }
    return when {
        trained == 0 && planned == 0 -> "Rest week"
        trained == 0 -> "$planned planned"
        planned == 0 -> "$trained done"
        else -> "$trained of ${trained + planned} done"
    }
}

internal class TrainingAgenda(
    private val snapshot: TrainingSnapshot,
    private val today: LocalDate,
    private val locale: Locale = Locale.getDefault(),
) {
    private val manualByDate = snapshot.state.records("activities")
        .filter { it["deleted_at"] == null || it["deleted_at"] == JsonNull }
        .groupBy { it.text("date") }

    private val externalByDate = snapshot.state.records("external_activities")
        .filter {
            (it["deleted_at"] == null || it["deleted_at"] == JsonNull) &&
                (it.int("canonical") ?: 1) != 0
        }
        .groupBy { it.text("date") }

    private val setCountsBySessionId: Map<String, Int> = snapshot.state.records("sets")
        .filter { it["deleted_at"] == null || it["deleted_at"] == JsonNull }
        .groupingBy { it.text("session_id").orEmpty() }
        .eachCount()

    private val scheduleTimes: JsonObject? = snapshot.plan?.obj("schedule")?.obj("times")
        ?: snapshot.plan?.obj("meta")?.obj("schedule")?.obj("times")
        ?: snapshot.plan?.text("meta")?.let { raw ->
            runCatching { Json.parseToJsonElement(raw).jsonObject.obj("schedule")?.obj("times") }.getOrNull()
        }

    private fun scheduledMinutes(workoutId: String?, date: LocalDate): Int? {
        if (workoutId == null) return null
        val weekday = PlanRules.weekday(date)
        return parseScheduleMinutes(scheduleTimes?.obj(weekday)?.text(workoutId))
    }

    fun hasTraining(date: LocalDate, day: CalendarDay?): Boolean =
        date.toString() in manualByDate ||
            (day?.suppressed != true && date.toString() in externalByDate) ||
            (day != null && day.status !in setOf("rest", "unavailable", "skipped"))

    fun weekState(date: LocalDate, day: CalendarDay?): WeekFortState {
        val key = date.toString()
        val suppressed = day?.suppressed == true
        val sessions = listOfNotNull(day?.primary) + day?.additional.orEmpty()
        val hasCompletedSession = day?.status == "completed" ||
            sessions.any { it.text("status") == "completed" }
        val hasLoggedInProgress = sessions.any { session ->
            session.text("status") == "in_progress" && (setCountsBySessionId[session.text("id").orEmpty()] ?: 0) > 0
        }
        if (hasCompletedSession || hasLoggedInProgress) return WeekFortState.TRAINED
        val hasActivity = !suppressed && (!externalByDate[key].isNullOrEmpty() || !manualByDate[key].isNullOrEmpty())
        if (hasActivity) return WeekFortState.TRAINED
        if (day != null && day.status in setOf("planned", "projected", "in_progress")) return WeekFortState.PLANNED
        if (day != null && (day.additional.any { it.text("status") in setOf("planned", "in_progress") } ||
                day.pendingExtras.isNotEmpty())) return WeekFortState.PLANNED
        if (!suppressed && day != null && day.items.any { !it.completed }) return WeekFortState.PLANNED
        return WeekFortState.REST
    }

    fun dateLabel(date: LocalDate, day: CalendarDay?): String {
        val parts = buildList {
            day?.status?.let { add(it.words()) }
            if (date.toString() in manualByDate) add("Logged activity")
            else if (day?.suppressed != true && date.toString() in externalByDate && day?.status != "completed") {
                add("Completed activity")
            }
        }
        return parts.joinToString(", ").ifBlank { "No training" }
    }

    /** Full Look C model for Today, including folded runs/activities, week towers, and upcoming days. */
    fun buildToday(pendingTodaySlots: Set<Int> = emptySet()): TodayViewModel {
        val monday = today.with(TemporalAdjusters.previousOrSame(DayOfWeek.MONDAY))
        val days = snapshot.calendar(monday, today.plusDays(28), today).associateBy { it.date }
        val day = days[today]
        val (rows, done) = todayRowsAndDone(day, pendingTodaySlots)
        val nextId = (rows.firstOrNull { it.status == "in_progress" }
            ?: rows.firstOrNull { it.status == "planned" })?.id
        val weekDays = (0L..6L).map { offset ->
            val d = monday.plusDays(offset)
            WeekFortDay(d, weekState(d, days[d]), d == today)
        }
        val upcoming = buildUpcoming(days)
        return TodayViewModel(
            day = day,
            rows = rows,
            nextId = nextId,
            doneActivities = done,
            weekDays = weekDays,
            weekSummary = weekFortSummary(weekDays),
            upcoming = upcoming,
        )
    }

    private fun todayRowsAndDone(
        day: CalendarDay?,
        pendingTodaySlots: Set<Int>,
    ): Pair<List<AgendaEntry>, List<DoneActivityEntry>> {
        val key = today.toString()
        val synced = if (day?.suppressed == true) emptyList() else externalByDate[key].orEmpty()
        val manual = manualByDate[key].orEmpty()
        val claimedExternal = mutableSetOf<String>()
        val claimedManual = mutableSetOf<String>()
        val timedWorkoutIds = mutableSetOf<String>()

        data class WorkoutRowDraft(
            val rowId: String,
            val sessionId: String?,
            val workout: JsonObject?,
            val kind: WorkoutKind,
            val title: String,
            val slot: Int?,
            val isPrimary: Boolean,
            val scheduledMinutes: Int?,
            var status: String,
            var attribution: String? = null,
            var matchedDetail: String? = null,
            var matchedActivityId: String? = null,
            var matched: Boolean = false,
        )

        val drafts = mutableListOf<WorkoutRowDraft>()

        fun addDraft(
            rowId: String,
            sessionId: String?,
            workoutId: String?,
            rawStatus: String,
            slot: Int?,
            isPrimary: Boolean,
            freestyle: Boolean = false,
        ) {
            val workout = workoutId?.let { snapshot.workoutOn(it, today) }
            if (workout == null && workoutId == null && rawStatus !in setOf("completed", "in_progress")) return
            val kind = if (freestyle) WorkoutKind.LIFT else workout?.let(::workoutKind) ?: WorkoutKind.LIFT
            val title = if (freestyle) "Freestyle" else workout?.text("name") ?: "Workout"
            val minutes = workoutId?.takeIf { timedWorkoutIds.add(it) }?.let { scheduledMinutes(it, today) }

            var status = if (rawStatus == "projected") "planned" else rawStatus
            if (slot != null && slot in pendingTodaySlots && status !in setOf("completed", "skipped")) {
                status = "in_progress"
            }

            drafts += WorkoutRowDraft(
                rowId = rowId,
                sessionId = sessionId,
                workout = workout,
                kind = kind,
                title = title,
                slot = slot,
                isPrimary = isPrimary,
                scheduledMinutes = minutes,
                status = status,
                matchedActivityId = if (status == "completed" && sessionId != null) "session:$sessionId" else null,
            )
        }

        if (day != null && (day.workoutId != null || day.primary != null) && day.status != "rest") {
            val primaryStatus = if (day.status == "projected") "planned" else day.status
            if (!(primaryStatus == "skipped" && day.workoutId == null)) {
                val primaryId = day.primary?.text("id")
                addDraft(
                    rowId = primaryId?.let { "session:$it" } ?: "primary",
                    sessionId = primaryId,
                    workoutId = day.workoutId,
                    rawStatus = primaryStatus,
                    slot = 0,
                    isPrimary = true,
                    freestyle = day.primary?.text("kind") == "freestyle",
                )
            }
        }
        day?.additional.orEmpty().forEach { session ->
            val slot = session.int("slot")
            val sid = session.text("id")
            addDraft(
                rowId = "session:${sid ?: slot}",
                sessionId = sid,
                workoutId = session.text("workout_id"),
                rawStatus = session.text("status") ?: "planned",
                slot = slot,
                isPrimary = false,
                freestyle = session.text("kind") == "freestyle",
            )
        }
        day?.pendingExtras.orEmpty().forEach { extraId ->
            addDraft(
                rowId = "extra:$extraId",
                sessionId = null,
                workoutId = extraId,
                rawStatus = "planned",
                slot = null,
                isPrimary = false,
            )
        }

        fun bindRunMatch(draft: WorkoutRowDraft, row: JsonObject) {
            draft.matched = true
            draft.status = "completed"
            row.text("id")?.let {
                claimedExternal.add(it)
                draft.matchedActivityId = it
            }
            draft.attribution = workoutAttribution(row)
            draft.matchedDetail = formatExternalDetails(row, locale)
        }

        fun bindActivityMatch(draft: WorkoutRowDraft, matchedExt: List<JsonObject>, matchedMan: List<JsonObject>) {
            draft.matched = true
            draft.status = "logged"
            matchedExt.forEach { it.text("id")?.let(claimedExternal::add) }
            matchedMan.forEach { it.text("id")?.let(claimedManual::add) }
            val leadExt = matchedExt.firstOrNull()
            draft.attribution = leadExt?.let(::workoutAttribution)
            draft.matchedDetail = leadExt?.let { formatExternalDetails(it, locale) }
                ?: matchedMan.firstOrNull()?.let(::formatManualDetails)
            draft.matchedActivityId = leadExt?.text("id") ?: matchedMan.firstOrNull()?.text("id")
        }

        // Pass 1: exact name/title matches first so ordering in external_activities cannot swap named runs/activities.
        drafts.forEach { draft ->
            if (draft.status == "skipped" || draft.workout == null) return@forEach
            when (draft.kind) {
                WorkoutKind.RUN -> {
                    val namedRun = synced.firstOrNull { row ->
                        val id = row.text("id")
                        id != null && id !in claimedExternal && isExternalRun(row) &&
                            matchesName(draft.title, row.text("name"))
                    }
                    if (namedRun != null) bindRunMatch(draft, namedRun)
                }
                WorkoutKind.ACTIVITY -> {
                    val namedExt = synced.filter { row ->
                        val id = row.text("id")
                        id != null && id !in claimedExternal && matchesName(draft.title, row.text("name"))
                    }
                    val namedMan = manual.filter { row ->
                        val id = row.text("id")
                        id != null && id !in claimedManual && matchesName(draft.title, row.text("title"))
                    }
                    if (namedExt.isNotEmpty() || namedMan.isNotEmpty()) {
                        bindActivityMatch(draft, namedExt, namedMan)
                    }
                }
                WorkoutKind.LIFT -> Unit
            }
        }

        // Pass 2: sport / arbitrary-run fallback for remaining unmatched planned rows.
        drafts.forEachIndexed { idx, draft ->
            if (draft.matched || draft.status == "skipped" || draft.workout == null) return@forEachIndexed
            when (draft.kind) {
                WorkoutKind.RUN -> {
                    val fallbackRun = synced.firstOrNull { row ->
                        val id = row.text("id")
                        id != null && id !in claimedExternal && isExternalRun(row)
                    }
                    if (fallbackRun != null) bindRunMatch(draft, fallbackRun)
                }
                WorkoutKind.ACTIVITY -> {
                    val sportId = sportForActivityName(draft.title) ?: return@forEachIndexed
                    val hasLaterSiblingWithSameSport = drafts.drop(idx + 1).any { other ->
                        !other.matched && other.status != "skipped" && other.workout != null &&
                            ((other.kind == WorkoutKind.RUN && sportId == "run") ||
                                (other.kind == WorkoutKind.ACTIVITY && sportForActivityName(other.title) == sportId))
                    }
                    val extMatches = synced.filter { row ->
                        val id = row.text("id")
                        id != null && id !in claimedExternal && matchesSport(sportId, row, external = true)
                    }
                    val manMatches = manual.filter { row ->
                        val id = row.text("id")
                        id != null && id !in claimedManual && matchesSport(sportId, row, external = false)
                    }
                    if (hasLaterSiblingWithSameSport) {
                        val oneExt = extMatches.take(1)
                        val oneMan = if (oneExt.isEmpty()) manMatches.take(1) else emptyList()
                        if (oneExt.isNotEmpty() || oneMan.isNotEmpty()) bindActivityMatch(draft, oneExt, oneMan)
                    } else if (extMatches.isNotEmpty() || manMatches.isNotEmpty()) {
                        bindActivityMatch(draft, extMatches, manMatches)
                    }
                }
                WorkoutKind.LIFT -> Unit
            }
        }

        val built = drafts.map { draft ->
            val action = when {
                draft.status in setOf("completed", "logged", "skipped") -> TodayRowAction.NONE
                draft.status == "in_progress" -> if (draft.kind == WorkoutKind.RUN) TodayRowAction.RECORD else TodayRowAction.CONTINUE
                draft.kind == WorkoutKind.RUN -> TodayRowAction.RECORD
                draft.kind == WorkoutKind.ACTIVITY -> if (sportForActivityName(draft.title) == "run") TodayRowAction.RECORD else TodayRowAction.LOG
                else -> TodayRowAction.START
            }

            val detail = when (draft.status) {
                "completed" -> draft.matchedDetail ?: run {
                    val count = draft.workout?.records("exercises")?.size ?: 0
                    if (draft.kind == WorkoutKind.LIFT && count > 0) {
                        "Done · ${if (count == 1) "1 exercise" else "$count exercises"}"
                    } else "Done"
                }
                "logged" -> draft.matchedDetail ?: "Logged"
                "skipped" -> "Not today"
                "in_progress" -> draft.workout?.let { "In progress · ${workoutSummary(it)}" } ?: "In progress"
                else -> draft.workout?.let(::workoutSummary) ?: "Planned"
            }

            AgendaEntry(
                id = draft.rowId,
                title = draft.title,
                label = detail,
                status = draft.status,
                kind = draft.kind,
                workout = draft.workout,
                slot = draft.slot,
                primary = draft.isPrimary,
                scheduledMinutes = draft.scheduledMinutes,
                action = action,
                attribution = draft.attribution,
                activityId = draft.matchedActivityId,
                sportKey = when (draft.kind) {
                    WorkoutKind.RUN -> "run"
                    WorkoutKind.ACTIVITY -> sportForActivityName(draft.title)
                    WorkoutKind.LIFT -> null
                },
            )
        }.toMutableList()

        // Planned external events (e.g. intervals.icu rides/runs) today
        day?.items.orEmpty().filter { !it.completed }.forEach { item ->
            val kind = if (item.kind == "run") WorkoutKind.RUN else WorkoutKind.ACTIVITY
            val detail = listOfNotNull(
                "Planned",
                item.durationSeconds?.takeIf { it >= 60 }?.let(::formatMinutesLabel),
            ).joinToString(" · ")
            built += AgendaEntry(
                id = "event:${item.id}",
                title = item.title?.takeIf(String::isNotBlank) ?: item.kind.words(),
                label = detail,
                status = "planned",
                kind = kind,
                action = if (kind == WorkoutKind.RUN) TodayRowAction.RECORD else TodayRowAction.LOG,
                sportKey = item.kind,
            )
        }

        val ordered = built.withIndex()
            .sortedWith(compareBy<IndexedValue<AgendaEntry>> { it.value.scheduledMinutes ?: Int.MAX_VALUE }.thenBy { it.index })
            .map { it.value }

        val done = buildList {
            synced.filter { it.text("id") !in claimedExternal }.forEach { row ->
                val id = row.text("id") ?: return@forEach
                val sport = row.text("sport") ?: row.text("kind") ?: "other"
                val title = row.text("name")?.takeIf(String::isNotBlank)
                    ?: Sports.labels[sport]
                    ?: sport.words()
                add(
                    DoneActivityEntry(
                        id = id,
                        title = title,
                        detail = formatExternalDetails(row, locale),
                        attribution = workoutAttribution(row),
                        kind = if (sport == "run") WorkoutKind.RUN else WorkoutKind.ACTIVITY,
                    )
                )
            }
            manual.filter { it.text("id") !in claimedManual }.forEach { row ->
                val id = row.text("id") ?: return@forEach
                val sport = row.text("type") ?: "other"
                val title = row.text("title")?.takeIf(String::isNotBlank)
                    ?: Sports.labels[sport]
                    ?: sport.words()
                add(
                    DoneActivityEntry(
                        id = id,
                        title = title,
                        detail = formatManualDetails(row),
                        attribution = null,
                        kind = if (sport == "run") WorkoutKind.RUN else WorkoutKind.ACTIVITY,
                    )
                )
            }
        }
        return ordered to done
    }

    private fun buildUpcoming(days: Map<LocalDate, CalendarDay>): List<UpcomingDay> {
        return days.values
            .asSequence()
            .filter { it.date > today }
            .sortedBy { it.date }
            .mapNotNull { cell ->
                val lines = buildList {
                    if (cell.status !in setOf("skipped", "unavailable")) {
                        cell.workoutId?.let { id ->
                            val workout = snapshot.workoutOn(id, cell.date)
                            val title = workout?.text("name") ?: "Workout"
                            val kind = workout?.let(::workoutKind) ?: WorkoutKind.LIFT
                            val detail = workout?.takeIf { kind != WorkoutKind.ACTIVITY }?.let(::workoutSummary)
                            add(UpcomingLine(title, detail, kind))
                        }
                    }
                    cell.additional.filter { it.text("status") != "skipped" }.forEach { session ->
                        val freestyle = session.text("kind") == "freestyle"
                        val workout = session.text("workout_id")?.let { snapshot.workoutOn(it, cell.date) }
                        val title = if (freestyle) "Freestyle" else workout?.text("name") ?: "Workout"
                        add(UpcomingLine(title, null, if (freestyle) WorkoutKind.LIFT else workout?.let(::workoutKind) ?: WorkoutKind.LIFT))
                    }
                    cell.pendingExtras.forEach { extraId ->
                        val workout = snapshot.workoutOn(extraId, cell.date)
                        val title = workout?.text("name") ?: return@forEach
                        add(UpcomingLine(title, null, workoutKind(workout)))
                    }
                    cell.items.filter { !it.completed }.forEach { item ->
                        val duration = item.durationSeconds?.takeIf { it >= 60 }?.let(::formatMinutesLabel)
                        val title = listOfNotNull(item.title?.takeIf(String::isNotBlank) ?: item.kind.words(), duration)
                            .joinToString(" · ")
                        add(UpcomingLine(title, null, if (item.kind == "run") WorkoutKind.RUN else WorkoutKind.ACTIVITY))
                    }
                }
                if (lines.isEmpty()) null else UpcomingDay(cell.date, lines)
            }
            .take(4)
            .toList()
    }

    /** Agenda entries for any date in Calendar (past, today, or future). */
    fun entries(date: LocalDate, day: CalendarDay?, pendingTodaySlots: Set<Int> = emptySet()): List<AgendaEntry> {
        if (date == today) {
            val (rows, done) = todayRowsAndDone(day, pendingTodaySlots)
            return rows + done.map {
                AgendaEntry(
                    id = "done:${it.id}",
                    title = it.title,
                    label = listOfNotNull(it.detail, it.attribution).joinToString(" · "),
                    status = "completed",
                    kind = it.kind,
                    attribution = it.attribution,
                    activityId = it.id,
                )
            }
        }
        val key = date.toString()
        val synced = if (day?.suppressed == true) emptyList() else externalByDate[key].orEmpty()
        val manual = manualByDate[key].orEmpty()
        return buildList {
            fun addWorkout(
                rowId: String,
                sessionId: String?,
                id: String?,
                rawStatus: String,
                slot: Int?,
                isPrimary: Boolean,
                freestyle: Boolean = false,
            ) {
                val workout = id?.let { snapshot.workoutOn(it, date) }
                if (workout == null && id == null && rawStatus !in setOf("completed", "in_progress")) return
                val status = if (rawStatus == "projected") "planned" else rawStatus
                val kind = if (freestyle) WorkoutKind.LIFT else workout?.let(::workoutKind) ?: WorkoutKind.LIFT
                val count = workout?.records("exercises")?.size
                val label = listOfNotNull(
                    if (status == "skipped") "Not today" else status.words(),
                    count?.takeIf { it > 0 && kind == WorkoutKind.LIFT }?.let { if (it == 1) "1 exercise" else "$it exercises" },
                    if (kind == WorkoutKind.RUN && workout != null) runWorkoutSummary(workout) else null,
                ).joinToString(" · ")
                val action = if (status == "in_progress") {
                    if (kind == WorkoutKind.RUN) TodayRowAction.RECORD else TodayRowAction.CONTINUE
                } else TodayRowAction.NONE
                add(
                    AgendaEntry(
                        id = rowId,
                        title = if (freestyle) "Freestyle" else workout?.text("name") ?: "Workout",
                        label = label,
                        status = status,
                        kind = kind,
                        workout = workout,
                        slot = slot,
                        primary = isPrimary,
                        scheduledMinutes = scheduledMinutes(id, date),
                        action = action,
                        activityId = if (status == "completed" && sessionId != null) "session:$sessionId" else null,
                    )
                )
            }
            if (day != null && (day.workoutId != null || day.primary != null) && day.status != "rest") {
                addWorkout(
                    rowId = "primary:$key",
                    sessionId = day.primary?.text("id"),
                    id = day.workoutId,
                    rawStatus = day.status,
                    slot = 0,
                    isPrimary = true,
                    freestyle = day.primary?.text("kind") == "freestyle",
                )
            }
            day?.additional.orEmpty().forEach {
                addWorkout(
                    rowId = "session:${it.text("id")}",
                    sessionId = it.text("id"),
                    id = it.text("workout_id"),
                    rawStatus = it.text("status") ?: "planned",
                    slot = it.int("slot"),
                    isPrimary = false,
                    freestyle = it.text("kind") == "freestyle",
                )
            }
            day?.pendingExtras.orEmpty().forEach {
                addWorkout("extra:$key:$it", null, it, "planned", null, false)
            }
            val shownExternalIds = mutableSetOf<String>()
            day?.items.orEmpty().forEach { item ->
                val actual = synced.firstOrNull { it.text("id") == item.id }
                actual?.text("id")?.let(shownExternalIds::add)
                val attribution = actual?.let(::workoutAttribution)
                val label = listOfNotNull(
                    if (item.completed) "Completed" else "Planned",
                    item.durationSeconds?.takeIf { it >= 60 }?.let(::formatMinutesLabel),
                    attribution,
                ).joinToString(" · ")
                add(
                    AgendaEntry(
                        id = "item:${item.id}",
                        title = item.title?.takeIf(String::isNotBlank) ?: item.kind.words(),
                        label = label,
                        status = if (item.completed) "completed" else "planned",
                        kind = if (item.kind == "run") WorkoutKind.RUN else WorkoutKind.ACTIVITY,
                        attribution = attribution,
                        activityId = actual?.text("id"),
                    )
                )
            }
            synced.filter { it.text("id") !in shownExternalIds }.forEach { row ->
                val id = row.text("id") ?: return@forEach
                val sport = row.text("sport") ?: row.text("kind") ?: "other"
                val attribution = workoutAttribution(row)
                add(
                    AgendaEntry(
                        id = "ext:$id",
                        title = row.text("name")?.takeIf(String::isNotBlank) ?: Sports.labels[sport] ?: sport.words(),
                        label = listOfNotNull(formatExternalDetails(row, locale), attribution).joinToString(" · "),
                        status = "completed",
                        kind = if (sport == "run") WorkoutKind.RUN else WorkoutKind.ACTIVITY,
                        attribution = attribution,
                        activityId = id,
                    )
                )
            }
            manual.forEach { row ->
                val id = row.text("id") ?: return@forEach
                val sport = row.text("type") ?: "other"
                add(
                    AgendaEntry(
                        id = "manual:$id",
                        title = row.text("title")?.takeIf(String::isNotBlank) ?: Sports.labels[sport] ?: sport.words(),
                        label = formatManualDetails(row),
                        status = "logged",
                        kind = if (sport == "run") WorkoutKind.RUN else WorkoutKind.ACTIVITY,
                        activityId = id,
                    )
                )
            }
        }
    }
}
