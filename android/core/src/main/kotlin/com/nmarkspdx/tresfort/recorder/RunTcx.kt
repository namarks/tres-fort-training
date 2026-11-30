package com.nmarkspdx.tresfort.recorder

import java.io.File
import java.time.Instant
import kotlinx.serialization.json.*

/** Outdoor TCX v2. Separate each paused track and duplicate a continuous boundary
 * point across adjacent laps: this is how the server distinguishes a step from a pause. */
fun writeTcx(file: File, run: Run, points: List<RunPoint>) {
    fun stamp(ms: Long) = Instant.ofEpochMilli(ms).toString()
    val lapCount = run.laps.size.coerceAtLeast(1)
    file.bufferedWriter().use { w ->
        w.append("""<?xml version="1.0" encoding="UTF-8"?><TrainingCenterDatabase xmlns="http://www.garmin.com/xmlschemas/TrainingCenterDatabase/v2"><Activities><Activity Sport="Running"><Id>${stamp(run.start)}</Id>""")
        fun point(p: RunPoint) {
            w.append("<Trackpoint><Time>${stamp(p.time)}</Time><Position><LatitudeDegrees>${p.lat}</LatitudeDegrees><LongitudeDegrees>${p.lon}</LongitudeDegrees></Position>")
            p.altitude?.let { w.append("<AltitudeMeters>$it</AltitudeMeters>") }
            w.append("<DistanceMeters>${p.meters}</DistanceMeters>")
            p.hr?.let { w.append("<HeartRateBpm><Value>$it</Value></HeartRateBpm>") }
            w.append("</Trackpoint>")
        }
        var index = 0
        repeat(lapCount) { n ->
            val lap = run.laps.getOrNull(n)
            val seconds = lap?.getValue("moving_s")?.jsonPrimitive?.double ?: (run.movingMs / 1000.0)
            val meters = lap?.getValue("distance_m")?.jsonPrimitive?.double ?: run.meters
            val start = if (n == 0) run.start else run.lapEnds[n - 1]
            val end = run.lapEnds.getOrNull(n) ?: run.lastEvent
            w.append("<Lap StartTime=\"${stamp(start)}\"><TotalTimeSeconds>$seconds</TotalTimeSeconds><DistanceMeters>$meters</DistanceMeters>")
            w.append("<Calories>0</Calories><Intensity>Active</Intensity><TriggerMethod>Manual</TriggerMethod>")
            var segment: Int? = null
            val previous = points.getOrNull(index - 1)
            if (previous != null && previous.segment == points.getOrNull(index)?.segment && points[index].time <= end) {
                w.append("<Track>"); point(previous); segment = previous.segment
            }
            while (index < points.size && (n == lapCount - 1 || points[index].time <= end)) {
                val sample = points[index++]
                if (segment != sample.segment) {
                    if (segment != null) w.append("</Track>")
                    w.append("<Track>"); segment = sample.segment
                }
                point(sample)
            }
            if (segment != null) w.append("</Track>")
            w.append("</Lap>")
        }
        w.append("</Activity></Activities></TrainingCenterDatabase>")
    }
}
