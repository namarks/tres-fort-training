package com.nmarkspdx.tresfort.core

import java.time.LocalDate
import java.time.temporal.ChronoUnit
import kotlinx.serialization.json.*

data class CalendarItem(
    val id: String, val kind: String, val title: String?,
    val durationSeconds: Long?, val trainingLoad: Double?, val completed: Boolean,
)

data class CalendarDay(
    val date: LocalDate, val status: String, val workoutId: String?, val real: Boolean,
    val primary: JsonObject?, val additional: List<JsonObject>, val extras: List<String>,
    val items: List<CalendarItem>, val tripType: String?, val suppressed: Boolean,
) {
    /** A started additional session replaces the scheduled representation of that workout. */
    val pendingExtras: List<String> get() {
        val represented = additional.mapNotNull { it.string("workout_id") }.toSet() + listOfNotNull(workoutId)
        return extras.distinct().filterNot(represented::contains)
    }
}

/** The same civil dates and slot-zero status as projectCalendar in the Worker.
 * A blank day in the past has no cell. Endurance and additional slots can
 * coexist with a primary even when that primary is resting. */
fun projectCalendar(
    from: LocalDate, to: LocalDate, today: LocalDate,
    schedule: JsonObject, program: JsonObject?, liveWorkouts: Set<String>,
    sessions: List<JsonObject>, trips: List<JsonObject>,
    plannedEvents: List<JsonObject>, completedActivities: List<JsonObject>,
): List<CalendarDay> {
    val sessionsByDate = sessions.groupBy { it.string("date") }
    val eventsByDate = plannedEvents.groupBy { it.string("date") }
    val activitiesByDate = completedActivities.groupBy { it.string("date") }
    val result = mutableListOf<CalendarDay>()
    for (offset in 0L..minOf(89L, ChronoUnit.DAYS.between(from, to))) {
        val date = from.plusDays(offset)
        val key = date.toString()
        val past = date < today
        val trip = if (past) null else trips.firstOrNull {
            val start = it.string("start")
            val end = it.string("end")
            start != null && end != null && key in start..end
        }
        val blackout = trip?.get("can_train_light") == JsonPrimitive(false)
        val visible = sessionsByDate[key].orEmpty().filter {
            val status = it.string("status")
            status != "discarded" && !(past && status == "planned") &&
                (!blackout || status == "in_progress" || status == "completed")
        }
        val primary = visible.firstOrNull { (it.long("slot") ?: 0L) == 0L }
        val additional = visible.filter { (it.long("slot") ?: 0L) > 0L }.sortedBy { it.long("slot") }
        val items = when {
            blackout -> emptyList()
            past -> activitiesByDate[key].orEmpty().map { item(it, true) }
            else -> eventsByDate[key].orEmpty().map { item(it, false) }
        }
        if (past && visible.isEmpty() && items.isEmpty()) continue
        val weekday = PlanRules.weekday(date)
        val pattern = if (past || trip != null) emptyObject else PlanRules.weekOn(schedule, program, date)
        val workout = if (primary != null) primary.string("workout_id")
            else PlanRules.main(pattern, weekday)?.takeIf(liveWorkouts::contains)
        val status = when {
            primary != null -> primary.getValue("status").jsonPrimitive.content
            blackout -> "unavailable"
            trip != null -> "light"
            past && items.isNotEmpty() -> "completed"
            workout != null || items.isNotEmpty() -> "projected"
            else -> "rest"
        }
        result.add(CalendarDay(date, status, workout, primary != null, primary, additional,
            PlanRules.extras(pattern, weekday).filter(liveWorkouts::contains), items, trip?.string("type"), blackout))
    }
    return result
}

private fun item(row: JsonObject, completed: Boolean) = CalendarItem(
    id = row.getValue("id").jsonPrimitive.content,
    kind = row.string("kind") ?: "other",
    title = row.string(if (completed) "name" else "title"),
    durationSeconds = row.long(if (completed) "moving_time_sec" else "planned_duration_sec"),
    trainingLoad = (row["training_load"] as? JsonPrimitive)?.doubleOrNull,
    completed = completed,
)
