package com.nmarkspdx.tresfort.activity

import android.content.Context
import androidx.health.connect.client.HealthConnectClient
import androidx.health.connect.client.aggregate.AggregateMetric
import androidx.health.connect.client.permission.HealthPermission
import androidx.health.connect.client.records.*
import androidx.health.connect.client.records.Record
import androidx.health.connect.client.records.ExerciseSessionRecord.Companion as Exercise
import androidx.health.connect.client.records.ExerciseSegment.Companion as Segment
import androidx.health.connect.client.records.metadata.DataOrigin
import androidx.health.connect.client.request.AggregateRequest
import androidx.health.connect.client.request.ReadRecordsRequest
import androidx.health.connect.client.time.TimeRangeFilter
import com.nmarkspdx.tresfort.MemberAccess
import java.time.Duration
import java.time.Instant
import java.time.ZoneId
import java.util.UUID
import kotlin.math.roundToInt
import kotlin.reflect.KClass
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.*

internal val workoutPermissions = setOf(
    ExerciseSessionRecord::class, HeartRateRecord::class, DistanceRecord::class, PowerRecord::class,
    CyclingPedalingCadenceRecord::class, TotalCaloriesBurnedRecord::class, ElevationGainedRecord::class,
).map { HealthPermission.getReadPermission(it) }.toSet()
internal val weightPermission = HealthPermission.getReadPermission(WeightRecord::class)

// Direct Garmin/WHOOP workouts have dedicated, member-only provider paths.
internal fun eligibleOrigin(origin: String, ownPackage: String, manufacturer: String?, model: String?): Boolean {
    if (origin == ownPackage || origin == "com.garmin.android.apps.connectmobile" || origin == "com.whoop.android") return false
    return listOfNotNull(manufacturer, model).none { label ->
        label.contains("Garmin", ignoreCase = true) || label.contains("WHOOP", ignoreCase = true)
    }
}

internal data class RouteChoice(val recordId: String, val remoteId: String, val label: String)
internal data class ImportResult(val count: Int, val routes: List<RouteChoice>)

internal fun sportForExercise(type: Int): String = when (type) {
    Exercise.EXERCISE_TYPE_RUNNING, Exercise.EXERCISE_TYPE_RUNNING_TREADMILL -> "run"
    Exercise.EXERCISE_TYPE_BIKING, Exercise.EXERCISE_TYPE_BIKING_STATIONARY -> "ride"
    Exercise.EXERCISE_TYPE_SWIMMING_POOL, Exercise.EXERCISE_TYPE_SWIMMING_OPEN_WATER -> "swim"
    Exercise.EXERCISE_TYPE_WALKING -> "walk"
    Exercise.EXERCISE_TYPE_HIKING -> "hike"
    Exercise.EXERCISE_TYPE_ROWING, Exercise.EXERCISE_TYPE_ROWING_MACHINE -> "row"
    Exercise.EXERCISE_TYPE_ELLIPTICAL -> "elliptical"
    Exercise.EXERCISE_TYPE_STAIR_CLIMBING, Exercise.EXERCISE_TYPE_STAIR_CLIMBING_MACHINE -> "stairs"
    Exercise.EXERCISE_TYPE_STRENGTH_TRAINING, Exercise.EXERCISE_TYPE_WEIGHTLIFTING,
    Exercise.EXERCISE_TYPE_CALISTHENICS -> "strength"
    Exercise.EXERCISE_TYPE_HIGH_INTENSITY_INTERVAL_TRAINING -> "hiit"
    Exercise.EXERCISE_TYPE_YOGA -> "yoga"
    Exercise.EXERCISE_TYPE_PILATES -> "pilates"
    Exercise.EXERCISE_TYPE_STRETCHING -> "flexibility"
    Exercise.EXERCISE_TYPE_SKIING -> "downhill_ski"
    Exercise.EXERCISE_TYPE_SNOWBOARDING -> "snowboard"
    Exercise.EXERCISE_TYPE_SKATING, Exercise.EXERCISE_TYPE_ICE_SKATING -> "skating"
    Exercise.EXERCISE_TYPE_SOCCER -> "soccer"
    Exercise.EXERCISE_TYPE_WATER_POLO -> "other"
    Exercise.EXERCISE_TYPE_TENNIS -> "tennis"
    Exercise.EXERCISE_TYPE_SQUASH -> "squash"
    Exercise.EXERCISE_TYPE_RACQUETBALL -> "racquetball"
    Exercise.EXERCISE_TYPE_BADMINTON -> "badminton"
    Exercise.EXERCISE_TYPE_TABLE_TENNIS -> "table_tennis"
    Exercise.EXERCISE_TYPE_ROCK_CLIMBING -> "climbing"
    Exercise.EXERCISE_TYPE_BASKETBALL -> "basketball"
    Exercise.EXERCISE_TYPE_VOLLEYBALL -> "volleyball"
    Exercise.EXERCISE_TYPE_CRICKET -> "cricket"
    Exercise.EXERCISE_TYPE_RUGBY -> "rugby"
    Exercise.EXERCISE_TYPE_BASEBALL -> "baseball"
    Exercise.EXERCISE_TYPE_SOFTBALL -> "softball"
    Exercise.EXERCISE_TYPE_GOLF -> "golf"
    Exercise.EXERCISE_TYPE_SURFING -> "surfing"
    Exercise.EXERCISE_TYPE_PADDLING -> "paddling"
    Exercise.EXERCISE_TYPE_SAILING -> "sailing"
    Exercise.EXERCISE_TYPE_HANDBALL -> "handball"
    Exercise.EXERCISE_TYPE_ICE_HOCKEY, Exercise.EXERCISE_TYPE_ROLLER_HOCKEY -> "hockey"
    Exercise.EXERCISE_TYPE_FRISBEE_DISC -> "disc_sports"
    Exercise.EXERCISE_TYPE_FOOTBALL_AMERICAN -> "american_football"
    Exercise.EXERCISE_TYPE_DANCING -> "dance"
    Exercise.EXERCISE_TYPE_BOXING -> "boxing"
    Exercise.EXERCISE_TYPE_MARTIAL_ARTS -> "martial_arts"
    else -> "other"
}

internal fun coarseKind(sport: String) = when (sport) {
    "run", "ride", "swim", "walk", "hike", "row", "elliptical", "strength", "yoga" -> sport
    "downhill_ski" -> "ski"
    else -> "other"
}

private suspend fun <T : Record> HealthConnectClient.records(
    type: KClass<T>, range: TimeRangeFilter, origins: Set<DataOrigin> = emptySet(),
    handle: suspend (List<T>) -> Unit,
) {
    var token: String? = null
    do {
        val page = readRecords(ReadRecordsRequest(type, range, dataOriginFilter = origins, pageToken = token))
        handle(page.records)
        token = page.pageToken
    } while (token != null)
}

private suspend fun <T : Record> HealthConnectClient.samples(
    type: KClass<T>, session: ExerciseSessionRecord, values: (T) -> List<Pair<Instant, Double>>,
): List<Pair<Long, Double>> {
    val points = sortedMapOf<Long, Double>()
    records(type, TimeRangeFilter.between(session.startTime, session.endTime), setOf(session.metadata.dataOrigin)) { page ->
        for (record in page) for ((time, value) in values(record)) {
            if (time < session.startTime || time > session.endTime || !value.isFinite() || value < 0) continue
            points[Duration.between(session.startTime, time).seconds] = value
        }
    }
    // At most one day of data points; keep the whole timeline for very long events.
    val stride = (points.size + 86399) / 86400
    return points.entries.filterIndexed { i, _ -> i % maxOf(1, stride) == 0 }.map { it.key to it.value }
}

private fun List<Pair<Long, Double>>.asSeries() = buildJsonObject {
    put("t", buildJsonArray { for ((time, _) in this@asSeries) add(time) })
    put("v", buildJsonArray { for ((_, v) in this@asSeries) add(v) })
}

private fun ExerciseSessionRecord.swimDetail(): JsonObject {
    val start = startTime
    fun stroke(type: Int?) = when (type) {
        Segment.EXERCISE_SEGMENT_TYPE_SWIMMING_BACKSTROKE -> "backstroke"
        Segment.EXERCISE_SEGMENT_TYPE_SWIMMING_BREASTSTROKE -> "breaststroke"
        Segment.EXERCISE_SEGMENT_TYPE_SWIMMING_BUTTERFLY -> "butterfly"
        Segment.EXERCISE_SEGMENT_TYPE_SWIMMING_FREESTYLE -> "freestyle"
        Segment.EXERCISE_SEGMENT_TYPE_SWIMMING_MIXED -> "mixed"
        else -> "unknown"
    }
    return buildJsonObject {
        put("location", if (exerciseType == Exercise.EXERCISE_TYPE_SWIMMING_POOL) "pool" else "open_water")
        put("lengths", buildJsonArray {
            for (lap in laps.take(2000)) {
                val segment = segments.singleOrNull { it.startTime <= lap.startTime && it.endTime >= lap.endTime }
                add(buildJsonObject {
                    put("start_s", Duration.between(start, lap.startTime).toMillis() / 1000.0)
                    put("duration_s", Duration.between(lap.startTime, lap.endTime).toMillis() / 1000.0)
                    lap.length?.let { put("distance_m", it.inMeters) }
                    put("stroke", stroke(segment?.segmentType))
                    if (segment != null && segment.startTime == lap.startTime && segment.endTime == lap.endTime &&
                        stroke(segment.segmentType) != "unknown" && segment.repetitions in 1..1000)
                        put("strokes", segment.repetitions)
                })
            }
        })
        put("sets", buildJsonArray {
            for (segment in segments.filter { stroke(it.segmentType) != "unknown" }.take(500)) {
                val within = laps.filter { it.startTime >= segment.startTime && it.endTime <= segment.endTime }
                add(buildJsonObject {
                    put("start_s", Duration.between(start, segment.startTime).toMillis() / 1000.0)
                    put("duration_s", Duration.between(segment.startTime, segment.endTime).toMillis() / 1000.0)
                    put("lengths", within.size)
                    put("stroke", stroke(segment.segmentType))
                })
            }
        })
    }
}

internal suspend fun importRecentWorkouts(
    context: Context, access: MemberAccess, onProgress: (Int) -> Unit,
): ImportResult = withContext(Dispatchers.IO) {
    val client = HealthConnectClient.getOrCreate(context)
    val granted = client.permissionController.getGrantedPermissions()
    fun allowed(type: KClass<out Record>) = HealthPermission.getReadPermission(type) in granted
    require(allowed(ExerciseSessionRecord::class)) { "Allow access to exercise sessions to import workouts." }
    val end = Instant.now()
    var count = 0
    val choices = mutableListOf<RouteChoice>()
    client.records(ExerciseSessionRecord::class, TimeRangeFilter.between(end.minus(Duration.ofDays(30)), end)) { sessions ->
        for (session in sessions) {
            val origin = session.metadata.dataOrigin.packageName
            val device = session.metadata.device
            if (!eligibleOrigin(origin, context.packageName, device?.manufacturer, device?.model)) continue
            if (session.endTime > end || session.endTime <= session.startTime) continue
            val id = UUID.nameUUIDFromBytes((origin + ":" + session.metadata.id).toByteArray(Charsets.UTF_8)).toString()
            val sport = sportForExercise(session.exerciseType)
            val offset = session.startZoneOffset ?: ZoneId.systemDefault().rules.getOffset(session.startTime)
            val local = session.startTime.atOffset(offset)
            val date = local.toLocalDate().toString()
            val metrics = mutableSetOf<AggregateMetric<*>>(ExerciseSessionRecord.EXERCISE_DURATION_TOTAL)
            if (allowed(DistanceRecord::class)) metrics += DistanceRecord.DISTANCE_TOTAL
            if (allowed(TotalCaloriesBurnedRecord::class)) metrics += TotalCaloriesBurnedRecord.ENERGY_TOTAL
            if (allowed(ElevationGainedRecord::class)) metrics += ElevationGainedRecord.ELEVATION_GAINED_TOTAL
            val aggregate = client.aggregate(AggregateRequest(metrics, TimeRangeFilter.between(session.startTime, session.endTime), setOf(session.metadata.dataOrigin)))
            val hr = if (allowed(HeartRateRecord::class)) client.samples(HeartRateRecord::class, session) {
                it.samples.map { p -> p.time to p.beatsPerMinute.toDouble() }
            } else emptyList()
            val power = if (allowed(PowerRecord::class)) client.samples(PowerRecord::class, session) {
                it.samples.map { p -> p.time to p.power.inWatts }
            } else emptyList()
            val cadence = if (sport == "ride" && allowed(CyclingPedalingCadenceRecord::class)) client.samples(CyclingPedalingCadenceRecord::class, session) {
                it.samples.map { p -> p.time to p.revolutionsPerMinute }
            } else emptyList()
            val payload = buildJsonObject {
                put("id", id); put("date", date); put("kind", coarseKind(sport)); put("sport", sport)
                session.title?.takeIf(String::isNotBlank)?.let { put("name", it.take(200)) }
                put("start_date_utc_ms", session.startTime.toEpochMilli())
                put("start_date_local_ms", session.startTime.toEpochMilli() + offset.totalSeconds * 1000L)
                val elapsed = Duration.between(session.startTime, session.endTime).seconds
                put("elapsed_time_sec", elapsed)
                aggregate[ExerciseSessionRecord.EXERCISE_DURATION_TOTAL]?.seconds?.takeIf { it in 0..elapsed }?.let { put("moving_time_sec", it) }
                aggregate[DistanceRecord.DISTANCE_TOTAL]?.let { put("distance_m", it.inMeters) }
                aggregate[TotalCaloriesBurnedRecord.ENERGY_TOTAL]?.let { put("calories", it.inKilocalories.roundToInt()) }
                aggregate[ElevationGainedRecord.ELEVATION_GAINED_TOTAL]?.let { put("elevation_gain_m", it.inMeters) }
                if (hr.isNotEmpty()) {
                    put("average_hr", hr.map { it.second }.average())
                    put("max_hr", hr.maxOf { it.second }.roundToInt())
                }
                if (power.isNotEmpty()) put("average_watts", power.map { it.second }.average())
                if (hr.isNotEmpty() || power.isNotEmpty() || cadence.isNotEmpty()) put("streams", buildJsonObject {
                    if (hr.isNotEmpty()) put("heart_rate", hr.asSeries())
                    if (power.isNotEmpty()) put("power", power.asSeries())
                    if (cadence.isNotEmpty()) put("cadence", cadence.asSeries())
                })
                if (sport == "swim") put("swim", session.swimDetail())
            }
            access.request("POST", "/api/activities/health-connect", payload)
            if (session.exerciseRouteResult !is ExerciseRouteResult.NoData)
                choices += RouteChoice(session.metadata.id, id, "${date} · ${session.title ?: sport}")
            count++
            withContext(Dispatchers.Main.immediate) { onProgress(count) }
        }
    }
    ImportResult(count, choices.sortedByDescending { it.label })
}

internal suspend fun latestWeightKg(context: Context): Double? {
    val client = HealthConnectClient.getOrCreate(context)
    if (weightPermission !in client.permissionController.getGrantedPermissions()) return null
    val end = Instant.now()
    val page = client.readRecords(ReadRecordsRequest(WeightRecord::class,
        TimeRangeFilter.between(end.minus(Duration.ofDays(30)), end), ascendingOrder = false, pageSize = 1))
    return page.records.firstOrNull()?.weight?.inKilograms
}

internal suspend fun storeRoute(access: MemberAccess, remoteId: String, route: ExerciseRoute) {
    val data = withContext(Dispatchers.Default) {
        val raw = route.route.sortedBy { it.time }
        require(raw.isNotEmpty()) { "This route has no locations." }
        val stride = maxOf(1, (raw.size + 43199) / 43200)
        val points = raw.filterIndexed { index, _ -> index % stride == 0 || index == raw.lastIndex }
        val dt = mutableListOf<Long>(); val lat = mutableListOf<Int>(); val lon = mutableListOf<Int>()
        val breaks = mutableListOf<Int>()
        var previous = points.first().time.toEpochMilli(); var lastLat = 0; var lastLon = 0
        for ((index, p) in points.withIndex()) {
            val time = p.time.toEpochMilli()
            if (time - previous > 60000 && index > 0) breaks.add(index)
            dt += time - previous; previous = time
            val y = (p.latitude * 1e6).roundToInt(); lat += y - lastLat; lastLat = y
            val x = (p.longitude * 1e6).roundToInt(); lon += x - lastLon; lastLon = x
        }
        buildJsonObject {
            put("v", 1); put("start_ms", points.first().time.toEpochMilli())
            put("dt", buildJsonArray { dt.forEach { add(it) } }); put("dlat", buildJsonArray { lat.forEach { add(it) } })
            put("dlon", buildJsonArray { lon.forEach { add(it) } })
            put("alt", buildJsonArray { points.forEach { add(it.altitude?.let { a -> JsonPrimitive((a.inMeters * 10).roundToInt()) } ?: JsonNull) } })
            put("breaks", buildJsonArray { breaks.forEach { add(it) } })
        }
    }
    access.request("PUT", "/api/activities/health-connect/$remoteId/route", buildJsonObject { put("route", data) })
}
