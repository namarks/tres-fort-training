package com.nmarkspdx.tresfort.activity

import com.nmarkspdx.tresfort.core.Sports
import kotlinx.serialization.json.*
import java.time.LocalDate
import java.util.Locale

internal fun JsonObject.str(key: String) = (get(key) as? JsonPrimitive)?.contentOrNull
internal fun JsonObject.number(key: String) = (get(key) as? JsonPrimitive)?.doubleOrNull
// Current state includes Worker-sanitized attribution. Older cached rows may
// only carry the device name in provider JSON (src/dataAttribution.ts).
private fun garminAttribution(row: JsonObject): String? {
    row.str("source_attribution")?.let { return it }
    val source = row.str("source")
    if (source != "intervals" && source != "garmin") return null
    val metadata = row.str("raw")?.let { runCatching { Json.parseToJsonElement(it) as? JsonObject }.getOrNull() }
    val device = metadata?.str("device_name") ?: return if (source == "garmin") "Garmin" else null
    val brand = device.indexOf("garmin", ignoreCase = true)
    if (brand < 0 && source != "garmin") return null
    val suffix = if (brand < 0) device else device.substring(brand + 6)
    val model = suffix.trim()
    return if (suffix.any { it.isISOControl() } || !model.matches(Regex("[\\p{L}\\p{N} .()+/®™_-]{1,80}"))) "Garmin" else "Garmin $model"
}

internal data class ActivityItem(val row: JsonObject, val external: Boolean) {
    val id = row.str("id").orEmpty()
    val date = row.str("date").orEmpty()
    val sport = row.str("sport") ?: row.str("type") ?: row.str("kind") ?: "other"
    val title = row.str("name") ?: row.str("title") ?: Sports.labels[sport] ?: sport.replace('_', ' ').replaceFirstChar { it.uppercase() }
    val source = if (!external) {
        if (row.str("status") == "completed") "Très Fort workout" else "Entered by hand"
    } else garminAttribution(row) ?: when (val sourceId = row.str("source")) {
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
internal fun history(state: JsonObject): List<ActivityItem> {
    val activities = listOf("external_activities" to true, "activities" to false).flatMap { (key, external) ->
        (state[key] as? JsonArray).orEmpty().mapNotNull { entry ->
            (entry as? JsonObject)?.takeIf {
                it.str("id") != null && it.str("deleted_at") == null && (it.number("canonical") ?: 1.0) != 0.0
            }?.let { ActivityItem(it, external) }
        }
    }
    val plan = state["plan"] as? JsonObject
    val workouts = (plan?.get("workouts") as? JsonArray).orEmpty().filterIsInstance<JsonObject>().associateBy { it.str("id") }
    val sessions = (state["sessions"] as? JsonArray).orEmpty().filterIsInstance<JsonObject>().mapNotNull { session ->
        val id = session.str("id") ?: return@mapNotNull null
        if (session.str("status") != "completed") return@mapNotNull null
        val duration = session.number("completed_at")?.let { end -> session.number("started_at")?.let { (end - it) / 1000 } }
        val row = buildJsonObject {
            session.forEach { (key, value) -> put(key, value) }
            put("id", "session:$id")
            put("type", "strength")
            put("name", workouts[session.str("workout_id")]?.str("name") ?: "Workout")
            duration?.takeIf { it >= 0 }?.let { put("duration_s", it) }
        }
        ActivityItem(row, false)
    }
    return (activities + sessions).sortedWith(compareByDescending<ActivityItem> { it.date }.thenByDescending {
        it.row.number("start_date_local_ms") ?: it.row.number("started_at") ?: it.row.number("logged_at") ?: 0.0
    }.thenBy { it.id })
}

internal fun duration(seconds: Double): String {
    val t = seconds.toLong()
    return if (t >= 3600) String.format(Locale.ROOT, "%d:%02d:%02d", t / 3600, t / 60 % 60, t % 60)
    else String.format(Locale.ROOT, "%d:%02d", t / 60, t % 60)
}

// The aliases accepted by POST /api/activities/endurance (src/enduranceActivity.ts).
internal fun isManualEndurance(input: String): Boolean {
    val type = input.trim().lowercase(Locale.ROOT).replace(Regex("[-_\\s]+"), " ")
    return type in setOf(
        "run", "running", "jog", "jogging", "trail run", "road run", "treadmill", "treadmill run", "indoor run",
        "ride", "bike", "biking", "cycle", "cycling", "bike ride", "road ride", "gravel ride", "mountain bike",
        "indoor ride", "indoor cycling", "virtual ride", "trainer ride", "stationary bike", "spin", "spin class",
        "swim", "swimming", "pool swim", "lap swim", "open water swim", "walk", "walking", "treadmill walk", "indoor walk",
    )
}

internal fun manualRequest(id: String, date: String, sportName: String, minutes: String, kilometers: String, title: String, loggedAt: Long): Pair<String, JsonObject> {
    val day = LocalDate.parse(date).toString()
    val sport = sportName.trim().lowercase(Locale.ROOT)
    require(sport.isNotBlank() && sport.length <= 40) { "Enter a sport." }
    val time = minutes.toDoubleOrNull()
    require(time != null && time.isFinite() && time > 0 && time <= 7 * 24 * 60) { "Enter a duration between 1 second and 7 days." }
    val endurance = isManualEndurance(sport)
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
