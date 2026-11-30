package com.nmarkspdx.tresfort.recorder

import android.content.Context
import androidx.health.connect.client.HealthConnectClient
import androidx.health.connect.client.permission.HealthPermission
import androidx.health.connect.client.records.*
import androidx.health.connect.client.records.metadata.Device
import androidx.health.connect.client.records.metadata.Metadata
import androidx.health.connect.client.units.Length
import java.time.Instant
import java.time.ZoneId
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

internal fun exportPermissions(route: Boolean, heartRate: Boolean): Set<String> = buildSet {
    add(HealthPermission.getWritePermission(ExerciseSessionRecord::class))
    add(HealthPermission.getWritePermission(DistanceRecord::class))
    if (heartRate) add(HealthPermission.getWritePermission(HeartRateRecord::class))
    if (route) add(HealthPermission.PERMISSION_WRITE_EXERCISE_ROUTE)
}

/** Stable IDs also cover a partially completed export (system/provider process interrupted).
 * GPS is only included after the member opts in for this run. */
internal suspend fun exportRun(context: Context, owner: String, id: String, includeRoute: Boolean) = withContext(Dispatchers.IO) {
    val store = RunStore.of(context)
    val run = requireNotNull(store.get(owner, id))
    require(run.phase == RunPhase.FINISHED)
    val start = Instant.ofEpochMilli(run.start)
    val end = Instant.ofEpochMilli(requireNotNull(run.stoppedAt))
    val zone = ZoneId.systemDefault().rules
    val points = store.points(owner, id).filter { it.time in run.start until end.toEpochMilli() }
    val client = HealthConnectClient.getOrCreate(context)
    val permissions = client.permissionController.getGrantedPermissions()
    check(permissions.containsAll(exportPermissions(includeRoute, points.any { it.hr != null }))) {
        "Health Connect needs permission for the selected data."
    }
    val phone = Device(type = Device.TYPE_PHONE)
    fun metadata(suffix: String) = Metadata.activelyRecorded(phone, "$id-$suffix", 1)
    // Keep the per-record payload comfortably below Android's IPC size limit.
    val interval = (points.size + 2999) / 3000
    val routePoints = if (includeRoute && points.isNotEmpty()) points.filterIndexed { i, _ -> i % interval == 0 || i == points.lastIndex } else emptyList()
    val route = if (routePoints.isEmpty()) null else ExerciseRoute(routePoints.map {
        ExerciseRoute.Location(time = Instant.ofEpochMilli(it.time), latitude = it.lat, longitude = it.lon, altitude = it.altitude?.let { a -> Length.meters(a) })
    })
    val session = ExerciseSessionRecord(startTime = start, endTime = end, startZoneOffset = zone.getOffset(start),
        endZoneOffset = zone.getOffset(end), exerciseType = ExerciseSessionRecord.EXERCISE_TYPE_RUNNING,
        title = "Outdoor run", exerciseRoute = route, metadata = metadata("session"))
    val distance = DistanceRecord(startTime = start, endTime = end, startZoneOffset = zone.getOffset(start),
        endZoneOffset = zone.getOffset(end), distance = Length.meters(run.meters), metadata = metadata("distance"))
    client.insertRecords(listOf(session, distance))
    points.filter { it.hr != null }.chunked(1000).forEachIndexed { i, chunk ->
        val hrStart = Instant.ofEpochMilli(chunk.first().time)
        val hrEnd = Instant.ofEpochMilli(chunk.last().time + 1)
        client.insertRecords(listOf(HeartRateRecord(startTime = hrStart, endTime = hrEnd,
            startZoneOffset = zone.getOffset(hrStart), endZoneOffset = zone.getOffset(hrEnd),
            samples = chunk.map { HeartRateRecord.Sample(Instant.ofEpochMilli(it.time), it.hr!!.toLong()) },
            metadata = metadata("heart-$i"))))
    }
    store.mark(owner, id, health = true)
}
