package com.nmarkspdx.tresfort.core

import java.text.NumberFormat
import java.util.Locale
import kotlinx.serialization.json.*

data class WorkoutStat(val label: String, val value: String)
data class WorkoutResult(val name: String, val label: String, val previous: String?, val setCount: Long?)
data class WorkoutRecap(
    val stats: List<WorkoutStat>,
    val records: List<WorkoutResult>,
    val cohorts: List<WorkoutResult>,
    val targetDifferences: List<String>,
)

/** The Worker computes totals, records and target comparisons. Display only a
 * final summary for the same session attempt and the units present in it. */
fun workoutRecap(summary: JsonObject, session: JsonObject, sets: List<JsonObject>,
                 locale: Locale = Locale.getDefault()): WorkoutRecap {
    val id = session.string("id")
    require(id != null && summary.string("session_id") == id && summary.long("version") == 1L &&
        summary.string("date") == session.string("date") && summary.string("final") == "true" &&
        session.string("status") == "completed" && summary.long("attempt") == (session.long("attempt") ?: 0L))
    val cohorts = summary.rows("cohorts")
    val number = NumberFormat.getNumberInstance(locale).apply { maximumFractionDigits = 1 }
    fun n(row: JsonObject, key: String) = (row[key] as? JsonPrimitive)?.doubleOrNull?.takeIf { it.isFinite() }
    fun mark(row: JsonObject, key: String) = row.string(key) in setOf("true", "1")
    val timedExercises = cohorts.filter { it.string("modality") == "timed" }.mapNotNull { it.string("exercise_id") }.toSet()
    val timedWork = sets.filter { row ->
        row.string("session_id") == id && row.string("deleted_at") == null && !mark(row, "is_warmup") &&
            (if (row.string("is_timed") == null) row.string("exercise_id") in timedExercises else mark(row, "is_timed"))
    }.sumOf { (it.long("duration_s") ?: it.long("reps") ?: 0L).coerceAtLeast(0L) }
    val workingSets = requireNotNull(summary.long("working_sets"))
    val reps = requireNotNull(summary.long("total_reps"))
    val units = cohorts.filter { it.string("metric") == "reps" && (n(it, "weight") ?: 0.0) > 0 }.map { it.string("unit") }.toSet()
    val unit = units.singleOrNull()?.takeIf { it == "lb" || it == "kg" }
    val volume = n(summary, "external_load_volume")?.takeIf { it > 0 && unit != null }
    val stats = buildList<WorkoutStat> {
        val start = session.long("started_at")
        val end = session.long("completed_at")
        if (start != null && start > 0 && end != null && end > start) add(WorkoutStat("Duration", formatWorkDuration((end - start) / 1_000)))
        if (volume != null) add(WorkoutStat("Weight lifted", "${number.format(volume)} $unit"))
        else if (reps > 0) add(WorkoutStat("Reps", number.format(reps)))
        else if (timedWork > 0) add(WorkoutStat("Timed work", formatWorkDuration(timedWork)))
        add(WorkoutStat("Working sets", number.format(workingSets)))
        if (volume != null && reps > 0) add(WorkoutStat("Reps", number.format(reps)))
        else if (timedWork > 0 && none { it.label == "Timed work" }) add(WorkoutStat("Timed work", formatWorkDuration(timedWork)))
    }
    fun result(row: JsonObject): WorkoutResult {
        val weight = requireNotNull(n(row, "weight"))
        val loadUnit = if (row.string("unit") == "sec") "lb" else requireNotNull(row.string("unit"))
        val load = if (row.string("modality") !in setOf("bw", "timed")) "${number.format(weight)} $loadUnit"
            else when {
                weight < 0 -> "BW−${number.format(-weight)} $loadUnit assist"
                weight > 0 -> "BW+${number.format(weight)} $loadUnit"
                else -> "Strict BW"
            }
        val suffix = if (row.string("metric") == "duration") "s" else " reps"
        val label = load + (if (row.string("load_mode") == "per_hand") " each hand" else "") +
            " · ${requireNotNull(row.long("value"))}$suffix" + (if (row.string("laterality") == "unilateral") " per side" else "")
        val previous = row.long("previous")?.let { best ->
            val prevUnit = row.string("previous_unit")
            val prevWeight = n(row, "previous_weight")
            val at = if (prevWeight != null && prevWeight != 0.0 && prevUnit != null && prevUnit != row.string("unit"))
                " at ${number.format(prevWeight)} $prevUnit" else ""
            "Previous: $best$suffix$at"
        }
        return WorkoutResult(requireNotNull(row.string("name")), label, previous, row.long("set_count"))
    }
    val differences = if (summary.string("targets_available") != "true") emptyList() else summary.rows("targets").mapNotNull { target ->
        if (target.string("comparison_available") == "false") return@mapNotNull null
        val actual = target.long("actual_sets") ?: return@mapNotNull null
        val goal = target.long("sets") ?: return@mapNotNull null
        val changes = buildList {
            if (actual != goal) add("$actual of $goal sets")
            val changed = target.long("changed_sets") ?: 0L
            if (changed > 0) add("$changed changed")
            val below = target.long("below_target_sets") ?: 0L
            if (below > 0) add("$below below target")
            val missed = target.long("missed_sets") ?: 0L
            if (missed > 0) add("$missed missed")
        }
        if (changes.isEmpty()) null else "${target.string("name")} · ${changes.joinToString(", ")}"
    }
    return WorkoutRecap(stats, summary.rows("records").map(::result), cohorts.map(::result), differences)
}

private fun formatWorkDuration(seconds: Long): String = when {
    seconds < 60 -> "${seconds}s"
    seconds < 3600 && seconds % 60 == 0L -> "${seconds / 60} min"
    seconds < 3600 -> "${seconds / 60}m ${seconds % 60}s"
    else -> "${seconds / 3600}h ${seconds % 3600 / 60}m"
}
