package com.nmarkspdx.tresfort.activity

import kotlinx.serialization.json.*
import java.time.LocalDate
import java.util.Locale

internal fun JsonObject.str(key: String) = (get(key) as? JsonPrimitive)?.contentOrNull
internal fun JsonObject.number(key: String) = (get(key) as? JsonPrimitive)?.doubleOrNull
internal data class ActivityItem(val row: JsonObject, val external: Boolean) {
    val id = row.str("id").orEmpty()
    val date = row.str("date").orEmpty()
    val sport = row.str("sport") ?: row.str("type") ?: row.str("kind") ?: "other"
    val title = row.str("name") ?: row.str("title") ?: sport.replace('_', ' ').replaceFirstChar { it.uppercase() }
    val source = row.str("source_attribution") ?: when (val sourceId = row.str("source")) {
        "garmin" -> "Garmin"
        "health_connect" -> "Health Connect"
        "healthkit" -> "Apple Health"
        "intervals" -> "intervals.icu"
        "recording" -> "Très Fort recording"
        "fit" -> "FIT file"
        "whoop" -> "WHOOP"
        else -> sourceId ?: "Entered by hand"
    }
}
internal fun history(state: JsonObject): List<ActivityItem> =
    listOf("external_activities" to true, "activities" to false).flatMap { (key, external) ->
        (state[key] as? JsonArray).orEmpty().mapNotNull { entry ->
            (entry as? JsonObject)?.takeIf { it.str("id") != null && it.str("deleted_at") == null &&
                (it.number("canonical") ?: 1.0) != 0.0 }?.let { ActivityItem(it, external) }
        }
    }.sortedWith(compareByDescending<ActivityItem> { it.date }.thenByDescending { it.row.number("start_date_local_ms") ?: it.row.number("logged_at") ?: 0.0 }.thenBy { it.id })

internal fun duration(seconds: Double): String {
    val t = seconds.toLong()
    return if (t >= 3600) String.format(Locale.ROOT, "%d:%02d:%02d", t / 3600, t / 60 % 60, t % 60)
    else String.format(Locale.ROOT, "%d:%02d", t / 60, t % 60)
}

internal fun manualRequest(id: String, date: String, sportName: String, minutes: String, kilometers: String, title: String, loggedAt: Long): Pair<String, JsonObject> {
    val day = LocalDate.parse(date).toString()
    val sport = sportName.trim().lowercase(Locale.ROOT)
    require(sport.isNotBlank() && sport.length <= 40) { "Enter a sport." }
    val time = minutes.toDoubleOrNull()
    require(time != null && time.isFinite() && time > 0 && time <= 7 * 24 * 60) { "Enter a duration between 1 second and 7 days." }
    val endurance = sport in setOf("run", "ride", "walk", "swim")
    val km = kilometers.takeIf { it.isNotBlank() }?.toDoubleOrNull()
    if (kilometers.isNotBlank()) require(endurance && km != null && km.isFinite() && km > 0) { "Enter a positive distance for a run, ride, walk or swim." }
    val seconds = kotlin.math.round(time * 60).toLong()
    require(seconds >= 1) { "Duration must be at least one second." }
    return (if (endurance) "/api/activities/endurance" else "/api/activities") to buildJsonObject {
        put("id", id); put("date", day); put("type", sport)
        title.trim().takeIf { it.isNotEmpty() }?.let { put("title", it.take(200)) }
        if (endurance) {
            put("duration_s", seconds)
            km?.let { put("distance_m", it * 1000) }
        } else {
            put("duration_minutes", time); put("logged_at", loggedAt)
        }
    }
}
