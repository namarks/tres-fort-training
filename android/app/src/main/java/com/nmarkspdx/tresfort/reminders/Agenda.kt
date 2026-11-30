package com.nmarkspdx.tresfort.reminders

import com.nmarkspdx.tresfort.core.PlanRules
import com.nmarkspdx.tresfort.core.TrainingSnapshot
import java.time.*
import kotlinx.serialization.json.*

internal data class ReminderTimes(
    val scheduled: Boolean = false,
    val morning: Int = 7 * 60,
    val evening: Boolean = false,
    val eveningAt: Int = 18 * 60,
)

internal data class Agenda(val summary: String, val alerts: List<Long>)
private fun JsonObject.str(key: String) = (this[key] as? JsonPrimitive)?.contentOrNull
private fun JsonObject.rows(key: String) = (this[key] as? JsonArray).orEmpty().filterIsInstance<JsonObject>()

/** Both the widget and notifications use the same civil-date projection as Today. */
internal fun agenda(snapshot: TrainingSnapshot?, now: ZonedDateTime, times: ReminderTimes): Agenda {
    val plan = snapshot?.plan ?: return Agenda("Open Très Fort", emptyList())
    val today = now.toLocalDate()
    val lastDay = Instant.ofEpochMilli(snapshot.serverTime).atZone(now.zone).toLocalDate().plusDays(13)
    if (lastDay < today) return Agenda("Open Très Fort to refresh", emptyList())
    val days = snapshot.calendar(today, minOf(today.plusDays(13), lastDay), today)
    val workouts = plan.rows("workouts").associateBy { it.str("id") }
    val scheduleTimes = (plan["schedule"] as? JsonObject)?.get("times") as? JsonObject
    // A widget is outside the signed-in app. Derive it from the member’s plan and eligible
    // completions, without using private Garmin or WHOOP measurements or activity titles.
    val visibleActivities = snapshot.state.rows("external_activities").filterNot {
        it.str("source") in setOf("garmin", "whoop")
    }
    val activities = (snapshot.state.rows("activities") + visibleActivities).groupBy { it.str("date") }
    val alerts = sortedSetOf<Long>()
    var summary = "Open Très Fort"
    for (day in days) {
        val primary = day.workoutId
        val ids = buildList {
            if (primary != null && day.status in listOf("planned", "projected")) add(primary)
            addAll(day.additional.filter { it.str("status") == "planned" }.mapNotNull { it.str("workout_id") })
            addAll(day.pendingExtras)
        }.distinct().filter { id ->
            val workout = workouts[id] ?: return@filter false
            val name = workout.str("name")?.lowercase().orEmpty()
            val lastWord = name.substringAfterLast(' ')
            val matches = buildSet {
                add(name)
                if (lastWord in listOf("run", "ride", "swim", "walk", "hike")) add(lastWord)
            }
            workout.rows("exercises").isNotEmpty() || activities[day.date.toString()].orEmpty().none { row ->
                listOf("name", "sport", "type", "kind").mapNotNull(row::str).any {
                    it.lowercase().replace('_', ' ') in matches
                }
            }
        }
        if (day.date == today) {
            summary = when {
                day.status == "in_progress" -> "Workout in progress"
                ids.isNotEmpty() -> workouts[ids.first()]?.str("name") ?: "Workout planned"
                day.status == "completed" -> "Workout complete"
                day.suppressed -> "Away today"
                day.items.isNotEmpty() -> "Training today"
                else -> "Rest day"
            }
        }
        if (day.suppressed) continue
        val weekdayTimes = scheduleTimes?.get(PlanRules.weekday(day.date)) as? JsonObject
        var untimed = false
        var primaryUntimed = false
        fun addAlert(minutes: Int) {
            val instant = day.date.atTime(minutes / 60, minutes % 60).atZone(now.zone).toInstant()
            alerts += instant.toEpochMilli()
        }
        for (id in ids) {
            val specified = weekdayTimes?.str(id)?.let { runCatching { LocalTime.parse(it) }.getOrNull() }
            if (specified == null) {
                untimed = true
                if (id == primary) primaryUntimed = true
            } else if (times.scheduled) {
                addAlert(specified.hour * 60 + specified.minute)
            }
        }
        if (times.scheduled && primaryUntimed) addAlert(times.morning)
        if (times.evening && untimed) addAlert(times.eveningAt)
    }
    return Agenda(summary, alerts.toList())
}
