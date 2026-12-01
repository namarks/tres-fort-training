package com.nmarkspdx.tresfort.activity

import com.nmarkspdx.tresfort.core.Sports
import java.net.URLEncoder
import java.time.LocalDate
import java.util.Locale
import kotlin.math.roundToInt
import kotlinx.serialization.json.*

internal fun JsonObject.str(key: String) = (get(key) as? JsonPrimitive)?.contentOrNull
internal fun JsonObject.number(key: String) = (get(key) as? JsonPrimitive)?.doubleOrNull
internal fun JsonObject.intVal(key: String) = (get(key) as? JsonPrimitive)?.intOrNull
internal fun JsonObject.longVal(key: String) = (get(key) as? JsonPrimitive)?.longOrNull

private val uuidRegex = Regex("^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$")

internal fun parseDecimalInput(text: String): Double? {
    val trimmed = text.trim()
    if (trimmed.isEmpty()) return null
    val normalized = if ('.' !in trimmed && trimmed.count { it == ',' } == 1) {
        trimmed.replace(',', '.')
    } else trimmed
    return normalized.toDoubleOrNull()?.takeIf { it.isFinite() }
}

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

internal enum class ActivityCategory(val label: String) {
    ALL("All"),
    LIFT("Lifting"),
    RUN("Runs"),
    OTHER("Other"),
}

internal data class ActivityItem(val row: JsonObject, val external: Boolean) {
    val id = row.str("id").orEmpty()
    val date = row.str("date").orEmpty()
    val sport = row.str("sport") ?: row.str("type") ?: row.str("kind") ?: "other"
    val isSession = !external && id.startsWith("session:")
    val isWhoop = external && row.str("source") == "whoop"
    val title = row.str("name") ?: row.str("title") ?: Sports.labels[sport]
        ?: sport.replace('_', ' ').replaceFirstChar { it.uppercase() }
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
    val category: ActivityCategory
        get() = when {
            isSession || sport == "strength" -> ActivityCategory.LIFT
            sport == "run" -> ActivityCategory.RUN
            else -> ActivityCategory.OTHER
        }
}

internal fun filterHistory(rows: List<ActivityItem>, category: ActivityCategory): List<ActivityItem> =
    if (category == ActivityCategory.ALL) rows else rows.filter { it.category == category }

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
            val workoutName = if (session.str("kind") == "freestyle") "Freestyle"
            else workouts[session.str("workout_id")]?.str("name") ?: "Workout"
            put("name", workoutName)
            duration?.takeIf { it >= 0 }?.let { put("duration_s", it) }
        }
        ActivityItem(row, false)
    }
    return (activities + sessions).sortedWith(compareByDescending<ActivityItem> { it.date }.thenByDescending {
        it.row.number("start_date_local_ms") ?: it.row.number("started_at") ?: it.row.number("logged_at") ?: 0.0
    }.thenBy { it.id })
}

internal fun duration(seconds: Double): String {
    val t = seconds.toLong().coerceAtLeast(0L)
    return if (t >= 3600) String.format(Locale.ROOT, "%d:%02d:%02d", t / 3600, t / 60 % 60, t % 60)
    else String.format(Locale.ROOT, "%d:%02d", t / 60, t % 60)
}

internal fun durationCompact(seconds: Double): String {
    val mins = (seconds / 60.0).roundToInt().coerceAtLeast(1)
    return if (mins >= 60) "${mins / 60}h ${mins % 60}m" else "$mins min"
}

internal fun formatPacePerKm(seconds: Double, meters: Double): String? {
    if (seconds <= 0 || meters < 10.0) return null
    val secPerKm = (seconds / (meters / 1000.0)).roundToInt()
    if (secPerKm <= 0 || secPerKm > 3600) return null
    return String.format(Locale.ROOT, "%d:%02d /km", secPerKm / 60, secPerKm % 60)
}

internal fun historyMetaSummary(item: ActivityItem, locale: Locale = Locale.getDefault()): String {
    val row = item.row
    val parts = buildList {
        val sec = row.number("moving_time_sec") ?: row.number("elapsed_time_sec")
            ?: row.number("duration_s") ?: row.number("duration_minutes")?.times(60)
        sec?.takeIf { it >= 60 }?.let { add(durationCompact(it)) }
        row.number("distance_m")?.takeIf { it > 0 }?.let {
            add(String.format(locale, "%.1f km", it / 1000.0))
        }
        row.number("average_hr")?.takeIf { it > 0 }?.let { add("${it.roundToInt()} bpm") }
        if (item.isWhoop) {
            row.number("strain")?.takeIf { it > 0 }?.let {
                add(String.format(locale, "Strain %.1f", it))
            }
        }
    }
    return parts.joinToString(" · ")
}

/**
 * Returns the Worker DELETE path when this activity is directly deletable in Tres Fort
 * (hand-entered activity, FIT import, or Tres Fort recorded run), else null.
 */
internal fun deleteEndpointFor(item: ActivityItem, recordingId: String? = null): String? {
    if (item.isSession) return null
    if (!item.external) {
        if (item.id.isBlank()) return null
        val encoded = URLEncoder.encode(item.id, "UTF-8").replace("+", "%20")
        return "/api/activities/$encoded"
    }
    val source = item.row.str("source")
    if (source == "fit") {
        val fitId = item.row.str("external_id") ?: item.id.substringAfterLast(':')
        return if (uuidRegex.matches(fitId)) "/api/activities/fit/$fitId" else null
    }
    if (source == "recording" || !recordingId.isNullOrBlank()) {
        val recId = recordingId?.takeIf { it.isNotBlank() }
            ?: item.row.str("external_id")
            ?: item.id.substringAfterLast(':')
        return if (uuidRegex.matches(recId)) "/api/activities/recordings/$recId" else null
    }
    return null
}

// ---- Rich detail models (laps, HR recovery, ride power, WHOOP recovery) ----

internal data class HeartRateRecovery(
    val atStop: Int,
    val after60s: Int?,
    val after120s: Int?,
) {
    val drop60s: Int? get() = after60s?.let { atStop - it }
    val drop120s: Int? get() = after120s?.let { atStop - it }
}

internal data class RunLapView(
    val step: Int?,
    val kind: String?,
    val round: Int?,
    val rounds: Int?,
    val movingSeconds: Double,
    val distanceMeters: Double,
    val avgHr: Int?,
    val maxHr: Int?,
    val end: String?,
) {
    val label: String
        get() {
            val base = when (kind) {
                "warmup" -> "Warm-up"
                "cooldown" -> "Cool-down"
                "recovery" -> "Recovery"
                "easy" -> "Easy"
                "work" -> "Work"
                null -> if (step != null) "Lap $step" else "Extra"
                else -> kind.replace('_', ' ').replaceFirstChar { it.uppercase() }
            }
            return if (round != null && rounds != null && rounds > 1) "$base ($round/$rounds)" else base
        }
}

internal data class RouteDetailPayload(
    val route: JsonObject?,
    val recordingId: String?,
    val heartRateRecovery: HeartRateRecovery?,
    val laps: List<RunLapView>,
)

internal fun parseRouteDetail(payload: JsonObject?): RouteDetailPayload {
    if (payload == null) return RouteDetailPayload(null, null, null, emptyList())
    val route = payload["route"] as? JsonObject
    val recordingId = payload.str("recording_id")
    val hrrObj = payload["heart_rate_recovery"] as? JsonObject
    val hrr = hrrObj?.intVal("at_stop")?.let { atStop ->
        HeartRateRecovery(
            atStop = atStop,
            after60s = hrrObj.intVal("after_60s"),
            after120s = hrrObj.intVal("after_120s"),
        )
    }
    val laps = (payload["laps"] as? JsonArray).orEmpty().mapNotNull { el ->
        val obj = el as? JsonObject ?: return@mapNotNull null
        val moving = obj.number("moving_s") ?: return@mapNotNull null
        val dist = obj.number("distance_m") ?: 0.0
        RunLapView(
            step = obj.intVal("step"),
            kind = obj.str("kind"),
            round = obj.intVal("round"),
            rounds = obj.intVal("rounds"),
            movingSeconds = moving,
            distanceMeters = dist,
            avgHr = obj.intVal("avg_hr"),
            maxHr = obj.intVal("max_hr"),
            end = obj.str("end"),
        )
    }
    return RouteDetailPayload(route, recordingId, hrr, laps)
}

internal data class PowerZoneView(
    val zone: Int,
    val name: String,
    val minPct: Int,
    val maxPct: Int?,
    val seconds: Int,
)

internal data class PowerBestView(val seconds: Int, val watts: Int) {
    val lengthLabel: String
        get() = when {
            seconds < 60 -> "${seconds}s"
            seconds % 3600 == 0 -> "${seconds / 3600}h"
            else -> "${seconds / 60}m"
        }
}

internal data class PowerSummaryView(
    val avgW: Int,
    val maxW: Int,
    val normalizedW: Int?,
    val workKj: Int,
    val ftpW: Int?,
    val intensity: Double?,
    val best: List<PowerBestView>,
    val zones: List<PowerZoneView>,
)

internal data class CadenceSummaryView(val avgRpm: Int, val maxRpm: Int)

internal fun parsePowerSummary(streams: JsonObject?): PowerSummaryView? {
    val obj = streams?.get("power") as? JsonObject ?: return null
    val avg = obj.number("avg_w")?.roundToInt() ?: return null
    val max = obj.number("max_w")?.roundToInt() ?: avg
    val best = (obj["best"] as? JsonArray).orEmpty().mapNotNull { el ->
        val b = el as? JsonObject ?: return@mapNotNull null
        val s = b.intVal("s") ?: return@mapNotNull null
        val w = b.number("w")?.roundToInt() ?: return@mapNotNull null
        PowerBestView(s, w)
    }
    val zones = (obj["zones"] as? JsonArray).orEmpty().mapNotNull { el ->
        val z = el as? JsonObject ?: return@mapNotNull null
        val zone = z.intVal("zone") ?: return@mapNotNull null
        val name = z.str("name") ?: "Z$zone"
        val minPct = z.intVal("min_pct") ?: 0
        val maxPct = z.intVal("max_pct")
        val seconds = z.intVal("seconds") ?: 0
        PowerZoneView(zone, name, minPct, maxPct, seconds)
    }
    return PowerSummaryView(
        avgW = avg,
        maxW = max,
        normalizedW = obj.number("normalized_w")?.roundToInt(),
        workKj = obj.number("work_kj")?.roundToInt() ?: 0,
        ftpW = obj.number("ftp_w")?.roundToInt(),
        intensity = obj.number("intensity"),
        best = best,
        zones = zones,
    )
}

internal fun parseCadenceSummary(streams: JsonObject?): CadenceSummaryView? {
    val obj = streams?.get("cadence") as? JsonObject ?: return null
    val avg = obj.number("avg_rpm")?.roundToInt() ?: return null
    val max = obj.number("max_rpm")?.roundToInt() ?: avg
    return CadenceSummaryView(avg, max)
}

/** Private daily WHOOP recovery & sleep row from GET /api/me/recovery. Never shown in groups or MCP. */
internal data class RecoveryDayView(
    val date: String,
    val recoveryScore: Int?,
    val hrvMs: Double?,
    val restingHr: Int?,
    val sleepMs: Long?,
    val sleepPerformancePct: Int?,
    val dayStrain: Double?,
    val calibrating: Boolean,
)

internal fun parseRecoveryDays(response: JsonObject?): List<RecoveryDayView> {
    val days = (response?.get("days") as? JsonArray).orEmpty()
    return days.mapNotNull { el ->
        val obj = el as? JsonObject ?: return@mapNotNull null
        val date = obj.str("date") ?: return@mapNotNull null
        RecoveryDayView(
            date = date,
            recoveryScore = obj.number("recovery_score")?.roundToInt(),
            hrvMs = obj.number("hrv_rmssd_ms"),
            restingHr = obj.number("resting_hr")?.roundToInt(),
            sleepMs = obj.longVal("sleep_ms"),
            sleepPerformancePct = obj.number("sleep_performance_pct")?.roundToInt(),
            dayStrain = obj.number("day_strain"),
            calibrating = obj.str("calibrating") in setOf("true", "1"),
        )
    }.sortedByDescending { it.date }
}

// ---- Sport picker catalog + manual entry ----

internal data class SportOption(val id: String, val label: String, val endurance: Boolean)

internal val commonSportIds = listOf(
    "run", "ride", "swim", "walk", "hike", "soccer", "yoga", "core", "row", "strength",
)

internal fun allSportOptions(): List<SportOption> = Sports.labels.entries.map { (id, label) ->
    SportOption(id = id, label = label, endurance = isManualEndurance(id))
}

internal fun filterSportOptions(query: String): List<SportOption> {
    val needle = query.trim().lowercase(Locale.ROOT)
    val all = allSportOptions()
    if (needle.isEmpty()) return all
    return all.filter { opt ->
        needle in opt.label.lowercase(Locale.ROOT) || needle in opt.id.lowercase(Locale.ROOT)
    }
}

internal fun sportDisplayLabel(sportKeyOrName: String): String {
    val trimmed = sportKeyOrName.trim()
    if (trimmed.isEmpty()) return ""
    val lower = trimmed.lowercase(Locale.ROOT)
    Sports.labels[lower]?.let { return it }
    Sports.labels.values.firstOrNull { it.equals(trimmed, ignoreCase = true) }?.let { return it }
    return trimmed.replace('_', ' ').replaceFirstChar { it.uppercase() }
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

internal fun manualRequest(
    id: String,
    date: String,
    sportName: String,
    minutes: String,
    kilometers: String,
    title: String,
    loggedAt: Long,
): Pair<String, JsonObject> {
    val day = LocalDate.parse(date).toString()
    val sport = sportName.trim().lowercase(Locale.ROOT)
    require(sport.isNotBlank() && sport.length <= 40) { "Choose a sport." }
    val time = parseDecimalInput(minutes)
    require(time != null && time > 0 && time <= 7 * 24 * 60) { "Enter a duration between 1 second and 7 days." }
    val endurance = isManualEndurance(sport)
    val km = kilometers.takeIf { it.isNotBlank() }?.let(::parseDecimalInput)
    if (kilometers.isNotBlank()) {
        require(endurance && km != null && km > 0) { "Enter a positive distance for a run, ride, walk or swim." }
    }
    val seconds = kotlin.math.round(time * 60).toLong()
    require(seconds >= 1) { "Duration must be at least one second." }
    return (if (endurance) "/api/activities/endurance" else "/api/activities") to buildJsonObject {
        put("id", id)
        put("date", day)
        put("type", sport)
        title.trim().takeIf { it.isNotEmpty() }?.let { put("title", it.take(200)) }
        if (endurance) {
            put("duration_s", seconds)
            km?.let { put("distance_m", it * 1000) }
        } else {
            put("duration_minutes", time)
            put("logged_at", loggedAt)
        }
    }
}
