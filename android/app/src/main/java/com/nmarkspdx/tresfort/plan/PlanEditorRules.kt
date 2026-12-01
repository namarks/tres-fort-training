package com.nmarkspdx.tresfort.plan

import java.time.LocalDate
import java.time.LocalTime
import java.time.format.DateTimeFormatter
import java.time.format.FormatStyle
import java.time.temporal.ChronoUnit
import java.util.Locale
import kotlin.math.roundToInt
import kotlinx.serialization.json.*

internal val WEEKDAY_KEYS = listOf("mon", "tue", "wed", "thu", "fri", "sat", "sun")

internal fun weekdayShortLabel(key: String): String = when (key) {
    "mon" -> "Mon"
    "tue" -> "Tue"
    "wed" -> "Wed"
    "thu" -> "Thu"
    "fri" -> "Fri"
    "sat" -> "Sat"
    "sun" -> "Sun"
    else -> key.replaceFirstChar { it.uppercase() }
}

internal fun weekdayFullLabel(key: String): String = when (key) {
    "mon" -> "Monday"
    "tue" -> "Tuesday"
    "wed" -> "Wednesday"
    "thu" -> "Thursday"
    "fri" -> "Friday"
    "sat" -> "Saturday"
    "sun" -> "Sunday"
    else -> key.replaceFirstChar { it.uppercase() }
}

private val hhmmRegex = Regex("^([01]\\d|2[0-3]):[0-5]\\d$")

internal fun formatHHMM(hour: Int, minute: Int): String =
    String.format(Locale.ROOT, "%02d:%02d", hour.coerceIn(0, 23), minute.coerceIn(0, 59))

internal fun parseClockTime(hhmm: String?): Pair<Int, Int> {
    if (hhmm == null || !hhmmRegex.matches(hhmm)) return 18 to 0
    val parts = hhmm.split(':')
    return parts[0].toInt() to parts[1].toInt()
}

internal fun formatClockDisplay(hhmm: String): String {
    if (!hhmmRegex.matches(hhmm)) return hhmm
    val (h, m) = parseClockTime(hhmm)
    return runCatching {
        LocalTime.of(h, m).format(DateTimeFormatter.ofLocalizedTime(FormatStyle.SHORT))
    }.getOrDefault(hhmm)
}

internal fun parseScheduleTimes(schedule: JsonObject?): Map<String, Map<String, String>> {
    val raw = schedule?.get("times") as? JsonObject ?: return emptyMap()
    return buildMap {
        for ((day, value) in raw) {
            if (day !in WEEKDAY_KEYS) continue
            val map = value as? JsonObject ?: continue
            val valid = buildMap {
                for ((workoutId, timeEl) in map) {
                    val time = (timeEl as? JsonPrimitive)?.contentOrNull
                    if (workoutId.isNotBlank() && time != null && hhmmRegex.matches(time)) {
                        put(workoutId, time)
                    }
                }
            }
            if (valid.isNotEmpty()) put(day, valid)
        }
    }
}

/**
 * Returns a complete `times` object for PUT /api/plan/schedule with one `(weekday, workoutId)`
 * time updated or removed (`hhmm == null`), preserving every other weekday and workout's time.
 */
internal fun withScheduleTime(
    existingSchedule: JsonObject?,
    weekday: String,
    workoutId: String,
    hhmm: String?,
): JsonObject {
    require(weekday in WEEKDAY_KEYS) { "Invalid weekday" }
    require(hhmm == null || hhmmRegex.matches(hhmm)) { "Invalid time format" }
    val weekObj = existingSchedule?.get("week") as? JsonObject
    val extrasObj = existingSchedule?.get("extras") as? JsonObject
    val current = parseScheduleTimes(existingSchedule)
        .mapValues { (day, entries) ->
            // Only forward times for workouts actually held on that weekday in the repeating week;
            // the Worker preserves block-held workout times automatically when omitted.
            val held = buildSet {
                weekObj?.txt(day)?.let(::add)
                (extrasObj?.get(day) as? JsonArray).orEmpty()
                    .mapNotNull { (it as? JsonPrimitive)?.contentOrNull }
                    .forEach(::add)
            }
            if (weekObj == null && extrasObj == null) entries.toMutableMap()
            else entries.filterKeys { it in held }.toMutableMap()
        }
        .toMutableMap()
    val dayMap = current.getOrPut(weekday) { mutableMapOf() }
    if (hhmm == null) {
        dayMap.remove(workoutId)
        if (dayMap.isEmpty()) current.remove(weekday)
    } else {
        dayMap[workoutId] = hhmm
    }
    return buildJsonObject {
        for (day in WEEKDAY_KEYS) {
            val entries = current[day].orEmpty()
            if (entries.isNotEmpty()) {
                putJsonObject(day) {
                    entries.forEach { (id, t) -> put(id, t) }
                }
            }
        }
    }
}

// ---- Goal event (plans.meta.race) & training blocks (plans.meta.program) ----

internal data class RaceGoalView(
    val name: String,
    val date: String,
    val discipline: String,
    val distance: String?,
    val distanceM: Double?,
    val goalTimeS: Int?,
    val priority: String?,
    val location: String?,
)

internal fun parseRaceGoal(meta: JsonObject?): RaceGoalView? {
    val obj = meta?.get("race") as? JsonObject ?: return null
    val name = obj.txt("name")?.takeIf { it.isNotBlank() } ?: return null
    val date = obj.txt("date")?.takeIf { it.isNotBlank() } ?: return null
    val discipline = obj.txt("discipline")?.takeIf { it.isNotBlank() } ?: "running"
    return RaceGoalView(
        name = name,
        date = date,
        discipline = discipline,
        distance = obj.txt("distance"),
        distanceM = (obj["distance_m"] as? JsonPrimitive)?.doubleOrNull,
        goalTimeS = (obj["goal_time_s"] as? JsonPrimitive)?.intOrNull,
        priority = obj.txt("priority"),
        location = obj.txt("location"),
    )
}

internal data class ProgramWeekView(
    val index: Int,
    val label: String?,
    val week: Map<String, String?>,
    val extras: Map<String, List<String>>,
    val targetOverrideCount: Int,
)

internal data class ProgramView(
    val name: String,
    val start: String,
    val repeat: Boolean,
    val weeks: List<ProgramWeekView>,
    val workoutIds: List<String>,
)

internal fun parseProgram(meta: JsonObject?): ProgramView? {
    val obj = meta?.get("program") as? JsonObject ?: return null
    val start = obj.txt("start")?.takeIf { it.isNotBlank() } ?: return null
    val rawWeeks = obj.rows("weeks")
    if (rawWeeks.isEmpty()) return null
    val weeks = rawWeeks.mapIndexed { idx, w ->
        val weekObj = w["week"] as? JsonObject
        val weekMap = buildMap {
            for (day in WEEKDAY_KEYS) {
                val el = weekObj?.get(day)
                put(day, if (el is JsonPrimitive && !el.isString) null else (el as? JsonPrimitive)?.contentOrNull)
            }
        }
        val extrasObj = w["extras"] as? JsonObject
        val extrasMap = buildMap {
            for (day in WEEKDAY_KEYS) {
                val arr = (extrasObj?.get(day) as? JsonArray).orEmpty()
                    .mapNotNull { (it as? JsonPrimitive)?.contentOrNull }
                if (arr.isNotEmpty()) put(day, arr)
            }
        }
        val targets = (w["targets"] as? JsonObject)?.size ?: 0
        ProgramWeekView(
            index = idx,
            label = w.txt("label")?.takeIf { it.isNotBlank() },
            week = weekMap,
            extras = extrasMap,
            targetOverrideCount = targets,
        )
    }
    val workoutIds = (obj["workout_ids"] as? JsonArray).orEmpty()
        .mapNotNull { (it as? JsonPrimitive)?.contentOrNull }
    return ProgramView(
        name = obj.txt("name")?.takeIf { it.isNotBlank() } ?: "Training block",
        start = start,
        repeat = obj.txt("repeat") in setOf("true", "1"),
        weeks = weeks,
        workoutIds = workoutIds,
    )
}

/**
 * Returns the active 0-based week index of [program] on [today], or null when [today] is
 * before [program.start] or after a non-repeating block has ended.
 */
internal fun currentProgramWeekIndex(program: ProgramView, today: LocalDate): Int? {
    val start = runCatching { LocalDate.parse(program.start) }.getOrNull() ?: return null
    if (today < start || program.weeks.isEmpty()) return null
    val weeksSinceStart = (ChronoUnit.DAYS.between(start, today) / 7L).toInt()
    return when {
        weeksSinceStart < program.weeks.size -> weeksSinceStart
        program.repeat -> weeksSinceStart % program.weeks.size
        else -> null
    }
}

internal fun parseGoalTimeSeconds(text: String): Int? {
    val trimmed = text.trim()
    if (trimmed.isEmpty()) return null
    val parts = trimmed.split(':')
    if (parts.size !in 2..3) return null
    val nums = parts.map { it.toIntOrNull() ?: return null }
    if (nums.any { it < 0 }) return null
    val total = when (nums.size) {
        2 -> {
            if (nums[1] >= 60) return null
            nums[0] * 60 + nums[1]
        }
        3 -> {
            if (nums[1] >= 60 || nums[2] >= 60) return null
            nums[0] * 3600 + nums[1] * 60 + nums[2]
        }
        else -> return null
    }
    return total.takeIf { it in 1..(7 * 24 * 3600) }
}

internal fun formatGoalDuration(seconds: Int): String {
    val s = seconds.coerceAtLeast(0)
    return if (s >= 3600) String.format(Locale.ROOT, "%d:%02d:%02d", s / 3600, (s % 3600) / 60, s % 60)
    else String.format(Locale.ROOT, "%d:%02d", s / 60, s % 60)
}

internal fun formatDistanceMeters(meters: Double, unit: String = "km"): String {
    val locale = Locale.getDefault()
    return if (unit == "mi") String.format(locale, "%.1f mi", meters / 1609.344)
    else String.format(locale, "%.1f km", meters / 1000.0)
}

internal fun formatKmInput(meters: Double): String =
    java.math.BigDecimal.valueOf(meters / 1000.0)
        .setScale(4, java.math.RoundingMode.HALF_UP)
        .stripTrailingZeros()
        .toPlainString()

/**
 * Builds the `race` JSON payload for `PUT /api/plan/race` and `POST /api/plan/program/build`,
 * preserving unedited metadata (`priority`, `location`, and `distance` label when the numeric
 * distance hasn't changed) and carrying `goal_time_s` whenever provided so goal-pace
 * prescriptions and saved event details are never silently dropped.
 */
internal fun buildRacePayload(
    name: String,
    date: String,
    discipline: String,
    distanceMeters: Double?,
    goalTimeSeconds: Int?,
    existing: RaceGoalView? = null,
): JsonObject = buildJsonObject {
    put("name", name.trim())
    put("date", date)
    put("discipline", discipline.trim())
    distanceMeters?.let { put("distance_m", it) }
    goalTimeSeconds?.let { put("goal_time_s", it) }
    val existingDist = existing?.distance?.takeIf { it.isNotBlank() }
    val sameDistance = existing?.distanceM == null || distanceMeters == null ||
        kotlin.math.abs(existing.distanceM - distanceMeters) < 1.0
    if (existingDist != null && sameDistance) put("distance", existingDist)
    existing?.priority?.takeIf { it in setOf("A", "B", "C") }?.let { put("priority", it) }
    existing?.location?.takeIf { it.isNotBlank() }?.let { put("location", it) }
}

/**
 * Resolves a block-build save request from the preview response so saving writes the exact
 * start date, long-run progression, peak, easy cadence, taper, workout day, and plan version
 * the member previewed—even if a new activity synced between Preview and Save.
 */
internal fun resolveBuildSaveRequest(
    previewRequest: JsonObject,
    preview: JsonObject,
    fallbackVersion: Int,
): JsonObject {
    val rules = preview["rules"] as? JsonObject
    val resolvedVersion = (preview["plan_version"] as? JsonPrimitive)?.intOrNull ?: fallbackVersion
    return buildJsonObject {
        previewRequest.forEach { (key, value) -> put(key, value) }
        preview.txt("start")?.let { put("start", it) }
        rules?.get("long_run_now_m")?.takeIf { it !is JsonNull }?.let { put("long_run_now_m", it) }
        rules?.get("peak_m")?.takeIf { it !is JsonNull }?.let { put("peak_m", it) }
        rules?.get("easy_every")?.takeIf { it !is JsonNull }?.let { put("easy_every", it) }
        rules?.get("taper_weeks")?.takeIf { it !is JsonNull }?.let { put("taper_weeks", it) }
        rules?.get("shorten_other_runs")?.takeIf { it !is JsonNull }?.let { put("shorten_other_runs", it) }
        rules?.get("unit")?.takeIf { it !is JsonNull }?.let { put("unit", it) }
        if (rules != null && "workout_weekday" in rules) {
            put("workout_weekday", rules.getValue("workout_weekday"))
        }
        put("save", true)
        put("expected_version", resolvedVersion)
    }
}

// ---- Workout exercise blocks, reordering & superset/group authoring ----

internal sealed class ExerciseDisplayBlock {
    abstract val size: Int

    data class Standalone(val slot: JsonObject) : ExerciseDisplayBlock() {
        override val size: Int = 1
        val id: String get() = slot.txt("id").orEmpty()
    }

    data class Grouped(
        val groupId: String,
        val members: List<JsonObject>,
        val sets: Int,
        val roundRest: Int,
        val transitionRest: Int,
    ) : ExerciseDisplayBlock() {
        override val size: Int get() = members.size
        val memberIds: List<String> get() = members.mapNotNull { it.txt("id") }
        val kindLabel: String get() = if (members.size == 2) "Superset" else "Circuit"
    }
}

internal fun partitionExerciseBlocks(exercises: List<JsonObject>): List<ExerciseDisplayBlock> {
    val sorted = exercises.sortedWith(
        compareBy<JsonObject> { it.txt("order_index")?.toIntOrNull() ?: Int.MAX_VALUE }
            .thenBy { it.txt("id").orEmpty() },
    )
    val result = mutableListOf<ExerciseDisplayBlock>()
    var i = 0
    while (i < sorted.size) {
        val current = sorted[i]
        val groupId = current.txt("group_id")
        if (groupId == null) {
            result += ExerciseDisplayBlock.Standalone(current)
            i++
        } else {
            val members = mutableListOf(current)
            var j = i + 1
            while (j < sorted.size && sorted[j].txt("group_id") == groupId) {
                members += sorted[j]
                j++
            }
            if (members.size >= 2) {
                result += ExerciseDisplayBlock.Grouped(
                    groupId = groupId,
                    members = members,
                    sets = current.txt("target_sets")?.toIntOrNull() ?: 3,
                    roundRest = current.txt("group_rest_seconds")?.toIntOrNull() ?: 90,
                    transitionRest = current.txt("group_transition_seconds")?.toIntOrNull() ?: 0,
                )
            } else {
                result += ExerciseDisplayBlock.Standalone(current)
            }
            i = j
        }
    }
    return result
}

/**
 * Computes the destination `order_index` in the sibling list (`others`) for moving
 * [blocks][[blockIndex]] up (`direction = -1`) or down (`direction = +1`) past its
 * neighboring block without splitting any contiguous exercise group.
 * Works identically for standalone `PATCH /api/workouts/:id/exercises/:teId` (`orderDayRows`)
 * and group `PUT /api/workouts/:id/groups` (`setGroup`).
 */
internal fun moveBlockTargetOrder(
    blocks: List<ExerciseDisplayBlock>,
    blockIndex: Int,
    direction: Int,
): Int? {
    if (blockIndex !in blocks.indices) return null
    return when {
        direction < 0 -> {
            if (blockIndex == 0) return null
            blocks.take(blockIndex - 1).sumOf { it.size }
        }
        direction > 0 -> {
            if (blockIndex >= blocks.lastIndex) return null
            blocks.take(blockIndex).sumOf { it.size } + blocks[blockIndex + 1].size
        }
        else -> null
    }
}

/**
 * Computes a contiguous `order_index` in `others` when creating a new group from
 * [memberIds] (which may be non-adjacent ungrouped slots) so the group forms at the
 * earliest selected slot without ever splitting an existing group.
 */
internal fun newGroupTargetOrder(exercises: List<JsonObject>, memberIds: List<String>): Int {
    val sorted = exercises.sortedWith(
        compareBy<JsonObject> { it.txt("order_index")?.toIntOrNull() ?: Int.MAX_VALUE }
            .thenBy { it.txt("id").orEmpty() },
    )
    val selected = memberIds.toSet()
    val firstPos = sorted.indexOfFirst { it.txt("id") in selected }
    if (firstPos <= 0) return 0
    return sorted.take(firstPos).count { it.txt("id") !in selected }
}
